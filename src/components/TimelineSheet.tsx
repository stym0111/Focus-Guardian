import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { dbService } from '../services/db';
import { TrackedSite, UsageHistory } from '../types';
import { useTranslation } from '../contexts/I18nContext';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Check, Eye, EyeOff, Calendar, LayoutGrid, Clock, Search, ArrowUpDown, SlidersHorizontal } from 'lucide-react';
import { cn } from '../lib/utils';
import { getFaviconSync } from '../services/iconService';

// High-contrast, premium, ultra-modern vibrant color palette designed to pop on dark backgrounds
const DOMAIN_COLOR_PALETTE: Record<string, string> = {
  'youtube.com': '#ff2a5f', // Neon Crimson
  'instagram.com': '#ff1493', // Deep Hot Pink
  'google.com': '#0a84ff', // Electric Sapphire Blue
  'github.com': '#00f2fe', // Bright Electric Cyan
  'stackoverflow.com': '#ff7e40', // Coral Orange
  'reddit.com': '#ff4500', // Fiery Orange-Red 
  'twitter.com': '#64d2ff', // Vivid Sky Blue
  'x.com': '#d4d4d8', // High contrast silver/zinc
  'linkedin.com': '#0a84ff', // Dark Blue Blue
  'netflix.com': '#ff2a5f', // Red
  'facebook.com': '#0a84ff', // Electric Blue
  'notion.so': '#c084fc', // Bright Lavender
  'spotify.com': '#00f5a0', // Glowing Lime Green
  'wikipedia.org': '#e4e4e7', // High contrast silver
};

const COLOR_OPTIONS = [
  '#00f2fe', // Bright Electric Cyan
  '#ff2a5f', // Neon Crimson/Pink
  '#00f5a0', // Glowing Lime Green
  '#ffd300', // Intense Cyber Yellow
  '#bf5af2', // Rich Purple
  '#ff7e40', // Neon Coral Orange
  '#30d158', // Vivid Emerald Green
  '#0a84ff', // Electric Sapphire Blue
  '#ff375f', // Intense Candy Rose
  '#64d2ff', // Soft sky blue (very bright)
  '#ffd60a', // Bright sunny yellow
  '#af52de', // Radiant Amethyst
  '#ff9f0a', // Warm Tangerine
  '#5e5ce6', // Vibrant Indigo
  '#ff1493', // Deep Pink / Magenta
  '#00ffcd', // Cosmic Aquamarine
  '#ff4500'  // Fiery Orange-Red
];

function getDeterministicColor(domain: string): string {
  const normalized = domain.toLowerCase().trim();
  if (DOMAIN_COLOR_PALETTE[normalized]) {
    return DOMAIN_COLOR_PALETTE[normalized];
  }
  let hash = 0;
  for (let i = 0; i < normalized.length; i++) {
    hash = normalized.charCodeAt(i) + ((hash << 5) - hash);
  }
  const index = Math.abs(hash) % COLOR_OPTIONS.length;
  return COLOR_OPTIONS[index];
}

// Helper: Safe Favicon fetching with dynamic SVG fallback to avoid bad HTTP 400 requests
function getFaviconUrl(domain: string): string {
  const normalized = domain.toLowerCase().trim();
  if (
    normalized.includes('127.0.0.1') || 
    normalized.includes('localhost') || 
    normalized.includes('::1') ||
    normalized.startsWith('[') || 
    normalized.startsWith('__')
  ) {
    return getFallbackIconSvg(normalized);
  }
  const cached = getFaviconSync(normalized);
  if (cached) return cached;
  return `https://www.google.com/s2/favicons?domain=${normalized}&sz=32`;
}

function getFallbackIconSvg(domain: string): string {
  let initial = domain.replace(/^(https?:\/\/)?(www\.)?/, '').charAt(0).toUpperCase();
  if (!initial || !/^[A-Z0-9]$/.test(initial)) {
    initial = 'W';
  }
  const colors = ['#ef4444', '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4'];
  let hash = 0;
  for (let i = 0; i < domain.length; i++) {
    hash = domain.charCodeAt(i) + ((hash << 5) - hash);
  }
  const color = colors[Math.abs(hash) % colors.length];

  return `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="100%" height="100%" fill="${encodeURIComponent(color)}" rx="8"/><text x="50%" y="55%" dominant-baseline="middle" text-anchor="middle" font-family="Inter, sans-serif" font-weight="bold" font-size="16" fill="white">${initial}</text></svg>`;
}

// Structure to model our stacked row items per day
interface DailyUsageSegment {
  domain: string;
  seconds: number;
  color: string;
}

export function TimelineSheet() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const cellHeight = 56;

  const [rawSites, setRawSites] = useState<TrackedSite[]>([]);
  const [rawHistory, setRawHistory] = useState<UsageHistory[]>([]);
  const [targetSites, setTargetSites] = useState<string[]>([]);
  const [selectedSites, setSelectedSites] = useState<Record<string, boolean>>({});
  const [visibleDaysCount, setVisibleDaysCount] = useState(14);
  const [isLoading, setIsLoading] = useState(true);

  // Floating tooltip state
  const [tooltip, setTooltip] = useState<{
    x: number;
    y: number;
    visible: boolean;
    domain: string;
    totalSeconds: number;
  } | null>(null);

  // New features state
  type SortType = 'alphabetical' | 'daily' | 'weekly' | 'monthly';
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortType>('alphabetical');
  const [highlightedSite, setHighlightedSite] = useState<string | null>(null);
  const [isSortMenuOpen, setIsSortMenuOpen] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);

  // Sync tracking metrics from DB
  useEffect(() => {
    let active = true;

    const fetchData = async (isInitial = false) => {
      if (isInitial) {
        setIsLoading(true);
      }
      try {
        const [sites, history] = await Promise.all([
          dbService.getSites(),
          dbService.getHistory()
        ]);

        if (!active) return;

        setRawSites(sites || []);
        setRawHistory(history || []);

        // Collect unique valid websites
        const uniqueSites = new Set<string>();
        
        // Scan current sites
        sites.forEach(s => {
          if (s.domain && s.domain !== '__media-playing__' && s.domain !== '__idle-time__' && s.domain !== '__short-videos__') {
            uniqueSites.add(s.domain.toLowerCase());
          }
        });

        // Scan history sites
        history.forEach(h => {
          if (h.sites) {
            h.sites.forEach(s => {
              if (s.domain && s.domain !== '__media-playing__' && s.domain !== '__idle-time__' && s.domain !== '__short-videos__') {
                uniqueSites.add(s.domain.toLowerCase());
              }
            });
          }
        });

        const sortedUnique = Array.from(uniqueSites).sort();
        setTargetSites(sortedUnique);

        // Pre-populate filters on initial load
        setSelectedSites(prev => {
          const copy = { ...prev };
          sortedUnique.forEach(site => {
            if (copy[site] === undefined) {
              copy[site] = true;
            }
          });
          return copy;
        });

      } catch (err) {
        console.error('Failed to sync usage stats for timeline sheet:', err);
      } finally {
        if (active && isInitial) {
          setIsLoading(false);
        }
      }
    };

    fetchData(true);

    const unsubscribe = dbService.onUpdate(() => {
      fetchData(false); // Update silently to prevent flickers or triggers
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // Handle infinite vertical scrolling
  const handleScroll = useCallback(() => {
    if (!containerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
    if (scrollTop + clientHeight >= scrollHeight - 300) {
      setVisibleDaysCount(prev => prev + 7);
    }
  }, []);

  // Generate descending sorted array of dates (Today first)
  const uniqueDates = useMemo(() => {
    const datesSet = new Set<string>();
    const now = new Date();
    const pad = (num: number) => num.toString().padStart(2, '0');

    for (let i = 0; i < visibleDaysCount; i++) {
      const d = new Date();
      d.setDate(now.getDate() - i);
      datesSet.add(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
    }

    rawHistory.forEach(h => {
      if (h.date) datesSet.add(h.date);
    });

    return Array.from(datesSet).sort((a, b) => b.localeCompare(a));
  }, [rawHistory, visibleDaysCount]);

  // Aggregate user's daily usage maps
  const dailyStackedUsage = useMemo(() => {
    const result: Record<string, DailyUsageSegment[]> = {};
    const pad = (num: number) => num.toString().padStart(2, '0');
    const todayStr = `${new Date().getFullYear()}-${pad(new Date().getMonth() + 1)}-${pad(new Date().getDate())}`;

    uniqueDates.forEach(dateStr => {
      const segments: DailyUsageSegment[] = [];

      if (dateStr === todayStr) {
        // Source currently running active sites today
        rawSites.forEach(site => {
          const domainLower = site.domain.toLowerCase();
          if (
            site.domain !== '__media-playing__' &&
            site.domain !== '__idle-time__' &&
            site.domain !== '__short-videos__' &&
            selectedSites[domainLower] &&
            (site.timeSpentToday || 0) > 0
          ) {
            segments.push({
              domain: site.domain,
              seconds: site.timeSpentToday,
              color: getDeterministicColor(site.domain)
            });
          }
        });
      } else {
        // Source history slice
        const entry = rawHistory.find(h => h.date === dateStr);
        if (entry && entry.sites) {
          entry.sites.forEach(site => {
            const domainLower = site.domain.toLowerCase();
            if (
              site.domain !== '__media-playing__' &&
              site.domain !== '__idle-time__' &&
              site.domain !== '__short-videos__' &&
              selectedSites[domainLower] &&
              (site.time || 0) > 0
            ) {
              segments.push({
                domain: site.domain,
                seconds: site.time,
                color: getDeterministicColor(site.domain)
              });
            }
          });
        }
      }

      // Sort segments ALPHABETICALLY as requested
      segments.sort((a, b) => a.domain.localeCompare(b.domain));
      result[dateStr] = segments;
    });

    return result;
  }, [rawSites, rawHistory, uniqueDates, selectedSites]);

  // Find the single highest total daily usage spent in any given day across active dates to set 100% scale limit
  const maxDailyDurationSeconds = useMemo(() => {
    let maxSec = 0;
    (Object.values(dailyStackedUsage) as DailyUsageSegment[][]).forEach(segments => {
      const totalForDay = segments.reduce((sum, seg) => sum + seg.seconds, 0);
      if (totalForDay > maxSec) {
        maxSec = totalForDay;
      }
    });

    // Default floor to at least 1 hour (3600s) to keep visual grids nicely proportioned
    return Math.max(3600, maxSec);
  }, [dailyStackedUsage]);

  // Determine elegant standard scale divisions (e.g. 1hr, 2hr, 4hr increments) without odd floats
  const gridScaleConfig = useMemo(() => {
    const maxHours = maxDailyDurationSeconds / 3600;
    
    // Pick standard intervals: 15min, 30min, 1hr, 2hr, 3hr, 4hr, 8hr, etc. based on complexity
    let intervalHours = 1;
    if (maxHours <= 1) {
      intervalHours = 0.25; // 15 mins
    } else if (maxHours <= 2) {
      intervalHours = 0.5; // 30 mins
    } else if (maxHours <= 6) {
      intervalHours = 1; // 1 hr ticks
    } else if (maxHours <= 12) {
      intervalHours = 2; // 2 hr ticks
    } else {
      intervalHours = 4; // 4 hr ticks
    }

    const ticks: number[] = [];
    const maxLimitHours = Math.ceil(maxHours / intervalHours) * intervalHours;
    const maxLimitSeconds = maxLimitHours * 3600;

    for (let currentHour = 0; currentHour <= maxLimitHours; currentHour += intervalHours) {
      ticks.push(currentHour);
    }

    return {
      ticks,
      maxLimitSeconds,
      intervalHours
    };
  }, [maxDailyDurationSeconds]);

  // Pre-calculate site usages for sorting
  const siteUsageStats = useMemo(() => {
    const stats: Record<string, { today: number; weekly: number; monthly: number }> = {};
    
    // Initialize
    targetSites.forEach(site => {
      stats[site] = { today: 0, weekly: 0, monthly: 0 };
    });

    // 1. Add current today's active sites
    rawSites.forEach(s => {
      if (!s.domain) return;
      const domainLower = s.domain.toLowerCase();
      if (stats[domainLower]) {
        const timeSpent = s.timeSpentToday || 0;
        stats[domainLower].today += timeSpent;
        stats[domainLower].weekly += timeSpent;
        stats[domainLower].monthly += timeSpent;
      }
    });

    // 2. Scan history items and map them to relative periods (within last 7 / 30 dates of uniqueDates)
    // uniqueDates is sorted descending (newest first).
    const weeklyDates = new Set(uniqueDates.slice(0, 7));
    const monthlyDates = new Set(uniqueDates.slice(0, 30));

    rawHistory.forEach(h => {
      if (!h.date || !h.sites) return;
      const isWeekly = weeklyDates.has(h.date);
      const isMonthly = monthlyDates.has(h.date);
      if (!isWeekly && !isMonthly) return;

      h.sites.forEach(s => {
        if (!s.domain) return;
        const domLower = s.domain.toLowerCase();
        if (stats[domLower]) {
          const sec = s.time || 0;
          if (isWeekly) stats[domLower].weekly += sec;
          if (isMonthly) stats[domLower].monthly += sec;
        }
      });
    });

    return stats;
  }, [targetSites, rawSites, rawHistory, uniqueDates]);

  // Sort target sites based on active sortBy selection (decreasing only, except alphabetical)
  const sortedTargetSites = useMemo(() => {
    const list = [...targetSites];
    if (sortBy === 'alphabetical') {
      return list.sort((a, b) => a.localeCompare(b));
    }
    
    return list.sort((a, b) => {
      const statsA = siteUsageStats[a] || { today: 0, weekly: 0, monthly: 0 };
      const statsB = siteUsageStats[b] || { today: 0, weekly: 0, monthly: 0 };
      
      let valA = 0;
      let valB = 0;
      if (sortBy === 'daily') {
        valA = statsA.today;
        valB = statsB.today;
      } else if (sortBy === 'weekly') {
        valA = statsA.weekly;
        valB = statsB.weekly;
      } else if (sortBy === 'monthly') {
        valA = statsA.monthly;
        valB = statsB.monthly;
      }
      
      return valB - valA; // Decreasing
    });
  }, [targetSites, sortBy, siteUsageStats]);

  // Filter sorted target sites by searchQuery
  const filteredTargetSites = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return sortedTargetSites;
    return sortedTargetSites.filter(site => site.toLowerCase().includes(query));
  }, [sortedTargetSites, searchQuery]);

  // Checkbox helpers
  const activeSitesForToggle = useMemo(() => {
    return searchQuery.trim() ? filteredTargetSites : targetSites;
  }, [searchQuery, filteredTargetSites, targetSites]);

  const isAllChecked = useMemo(() => {
    if (activeSitesForToggle.length === 0) return false;
    return activeSitesForToggle.every(site => selectedSites[site]);
  }, [selectedSites, activeSitesForToggle]);

  const toggleSelectAll = () => {
    const newVal = !isAllChecked;
    setSelectedSites(prev => {
      const copy = { ...prev };
      activeSitesForToggle.forEach(site => {
        copy[site] = newVal;
      });
      return copy;
    });
  };

  const toggleSiteCheckbox = (site: string) => {
    setSelectedSites(prev => ({
      ...prev,
      [site]: !prev[site]
    }));
  };

  // Tooltip tracking
  const handleMouseMove = (
    e: React.MouseEvent,
    domain: string,
    totalSeconds: number
  ) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left + containerRef.current.scrollLeft;
    const y = e.clientY - rect.top + containerRef.current.scrollTop;
    
    setTooltip({
      x,
      y,
      visible: true,
      domain,
      totalSeconds
    });
  };

  const handleMouseLeave = () => {
    setTooltip(null);
  };

  // Handle back navigation / closing
  const handleBack = () => {
    if (typeof chrome !== 'undefined' && chrome.tabs) {
      chrome.tabs.getCurrent(async (tab) => {
        if (tab && tab.id) {
          try {
            if (chrome.sidePanel && chrome.sidePanel.open) {
              if (tab.windowId) {
                await chrome.sidePanel.open({ windowId: tab.windowId });
              } else {
                await chrome.sidePanel.open({ tabId: tab.id });
              }
            }
          } catch (err) {
            console.error('Failed to restore side panel view:', err);
          }
          chrome.tabs.remove(tab.id);
        } else {
          window.close();
        }
      });
    } else {
      if (window.history.length > 1) {
        navigate(-1);
      } else {
        window.close();
      }
    }
  };

  // Nice humanized duration formatter
  const formatTimeSpent = (totalSeconds: number) => {
    if (totalSeconds < 60) {
      return `${Math.round(totalSeconds)}s`;
    }
    const mins = Math.floor(totalSeconds / 60);
    const secs = Math.round(totalSeconds % 60);
    if (mins < 60) {
      return `${mins}m ${secs > 0 ? `${secs}s` : ''}`;
    }
    const hrs = Math.floor(mins / 60);
    const remainingMins = mins % 60;
    return `${hrs}h ${remainingMins > 0 ? `${remainingMins}m` : ''}`;
  };

  // Clean friendly Y-axis date strings
  const formatYAxisDate = (dateStr: string) => {
    const parts = dateStr.split('-');
    if (parts.length !== 3) return dateStr;
    const date = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
    
    const todayStr = new Date().toISOString().split('T')[0];
    const yest = new Date();
    yest.setDate(yest.getDate() - 1);
    const yestStr = yest.toISOString().split('T')[0];

    if (dateStr === todayStr) {
      return `Today, ${date.toLocaleString('en-US', { day: 'numeric', month: 'short' })}`;
    }
    if (dateStr === yestStr) {
      return `Yesterday, ${date.toLocaleString('en-US', { day: 'numeric', month: 'short' })}`;
    }

    return date.toLocaleDateString('en-US', {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
  };

  const ticks = gridScaleConfig.ticks;
  const maxLimitSeconds = gridScaleConfig.maxLimitSeconds;

  // Helper check to see if a website should be dimmed based on search query or highlighted site state
  const isSiteDimmed = useCallback((domain: string) => {
    const hasSearch = searchQuery.trim().length > 0;
    const hasHighlight = highlightedSite !== null;
    if (!hasSearch && !hasHighlight) return false;

    if (hasSearch && !domain.toLowerCase().includes(searchQuery.toLowerCase().trim())) {
      return true;
    }

    if (hasHighlight && domain.toLowerCase() !== highlightedSite.toLowerCase()) {
      return true;
    }

    return false;
  }, [searchQuery, highlightedSite]);

  return (
    <div className="flex flex-col h-screen overflow-hidden bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 border-t border-slate-200 dark:border-zinc-800 font-sans">
      
      {/* Header Branding Panel */}
      <header className="flex items-center justify-between px-6 py-4 bg-slate-100 dark:bg-zinc-950 border-b border-slate-300/60 dark:border-zinc-800/60 z-30 shrink-0">
        <div className="flex items-center gap-4">
          <button
            onClick={handleBack}
            className="p-2 text-slate-500 hover:text-slate-700 dark:text-zinc-400 dark:hover:text-zinc-100 bg-slate-200 dark:bg-zinc-900 rounded-xl transition cursor-pointer"
            title="Back to Stats"
          >
            <ArrowLeft size={16} />
          </button>
          <div>
            <h1 className="text-lg font-bold text-slate-800 dark:text-zinc-100 tracking-tight flex items-center gap-2">
              <Calendar className="text-emerald-500" size={18} />
              Web Usage Timeline
            </h1>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Stacked diagnostic overview of your collective screen time per website
            </p>
          </div>
        </div>
      </header>

      {/* Primary Page Canvas */}
      <div className="flex flex-1 overflow-hidden relative">
        
        {/* Horizontal Stacked Bar Canvas Scrollview */}
        <div
          ref={containerRef}
          onScroll={handleScroll}
          onClick={() => setHighlightedSite(null)}
          className="flex-1 overflow-y-auto bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 select-none relative h-full"
        >
          {isLoading ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white/80 dark:bg-zinc-900/80 z-40">
              <div className="w-8 h-8 rounded-full border-2 border-emerald-500 border-t-transparent animate-spin"></div>
              <p className="text-sm font-medium text-slate-500">Retrieving usage statistics...</p>
            </div>
          ) : (
            <div className="relative min-w-[700px] h-full flex flex-col">
              
              {/* Frozen scale row (Top X-Axis) */}
              <div className="sticky top-0 sticky-z-index-header flex items-center bg-slate-100 dark:bg-zinc-950 border-b border-slate-300 dark:border-zinc-800 z-20 h-10 select-none shrink-0 w-full" onClick={(e) => e.stopPropagation()}>
                {/* Left frozen margin column spacer */}
                <div className="sticky left-0 w-[180px] bg-slate-100 dark:bg-zinc-950 border-r border-slate-300 dark:border-zinc-800 h-full flex items-center pl-4 z-30 shrink-0">
                  <span className="text-xs font-semibold text-zinc-400 dark:text-slate-500 uppercase tracking-widest font-mono">
                    Date
                  </span>
                </div>

                {/* Horizontal scale ruler ticks (Percentages based layout) */}
                <div className="flex-1 relative h-full flex items-center pr-6">
                  {ticks.map((hr, idx) => {
                    const leftPercent = (hr * 3600 / maxLimitSeconds) * 100;
                    return (
                      <div
                        key={idx}
                        className="absolute text-[10px] font-mono font-medium text-zinc-400 dark:text-slate-500 border-l border-slate-200 dark:border-zinc-900/50 h-5 flex items-center pl-1.5"
                        style={{ left: `${leftPercent}%` }}
                      >
                        {hr === 0 ? '0' : hr % 1 === 0 ? `${hr}hr` : `${hr * 60}m`}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Stacked Sheet Rows List */}
              <div className="flex-1">
                {uniqueDates.map((dateStr) => {
                  const daySegments = dailyStackedUsage[dateStr] || [];
                  const totalSpentSeconds = daySegments.reduce((sum, seg) => sum + seg.seconds, 0);

                  return (
                    <div 
                      key={dateStr}
                      className="flex items-center border-b border-slate-200 dark:border-zinc-800/50 hover:bg-white/40 dark:hover:bg-zinc-900/20"
                      style={{ height: `${cellHeight}px` }}
                    >
                      {/* Left frozen day index cell */}
                      <div className="sticky left-0 w-[180px] bg-white/95 dark:bg-zinc-950/95 border-r border-slate-300 dark:border-zinc-800/80 h-full flex flex-col justify-center px-4 z-10 shrink-0 select-none" onClick={(e) => e.stopPropagation()}>
                        <span className="text-xs font-medium text-slate-700 dark:text-zinc-200 truncate leading-tight">
                          {formatYAxisDate(dateStr)}
                        </span>
                        <span className="text-[10px] text-zinc-400 dark:text-slate-500 font-mono mt-0.5">
                          {totalSpentSeconds > 0 
                            ? `Total: ${formatTimeSpent(totalSpentSeconds)}` 
                            : 'No browsing logged'
                          }
                        </span>
                      </div>

                      {/* Stacked Bar Area */}
                      <div className="flex-1 relative h-full flex items-center pr-6" onClick={(e) => {
                        // Prevent click on empty space of bar area from triggering parent click
                        e.stopPropagation();
                        setHighlightedSite(null);
                      }}>
                        {/* Checker grid rules */}
                        {ticks.map((hr, idx) => {
                          const leftPercent = (hr * 3600 / maxLimitSeconds) * 100;
                          return (
                            <div
                              key={idx}
                              className="absolute border-r border-dashed border-slate-200 dark:border-zinc-800/30 h-full"
                              style={{ left: `${leftPercent}%` }}
                            />
                          );
                        })}

                        {/* Interactive Stacked strip wrapper */}
                        {daySegments.length > 0 && (
                          <div className="w-full h-7 relative flex items-center overflow-hidden rounded-lg bg-slate-200 dark:bg-zinc-800/40">
                            {daySegments.map((segment, segIdx) => {
                              const widthPercent = (segment.seconds / maxLimitSeconds) * 100;
                              const isFirst = segIdx === 0;
                              const isLast = segIdx === daySegments.length - 1;
                              const dimmed = isSiteDimmed(segment.domain);

                              return (
                                <div
                                  key={segIdx}
                                  className={cn(
                                    "h-full relative transition-all duration-200 cursor-pointer flex items-center justify-center group/strip hover:brightness-110 border-r border-white/10",
                                    dimmed
                                      ? "opacity-15 grayscale-[40%] scale-y-[90%] brightness-[70%] saturate-[60%] blur-[0.3px]"
                                      : "opacity-100 scale-y-100 shadow-[inset_0_1.5px_0_rgba(255,255,255,0.25)] hover:relative hover:z-10 hover:scale-y-105"
                                  )}
                                  style={{
                                    width: `${widthPercent}%`,
                                    backgroundColor: segment.color,
                                    borderTopLeftRadius: isFirst ? '8px' : '0px',
                                    borderBottomLeftRadius: isFirst ? '8px' : '0px',
                                    borderTopRightRadius: isLast ? '8px' : '0px',
                                    borderBottomRightRadius: isLast ? '8px' : '0px'
                                  }}
                                  onMouseMove={(e) => handleMouseMove(e, segment.domain, segment.seconds)}
                                  onMouseLeave={handleMouseLeave}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setHighlightedSite(prev => prev === segment.domain.toLowerCase() ? null : segment.domain.toLowerCase());
                                  }}
                                >
                                  {widthPercent > 1.5 && (
                                    <img
                                      src={getFaviconUrl(segment.domain)}
                                      alt=""
                                      className="w-4 h-4 rounded-xs object-contain pointer-events-none select-none filter brightness-110 contrast-100 shrink-0"
                                      referrerPolicy="no-referrer"
                                      onError={(e) => {
                                        (e.target as HTMLImageElement).src = getFallbackIconSvg(segment.domain);
                                      }}
                                    />
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Dynamic follow cursor tooltip wrapper */}
          {tooltip && tooltip.visible && (
            <div
              className="absolute z-50 pointer-events-none bg-zinc-950/95 text-white p-3 rounded-xl border border-zinc-800 shadow-xl text-xs backdrop-blur-md flex flex-col gap-1 w-64 select-none animate-fade-in animate-duration-150"
              style={{
                left: `${tooltip.x + 12}px`,
                top: `${tooltip.y + 12}px`,
              }}
            >
              <div className="flex items-center gap-2 mb-1">
                <img
                  src={getFaviconUrl(tooltip.domain)}
                  alt=""
                  className="w-4 h-4 rounded-sm object-contain"
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    (e.target as HTMLImageElement).src = getFallbackIconSvg(tooltip.domain);
                  }}
                />
                <span className="font-bold text-sm truncate text-white">{tooltip.domain}</span>
              </div>
              <div className="flex flex-col gap-0.5 text-zinc-300 font-mono text-[10px]">
                <div className="flex justify-between border-t border-zinc-800/60 mt-1 pt-1 font-semibold text-emerald-400">
                  <span>Total Duration:</span>
                  <span>{formatTimeSpent(tooltip.totalSeconds)}</span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Right filters side panel representing website colors */}
        <aside className="w-[280px] bg-slate-100 dark:bg-zinc-950 border-l border-slate-300 dark:border-zinc-800 flex flex-col overflow-hidden z-20 select-none shrink-0 h-full">
          <div className="p-4 border-b border-slate-300 dark:border-zinc-800 bg-white/55 dark:bg-zinc-900/50 flex flex-col gap-3">
            <div className="flex items-center justify-between relative">
              <h2 className="text-xs font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-wider">
                Filter Websites
              </h2>
              
              {/* Sort Dropdown Selector */}
              <div className="relative">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsSortMenuOpen(!isSortMenuOpen);
                  }}
                  className={cn(
                    "p-1.5 rounded-lg border text-slate-500 dark:text-zinc-400 transition hover:bg-slate-200 dark:hover:bg-zinc-800",
                    isSortMenuOpen
                      ? "bg-slate-200 border-zinc-300 dark:bg-zinc-800 dark:border-zinc-700 text-slate-800 dark:text-zinc-100"
                      : "bg-white border-slate-300 dark:bg-zinc-900 dark:border-zinc-800 hover:text-zinc-805"
                  )}
                  title={`Sort by: ${sortBy}`}
                >
                  <ArrowUpDown size={14} className="shrink-0" />
                </button>

                {isSortMenuOpen && (
                  <div 
                    className="absolute right-0 mt-1.5 w-48 bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 border border-slate-300 dark:border-zinc-800 rounded-xl shadow-xl py-1.5 z-40 animate-fade-in"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="px-2.5 py-1 text-[10px] font-bold text-zinc-400 dark:text-slate-500 uppercase tracking-wider">
                      Sort order
                    </div>
                    {[
                      { id: 'alphabetical', label: 'Alphabetical' },
                      { id: 'daily', label: 'Hours Used (Daily)' },
                      { id: 'weekly', label: 'Hours Used (Weekly)' },
                      { id: 'monthly', label: 'Hours Used (Monthly)' },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setSortBy(opt.id as any);
                          setIsSortMenuOpen(false);
                        }}
                        className={cn(
                          "w-full text-left px-3 py-1.5 text-xs font-medium flex items-center justify-between transition",
                          sortBy === opt.id
                            ? "bg-emerald-50 dark:bg-emerald-950/30 text-emerald-600 dark:text-emerald-400 font-semibold"
                            : "text-slate-600 dark:text-zinc-300 hover:bg-white dark:hover:bg-zinc-800/40"
                        )}
                      >
                        <span>{opt.label}</span>
                        {sortBy === opt.id && <Check size={12} className="stroke-[3px] text-emerald-500" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Powerful search input bar */}
            <div className="relative">
              <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none text-zinc-400 dark:text-slate-500">
                <Search size={13} />
              </span>
              <input
                type="text"
                placeholder="Search website..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-8.5 pr-7 py-1.5 text-xs bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 border border-slate-300 dark:border-zinc-800 rounded-xl focus:outline-none focus:ring-1 focus:ring-emerald-500 focus:border-emerald-500 text-slate-700 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 transition-all font-medium"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute inset-y-0 right-0 flex items-center pr-2.5 text-zinc-400 hover:text-slate-600 dark:hover:text-zinc-200 transition"
                  title="Clear search"
                >
                  <span className="text-sm font-semibold leading-none">×</span>
                </button>
              )}
            </div>

            {/* Select/Unselect All */}
            <button
              onClick={toggleSelectAll}
              className="flex items-center justify-center gap-2 px-3 py-1.5 bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 border border-slate-300 dark:border-zinc-800 rounded-xl hover:bg-white dark:hover:bg-zinc-800 text-xs font-semibold text-slate-600 dark:text-zinc-300 transition cursor-pointer w-full select-none shrink-0"
            >
              {isAllChecked ? (
                <>
                  <EyeOff size={13} className="text-zinc-400 shrink-0" />
                  Deselect All
                </>
              ) : (
                <>
                  <Eye size={13} className="text-emerald-500 shrink-0" />
                  Select All
                </>
              )}
            </button>
          </div>

          {/* List scroll panel */}
          <div className="flex-1 overflow-y-auto px-4 py-3 space-y-1.5 custom-scrollbar select-none">
            {filteredTargetSites.length === 0 ? (
              <div className="text-center py-8 text-zinc-400 dark:text-slate-500 text-xs font-medium">
                {searchQuery.trim() ? "No matching websites found" : "No recorded websites yet"}
              </div>
            ) : (
              filteredTargetSites.map((site) => {
                const isSelected = selectedSites[site] !== false;
                const isHighlighted = highlightedSite === site.toLowerCase();
                const color = getDeterministicColor(site);

                return (
                  <div
                    key={site}
                    className={cn(
                      "flex items-center gap-2.5 px-3 py-2 rounded-xl border transition cursor-pointer select-none text-xs group",
                      isSelected
                        ? isHighlighted
                          ? "bg-emerald-500/15 border-emerald-500/40 dark:bg-emerald-950/20 dark:border-emerald-800/40 text-slate-800 dark:text-zinc-50 ring-1 ring-emerald-500/30 font-semibold"
                          : "bg-white/80 border-slate-300/50 dark:bg-zinc-900/30 dark:border-zinc-800/40 text-slate-700 dark:text-zinc-200"
                        : "bg-transparent border-transparent text-zinc-400 hover:text-zinc-650 dark:hover:text-zinc-300"
                    )}
                    onClick={() => {
                      setHighlightedSite(prev => prev === site.toLowerCase() ? null : site.toLowerCase());
                    }}
                  >
                    {/* Checkbox color indicator box */}
                    <div
                      className="w-3.5 h-3.5 rounded-md flex-shrink-0 border flex items-center justify-center transition hover:scale-105 active:scale-95"
                      style={{
                        backgroundColor: isSelected ? color : 'transparent',
                        borderColor: isSelected ? 'transparent' : '#d4d4d8',
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleSiteCheckbox(site);
                      }}
                    >
                      {isSelected && (
                        <Check size={8} className="text-white fill-current font-black stroke-[3px]" />
                      )}
                    </div>

                    {/* Site favicon identifier with error recovery */}
                    <img
                      src={getFaviconUrl(site)}
                      alt=""
                      className="w-4 h-4 rounded-sm object-contain shrink-0"
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        (e.target as HTMLImageElement).src = getFallbackIconSvg(site);
                      }}
                    />

                    {/* Site hostname */}
                    <span className="truncate font-medium flex-1 group-hover:underline">
                      {site}
                    </span>

                    {/* Site duration badges based on sort timeframe */}
                    {siteUsageStats[site] && (
                      <span className={cn(
                        "text-[9px] font-mono font-bold px-1.5 py-0.5 rounded shrink-0",
                        isHighlighted
                          ? "bg-emerald-500/25 text-emerald-600 dark:text-emerald-400"
                          : "text-zinc-400 dark:text-slate-500 bg-slate-200 dark:bg-zinc-900/50"
                      )}>
                        {sortBy === 'alphabetical' || sortBy === 'daily'
                          ? formatTimeSpent(siteUsageStats[site].today)
                          : sortBy === 'weekly'
                            ? formatTimeSpent(siteUsageStats[site].weekly)
                            : formatTimeSpent(siteUsageStats[site].monthly)
                        }
                      </span>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </aside>

      </div>
    </div>
  );
}
