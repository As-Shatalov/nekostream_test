import { readServerPort } from './config.ts';
import { createApp } from './app.ts';
import { startTranscodeWorkers } from './transcoder.ts';

const port = readServerPort();
const {app,startUploadCleanup,startRecommendationRefresh}=createApp();
const stopUploadCleanup=startUploadCleanup();

const server=app.listen(port, '127.0.0.1', () => {
  console.log(`NekoStream API: http://127.0.0.1:${port}`);
  void startTranscodeWorkers()
    .then(info => console.log(`Transcoder ready: ${info.encoder.label}; workers=${info.workers}`))
    .catch(error => console.error('[transcoder] Не удалось запустить workers:', error));
});
const stopRecommendationRefresh=startRecommendationRefresh();
server.once('close',()=>{stopRecommendationRefresh();stopUploadCleanup();});
