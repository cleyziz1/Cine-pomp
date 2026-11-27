import React, { memo, useMemo, useState } from 'react';
import { Film } from 'lucide-react';

function rewriteTmdbPosterUrl(src) {
  if (!src || !src.includes('image.tmdb.org/t/p/')) return src;
  const match = src.match(/^(https:\/\/image\.tmdb\.org\/t\/p\/)([^/]+)(\/.+)$/);
  if (!match) return src;
  return `${match[1]}w342${match[3]}`;
}

function buildTmdbSrcSet(src) {
  if (!src || !src.includes('image.tmdb.org/t/p/')) return undefined;
  const match = src.match(/^(https:\/\/image\.tmdb\.org\/t\/p\/)([^/]+)(\/.+)$/);
  if (!match) return undefined;
  const [, prefix, , suffix] = match;
  return [
    `${prefix}w185${suffix} 185w`,
    `${prefix}w342${suffix} 342w`,
    `${prefix}w500${suffix} 500w`
  ].join(', ');
}

const Poster = memo(function Poster({
  src,
  title = 'Filme',
  sizes = '(max-width: 640px) 45vw, (max-width: 1024px) 25vw, 204px',
  priority = false
}) {
  const [loaded, setLoaded] = useState(false);
  const [retried, setRetried] = useState(false);
  const [failed, setFailed] = useState(!src);

  const effectiveSrc = useMemo(() => {
    if (!src) return '';
    const base = rewriteTmdbPosterUrl(src);
    if (!retried) return base;
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}retry=1`;
  }, [src, retried]);

  const srcSet = useMemo(() => (retried ? undefined : buildTmdbSrcSet(src)), [src, retried]);

  const handleError = () => {
    if (!retried && src && !src.startsWith('data:')) {
      setRetried(true);
      return;
    }
    setFailed(true);
  };

  return (
    <div className="poster-box">
      {!loaded && !failed && <div className="poster-skeleton" aria-hidden="true" />}

      {!failed && effectiveSrc ? (
        <img
          src={effectiveSrc}
          srcSet={srcSet}
          sizes={srcSet ? sizes : undefined}
          alt={title}
          width="342"
          height="513"
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={handleError}
          className={`poster-img${loaded ? ' loaded' : ''}`}
        />
      ) : (
        <div className="poster-fallback" role="img" aria-label={`Capa indisponível para ${title}`}>
          <Film size={28} strokeWidth={1.6} />
          <span className="poster-fallback-title">{title}</span>
        </div>
      )}
    </div>
  );
});

export default Poster;
