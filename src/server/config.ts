import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validNodeId } from './region-node-registry.ts';
import { readDiscoveryConfig, discoveryVideoPredicate } from './region-router.ts';
import { readPlaybackConfig } from './video-playback-access.ts';
import { readServiceConfig } from './region-service.ts';

// HTTP/runtime configuration only. Database, storage and FFmpeg keep their own configuration.
export function readServerConfig(env:NodeJS.ProcessEnv=process.env) {
const discoveryConfig = readDiscoveryConfig({REGION_DISCOVERY_FILTER: env.REGION_DISCOVERY_FILTER, REGION_INSTANCE_CODE: env.REGION_INSTANCE_CODE});
const discoveryPredicate = discoveryVideoPredicate(discoveryConfig);
const localNodeId = env.REGION_NODE_ID || '';
if (localNodeId && !validNodeId(localNodeId)) throw new Error('Invalid REGION_NODE_ID');
const playbackConfig = readPlaybackConfig(discoveryConfig, env.REGION_PLAYBACK_ENFORCEMENT);
const serviceConfig = readServiceConfig(discoveryConfig.region, env.REGION_SERVICE_ENFORCEMENT);
const allowedOrigins = new Set(
  (
    env.APP_ORIGINS ||
    env.ALLOWED_ORIGINS ||
    'http://127.0.0.1:5173,http://localhost:5173'
  )
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
);

const allowLanOriginsInDev =
  env.DEV_ALLOW_LAN_ORIGINS !== 'false' &&
  env.NODE_ENV !== 'production';
return {port:Number(env.PORT || 4000), discoveryConfig, discoveryPredicate, localNodeId, playbackConfig, serviceConfig, allowedOrigins, allowLanOriginsInDev};
}
export function readServerPort(env:NodeJS.ProcessEnv=process.env) {
  return Number(env.PORT || 4000);
}
export function readAppVersion() {
  try {
    return String(JSON.parse(readFileSync(resolve('./package.json'), 'utf8')).version || 'dev');
  } catch {
    return 'dev';
  }
}
