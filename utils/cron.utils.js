import cron from "node-cron";
import Message from "../models/message.model.js";
import Cron from "../models/cron.model.js";
import Device from "../models/device.model.js";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { sessions, pending, TOKENS_DIR, removeSessionFiles, sessionFolderName, syncDeviceStatus } from "./whatsapp.utils.js";


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);


export const formatDate =(date)=> {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
    
  let hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  hours = String(hours).padStart(2, '0');

  return `${day}/${month}/${year} ${hours}:${minutes} ${ampm}`;
}

export const createCrons = async () => {
  const cronsArr = [
    { name: "Delete Logs" },
    { name: "Delete Session Dir" },
    { name: "Sync Device Status" }
  ];

  for (const cronItem of cronsArr) {
    const findCron = await Cron.findOne({ name: cronItem.name });

    if (!findCron) {
      await Cron.create({ name: cronItem.name});
      console.log(`Cron created: ${cronItem.name}`);
    }
  }

  // A crash while a cron was running leaves status=true, which would block that cron forever.
  await Cron.updateMany({ status: true }, { $set: { status: false } });

};

const deleteTwoDaysLog = async () => {
    try {

        const twoDaysAgo = new Date();
        twoDaysAgo.setDate(twoDaysAgo.getDate() - 2);

        const result = await Message.deleteMany({
            createdAt: { $lte: twoDaysAgo },
        });

        console.log(`Deleted ${result.deletedCount} messages older than 2 days`);
    } catch (error) {
        console.error("Error deleting 2 days old logs:", error.message);
    }
};

// Deletes tokens/<apikey> folders (and <apikey>.data.json files) that no
// running/starting session uses and whose device is missing or Disconnected.
const deleteEmptySessionsDir = async () => {
  try {
    await fs.mkdir(TOKENS_DIR, { recursive: true });
    const entries = await fs.readdir(TOKENS_DIR, { withFileTypes: true });
    const devices = await Device.find();

    for (const entry of entries) {
      const name = entry.isDirectory()
        ? entry.name
        : entry.name.endsWith(".data.json") ? entry.name.slice(0, -".data.json".length) : null;
      if (!name) continue;

      const apikey = name.replace("auth_client-", "");
      if (sessions[apikey] || pending[apikey]) continue; // in use

      const inUse = devices.some((device) => sessionFolderName(device.apikey) === apikey && device.status === "Connected");
      if (!inUse) {
        await removeSessionFiles(apikey);
        console.log(`Deleted unused session: ${entry.name}`);
      }
    }

  } catch (error) {
    console.error("Error in deleteEmptySessionsDir:", error.message);
  }
};

const runCronWithStatus = (cronName, cronFunction) => {
  return async () => {
    const cronEntry = await Cron.findOne({ name: cronName });
    if (!cronEntry) return;

    if (cronEntry.status) {
      console.log(`${cronName} skipped, it's running`);
      return;
    }

    const startTime = new Date();

    try {
      cronEntry.status = true;
      cronEntry.runTime = formatDate(startTime);
      await cronEntry.save();

      console.log(`Running cron job: ${cronName}`);
      await cronFunction();

    } catch (error) {
      console.error(`Error running cron ${cronName}:`, error.message);
    } finally {
      const endTime = new Date();
      const durationMs = endTime - startTime; 
      const durationSec = (durationMs / 1000).toFixed(2);

      cronEntry.status = false;
      cronEntry.processTime = `${durationSec} seconds`;
      await cronEntry.save();
      console.log(`Cron job finished: ${cronName} | Duration: ${durationSec} seconds`);
    }
  };
};



export const runCrons = () =>{

cron.schedule("0 */2 * * *", runCronWithStatus("Delete Logs", deleteTwoDaysLog));
cron.schedule("0 * * * *", runCronWithStatus("Delete Session Dir", deleteEmptySessionsDir));
cron.schedule("*/5 * * * *", runCronWithStatus("Sync Device Status", syncDeviceStatus));
// cron.schedule("* * * * *", runCronWithStatus("Delete Session Dir", deleteEmptySessionsDir));



}



