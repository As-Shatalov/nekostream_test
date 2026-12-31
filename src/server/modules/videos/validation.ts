import { cleanText } from '../../text.ts';
import type { FeedRequest } from './types.ts';

// Retain existing permissive query parsing, defaults and text lengths.
// Unknown sort means recommended; unknown window means all time.
export function readFeedQuery(query:Record<string,unknown>):FeedRequest {
  return {
    sort:String(query.sort||'recommended'),
    category:query.category?String(query.category):'',
    tag:query.tag?cleanText(String(query.tag),40):'',
    q:query.q?cleanText(String(query.q),100):''
  };
}
export function readSearchQuery(query:Record<string,unknown>) {
  return cleanText(String(query.q||''),100);
}
export function readTopWindow(query:Record<string,unknown>) {
  return String(query.window||'7d');
}
