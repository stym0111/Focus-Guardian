import React, { useState, useEffect } from 'react';
import { Star } from 'lucide-react';
import { Card } from './ui';
import { useTranslation } from '../contexts/I18nContext';
import { FEATURE_FLAGS } from '../constants';

export const RatingTile: React.FC = () => {
  const { t } = useTranslation();
  const [hasRated, setHasRated] = useState<boolean>(() => {
    return localStorage.getItem('hasRated') === 'true';
  });
  const [sidepanelOpenCount, setSidepanelOpenCount] = useState<number>(() => {
    return parseInt(localStorage.getItem('sidepanelOpenCount') || '0', 10);
  });
  const [hoveredStar, setHoveredStar] = useState<number>(0);

  useEffect(() => {
    if (!FEATURE_FLAGS.ENABLE_RATING_TILE) return;

    const checkStatus = () => {
      const hrLocal = localStorage.getItem('hasRated') === 'true';
      const openCountLocal = parseInt(localStorage.getItem('sidepanelOpenCount') || '0', 10);
      setSidepanelOpenCount(openCountLocal);

      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get(['hasRated', 'sidepanelOpenCount', 'ratingLinkType'], (res) => {
          if (res) {
            if (res.hasRated === true) {
              setHasRated(true);
              localStorage.setItem('hasRated', 'true');
            } else if (hrLocal) {
              setHasRated(true);
            }
            if (res.sidepanelOpenCount !== undefined) {
              setSidepanelOpenCount(res.sidepanelOpenCount);
            }
          }
        });
      } else {
        setHasRated(hrLocal);
      }
    };

    checkStatus();

    const handleStorageChange = (changes: any, areaName: string) => {
      if (areaName === 'local' && changes.hasRated) {
        if (changes.hasRated.newValue === true) {
          setHasRated(true);
          localStorage.setItem('hasRated', 'true');
        }
      }
    };

    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener(handleStorageChange);
    }

    const interval = setInterval(checkStatus, 2000);

    return () => {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.removeListener(handleStorageChange);
      }
      clearInterval(interval);
    };
  }, []);

  // Rule 2: Show only if user opens sidepanel for 6 or more times and has not rated
  if (!FEATURE_FLAGS.ENABLE_RATING_TILE || hasRated || sidepanelOpenCount < 6) {
    return null;
  }

  const handleStarClick = (stars: number) => {
    let linkType = localStorage.getItem('ratingLinkType');

    // Rule 1: First click on any star decides link type.
    // If < 4 stars -> tally. If >= 4 stars -> webstore.
    if (!linkType) {
      if (stars < 4) {
        linkType = 'tally';
      } else {
        linkType = 'webstore';
      }
      localStorage.setItem('ratingLinkType', linkType);
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ ratingLinkType: linkType });
      }
    }

    const url = linkType === 'tally'
      ? 'https://tally.so/r/zxOa8q?utm_source=focus_extension&utm_medium=rating_tile&utm_campaign=app_feedback'
      : 'https://chromewebstore.google.com/detail/focus-usage-stats-usage-l/fhdcogbongpehnmogknjmkoibfejjkdh/reviews?utm_source=focus_extension&utm_medium=rating_tile&utm_campaign=app_reviews';

    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({ type: 'RATING_ALERT_CLOSED', url });
    }

    if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
      chrome.tabs.create({ url });
    } else {
      window.open(url, '_blank');
      // Fallback for non-extension web environment
      setTimeout(() => {
        localStorage.setItem('hasRated', 'true');
        setHasRated(true);
      }, 12500);
    }
  };

  return (
    <Card className="p-3 bg-gradient-to-r from-amber-500/10 via-emerald-500/5 to-transparent dark:from-amber-500/10 dark:via-emerald-500/5 dark:to-transparent border-slate-200/80 dark:border-zinc-800 flex items-center justify-between gap-2 overflow-hidden shadow-sm">
      <div className="flex items-center gap-1.5 min-w-0 shrink">
        <span className="text-xs font-bold text-slate-800 dark:text-zinc-200 truncate">
          {t('rateExperience') || 'Rate your experience:'}
        </span>
      </div>
      <div 
        className="flex items-center gap-1 shrink-0"
        onMouseLeave={() => setHoveredStar(0)}
      >
        {[1, 2, 3, 4, 5].map((starIndex) => {
          const effectiveRating = hoveredStar === 0 ? 5 : hoveredStar;
          const isFilled = starIndex <= effectiveRating;
          return (
            <button
              key={starIndex}
              onClick={() => handleStarClick(starIndex)}
              onMouseEnter={() => setHoveredStar(starIndex)}
              className="p-0.5 transition-transform active:scale-90 hover:scale-110 focus:outline-none cursor-pointer"
              title={`Rate ${starIndex} star${starIndex > 1 ? 's' : ''}`}
            >
              <Star 
                size={18} 
                className={`transition-colors duration-150 ${
                  isFilled 
                    ? 'text-amber-400 fill-amber-400 drop-shadow-[0_1px_4px_rgba(251,191,36,0.5)]' 
                    : 'text-slate-300 dark:text-zinc-600 fill-none'
                }`}
              />
            </button>
          );
        })}
      </div>
    </Card>
  );
};
