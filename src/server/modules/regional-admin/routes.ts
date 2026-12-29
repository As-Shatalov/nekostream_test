import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { z } from 'zod';
import { routeParam, fail } from '../../http/helpers.ts';
import { isRegionCode } from '../../region-policy.ts';
import { NODE_ROLES, NODE_STATES, validNodeId, listRegionalNodes, createRegionalNode, updateRegionalNode, getRegionalNode } from '../../region-node-registry.ts';
import { resolveInstanceRegionContext, evaluateRegionalAccess } from '../../region-router.ts';
import { listRegionPolicies, listVideoRegionRules, updateRegionPolicy, updateVideoRegionRule } from '../../region-store.ts';
import { regionalServiceStatus } from '../../region-service.ts';

export function registerRegionalAdminRoutes(app: Express, deps: Pick<RouteDependencies, 'db' | 'requireRole' | 'discoveryConfig' | 'playbackConfig' | 'serviceConfig' | 'phoneRegionService' | 'localNodeId' | 'audit'>) {
  const { db, requireRole, discoveryConfig, playbackConfig, serviceConfig, phoneRegionService, localNodeId, audit } = deps;
// Region control plane remains reachable to authenticated administrators.
// HTTP gating is optional; physical server/CDN shutdown is not implemented.
const nodeFields = z.object({label:z.string().min(1).max(100),endpoint:z.string().max(500),state:z.enum(NODE_STATES)}).strict();
app.get('/api/admin/regional-nodes', ...requireRole('admin'), (_req,res) => {
  res.set('Cache-Control','private, no-store').json({nodes:listRegionalNodes(db,localNodeId,discoveryConfig.region),localNodeId:localNodeId || null,localRegion:discoveryConfig.region,routingActive:false});
});
app.post('/api/admin/regional-nodes', ...requireRole('admin'), (req,res) => {
  try {
    const input=nodeFields.extend({id:z.string().refine(validNodeId),region:z.enum(['GLOBAL','EU','RU','OTHER']),role:z.enum(NODE_ROLES)}).strict().parse(req.body);
    const actor=(req as any).user.id;
    db.exec('BEGIN IMMEDIATE');
    try {
      if(getRegionalNode(db,input.id)) {db.exec('ROLLBACK');return res.status(409).json({error:'ID узла уже занят'});}
      const node=createRegionalNode(db,input,actor);
      audit(actor,'admin.region.node.create','regional_node',node.id,{region:node.region,role:node.role,state:node.state});
      db.exec('COMMIT');
      return res.status(201).json({node});
    } catch(error) {db.exec('ROLLBACK');throw error;}
  } catch(error) {fail(res,error);}
});
app.patch('/api/admin/regional-nodes/:id', ...requireRole('admin'), (req,res) => {
  try {
    const id=routeParam(req,'id');
    const changes=nodeFields.parse(req.body);
    const actor=(req as any).user.id;
    db.exec('BEGIN IMMEDIATE');
    try {
      if(!getRegionalNode(db,id)) {db.exec('ROLLBACK');return res.status(404).json({error:'Узел не найден'});}
      const node=updateRegionalNode(db,id,changes,actor);
      audit(actor,'admin.region.node.update','regional_node',id,{state:node.state});
      db.exec('COMMIT');
      return res.json({node});
    } catch(error) {db.exec('ROLLBACK');throw error;}
  } catch(error) {fail(res,error);}
});
app.get('/api/admin/regions', ...requireRole('admin'), (_req, res) => {
  res.json({ regions: listRegionPolicies(db), serviceEnforcementActive: serviceConfig.enabled, serviceStatus: regionalServiceStatus(db,serviceConfig), phoneVerificationActive: phoneRegionService.enabled, discoveryFilterActive: discoveryConfig.enabled, playbackEnforcementActive: playbackConfig.playbackEnabled, instanceRegion: discoveryConfig.region });
});
app.patch('/api/admin/regions/:code', ...requireRole('admin'), (req, res) => {
  try {
    const code = routeParam(req, 'code');
    if (!isRegionCode(code)) return res.status(404).json({ error: 'Регион не найден' });
    const data = z.object({
      serviceMode: z.enum(['active', 'read_only', 'disabled']).optional(),
      recommendationOverride: z.object({
        recencyFactor: z.number().optional(),
        recencyHours: z.number().optional(),
        popularityDivisor: z.number().optional(),
        engagementFactor: z.number().optional(),
        affinityBonus: z.number().optional(),
        followBonus: z.number().optional()
      }).strict().optional()
    }).strict().parse(req.body);
    const actor = (req as any).user;
    const region = updateRegionPolicy(db, code, data, actor.id);
    audit(actor.id, 'admin.region.policy', 'region', code, {
      serviceMode: region.serviceMode, recommendationOverride: region.recommendationOverride,
      serviceEnforcementActive: serviceConfig.enabled
    });
    res.json({ region, serviceEnforcementActive: serviceConfig.enabled, serviceStatus: regionalServiceStatus(db,serviceConfig) });
  } catch (error) { fail(res, error); }
});
app.get('/api/admin/regions/preview/:code', ...requireRole('admin'), (req, res) => {
  const code = routeParam(req, 'code');
  if (!isRegionCode(code)) return res.status(404).json({error:'Регион не найден'});
  const videoId = typeof req.query.videoId === 'string' ? req.query.videoId : undefined;
  if (videoId && !db.prepare('SELECT id FROM videos WHERE id=?').get(videoId)) return res.status(404).json({error:'Видео не найдено'});
  const context = resolveInstanceRegionContext(null, {enabled:true,region:code});
  res.set('Cache-Control','no-store').json({context, read:evaluateRegionalAccess(db,context,'GET',videoId), write:evaluateRegionalAccess(db,context,'POST',videoId), previewOnly:true});
});
app.get('/api/admin/videos/:id/regions', ...requireRole('admin'), (req, res) => {
  const videoId = routeParam(req, 'id');
  const video = db.prepare('SELECT id,title FROM videos WHERE id=?').get(videoId);
  if (!video) return res.status(404).json({ error: 'Видео не найдено' });
  res.json({ video, regions: listVideoRegionRules(db, videoId), enforcementActive: playbackConfig.playbackEnabled });
});
app.put('/api/admin/videos/:id/regions/:code', ...requireRole('admin'), (req, res) => {
  try {
    const code = routeParam(req, 'code');
    if (!isRegionCode(code)) return res.status(404).json({ error: 'Регион не найден' });
    const videoId = routeParam(req, 'id');
    if (!db.prepare('SELECT id FROM videos WHERE id=?').get(videoId)) {
      return res.status(404).json({ error: 'Видео не найдено' });
    }
    const data = z.object({
      mode: z.enum(['inherit', 'hidden', 'blocked']),
      reason: z.string().max(500).default('')
    }).strict().parse(req.body);
    const actor = (req as any).user;
    updateVideoRegionRule(db, videoId, code, data.mode, data.reason, actor.id);
    audit(actor.id, 'admin.region.video_rule', 'video', videoId, {
      region: code, mode: data.mode, reason: data.reason, enforcementActive: playbackConfig.playbackEnabled
    });
    res.json({ ok: true, regions: listVideoRegionRules(db, videoId), enforcementActive: playbackConfig.playbackEnabled });
  } catch (error) { fail(res, error); }
});
}
