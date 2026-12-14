import WPPConnect from '@wppconnect-team/wppconnect';
import path from 'path';
import axios from 'axios';
import fs from 'fs';
import { fileURLToPath } from 'url';
import Device from '../models/device.model.js';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);



export const sessions = {};

const messagePayload = async (message, phone) => {
  try {
    const newPhone = phone.split('@')[0];

    const payload = {
      message,
      phone: newPhone,
      ip:"62.84.184.254"
    };

    const response = await axios.post(process.env.PAYLOAD_URL, payload);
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


export const createSession = async(apikey,phone=null) => {
  return new Promise((resolve, reject) => {

  const options = {
  };


  if (phone) {
    options.catchLinkCode = (str) => {
      resolve({ success: true, code: str, apikey })
    };
    options.phoneNumber = phone;
  }
   else {
    options.catchQR = (base64Qr, asciiQR, attempts, urlCode) => {
      console.log(`📲 QR captured for session: ${apikey}`);
      resolve({ success: true, qrCode: base64Qr, apikey });
    };

  }

    WPPConnect.create({
      session: apikey,
      tokenStore: 'file',
      folderNameToken: './tokens',
      ...options,
      puppeteerOptions: {
        executablePath:'/usr/bin/google-chrome-stable',
        args: [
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
          '--single-process',
          '--no-first-run',
          '--no-zygote'

        ]
      },
      statusFind: async (status, session) => {
        const clientInstance = sessions[apikey];

        if (status === 'inChat') {
          console.log('han bhai')
        }

        if (status === 'browserClose') {

           try {
            await axios.post(process.env.DEVICE_STATUS_PAYLOAD, {
            apikey,
            status: "Disconnected",
            connected_At:null,
            disconnected_At: new Date().toISOString(),
          })
          } catch (webhookError) {
            console.log(webhookError.message || 'Error on webhook url')
          }

          delete sessions[apikey];
          if (clientInstance) {
            clientInstance.logout().catch(() => { });
          }
        }

        if (status === 'disconnectedMobile') {
          const me = await clientInstance?.getWid();
          const device = await Device.findOne({ apikey });
          if (device) {

          try {
           await axios.post(process.env.DEVICE_STATUS_PAYLOAD, {
            apikey,
            status: "Disconnected",
            connected_At:null,
            disconnected_At: new Date().toISOString(),
          })
          } catch (webhookError) {
            console.log(webhookError.message || 'Error on webhook url')
          }

            device.status = 'Disconnected';
            device.disconnected_At = new Date();
            device.connected_At = null;
            await device.save();
          }

        }
        console.log(`Session: ${session} | Status: ${status}`);
      },
      headless: true,
      disableWelcome: true,
    }).then(async (session) => {
      console.log('✅Inside Session Block');
      sessions[apikey] = session;
       try {
           await axios.post(process.env.DEVICE_STATUS_PAYLOAD, {
            apikey,
            status: "Connected",
            connected_At:new Date().toISOString(),
            disconnected_At: null,
          })
          } catch (webhookError) {
            console.log(webhookError.message || 'Error on webhook url')
          }
      const me = await session.getWid().catch(() => null);
      let phone = me ? me.split('@')[0] : null;
      let device = await Device.findOne({ phone });
      if (!device) {
        let newDevice = new Device({
          name: 'device',
          phone,
          status: 'Connected',
          apikey,
          connected_At: new Date(),
          disconnected_At: null,
        });
        await newDevice.save();
      } else if (device.status === "Disconnected") {
        device.status = "Connected";
        device.apikey = apikey;
        device.connected_At = new Date();
        device.disconnected_At = null;
        await device.save();
      } else if (device.status === "Connected" && apikey !== device.apikey) {
        delete sessions[apikey];
        device.apikey = apikey;
        device.connected_At = new Date();
        device.disconnected_At = null;
        await device.save();
      }



      session.onMessage(async (message) => {
      
        if (["Yes", "yes", "YES"].includes(message.body)) {
          messagePayload(message.body, message.chatId);
        } else if (["No", "no", "NO"].includes(message.body)) {
          messagePayload(message.body, message.chatId);
        }
      });

      session.onPollResponse(async (message) => {

        const info = await session.getPnLidEntry(message.sender);

        if (message.selectedOptions[1]) {
          const responseMessage = await messagePayload('No', info.phoneNumber.id);
          if (responseMessage) {
            await session.sendText(message.chatId, responseMessage);
          }
        } else {
          const responseMessage = await messagePayload('Yes', info.phoneNumber.id);
          if (responseMessage) {
            await session.sendText(message.chatId, responseMessage);
          }
        }
      });


      resolve({ success: true, message: "Connected", apikey });

    }).catch(reject);
  });
};

export const restoreSessions = async () => {
  try {
    const sessionDirs = fs.readdirSync("./tokens");
    const devices = await Device.find();
    if (sessionDirs) {
      console.log(sessionDirs, 'sessionDirs');
      for (const dir of sessionDirs) {
        const sessionPath = path.join(__dirname, `../tokens/${dir}`);
        if (fs.statSync(sessionPath).isDirectory()) {
          const scan = devices.find((device) => device.apikey == dir);
          if (!scan) {
            continue;
          }
          await createSession(scan.apikey);
        }
      }
    }
  } catch (error) {
    console.log(error);
  }
};










