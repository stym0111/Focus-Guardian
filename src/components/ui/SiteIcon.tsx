import React from 'react';
import { cn } from '../../lib/utils';
import { Globe, Music, Moon, Film } from 'lucide-react';
import { useState, useRef, useEffect } from 'react';
import { DOMAINS } from '../../constants';
import { getFaviconSync, getOrFetchFavicon } from '../../services/iconService';

interface SiteIconProps {
  domain: string;
  icon?: string;
  size?: number;
  className?: string;
  onIconCached?: (dataUrl: string) => void;
}

export const SiteIcon = ({ domain, icon, size = 16, className, onIconCached }: SiteIconProps) => {
  const [error, setError] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [resolvedSrc, setResolvedSrc] = useState<string>(() => {
    if (icon && icon.startsWith('data:image')) return icon;
    const sync = getFaviconSync(domain);
    if (sync) return sync;
    if (icon && !icon.startsWith('http')) return icon;
    return icon || `https://www.google.com/s2/favicons?domain=${domain}&sz=64`;
  });
  const imgRef = useRef<HTMLImageElement>(null);

  const normalizedDomain = domain?.toLowerCase() || '';

  useEffect(() => {
    let isMounted = true;

    if (normalizedDomain === DOMAINS.BROWSER_PAGES || normalizedDomain === 'browser-pages') return;
    setError(false);

    // If icon prop is already base64 data URL
    if (icon && icon.startsWith('data:image')) {
      setResolvedSrc(icon);
      setHasLoaded(true);
      return;
    }

    // Check synchronous in-memory cache
    const cached = getFaviconSync(domain);
    if (cached) {
      setResolvedSrc(cached);
      setHasLoaded(true);
      if (onIconCached) onIconCached(cached);
      return;
    }

    // Fetch from cache or remote asynchronously
    getOrFetchFavicon(domain, icon).then((base64) => {
      if (!isMounted) return;
      if (base64) {
        setResolvedSrc(base64);
        setHasLoaded(true);
        if (onIconCached) onIconCached(base64);
      } else {
        // Fallback to primary URL if base64 conversion failed but image might load
        const fallbackUrl = icon || `https://www.google.com/s2/favicons?domain=${domain}&sz=64`;
        setResolvedSrc(fallbackUrl);
      }
    }).catch(() => {
      if (isMounted) {
        setResolvedSrc(`https://icon.horse/icon/${domain}`);
      }
    });

    return () => {
      isMounted = false;
    };
  }, [domain, icon, normalizedDomain, onIconCached]);

  if (
    normalizedDomain === DOMAINS.BROWSER_PAGES || 
    normalizedDomain === 'browser-pages'
  ) {
    return (
      <div className={cn("flex items-center justify-center shrink-0", className)} style={{ width: size, height: size }}>
        <Globe size={size} className="text-slate-600 dark:text-zinc-300" />
      </div>
    );
  }

  if (
    normalizedDomain === '__media-playing__' ||
    normalizedDomain === 'media playing' ||
    icon === 'lucide-music'
  ) {
    return (
      <div className={cn("flex items-center justify-center shrink-0", className)} style={{ width: size, height: size }}>
        <Music size={size} className="text-indigo-500" />
      </div>
    );
  }

  if (
    normalizedDomain === '__idle-time__' ||
    normalizedDomain === 'idle time' ||
    icon === 'lucide-moon'
  ) {
    return (
      <div className={cn("flex items-center justify-center shrink-0", className)} style={{ width: size, height: size }}>
        <Moon size={size} className="text-purple-500" />
      </div>
    );
  }

  if (
    normalizedDomain === '__short-videos__' ||
    normalizedDomain === 'short videos' ||
    icon === 'lucide-film'
  ) {
    return (
      <div className={cn("flex items-center justify-center shrink-0", className)} style={{ width: size, height: size }}>
        <Film size={size} className="text-rose-500" />
      </div>
    );
  }

  // Skip other system pseudo domains or invalid formats from loading via img src to prevent 400 Bad Request
  const isInvalidDomain = !normalizedDomain || normalizedDomain.startsWith('__') || !normalizedDomain.includes('.');
  if (isInvalidDomain) {
    return (
      <div className={cn("flex items-center justify-center shrink-0", className)} style={{ width: size, height: size }}>
        <Globe size={size} className="text-slate-600 dark:text-zinc-300" />
      </div>
    );
  }

  // Use icon if provided (could be cached base64 or remote URL)
  const iconUrl = icon || `https://icon.horse/icon/${domain}`;

  return (
    <div className={cn("relative flex items-center justify-center shrink-0", className)} style={{ width: size, height: size }}>
      {/* Globe Placeholder / Error State */}
      {(!hasLoaded || error) && (
        <div className={cn("absolute inset-0 flex items-center justify-center", !error && !hasLoaded ? "animate-pulse" : "")}>
           <Globe size={size} className="text-slate-600 dark:text-zinc-300" />
        </div>
      )}

      {/* Main Image */}
      {!error && (
        <img
          ref={imgRef}
          src={resolvedSrc}
          alt=""
          className={cn("w-full h-full object-contain transition-opacity duration-200 absolute inset-0", hasLoaded ? "opacity-100" : "opacity-0")}
          referrerPolicy="no-referrer"
          onLoad={() => setHasLoaded(true)}
          onError={(e) => {
            // Attempt to load from iconhorse if cached image failed, else show error
            if (resolvedSrc !== `https://icon.horse/icon/${domain}`) {
              (e.target as HTMLImageElement).src = `https://icon.horse/icon/${domain}`;
            } else {
              setError(true);
            }
          }}
        />
      )}
    </div>
  );
};
