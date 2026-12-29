import { createApp } from './app.ts';
import { startTranscodeWorkers } from './transcoder.ts';

const port = Number(process.env.PORT || 4000);
const {app,startUploadCleanup}=createApp();
const stopUploadCleanup=startUploadCleanup();


