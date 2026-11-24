import { isValidDriveFileId, parseHttpByteRange } from './media-utils.mjs';

export function preparedObjectKey(fileId) {
  return isValidDriveFileId(fileId) ? 'prepared/' + fileId + '.mp4' : null;
}

export function preparedMediaUrl(movie) {
  const key = preparedObjectKey(movie?.driveFileId);
  return key && movie.mediaObjectKey === key ? '/api/media/' + movie.driveFileId : undefined;
}

export function mergePublishedDerivatives(persisted, published) {
  if (!persisted.driveFileId || persisted.driveFileId !== published.driveFileId) return persisted;
  const movie = { ...persisted };
  if (published.posterLocal && (!persisted.tmdbId || String(persisted.tmdbId) === String(published.tmdbId))) {
    movie.posterLocal = published.posterLocal;
    movie.posterLocalVariants = published.posterLocalVariants;
  }
  const publishedMedia = preparedMediaUrl(published);
  if (publishedMedia) {
    movie.mediaObjectKey = published.mediaObjectKey;
    movie.mediaUrl = publishedMedia;
  }
  if (published.audioTracks?.length && (publishedMedia || !movie.audioTracks?.length)) {
    movie.audioTracks = published.audioTracks;
  }
  movie.defaultAudioTrack = persisted.defaultAudioTrack === undefined ? published.defaultAudioTrack : persisted.defaultAudioTrack;
  return movie;
}

export async function readPreparedMedia(bucket, key, request) {
  const metadata = await bucket.head(key);
  if (!metadata || !metadata.size) return null;
  const headers = new Headers({ 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes',
    ETag: metadata.httpEtag, 'Cache-Control': 'private, max-age=60' });
  const range = request.headers.get('Range');
  const ifRange = request.headers.get('If-Range');
  const effective = !ifRange || ifRange === metadata.httpEtag ? range : null;
  if (request.headers.get('If-None-Match') === metadata.httpEtag) return new Response(null, { status: 304, headers });
  if (request.method === 'HEAD') {
    headers.set('Content-Length', String(metadata.size));
    return new Response(null, { headers });
  }
  const parsed = effective ? parseHttpByteRange(effective, metadata.size, metadata.size) : null;
  if (effective && (!parsed || !Number.isSafeInteger(parsed.start) || !Number.isSafeInteger(parsed.end) || parsed.end < parsed.start)) {
    headers.set('Content-Range', 'bytes */' + metadata.size);
    return new Response(null, { status: 416, headers });
  }
  const object = await bucket.get(key, { onlyIf: { etagMatches: metadata.etag },
    ...(parsed ? { range: { offset: parsed.start, length: parsed.end - parsed.start + 1 } } : {}) });
  if (!object?.body) return null;
  if (parsed) {
    headers.set('Content-Range', 'bytes ' + parsed.start + '-' + parsed.end + '/' + metadata.size);
    headers.set('Content-Length', String(parsed.end - parsed.start + 1));
  } else headers.set('Content-Length', String(metadata.size));
  return new Response(object.body, { status: parsed ? 206 : 200, headers });
}
