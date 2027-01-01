import {z} from 'zod';
import {REGION_CODES,type RegionCode} from '../../region-policy.ts';
export const EXPERIMENT_VERSION='watch-quality-v1' as const;
export const experimentSettingsSchema=z.object({
  mode:z.enum(['off','preview','inherit']),
  absoluteWeight:z.number().min(0).max(1),
  maxAdjustment:z.number().min(0).max(.25)
}).strict();
export type ExperimentSettings=z.infer<typeof experimentSettingsSchema>;
export const DEFAULT_EXPERIMENT_SETTINGS:ExperimentSettings={mode:'off',absoluteWeight:.5,maxAdjustment:.25};
export type ExperimentPolicy=ExperimentSettings&{region:RegionCode;revision:number;updatedAt:string|null};
export function resolveExperimentPolicy(global:ExperimentPolicy,local:ExperimentPolicy){
  const settings=local.region==='GLOBAL'||local.mode==='inherit'?global:local;
  return {version:EXPERIMENT_VERSION,region:local.region,mode:global.mode==='preview'&&settings.mode==='preview'?'preview' as const:'off' as const,
    absoluteWeight:settings.absoluteWeight,maxAdjustment:settings.maxAdjustment,globalRevision:global.revision,localRevision:local.revision};
}
export function defaultExperimentPolicy(region:RegionCode):ExperimentPolicy{
  return {...DEFAULT_EXPERIMENT_SETTINGS,mode:region==='GLOBAL'?'off':'inherit',region,revision:0,updatedAt:null};
}
export const experimentUpdateSchema=z.object({revision:z.number().int().nonnegative(),settings:experimentSettingsSchema}).strict();
export const experimentPreviewSchema=z.object({region:z.enum(REGION_CODES),videoId:z.string().min(1).max(100),days:z.union([z.literal(7),z.literal(28),z.literal(90)]).default(28)}).strict();
