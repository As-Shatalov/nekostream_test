import { z } from 'zod';
export const profileSchema=z.object({
  displayName:z.string().min(2).max(40),
  bio:z.string().max(500).default(''),
  avatarUrl:z.string().max(1000).optional().default(''),
  bannerUrl:z.string().max(1000).optional().default(''),
  commentNameMode:z.enum(['display_name','username']).default('display_name')
});
export const PROFILE_IMAGE_BYTES=12*1024*1024;
export const PROFILE_IMAGE_TYPES=['image/jpeg','image/png','image/webp'] as const;
