import {createExposureSigner} from './modules/analytics/recommendation-exposure.ts';
import {readRecommendationAB} from './modules/analytics/recommendation-ab-report.ts';
import {createRecommendationIntegration} from './modules/analytics/recommendation-integration.ts';
import {registerRecommendationAnalyticsRoutes} from './modules/analytics/recommendation-routes.ts';
import {createExperimentStore} from './modules/videos/experiment-store.ts';
import {createExperimentService} from './modules/videos/experiment-service.ts';
import {registerExperimentRoutes} from './modules/videos/experiment-routes.ts';
import {registerTrafficRoutes} from './modules/analytics/traffic-routes.ts';
import {createTrafficCollector} from './modules/analytics/traffic.ts';
import {createReportBudgetMiddleware} from './modules/analytics/budget.ts';
import express from 'express';
import { getLocalStorage } from './storage.ts';
import { readServerConfig, readAppVersion } from './config.ts';
import { createRateLimits } from './http/limits.ts';
import { createOriginGuard } from './http/origin-guard.ts';
import { registerBaseMiddleware, registerMediaMiddleware, registerSpaAndErrorMiddleware } from './http/middleware.ts';
import { db, getVideoTags, notify, now, setVideoTags, slugify, uid } from './db.ts';
import { accountService, optionalUser, requireAuth, requireRole, setAuthCookie, signUser } from './auth.ts';
import { createVideoThumbnailCandidate, getTranscoderRuntimeInfo, signalTranscodeCancel } from './transcoder.ts';
import { createPhoneRegionService } from './phone-identity.ts';
import { createTwilioPhoneProvider } from './phone-provider.ts';

import { registerAuthRoutes } from './modules/auth/routes.ts';
import { registerIdentityRoutes } from './modules/identity/routes.ts';
import { createVideoRepository } from './modules/videos/repository.ts';
import { createVideoService } from './modules/videos/service.ts';
import { registerVideosRoutes } from './modules/videos/routes.ts';
import { createViewRepository } from './modules/views/repository.ts';
import { createAnalyticsRepository } from './modules/views/analytics-repository.ts';
import { createAnalyticsService } from './modules/views/analytics-service.ts';
import { createViewService } from './modules/views/service.ts';
import { registerViewsRoutes } from './modules/views/routes.ts';
import { createVideoReactionRepository } from './modules/social/reaction-repository.ts';
import { createVideoReactionService } from './modules/social/reaction-service.ts';
import { createCommentRepository } from './modules/comments/repository.ts';
import { createCommentService } from './modules/comments/service.ts';
import { createCollectionRepository } from './modules/social/collections-repository.ts';
import { createCollectionService } from './modules/social/collections-service.ts';
import { createLibraryRepository } from './modules/library/repository.ts';
import { createLibraryService } from './modules/library/service.ts';
import { createPlaylistRepository } from './modules/playlists/repository.ts';
import { createPlaylistService } from './modules/playlists/service.ts';
import { registerSocialRoutes } from './modules/social/routes.ts';
import { registerCommentsRoutes } from './modules/comments/routes.ts';
import { registerPlaylistsRoutes } from './modules/playlists/routes.ts';
import { registerStreamsRoutes } from './modules/streams/routes.ts';
import { registerRegionalAdminRoutes } from './modules/regional-admin/routes.ts';
import { registerSquadsRoutes } from './modules/squads/routes.ts';

import { registerMetaRoutes } from './modules/meta/routes.ts';
import { registerLibraryRoutes } from './modules/library/routes.ts';
import { createProfileRepository } from './modules/profile/repository.ts';
import { createProfileService } from './modules/profile/service.ts';
import { registerProfileRoutes } from './modules/profile/routes.ts';
import { registerNotificationsRoutes } from './modules/notifications/routes.ts';
import { registerUploadsRoutes } from './modules/uploads/routes.ts';
import { existsSync, statSync } from 'node:fs';
import { createProcessingRepository } from './modules/processing/repository.ts';
import { createProcessingService } from './modules/processing/service.ts';
import { createStudioRepository } from './modules/studio/repository.ts';
import { createStudioService } from './modules/studio/service.ts';
import { createStudioHelpers } from './modules/studio/shared.ts';
import { createReportingRepository } from './modules/analytics/repository.ts';
import { createReportingService } from './modules/analytics/service.ts';
import { registerAnalyticsRoutes } from './modules/analytics/routes.ts';
import { registerStudioRoutes } from './modules/studio/routes.ts';
import { registerBugsRoutes } from './modules/bugs/routes.ts';
import { registerModerationRoutes } from './modules/moderation/routes.ts';
import { registerAdminRoutes } from './modules/admin/routes.ts';

/** Compose the HTTP application without listening or starting background workers. */
export function createApp() {
const config = readServerConfig();
const {discoveryConfig,localNodeId,playbackConfig,serviceConfig} = config;
const app = express();
const storage = getLocalStorage();
const APP_VERSION = readAppVersion();

registerBaseMiddleware(app,{db,serviceConfig,optionalUser});
registerMediaMiddleware(app,{db,storage,playbackConfig,optionalUser});

const {authLimit,phoneSmsLimit,writeLimit,uploadLimit,uploadChunkLimit,bugReportLimit} = createRateLimits();
const phoneRegionService = createPhoneRegionService({
  db, provider: createTwilioPhoneProvider(), fingerprintSecret: process.env.PHONE_HASH_SECRET
});
app.use(createOriginGuard(config));

function audit(actorId: string, action: string, targetType: string, targetId: string, metadata: unknown = {}) {
  db.prepare('INSERT INTO audit_logs (id,actor_id,action,target_type,target_id,metadata,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(uid(), actorId, action, targetType, targetId, JSON.stringify(metadata), now());
}

function hydrateVideo(video: any) {
  return video ? { ...video, tags: getVideoTags(video.id) } : video;
}
function hydrateVideos(rows: any[]) {
  return rows.map(hydrateVideo);
}


registerMetaRoutes(app, { db,serviceConfig,appVersion:APP_VERSION });

registerAuthRoutes(app, { accountService, optionalUser, signUser, setAuthCookie, authLimit });

registerIdentityRoutes(app, { db, phoneRegionService, requireAuth, phoneSmsLimit, writeLimit });

const experimentStore=createExperimentStore(db,audit,now);
const exposureSigner=createExposureSigner();
const recommendations=createRecommendationIntegration(db,discoveryConfig,Date.now,experimentStore,exposureSigner);
const videoService=createVideoService({videos:createVideoRepository(db,discoveryConfig,playbackConfig),recommendations});

registerVideosRoutes(app, { videoService, optionalUser });

const viewService=createViewService({views:createViewRepository(db,playbackConfig),uid});
registerViewsRoutes(app, { viewService, optionalUser, writeLimit });

const videoReactionService=createVideoReactionService({reactions:createVideoReactionRepository(db,playbackConfig),now});
const collectionService=createCollectionService({collections:createCollectionRepository(db,playbackConfig),now,notify});
registerSocialRoutes(app, { requireAuth, writeLimit, videoReactionService,collectionService });

const commentService=createCommentService({comments:createCommentRepository(db,playbackConfig),now,uid,notify});
registerCommentsRoutes(app, { commentService, optionalUser, requireAuth, writeLimit });

const libraryService=createLibraryService(createLibraryRepository(db,playbackConfig,hydrateVideos));
registerLibraryRoutes(app, { requireAuth,libraryService });

const profileService=createProfileService({profiles:createProfileRepository(db),storage,uid});
registerProfileRoutes(app, { profileService,requireAuth,uploadLimit,writeLimit });

registerNotificationsRoutes(app, { db,requireAuth,writeLimit,now });

const playlistService=createPlaylistService({playlists:createPlaylistRepository(db,discoveryConfig,hydrateVideos),now,uid});
registerPlaylistsRoutes(app, { playlistService,optionalUser,requireAuth,writeLimit });

registerStreamsRoutes(app, { db, requireAuth, writeLimit, now, uid });

const {startCleanup: startUploadCleanup} = registerUploadsRoutes(app, { db,requireAuth,writeLimit,uploadLimit,uploadChunkLimit,storage,now,uid,notify,setVideoTags });

const analyticsLimit=createReportBudgetMiddleware();
registerRecommendationAnalyticsRoutes(app,{requireRole,writeLimit,audit,integration:recommendations,analyticsLimit,abReport:(days)=>readRecommendationAB(db,days,Date.now())});
const analyticsService=createAnalyticsService(createAnalyticsRepository(db));
const reporting=createReportingService(createReportingRepository(db,undefined,discoveryConfig));
registerAnalyticsRoutes(app,{requireAuth,requireRole,analyticsLimit,reporting});
registerExperimentRoutes(app,{requireRole,writeLimit,analyticsLimit,store:experimentStore,service:createExperimentService(db,experimentStore,reporting,discoveryConfig)});
registerTrafficRoutes(app,{optionalUser,collector:createTrafficCollector(db,discoveryConfig,Date.now,exposureSigner)});
const processingService=createProcessingService({queue:createProcessingRepository(db,now,uid),now,uid,notify,audit,sourceExists:url=>existsSync(storage.localPathFromUrl('uploads',url)),signalCancel:signalTranscodeCancel});
const studioService=createStudioService({repository:createStudioRepository({db,hydrateVideo,setVideoTags}),processing:processingService,now,assertCategory:createStudioHelpers({db}).assertCategory,
  sourceSize:url=>{try{const stat=statSync(storage.localPathFromUrl('uploads',url));return stat.isFile()?stat.size:null;}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}},
  generate:createVideoThumbnailCandidate});
registerStudioRoutes(app, { analyticsLimit,analyticsService,studioService,requireAuth,writeLimit,uploadLimit,getTranscoderRuntimeInfo,processingService });

registerBugsRoutes(app, { db,requireAuth,bugReportLimit,storage,now,uid,notify,appVersion:APP_VERSION });

registerModerationRoutes(app, { db,requireAuth,requireRole,writeLimit,now,uid,audit,notify,hydrateVideo,hydrateVideos });

registerRegionalAdminRoutes(app, { db, requireRole, discoveryConfig, playbackConfig, serviceConfig, phoneRegionService, localNodeId, audit });

registerAdminRoutes(app, { db,requireRole,now,uid,audit,notify,slugify,processingService });

registerSquadsRoutes(app, { db });

registerSpaAndErrorMiddleware(app);

return {app,startUploadCleanup,startRecommendationRefresh:recommendations.startAutoRefresh};
}