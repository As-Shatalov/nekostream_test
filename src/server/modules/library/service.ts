import type {LibraryRepository,LibraryViewer,LibraryKind} from './types.ts';
export function createLibraryService(repository:LibraryRepository){
  return {
    videos(kind:LibraryKind,viewer:LibraryViewer){return {videos:repository.videos(kind,viewer)};},
    following(viewer:LibraryViewer){return {creators:repository.following(viewer.id)};},
    summary<T extends LibraryViewer>(viewer:T){return {user:viewer,counts:repository.counts(viewer)};}
  };
}
