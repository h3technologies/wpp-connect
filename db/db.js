import mongoose from "mongoose"


const connectDB = async()=>{
    try {
        const connection = await mongoose.connect(process.env.MONGO_URI);
        console.log(`MongoDB connected: ${connection.connection.host}`);
         console.log("Database connected successfully");
        return connection;    
    } catch (error) {
        console.log(`Error connecting to MongoDB: ${error.message}`);
 
        
    }

}

export default connectDB;   