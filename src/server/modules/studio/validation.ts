import {z} from 'zod';
export const studioMetadataSchema=z.object({
  title:z.string().min(3).max(140),
  description:z.string().max(10_000).default(''),
  category:z.string().min(1).max(40),
  visibility:z.enum(['public','unlisted','private']),
  tags:z.array(z.string().min(1).max(40)).max(12)
});
export const generateThumbnailSchema=z.object({timestamp:z.number().min(0),select:z.boolean().default(false)});
export const selectThumbnailSchema=z.object({candidateId:z.string().min(1)});
