import React, { useMemo, useState } from 'react';
import { Film } from 'lucide-react';

function buildTmdbSrcSet(src) {
  if (!src || !src.includes('image.tmdb.org/t/p/')) return undefined;
  const match = src.match(/^(https:\/\/image\.tmdb\.org\/t\/p\/)([^/]+)(\/.+)$/);
  if (!match) return undefined;
  const [, prefix, , suffix] = match;
  return [
    `${prefix}w185${suffix} 185w`,
    `${prefix}w342${suffix} 342w`,
    `${prefix}w500${suffix} 500w`,
    `${prefix}w780${suffix} 780w`
  ].join(', ');
}

export default function Poster({
  src,
  title = 'Filme',
  sizes = '(max-width: 640px) 45vw, (max-width: 1024px) 25vw, 200px',
  priority = false
}) {
  const [loaded, setLoaded] = useState(false);
  const [retried, setRetried] = useState(false);
  const [failed, setFailed] = useState(!src);

  const effectiveSrc = useMemo(() => {
    if (!src) return '';
    if (!retried) return src;
    const sep = src.includes('?') ? '&' : '?';
    return `${src}${sep}retry=1`;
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
}
