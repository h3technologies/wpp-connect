// Local stand-in for the production webhooks:
//   PAYLOAD_URL            -> POST /api/msg-payload
//   DEVICE_STATUS_PAYLOAD  -> POST /api/payload
// Every request is appended to a log file (one JSON object per line) so you can
// check exactly what the WhatsApp app sends. If a payload does not have the
// expected keys, the entry is flagged with "shapeOk": false.
//
// Run:  npm run webhook        (port WEBHOOK_PORT, default 4000)

import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_DIR = path.join(__dirname, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });

const PORT = process.env.WEBHOOK_PORT || 4000;
// Text sent back to the WhatsApp user after they answer Yes/No.
const REPLY_TEXT = process.env.MOCK_REPLY || 'Thanks, your response has been recorded';

// The payload shapes the WhatsApp app sends in production.
const EXPECTED_KEYS = {
  'msg-payload': ['message', 'phone', 'ip'],
  'device-status': ['apikey', 'status', 'connected_At', 'disconnected_At'],
};

const sameKeys = (body, keys) => {
  const got = Object.keys(body || {}).sort();
  const want = [...keys].sort();
  return got.length === want.length && got.every((k, i) => k === want[i]);
};

const writeLog = (name, entry) => {
  const line = JSON.stringify(entry) + '\n';
  fs.appendFileSync(path.join(LOG_DIR, `${name}.log`), line);
  console.log(`[${entry.time}] ${name}${entry.shapeOk ? '' : '  (UNEXPECTED SHAPE)'}`, JSON.stringify(entry.body));
};

const app = express();
app.use(express.json({ limit: '5mb' }));

app.post('/api/msg-payload', (req, res) => {
  const response = { success: true, message: REPLY_TEXT };
  writeLog('msg-payload', {
    time: new Date().toISOString(),
    shapeOk: sameKeys(req.body, EXPECTED_KEYS['msg-payload']),
    body: req.body,
    response,
  });
  res.status(200).json(response);
});

app.post('/api/payload', (req, res) => {
  const response = { success: true, message: 'Device status updated' };
  writeLog('device-status', {
    time: new Date().toISOString(),
    shapeOk: sameKeys(req.body, EXPECTED_KEYS['device-status']),
    body: req.body,
    response,
  });
  res.status(200).json(response);
});

// Quick way to read the logs in a browser: http://localhost:4000/logs/device-status
app.get('/logs/:name', (req, res) => {
  const file = path.join(LOG_DIR, `${path.basename(req.params.name)}.log`);
  if (!fs.existsSync(file)) return res.json([]);
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  res.json(rows);
});

app.listen(PORT, () => {
  console.log(`Webhook mock listening on http://localhost:${PORT}`);
  console.log(`Logs are written to ${LOG_DIR}`);
});
