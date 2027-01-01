import type { DatabaseSync } from 'node:sqlite';
import type { RequestHandler } from 'express';

/** Only the composition root owns the DB, middleware instances and runtime services.
 * Route modules import types only; importing them does not open a database or start a server. */
export type RouteDependencies = {
  db: DatabaseSync;
  now: typeof import('../db.ts').now;
  uid: typeof import('../db.ts').uid;
  notify: typeof import('../db.ts').notify;
  publicUser: typeof import('../db.ts').publicUser;
  optionalUser: typeof import('../auth.ts').optionalUser;
  requireAuth: typeof import('../auth.ts').requireAuth;
  requireRole: typeof import('../auth.ts').requireRole;
  signUser: typeof import('../auth.ts').signUser;
  setAuthCookie: typeof import('../auth.ts').setAuthCookie;
  writeLimit: RequestHandler;
  authLimit: RequestHandler;
  profileService: ReturnType<typeof import('../modules/profile/service.ts').createProfileService>;
  analyticsService: ReturnType<typeof import('../modules/views/analytics-service.ts').createAnalyticsService>;
  viewService: ReturnType<typeof import('../modules/views/service.ts').createViewService>;
  commentService: ReturnType<typeof import('../modules/comments/service.ts').createCommentService>;
  videoReactionService: ReturnType<typeof import('../modules/social/reaction-service.ts').createVideoReactionService>;
  collectionService: ReturnType<typeof import('../modules/social/collections-service.ts').createCollectionService>;
  libraryService: ReturnType<typeof import('../modules/library/service.ts').createLibraryService>;
  playlistService: ReturnType<typeof import('../modules/playlists/service.ts').createPlaylistService>;
  videoService: ReturnType<typeof import('../modules/videos/service.ts').createVideoService>;
  accountService: ReturnType<typeof import('../modules/auth/service.ts').createAccountService>;
  phoneSmsLimit: RequestHandler;
  phoneRegionService: ReturnType<typeof import('../phone-identity.ts').createPhoneRegionService>;
  discoveryConfig: import('../region-router.ts').DiscoveryConfig;
  discoveryPredicate: string;
  playbackConfig: import('../video-playback-access.ts').PlaybackConfig;
  serviceConfig: import('../region-service.ts').ServiceConfig;
  localNodeId: string;
  audit: (actorId:string,action:string,targetType:string,targetId:string,metadata?:unknown)=>void;
  hydrateVideo: (video:any)=>any;
  hydrateVideos: (rows:any[])=>any[];
  storage: import('../storage.ts').LocalStorageAdapter;
  uploadLimit: RequestHandler;
  uploadChunkLimit: RequestHandler;
  bugReportLimit: RequestHandler;
  setVideoTags: typeof import('../db.ts').setVideoTags;
  slugify: typeof import('../db.ts').slugify;
  createVideoThumbnailCandidate: typeof import('../transcoder.ts').createVideoThumbnailCandidate;
  getTranscoderRuntimeInfo: typeof import('../transcoder.ts').getTranscoderRuntimeInfo;
  processingService: ReturnType<typeof import('../modules/processing/service.ts').createProcessingService>;
  appVersion: string;
};
