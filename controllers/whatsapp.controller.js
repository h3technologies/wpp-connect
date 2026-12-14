import { sessions, createSession, closeSession, removeSessionFiles } from "../utils/whatsapp.utils.js"
import Device from '../models/device.model.js';
import ErrorHandler from '../utils/errorhandler.utils.js';
import Message from "../models/message.model.js";


const getQr = async (req, res, next) => {
  try {
    const { apikey } = req.params;

    if (!apikey) return next(new ErrorHandler('apikey is required', 400))
    if (sessions[apikey]) return next(new ErrorHandler(`Session ${apikey} is already connected`, 400));

    const result = await createSession(apikey);
    if (!result?.qrCode) return next(new ErrorHandler(result?.message || 'Something went wrong while generating QR Code', 400))

    //return res.send(`<img src='${result.qrCode}'  >`)
    res.status(201).json({ success: true, qrCode: result.qrCode });
  } catch (error) {
    next(error)
  }
};

const getCode = async (req, res, next) => {
  const { apikey, phone } = req.query;

  try {
    if (sessions[apikey]) {
      return next(new ErrorHandler('Session is already connected', 404));
    }

    if (!phone || !apikey) {
      return next(new ErrorHandler('phone and apikey is required fields', 404));
    }
    const result = await createSession(apikey, phone);

    return res.status(201).json({ success: true, code: result.code });
  } catch (error) {
    console.error('Error generating session/QR:', error);
    return next(new ErrorHandler(error.message, 500));
  }
};

const sendMessage = async (req, res, next) => {
  try {
    const { apikey, to, msg } = req.body;

    if (!apikey) return next(new ErrorHandler("apikey is required", 400))
    if (!to || !msg) return next(new ErrorHandler("to and msg are required", 400))

    const session = sessions[apikey];
    if (!session) return next(new ErrorHandler("Whatsapp session not found", 404))

    const device = await Device.findOne({ apikey }).sort({ status: 1 })
    if (!device) return next(new ErrorHandler("Whatsapp Device session not found", 404))
    if (device.status == 'Disconnected') return next(new ErrorHandler("Whatsapp session disconnected", 400));

    const check = await session.checkNumberStatus(`${to}@c.us`);

    if (!check || !check.canReceiveMessage) return res.status(404).json({
      success: false,
      message: "Number not found on whatsapp", isExist: false
    });

    const findMessage = await Message.findOne({ to, msg });
    if (findMessage) return res.status(200).json({ success: true, message: "Message sent successfully" });
    await session.sendText(`${to}@c.us`, msg);

    const me = await session?.getWid();
    const user = me?.split('@')[0];
    const message = new Message({
      type: 'text',
      from: user,
      msg,
      to,
      device_Id: device._id
    })
    await message.save();
    res.status(200).json({ success: true, message: 'Message sent successfully' });
  } catch (err) {
    next(err)
  }
};

const sendList = async (req, res, next) => {
  try {
    const { apikey, to, msg, yes, no } = req.body;

    if (!apikey) return next(new ErrorHandler("apikey is required", 400))
    if (!to || !msg) return next(new ErrorHandler("to and msg are required", 400))

    const session = sessions[apikey];
    if (!session) return next(new ErrorHandler("Whatsapp session not found", 404))

    const device = await Device.findOne({ apikey }).sort({ status: 1 })
    if (!device) return next(new ErrorHandler("Whatsapp Device session not found", 404))
    if (device.status == 'Disconnected') return next(new ErrorHandler("Whatsapp session disconnected", 400));

    const check = await session.checkNumberStatus(`${to}@c.us`);
    if (!check || !check.canReceiveMessage) return res.status(404).json({
      success: false,
      message: "Number not found on whatsapp", isExist: false
    });

    const findMessage = await Message.findOne({ to, msg });
    if (findMessage) return res.status(200).json({ success: true, message: "Message sent successfully" });

    await session.sendListMessage(`${to}@c.us`, {
      buttonText: 'Click here',
      description: msg,
      sections: [
        {
          title: 'Section 1',
          rows: [
            {
              rowId: '1',
              title: yes ? yes : 'Yes',
            },
            {
              rowId: '2',
              title: no ? no : 'No',
            },
          ],
        },
      ],
    });

    const me = await session?.getWid();
    const user = me?.split('@')[0];
    const message = new Message({
      type: 'list',
      from: user,
      msg,
      to,
      device_Id: device._id
    })
    await message.save();

    res.status(200).json({ success: true, message: 'List message sent successfully.' });

  } catch (err) {
    next(err)
  }
};

const sendPoll = async (req, res, next) => {
  try {
    const { apikey, to, msg, yes, no } = req.body;

    if (!apikey) return next(new ErrorHandler("apikey is required", 400))

    if (!to || !msg) return next(new ErrorHandler("to and msg are required", 400))

    const session = sessions[apikey];
    if (!session) return next(new ErrorHandler("Whatsapp session not found", 404))

    const device = await Device.findOne({ apikey }).sort({ status: 1 })
    if (!device) return next(new ErrorHandler("Whatsapp Device session not found", 404))
    if (device.status == 'Disconnected') return next(new ErrorHandler("Whatsapp session disconnected", 400));

    const check = await session.checkNumberStatus(`${to}@c.us`);
    if (!check || !check.canReceiveMessage) return res.status(404).json({
      success: false,
      message: "Number not found on whatsapp", isExist: false
    });

    const findMessage = await Message.findOne({ to, msg });
    if (findMessage) return res.status(200).json({ success: true, message: "Message sent successfully" });

    await session.sendPollMessage(
      `${to}@c.us`,
      msg,
      [
        yes ? yes : "Yes",
        no ? no : "No"
      ],
      { selectableCount: 1 }
    );

    const me = await session?.getWid();
    const user = me?.split('@')[0];
    const message = new Message({
      type: 'poll',
      from: user,
      msg,
      to,
      device_Id: device._id
    })
    await message.save();

    res.status(200).json({ success: true, message: 'Poll message sent successfully.' });
  } catch (err) {
    next(err)

  }
};

const deleteDevice = async (req, res, next) => {
  try {
    const { apikey } = req.params;

    const device = await Device.findOneAndDelete({ apikey })
    if (!device) return next(new ErrorHandler("Whatsapp session not found", 404))

    res.status(200).json({ success: true, message: ' Device deleted successfully' });

    // After responding: log out of WhatsApp, close the browser and delete
    // tokens/<apikey>. No status webhook here, same as before.
    try {
      await closeSession(apikey, 'device deleted', { logout: true, notify: false });
      await removeSessionFiles(apikey);
    } catch (cleanupError) {
      console.log(`Cleanup after deleting ${apikey} failed:`, cleanupError.message);
    }
  } catch (err) {
    next(new ErrorHandler(err.message, 404))
  }
};

const getAllDevices = async (req, res, next) => {
  try {

    const devices = await Device.find();
    const connected = devices.filter(device => device.status === 'Connected').length;
    const disconnected = devices.filter(device => device.status === 'Disconnected').length;
    const totalDevices = devices.length;
    res.status(200).json({ success: true, connected, disconnected, totalDevices, devices })

  } catch (error) {
    next(error)
  }
};

const deviceStatus = async (req, res, next) => {
  try {

    const { apikey } = req.query;
    if (!apikey) return next(new ErrorHandler('apikey is required', 400))

    const session = sessions[apikey];
    if (!session) return next(new ErrorHandler("Whatsapp session not found", 404))


    const device = await Device.findOne({ apikey }, 'status').sort({ status: 1 })
    if (!device) return next(new ErrorHandler("Whatsapp device session not found", 404))


    res.status(200).json({ success: true, status: device?.status })
  } catch (error) {
    next(error)
  }
};


const whatsappController = {
  getQr,
  getCode,
  sendMessage,
  sendList,
  sendPoll,
  deleteDevice,
  getAllDevices,
  deviceStatus,
};

export default whatsappController;
