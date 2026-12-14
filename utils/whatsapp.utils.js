import WPPConnect from '@wppconnect-team/wppconnect';
import path from 'path';
import axios from 'axios';
import fs from 'fs';
import { fileURLToPath } from 'url';
import Device from '../models/device.model.js';
import ErrorHandler from './errorhandler.utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Folder where WPPConnect keeps each session's browser profile: tokens/<apikey>
export const TOKENS_DIR = path.join(__dirname, '../tokens');

// Live, logged-in clients: apikey -> WPPConnect client
export const sessions = {};

// Sessions that are starting (waiting for QR scan / link code / restore):
// apikey -> { runId, type: 'qr' | 'code' | 'restore', qr, code, first }
export const pending = {};

// The run that currently owns each apikey, so events from an old browser never
// touch a newer session that reuses the same apikey.
const currentRun = {};
const endedRuns = new Set();
let runCounter = 0;

const WEBHOOK_TIMEOUT = 15000;
const RESTORE_TIMEOUT = 3 * 60 * 1000;

const isLinux = process.platform === 'linux';

// ---------------------------------------------------------------- webhooks --

const messagePayload = async (message, phone) => {
  try {
    const newPhone = phone.split('@')[0];

    const payload = {
      message,
      phone: newPhone,
      ip: "62.84.184.254"
    };

    const response = await axios.post(process.env.PAYLOAD_URL, payload, { timeout: WEBHOOK_TIMEOUT });
    if (response?.data?.message) {
      console.log('Payload response sent to backend:', response.data);
      return response.data.message;
    }

    return null;

  } catch (error) {
    console.log('Error in messagePayload:', error.message);
    return null;
  }
};

const sendStatusWebhook = async (apikey, status) => {
  const now = new Date().toISOString();
  const payload = status === 'Connected'
    ? { apikey, status: 'Connected', connected_At: now, disconnected_At: null }
    : { apikey, status: 'Disconnected', connected_At: null, disconnected_At: now };

  try {
    await axios.post(process.env.DEVICE_STATUS_PAYLOAD, payload, { timeout: WEBHOOK_TIMEOUT });
  } catch (webhookError) {
    console.log(webhookError.message || 'Error on webhook url');
  }
};

// ------------------------------------------------------- device status (DB) --

// Mark every device record using this apikey as Disconnected, and tell the backend.
export const markDisconnected = async (apikey, { notify = true } = {}) => {
  try {
    const result = await Device.updateMany(
      { apikey, status: { $ne: 'Disconnected' } },
      { $set: { status: 'Disconnected', connected_At: null, disconnected_At: new Date() } }
    );
    if (result.modifiedCount) console.log(`DB: ${apikey} marked Disconnected`);
  } catch (error) {
    console.log('Error updating device status:', error.message);
  }
  if (notify) await sendStatusWebhook(apikey, 'Disconnected');
};

// Save the device as Connected, keeping one record per phone number.
const markConnected = async (apikey, phone) => {
  if (!phone) {
    console.log(`Could not read the phone number of session ${apikey}; device not saved`);
    return;
  }

  let device = await Device.findOne({ phone });
  const previousApikey = device?.apikey;

  if (!device) {
    device = new Device({
      name: 'device',
      phone,
      status: 'Connected',
      apikey,
      connected_At: new Date(),
      disconnected_At: null,
    });
  } else {
    device.apikey = apikey;
    device.status = 'Connected';
    if (previousApikey !== apikey || !device.connected_At) device.connected_At = new Date();
    device.disconnected_At = null;
  }
  await device.save();

  // The same apikey used to belong to a different phone: that phone is not
  // connected through this apikey anymore.
  await Device.updateMany(
    { apikey, phone: { $ne: phone }, status: { $ne: 'Disconnected' } },
    { $set: { status: 'Disconnected', connected_At: null, disconnected_At: new Date() } }
  );

  // The same phone was connected under another apikey: close the old session
  // so it does not keep running in the background.
  if (previousApikey && previousApikey !== apikey && (sessions[previousApikey] || pending[previousApikey])) {
    console.log(`Phone ${phone} moved from ${previousApikey} to ${apikey}, closing the old session`);
    await endSession(previousApikey, currentRun[previousApikey], 'replaced by a new session', { notify: true });
  }
};

// ------------------------------------------------------------ files on disk --

export const sessionFolderName = (apikey) => apikey.replace(/[\/\\?%*:|"<>]/g, '');

export const removeSessionFiles = async (apikey) => {
  const name = sessionFolderName(apikey);
  const targets = [path.join(TOKENS_DIR, name), path.join(TOKENS_DIR, `${name}.data.json`)];
  for (const target of targets) {
    if (!fs.existsSync(target)) continue;
    try {
      // retries help on Windows, where Chrome can hold files a moment after closing
      await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 });
      console.log(`Deleted session files: ${target}`);
    } catch (error) {
      console.log(`Could not delete ${target}: ${error.message} (the cleanup cron will retry)`);
    }
  }
};

// ----------------------------------------------------------- session ending --

const withTimeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), ms)),
]);

/**
 * Single place where a session ends. It closes the browser, marks the device
 * Disconnected in the DB, notifies the backend and deletes tokens/<apikey>,
 * because that folder cannot be logged in again without a new QR scan.
 * Runs once per session even if several events fire.
 */
export const endSession = async (apikey, runId, reason, { logout = false, notify = true } = {}) => {
  if (runId === undefined || endedRuns.has(runId)) return;
  if (currentRun[apikey] !== runId) return; // a newer session owns this apikey
  endedRuns.add(runId);

  console.log(`Session ${apikey} ended: ${reason}`);

  const client = sessions[apikey];
  delete sessions[apikey];
  delete pending[apikey];
  delete currentRun[apikey];

  if (client) {
    if (logout) await withTimeout(client.logout(), 15000, 'logout').catch(() => { });
    await withTimeout(client.close(), 30000, 'close').catch(() => { });
  }

  await markDisconnected(apikey, { notify });
  await removeSessionFiles(apikey);
};

// End whatever session currently runs for this apikey (live or starting).
export const closeSession = (apikey, reason, options) => endSession(apikey, currentRun[apikey], reason, options);

// ---------------------------------------------------------- session startup --

/**
 * Start a session.
 *  - phone given  -> resolves { success, code, apikey } (link code)
 *  - no phone     -> resolves { success, qrCode, apikey }
 *  - already logged in from saved files -> resolves { success, message: "Connected", apikey }
 *  - restore: true (server start) -> never shows a QR; if the saved login is no
 *    longer valid the session is closed and cleaned up.
 */
export const createSession = async (apikey, phone = null, { restore = false } = {}) => {
  const type = restore ? 'restore' : phone ? 'code' : 'qr';

  // A session for this apikey is already starting: reuse it instead of opening
  // a second browser on the same folder.
  const existing = pending[apikey];
  if (existing) {
    if (existing.type === 'qr' && type === 'qr') {
      return existing.qr ? { success: true, qrCode: existing.qr, apikey } : existing.first;
    }
    if (existing.type === 'code' && type === 'code') {
      return existing.code ? { success: true, code: existing.code, apikey } : existing.first;
    }
    throw new ErrorHandler(`Session ${apikey} is already starting, try again in a minute`, 409);
  }

  const runId = ++runCounter;
  currentRun[apikey] = runId;
  const state = { runId, type, qr: null, code: null, first: null };
  pending[apikey] = state;

  state.first = new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, value) => { if (!settled) { settled = true; fn(value); } };

    const options = {};

    if (restore) {
      options.catchQR = () => {
        console.log(`Saved login for ${apikey} is no longer valid, closing it`);
        done(resolve, { success: false, message: 'Session expired', apikey });
      };
      // close the browser quickly instead of waiting for a QR scan nobody will do
      options.autoClose = 5000;
    } else if (phone) {
      options.catchLinkCode = (str) => {
        state.code = str;
        done(resolve, { success: true, code: str, apikey });
      };
      options.phoneNumber = phone;
    } else {
      options.catchQR = (base64Qr) => {
        console.log(`📲 QR captured for session: ${apikey}`);
        state.qr = base64Qr; // keep the latest QR so a repeated request gets a fresh one
        done(resolve, { success: true, qrCode: base64Qr, apikey });
      };
    }

    const args = [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-default-apps',
      '--disable-translate',
      '--disable-features=site-per-process',
      '--no-first-run',
    ];
    // these two only work on Linux; Chrome on Windows crashes with them
    if (isLinux) args.push('--single-process', '--no-zygote');

    WPPConnect.create({
      session: apikey,
      tokenStore: 'file',
      folderNameToken: './tokens',
      ...options,
      puppeteerOptions: {
        executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome-stable',
        args,
      },
      statusFind: async (status, session) => {
        console.log(`Session: ${session} | Status: ${status}`);

        if (status === 'browserClose' || status === 'serverClose') {
          await endSession(apikey, runId, status);
        }

        if (status === 'disconnectedMobile') {
          await endSession(apikey, runId, 'logged out from the phone');
        }
      },
      headless: true,
      disableWelcome: true,
      updatesLog: false,
      logQR: !restore, // print the QR in the terminal (not during startup restore)
    }).then(async (client) => {
      if (currentRun[apikey] !== runId) {
        // this session was ended while it was starting
        client.close().catch(() => { });
        return;
      }

      console.log('✅Inside Session Block');
      sessions[apikey] = client;
      delete pending[apikey];

      let me = null;
      for (let i = 0; i < 5 && !me; i++) {
        me = await client.getWid().catch(() => null);
        if (!me) await new Promise((r) => setTimeout(r, 2000));
      }
      const phoneNumber = me ? me.split('@')[0] : null;

      try {
        await markConnected(apikey, phoneNumber);
      } catch (error) {
        console.log('Error saving device:', error.message);
      }
      await sendStatusWebhook(apikey, 'Connected');

      client.onMessage(async (message) => {
        if (["Yes", "yes", "YES"].includes(message.body)) {
          messagePayload(message.body, message.chatId);
        } else if (["No", "no", "NO"].includes(message.body)) {
          messagePayload(message.body, message.chatId);
        }
      });

      client.onPollResponse(async (message) => {
        try {
          const info = await client.getPnLidEntry(message.sender).catch(() => null);
          const sender = info?.phoneNumber?.id || message.sender;
          const answer = message.selectedOptions?.[1] ? 'No' : 'Yes';

          const responseMessage = await messagePayload(answer, sender);
          if (responseMessage) {
            await client.sendText(message.chatId, responseMessage);
          }
        } catch (error) {
          console.log('Error handling poll response:', error.message);
        }
      });

      done(resolve, { success: true, message: "Connected", apikey });

    }).catch(async (error) => {
      console.log(`Session ${apikey} failed to start: ${error.message}`);
      done(reject, error);
      await endSession(apikey, runId, `failed to start (${error.message})`);
    });
  });

  return state.first;
};

// ------------------------------------------------------------ server start --

/**
 * On server start:
 *  - tries to log back in every device that still has its tokens/<apikey> folder
 *  - marks Connected devices with no folder as Disconnected (they cannot come back)
 *  - deletes folders that no device uses
 */
export const restoreSessions = async () => {
  try {
    await fs.promises.mkdir(TOKENS_DIR, { recursive: true });
    const entries = await fs.promises.readdir(TOKENS_DIR, { withFileTypes: true });
    const folders = entries.filter((e) => e.isDirectory()).map((e) => e.name);
    const devices = await Device.find();
    console.log(folders, 'sessionDirs');

    const deviceApikeys = new Set(devices.map((d) => sessionFolderName(d.apikey)));

    // folders that belong to no device
    for (const folder of folders) {
      if (!deviceApikeys.has(folder)) await removeSessionFiles(folder);
    }

    // devices that say Connected but have nothing to restore from
    for (const device of devices) {
      if (device.status === 'Connected' && !folders.includes(sessionFolderName(device.apikey))) {
        await markDisconnected(device.apikey);
      }
    }

    // restore one at a time to keep memory use low
    const toRestore = [...new Set(devices.map((d) => d.apikey))]
      .filter((apikey) => folders.includes(sessionFolderName(apikey)));

    for (const apikey of toRestore) {
      console.log(`Restoring session ${apikey}...`);
      try {
        const result = await withTimeout(createSession(apikey, null, { restore: true }), RESTORE_TIMEOUT, 'restore');
        console.log(`Restore ${apikey}: ${result?.success ? 'connected' : 'expired'}`);
      } catch (error) {
        console.log(`Restore ${apikey} failed: ${error.message}`);
        await endSession(apikey, currentRun[apikey], 'restore failed');
      }
    }
  } catch (error) {
    console.log(error);
  }
};

// -------------------------------------------------------------- health check --

/**
 * Brings the DB in line with what is really running. Called by a cron.
 *  - device says Connected but no live session -> Disconnected
 *  - live session that WhatsApp logged out -> end it (DB + webhook + folder)
 *  - live, logged-in session whose device says Disconnected -> Connected
 */
export const syncDeviceStatus = async () => {
  const devices = await Device.find();
  const apikeys = [...new Set(devices.map((d) => d.apikey))];

  for (const apikey of apikeys) {
    if (pending[apikey]) continue; // starting, leave it alone
    const records = devices.filter((d) => d.apikey === apikey);
    const anyConnected = records.some((d) => d.status === 'Connected');

    const client = sessions[apikey];
    if (!client) {
      if (anyConnected) {
        console.log(`Sync: ${apikey} has no running session`);
        await markDisconnected(apikey);
      }
      continue;
    }

    let registered;
    try {
      registered = await withTimeout(client.page.evaluate(() => WPP.conn.isRegistered()), 20000, 'status check');
    } catch (error) {
      if (/timed out/.test(error.message)) continue; // busy page, check next time
      registered = false; // page or browser is gone
    }

    if (!registered) {
      await endSession(apikey, currentRun[apikey], 'no longer logged in (health check)');
    } else if (!anyConnected) {
      const me = await client.getWid().catch(() => null);
      const phone = me ? me.split('@')[0] : null;
      if (phone) {
        console.log(`Sync: ${apikey} is logged in, marking Connected`);
        await markConnected(apikey, phone);
        await sendStatusWebhook(apikey, 'Connected');
      }
    }
  }
};
