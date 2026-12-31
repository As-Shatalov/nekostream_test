import type {Video} from '../videos/types.ts';
export type LibraryViewer={id:string;role?:string};
export type LibraryKind='favorites'|'watch_later'|'history';
export type LibraryCounts={notifications:number;playlists:number;favorites:number;watchLater:number;history:number;following:number;followers:number;videos:number;messages:number};
export type FollowingCreator={id:string;username:string;display_name:string;avatar_url:string;bio:string;followers:number};
export interface LibraryRepository {
  videos(kind:LibraryKind,viewer:LibraryViewer):Video[];
  following(userId:string):FollowingCreator[];
  counts(viewer:LibraryViewer):LibraryCounts;
}
