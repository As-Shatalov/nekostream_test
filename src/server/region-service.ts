import type { DatabaseSync } from 'node:sqlite';
import type { Request, RequestHandler } from 'express';
import { isRegionCode, evaluateRegionMode, type RegionCode, type RegionMode } from './region-policy.ts';
import { resolveServiceMode } from './region-router.ts';

export const REGIONAL_SERVICE_MOUNTS = ['/api','/uploads','/media','/profile-media','/bug-media'] as const;
export type ServiceConfig = { enabled: boolean; region: RegionCode };
type Viewer = { role?: string; banned_at?: string | null; suspended_until?: string | null } | null | undefined;

export function readServiceConfig(region: RegionCode, raw?: string): ServiceConfig {
  if (!isRegionCode(region)) throw new Error('Invalid REGION_INSTANCE_CODE');
  const flag = raw ?? 'false';
  if (!['true','false'].includes(flag)) throw new Error('REGION_SERVICE_ENFORCEMENT must be true or false');
  return {enabled:flag === 'true',region};
}

export function regionalServiceStatus(db: DatabaseSync, config: ServiceConfig) {
  const configuredMode = resolveServiceMode(db,config.region);
  const effectiveMode: RegionMode = config.enabled ? configuredMode : 'active';
  return {enforcementActive:config.enabled,region:config.region,configuredMode,effectiveMode};
}

function isRecoveryRoute(path: string, method: string) {
  if (method === 'GET' || method === 'HEAD') return ['/health','/region/status','/auth/me'].includes(path);
  return method === 'POST' && ['/auth/login','/auth/logout'].includes(path);
}

function activeAdmin(viewer: Viewer) {
  return !!viewer && viewer.role === 'admin' && !viewer.banned_at &&
    (!viewer.suspended_until || new Date(viewer.suspended_until).getTime() <= Date.now());
}

/** Gate new API/media requests. Not a database freeze: background jobs and
 * requests already admitted may finish. Authentication and administrator
 * control plane remain reachable for recovery; regular admin routes still
 * enforce requireRole and the usual origin checks. */
export function createRegionalServiceGuard(
  db: DatabaseSync, config: ServiceConfig, loadViewer: (req: Request)=>Promise<Viewer>
): RequestHandler {
  return async (req,res,next) => {
    if (!config.enabled) return next();
    res.set('Cache-Control','private, no-store');
    try {
      const mode=resolveServiceMode(db,config.region);
      if (mode === 'active' || req.method === 'OPTIONS') return next();
      const api=req.baseUrl.toLowerCase() === '/api';
      const path=req.path.toLowerCase().replace(/\/$/,'');
      if (api && isRecoveryRoute(path,req.method)) return next();
      const decision=evaluateRegionMode(mode,req.method);
      if (decision === 'allow') return next();
      if (api && (path === '/admin' || path.startsWith('/admin/')) && activeAdmin(await loadViewer(req))) return next();
      if (decision === 'disabled') {
        return res.status(503).json({error:'Обслуживание этого региона временно отключено',code:'REGION_DISABLED'});
      }
      return res.status(503).json({error:'Регион временно работает только в режиме просмотра',code:'REGION_READ_ONLY'});
    } catch (error) { next(error); }
  };
}
