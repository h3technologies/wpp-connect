import mongoose from 'mongoose'


const messageDevice = new mongoose.Schema({
    type:{
        type:String,
        enum:['text','poll','list'],
        required:true, 

    },
    from:{
        type:String,
        required:true,       
    },
    msg:{
        type:String,
        required:true,       
    },
    to:{
        type:String,
        required:true,       
    },
   
    device_Id:{
        type:String,
        required:true,       
    },
},{timestamps:true})







const Message = mongoose.model('Message',messageDevice);

export default Message;