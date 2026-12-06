import { DEFAULT_SHORT_VIDEO_PATTERNS, matchUrlAgainstPattern } from '../lib/urlUtils';

let allowedShortVideoId: string | null = null;
let lastRedirectTime = 0;
let lastRedirectedUrl = '';
let consecutiveRedirects = 0;

export function handleShortsBlock() {
  const currentUrl = window.location.href;
  const now = Date.now();

  // If we already initiated a redirect for this exact URL within the last 1.5 seconds, ignore
  if (lastRedirectedUrl === currentUrl && now - lastRedirectTime < 1500) {
    return;
  }

  if (now - lastRedirectTime < 3000) {
    consecutiveRedirects++;
  } else {
    consecutiveRedirects = 1;
  }
  
  lastRedirectedUrl = currentUrl;
  lastRedirectTime = now;

  if (consecutiveRedirects > 2) {
    // Guardrail: if we've tried to go back consecutive times quickly, redirect to home/origin or google
    window.location.href = window.location.origin || 'https://www.google.com';
    return;
  }

  if (window.history.length > 1) {
    window.history.back();
  } else {
    window.location.href = 'https://www.google.com';
  }
}

export function getYoutubeShortId(urlStr: string): string | null {
  try {
    const url = new URL(urlStr);
    if (url.hostname.includes('youtube.com')) {
      const match = url.pathname.match(/\/shorts\/([^/?#\s/]+)/);
      if (match) return match[1];
    }
  } catch (e) {}
  return null;
}

/**
 * Checks whether current URL is a short video and acts accordingly.
 * Fast check: If the hostname is completely unrelated to video/shorts platforms, bail early.
 */
export function checkShortVideos(isExtension: boolean, peekEndTime: number | null) {
  if (!isExtension || typeof chrome === 'undefined' || !chrome.storage) return;
  if (peekEndTime && Date.now() < peekEndTime) return;

  const hostname = window.location.hostname.toLowerCase();
  // Fast hostname filter for common platforms before reading storage
  const isCandidateSite = hostname.includes('youtube.com') || 
                          hostname.includes('instagram.com') || 
                          hostname.includes('tiktok.com') || 
                          hostname.includes('facebook.com');

  chrome.storage.local.get(['blockedByOverlay', 'rules', 'shortVideoPatterns'], (result) => {
    const blockedByOverlay = (result.blockedByOverlay as string[]) || [];
    const rules = (result.rules as any[]) || [];
    const customPatterns = (result.shortVideoPatterns as string[]) || [];
    
    const patterns = customPatterns.length > 0 ? customPatterns : DEFAULT_SHORT_VIDEO_PATTERNS;
    const currentUrl = window.location.href;

    // Is Short Videos blocked?
    const isShortsBlocked = blockedByOverlay.includes('__short-videos__') || 
      rules.some((r: any) => r.isEnabled && r.websites.includes('__short-videos__') && (r.id === 'quick-blocks' || r.methods?.blockNow));

    // Is Short Videos limited?
    const isShortsLimited = rules.some((r: any) => r.isEnabled && r.websites.includes('__short-videos__') && (r.id === 'quick-limits' || r.methods?.dailyLimits));

    if (!isShortsBlocked && !isShortsLimited) {
      allowedShortVideoId = null;
      return;
    }

    // Check if current URL matches any short video pattern
    let matchingPattern: string | null = null;
    let shortVideoId: string | null = null;

    for (const pattern of patterns) {
      const matchResult = matchUrlAgainstPattern(currentUrl, pattern);
      if (matchResult.matches) {
        matchingPattern = pattern;
        shortVideoId = matchResult.id || 'short';
        break;
      }
    }

    if (matchingPattern && shortVideoId) {
      // YouTube special case: redirect both limit & block to standard watch page
      const ytShortId = getYoutubeShortId(currentUrl);
      if (ytShortId) {
        window.location.replace(`https://www.youtube.com/watch?v=${ytShortId}`);
        return;
      }

      if (isShortsBlocked) {
        // Block behavior: go back immediately with guardrail
        handleShortsBlock();
        return;
      }

      if (isShortsLimited) {
        // Limit behavior: let user watch first video, but if ID changes, go back
        if (!allowedShortVideoId) {
          allowedShortVideoId = shortVideoId;
        } else if (shortVideoId !== allowedShortVideoId) {
          // ID changed (ie user scrolled/navigated to another video)
          handleShortsBlock();
        }
      }
    } else {
      // If not on a short video page, reset the allowed ID so the next short video they click can be watched
      allowedShortVideoId = null;
    }
  });
}
