import {z} from 'zod';
export const directUploadSchema=z.object({
  title:z.string().min(3).max(140),
  description:z.string().max(10_000).default(''),
  category:z.string().min(1).max(40),
  visibility:z.enum(['public','unlisted','private']).default('public'),
  videoUrl:z.string().optional(),
  tags:z.string().max(1000).optional()
});
export type DirectUploadInput=z.infer<typeof directUploadSchema>;
