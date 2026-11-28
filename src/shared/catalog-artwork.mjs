const jpegPrefix = 'data:image/jpeg;base64,';
const fields = ['poster', 'backdrop', 'posterLocal'];

export function compactCatalogArtwork(movie) {
  if (!movie?.driveFileId) return movie;
  const artwork = {};
  for (const field of fields) {
    if (movie[field]?.startsWith?.(jpegPrefix)) {
      artwork[field] = '/api/catalog/artwork/' + encodeURIComponent(movie.driveFileId) + '/' + field;
    }
  }
  return { ...movie, ...artwork };
}

export function catalogArtwork(movies, fileId, field) {
  const movie = movies.find(item => item.driveFileId === fileId && !item.trashed && !item.unavailable);
  const value = fields.includes(field) && (movie?.[field] || (field==='backdrop' && movie?.backdropUrl) ||
    (['poster','backdrop'].includes(field) && (movie?.poster || movie?.posterLocal)));
  if (typeof value !== 'string' || !value.startsWith(jpegPrefix) || value.length > 2_100_000) return null;
  try {
    const bytes = Uint8Array.from(atob(value.slice(jpegPrefix.length)), char => char.charCodeAt(0));
    return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? bytes : null;
  } catch {
    return null;
  }
}

export const catalogArtworkHeaders = {
  'Content-Type': 'image/jpeg',
  'Cache-Control': 'public, max-age=60'
};
