import { useEffect, useRef, useState } from 'react';

export function mediaFallbackText(label = 'Portrait') {
  return `${label} unavailable`;
}

export function MediaImage({ src, mediaId, client, alt, className = '', label = 'Portrait', fallback, fallbackMediaId }: {
  src?: string;
  mediaId?: string;
  fallbackMediaId?: string;
  client?: any;
  alt: string;
  className?: string;
  label?: string;
  fallback?: React.ReactNode;
}) {
  const [url, setUrl] = useState(src || '');
  const [failed, setFailed] = useState(false);
  const requestRef = useRef(0);

  useEffect(() => {
    const request = ++requestRef.current;
    setFailed(false);
    setUrl(src || '');
    if (src) return;
    if (!mediaId || !client?.getMediaUrl) { setFailed(true); return; }
    client.getMediaUrl(mediaId)
      .then((result: any) => { if (request === requestRef.current) setUrl(new URL(result.url, client.baseUrl).toString()); })
      .catch(() => { if (request === requestRef.current) setFailed(true); });
    return () => { requestRef.current += 1; };
  }, [src, mediaId, client]);

  if (failed && fallbackMediaId) return <MediaImage mediaId={fallbackMediaId} client={client} alt={alt} className={className} fallback={fallback} label={label} />;
  if (failed || !url) return fallback !== undefined ? <>{fallback}</> : <span role="img" aria-label={alt} className={`flex items-center justify-center rounded-control bg-surface-input text-xs text-text-subtle ${className}`}>{mediaFallbackText(label)}</span>;
  return <img src={url} alt={alt} onError={() => setFailed(true)} className={`rounded-control border border-border-subtle object-cover ${className}`} />;
}
