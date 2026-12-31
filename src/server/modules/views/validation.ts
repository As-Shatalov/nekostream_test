import { z } from 'zod';
export const viewProgressSchema=z.object({
  sessionId:z.string().min(8).max(100),
  watchSeconds:z.number().min(0).max(86_400),
  currentTime:z.number().min(0).max(86_400).optional(),
  completion:z.number().min(0).max(1)
});
