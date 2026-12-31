import {z} from 'zod';
import {MAX_VIDEO_UPLOAD_BYTES} from './config.ts';
const metadata={title:z.string().min(3).max(140),description:z.string().max(10_000).default(''),category:z.string().min(1).max(40),visibility:z.enum(['public','unlisted','private']),tags:z.array(z.string().max(40)).max(12).default([])};
export const uploadMetadataSchema=z.object(metadata);
export const uploadCreateSchema=z.object({...metadata,visibility:metadata.visibility.default('public'),fileName:z.string().min(1).max(255),fileSize:z.number().int().positive().max(MAX_VIDEO_UPLOAD_BYTES),mimeType:z.string().min(1).max(120)});
