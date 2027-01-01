import { z } from 'zod';
import {RETENTION_BINS} from '../../../shared/retention.ts';
export const viewProgressSchema=z.object({
  sessionId:z.string().min(8).max(100),
  watchSeconds:z.number().min(0).max(86_400),
  currentTime:z.number().min(0).max(86_400).optional(),
  completion:z.number().min(0).max(1),
  impressionId:z.string().uuid().optional(),
  coverage:z.object({duration:z.number().positive().max(86400),bins:z.array(z.number().min(0).max(1)).length(RETENTION_BINS)}).optional()
});
