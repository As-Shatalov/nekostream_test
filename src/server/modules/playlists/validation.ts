import {z} from 'zod';
const fields={title:z.string().min(1).max(100),description:z.string().max(1000),visibility:z.enum(['public','unlisted','private'])};
export const playlistCreateSchema=z.object({...fields,description:fields.description.default(''),visibility:fields.visibility.default('private')});
export const playlistPatchSchema=z.object(fields).partial();
