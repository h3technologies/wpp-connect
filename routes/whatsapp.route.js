import express from 'express';
import whatsappController from '../controllers/whatsapp.controller.js';
import authorizedUser from '../middlewares/authorized.middleware.js';



const router = express.Router();



router.get('/get-qr/:apikey', whatsappController.getQr);
router.get('/code', whatsappController.getCode);
router.post('/send-message', whatsappController.sendMessage);
router.post('/send-list', whatsappController.sendList)
router.post('/send-poll', whatsappController.sendPoll);
router.delete('/delete-device/:apikey', whatsappController.deleteDevice);
router.get('/get-device-status', whatsappController.deviceStatus);
router.get('/get-all-devices', authorizedUser, whatsappController.getAllDevices);


export default router;

