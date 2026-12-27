/**
 * Playlist access must follow the video detail/media access policy:
 * published public/unlisted videos are link-accessible, while the creator
 * and staff can inspect their own/restricted videos.
 *
 * SQL fragments are fixed by the server, never built from request data.
 */
export const PUBLIC_VIDEO_IN_PLAYLIST_SQL = "(v.status='published' AND v.visibility IN ('public','unlisted'))";

export const VIEWER_VIDEO_IN_PLAYLIST_SQL =
  `(${PUBLIC_VIDEO_IN_PLAYLIST_SQL} OR v.creator_id=? OR ?=1)`;

type VideoAccess = { status: string; visibility: string; creator_id: string };
type ViewerAccess = { id: string; role?: string } | null | undefined;

/** Forbid adding someone else's non-public video by guessing its ID. */
export function canViewPlaylistVideo(video: VideoAccess | null | undefined, viewer: ViewerAccess): boolean {
  if (!video) return false;
  if (video.status === 'published' && ['public', 'unlisted'].includes(video.visibility)) return true;
  return !!viewer && (video.creator_id === viewer.id || viewer.role === 'admin' || viewer.role === 'moderator');
}

/** Content visible to the person opening a playlist, not to the playlist owner. */
export function playlistVideoRowsQuery(videoSelect: string, discoveryPredicate = '1=1'): string {
  return `${videoSelect} JOIN playlist_items pi ON pi.video_id=v.id
    WHERE pi.playlist_id=? AND ${VIEWER_VIDEO_IN_PLAYLIST_SQL} AND (${discoveryPredicate})
    ORDER BY pi.position,pi.added_at`;
}

/** Safe cover/count snippets for creator cards and the owner's dashboard. */
export function playlistSummaryColumns(audience: 'public' | 'owner' | 'staff', discoveryPredicate = '1=1'): string {
  const visible = audience === 'staff'
    ? '1=1'
    : audience === 'owner'
      ? `(${PUBLIC_VIDEO_IN_PLAYLIST_SQL} OR v.creator_id=p.owner_id)`
      : PUBLIC_VIDEO_IN_PLAYLIST_SQL;

  return `
    (SELECT COUNT(*) FROM playlist_items pi JOIN videos v ON v.id=pi.video_id
      WHERE pi.playlist_id=p.id AND ${visible} AND (${discoveryPredicate})) item_count,
    (SELECT v.thumbnail_url FROM playlist_items pi JOIN videos v ON v.id=pi.video_id
      WHERE pi.playlist_id=p.id AND ${visible} AND (${discoveryPredicate})
      ORDER BY pi.position,pi.added_at LIMIT 1) cover_url`;
}
