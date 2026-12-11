import { useNavigate, useLocation } from 'react-router-dom';
import React, { useState, useEffect } from 'react';
import { ChevronDown, ChevronLeft, Calendar, ChevronRight, BarChart3, Crown, Activity, PieChartIcon, Globe, UserPlus, EyeOff, Eye, Shield, Heart, Zap, Ban, UserMinus, LogOut, Hourglass, RotateCcw } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { PieChart, Pie, Cell, ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip as RechartsTooltip, AreaChart, Area, ReferenceLine } from 'recharts';
import { cn, isDomainMatch } from '../lib/utils';
import { CustomTooltip, Card, SiteIcon, Button } from './ui';
import { RatingTile } from './RatingTile';
import { dbService } from '../services/db';
import { IS_EXTENSION, FEATURE_FLAGS } from '../constants';
import { signIn, signOut, updateSharingPreferences, restrictFriend, unrestrictFriend, blockFriend, unblockFriend, removeFriend, getFriends, fetchLeaderboard, FIREBASE_ENABLED } from '../firebase';
import { Page, TrackedSite, UserProfile, Friend } from '../types';
import { User } from 'firebase/auth';

import { useAppContext } from '../contexts/AppContext';
import { useTranslation } from '../contexts/I18nContext';

export interface UsageStatsProps {
  // We keep empty props interface, but use context internally
}

export const UsageStats = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation();
  const { 
    rangeSites = [],
    trendData = [],
    effectiveGlobalStats,
    statsTab,
    setStatsTab,
    handlePrevPeriod,
    setIsDatePickerOpen,
    getPeriodText,
    handleNextPeriod,
    timeFilter,
    currentDateOffset,
    formatTime,
    wakingHourData = [],
    topSites = [],
    setActivePage,
    setLimitsTab,
    setSelectedSiteId,
    user,
    setUser,
    setIsInviteModalOpen,
    isSharingLoading,
    setIsSharingLoading,
    userProfile,
    setUserProfile,
    isAuthLoading,
    setIsAuthLoading,
    friendsLeaderboard = [],
    setFriendsLeaderboard,
    sites = [],
    setSites,
    rules = [],
    setRules,
    totalTimeToday = 0,
    isPremium,
    setShowPremiumModal,
    shouldFlickerInvite,
    setShouldFlickerInvite,
   } = useAppContext() as any;

  const [isStatsDropdownOpen, setIsStatsDropdownOpen] = useState(false);
  const [graphType, setGraphType] = useState<'Distribution' | 'Bar'>(() => {
    try {
      const saved = typeof window !== 'undefined' ? localStorage.getItem('preferredGraphType') : null;
      if (saved === 'Bar' || saved === 'Distribution') {
        return saved;
      }
    } catch (e) {}
    return 'Distribution';
  });

  const handleGraphTypeChange = (type: 'Distribution' | 'Bar') => {
    setGraphType(type);
    try {
      localStorage.setItem('preferredGraphType', type);
    } catch (e) {}
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ preferredGraphType: type });
    }
  };

  useEffect(() => {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.get(['preferredGraphType'], (result) => {
        if (result && (result.preferredGraphType === 'Bar' || result.preferredGraphType === 'Distribution')) {
          setGraphType(result.preferredGraphType);
        }
      });
    }
  }, []);
  const [isChartReady, setIsChartReady] = useState(false);
  const [isFlickering, setIsFlickering] = useState(false);

  useEffect(() => {
    if (shouldFlickerInvite) {
      setIsFlickering(true);
      const timer = setTimeout(() => {
        setIsFlickering(false);
        setShouldFlickerInvite(false);
      }, 4000);
      return () => clearTimeout(timer);
    }
  }, [shouldFlickerInvite, setShouldFlickerInvite]);
  const [isFetchingFriends, setIsFetchingFriends] = useState(false);
  const [hoveredPie, setHoveredPie] = useState<{name: string, value: number, icon?: string} | null>(null);

  useEffect(() => {
    // Delay chart rendering to ensure parent container has settled
    const timer = setTimeout(() => setIsChartReady(true), 400);
    return () => clearTimeout(timer);
  }, []);

  // Fetch Leaderboard when entering tab
  useEffect(() => {
    if (statsTab === 'Friends' && user && FIREBASE_ENABLED) {
       // Load cached data first
       dbService.getFriends().then(cached => {
         if (cached && cached.length > 0) {
           setFriendsLeaderboard(cached as Friend[]);
         }
       });

       // Fetch fresh data
       setIsFetchingFriends(true);
       getFriends().then(async (friendUids) => {
          const board = await fetchLeaderboard(friendUids, Boolean(isPremium));
          setFriendsLeaderboard(board as Friend[]);
          // Cache to IndexedDB
          await dbService.saveFriends(board as Friend[]);
       }).catch(console.error)
       .finally(() => {
          setIsFetchingFriends(false);
       });
    }
  }, [statsTab, user, userProfile?.sharingPreferences?.isPublic, setFriendsLeaderboard]);

const totalSpent = (rangeSites || [])
  .filter(s => s.domain !== 'Short Videos')
  .reduce((acc, s) => acc + (Number(s.time) || 0), 0);


const chartData = trendData.map(d => ({ 
  name: d.name, 
  value: Number(d.minutes) || 0 
}));

const activeChartData = React.useMemo(() => {
  if (timeFilter === 'Today') {
    return (wakingHourData || []).map((d: any) => ({
      name: d.name,
      value: d.time
    }));
  } else {
    return (trendData || []).map((d: any) => ({
      name: d.name,
      value: Number(d.minutes) || 0
    }));
  }
}, [timeFilter, wakingHourData, trendData]);

const chartMax = React.useMemo(() => {
  if (activeChartData.length === 0) return 60;
  const max = Math.max(...activeChartData.map(d => d.value));
  return max > 0 ? max : 60;
}, [activeChartData]);

const chartAvg = React.useMemo(() => {
  if (activeChartData.length === 0) return 0;
  const sum = activeChartData.reduce((acc, d) => acc + d.value, 0);
  return sum / activeChartData.length;
}, [activeChartData]);

const barSize = React.useMemo(() => {
  switch (timeFilter) {
    case 'Today':
      return 12;
    case 'Week':
      return 24;
    case 'Month':
      return 4;
    default:
      return 8;
  }
}, [timeFilter]);

const formatYAxisTick = (value: number) => {
  if (value === 0) return '0';
  if (value >= 60) {
    const hours = value / 60;
    const formattedHours = hours.toFixed(1).replace(/\.0$/, '');
    return `${formattedHours}h`;
  }
  return `${Math.round(value)}m`;
};

const formatXAxisTick = (value: string) => {
  if (timeFilter === 'Month') {
    const dayNum = parseInt(value, 10);
    if (isNaN(dayNum)) return value;
    const ticks = [1, 4, 7, 10, 13, 16, 19, 22, 25, 28];
    const lastDay = activeChartData.length;
    if (ticks.includes(dayNum) || dayNum === lastDay) {
      return value;
    }
    return '';
  }
  return value;
};

const avgValue = chartData.length > 0 
  ? (chartData || []).reduce((acc, curr) => acc + curr.value, 0) / chartData.length 
  : 0;

const maxValue = chartData.length > 0
  ? Math.max(...chartData.map(d => d.value))
  : 0;

const globalPieData = effectiveGlobalStats ? [
  { name: 'Usage', value: effectiveGlobalStats.totalSeconds || 0, color: '#10b981' },
] : [];

const friendsData = IS_EXTENSION ? [] : [
  { name: 'Alex', timeSpent: 15300, avatar: 'https://i.pravatar.cc/150?u=alex' }, // 4h 15m
  { name: 'Jordan', timeSpent: 12960, avatar: 'https://i.pravatar.cc/150?u=jordan' }, // 3h 36m
  { name: 'Taylor', timeSpent: 16920, avatar: 'https://i.pravatar.cc/150?u=taylor' }, // 4h 42m
  { name: 'Morgan', timeSpent: 12240, avatar: 'https://i.pravatar.cc/150?u=morgan' }, // 3h 24m
].sort((a, b) => b.timeSpent - a.timeSpent);

return (
  <div className="space-y-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
    <div className="flex items-center gap-2">
      {/* Stats Tab Dropdown */}
      <div className="relative">
        <button 
          onClick={() => setIsStatsDropdownOpen(!isStatsDropdownOpen)}
          className="flex items-center gap-2 px-4 py-2.5 bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 rounded-2xl shadow-sm border border-slate-200 dark:border-zinc-800 text-sm font-bold transition-all hover:bg-white dark:hover:bg-zinc-800"
        >
          <span>{statsTab === 'Personal' ? (t('personalTab') || 'Personal') : statsTab === 'Friends' ? (t('friendsTab') || 'Friends') : (t('globalTab') || 'Global')}</span>
          <ChevronDown size={14} className={cn("transition-transform duration-200", isStatsDropdownOpen && "rotate-180")} />
        </button>

        <AnimatePresence>
          {isStatsDropdownOpen && (
            <>
              <div 
                className="fixed inset-0 z-10" 
                onClick={() => setIsStatsDropdownOpen(false)} 
              />
              <motion.div 
                initial={{ opacity: 0, y: 10, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 10, scale: 0.95 }}
                className="absolute top-full left-0 mt-2 w-40 bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 rounded-2xl shadow-xl border border-slate-200 dark:border-zinc-800 p-1 z-20 overflow-hidden"
              >
                {(['Personal', 'Friends', 'Global'] as const).map(tab => (
                  <button
                    key={tab}
                    onClick={() => {
                      setStatsTab(tab);
                      setIsStatsDropdownOpen(false);
                    }}
                    className={cn(
                      "w-full text-left px-4 py-2 text-sm font-bold rounded-xl transition-all",
                      statsTab === tab 
                        ? "bg-emerald-500 text-white" 
                        : "text-slate-500 hover:bg-white dark:hover:bg-zinc-800 hover:text-slate-800 dark:hover:text-zinc-100"
                    )}
                  >
                    {tab === 'Personal' ? (t('personalTab') || 'Personal') : tab === 'Friends' ? (t('friendsTab') || 'Friends') : (t('globalTab') || 'Global')}</button>
                ))}
              </motion.div>
            </>
          )}
        </AnimatePresence>
      </div>

      {/* Time Navigation */}
      <div className="flex-1 flex items-center justify-between bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 rounded-2xl p-1 shadow-sm border border-slate-200 dark:border-zinc-800">
        <button 
          onClick={handlePrevPeriod}
          className="p-2 text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-100 hover:bg-white dark:hover:bg-zinc-800 rounded-xl transition-colors"
        >
          <ChevronLeft size={18} />
        </button>
        
        <button 
          onClick={() => setIsDatePickerOpen(true)}
          className="flex items-center gap-2 px-2 py-1.5 hover:bg-white dark:hover:bg-zinc-800 rounded-xl transition-colors flex-1 justify-center"
        >
          <Calendar size={14} className="text-emerald-500" />
          <span className="text-xs font-bold tracking-tight whitespace-nowrap">{getPeriodText()}</span>
        </button>

        <button 
          onClick={handleNextPeriod}
          disabled={timeFilter !== 'Custom' && currentDateOffset >= 0}
          className="p-2 text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-100 hover:bg-white dark:hover:bg-zinc-800 rounded-xl transition-colors disabled:opacity-30 disabled:hover:bg-transparent"
        >
          <ChevronRight size={18} />
        </button>
      </div>
    </div>

    {statsTab === 'Personal' && (
      <div className="space-y-4 animate-in fade-in duration-300">
        {/* Activity Chart & Total Usage */}
        <Card className="p-6 pb-4 space-y-1">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-xs font-bold text-zinc-400 uppercase tracking-widest mb-1">
                {t("usageOverview")}
              </h3>
              <div className="text-3xl font-black tracking-tight">{formatTime(totalSpent)}</div>
            </div>
            <div className="text-right flex items-center gap-1 bg-slate-200 dark:bg-zinc-800 p-1 rounded-xl">
              <button 
                onClick={() => handleGraphTypeChange('Bar')}
                className={cn(
                  "p-1.5 rounded-lg transition-all",
                  graphType === 'Bar' ? "bg-white dark:bg-zinc-700 text-emerald-500 shadow-sm" : "text-zinc-400 hover:text-slate-600"
                )}
                title={t('activeHours')}
              >
                <BarChart3 size={14} />
              </button>
              <button 
                onClick={() => handleGraphTypeChange('Distribution')}
                className={cn(
                  "p-1.5 rounded-lg transition-all",
                  graphType === 'Distribution' ? "bg-white dark:bg-zinc-700 text-emerald-500 shadow-sm" : "text-zinc-400 hover:text-slate-600"
                )}
                title={t('distributionPie')}
              >
                <PieChartIcon size={14} />
              </button>
              <button 
                onClick={() => {
                  if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
                    chrome.tabs.create({ url: chrome.runtime.getURL('index.html#/timeline') });
                    window.close();
                  } else {
                    window.open('#/timeline', '_blank');
                  }
                }}
                className="p-1.5 rounded-lg transition-all text-zinc-400 hover:text-emerald-500 hover:bg-slate-300/50 dark:hover:bg-zinc-800"
                title="View Usage Timeline"
              >
                <Calendar size={14} />
              </button>
            </div>
          </div>

          <div className="h-48 w-full relative" style={{ height: 192 }}>
            {isChartReady && totalSpent > 0 && statsTab === 'Personal' ? (
              <ResponsiveContainer 
                key={`${statsTab}-${graphType}-${timeFilter}`} 
                width="100%" 
                height={192}
                debounce={50}
              >
                {graphType === 'Distribution' ? (
                  <PieChart onMouseLeave={() => setHoveredPie(null)}>
                    <Pie
                      data={rangeSites
                        .map(s => ({ 
                          name: s.domain, 
                          value: Number(s.time) || 0,
                          icon: s.icon 
                        }))
                      }
                      cx="50%"
                      cy="50%"
                      innerRadius={60}
                      outerRadius={80}
                      paddingAngle={5}
                      dataKey="value"
                      onMouseEnter={(_, index) => {
                        const s = rangeSites[index];
                        if (s) setHoveredPie({ name: s.domain, value: Number(s.time) || 0, icon: s.icon });
                      }}
                      onMouseLeave={() => setHoveredPie(null)}
                    >
                      {rangeSites.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={['#10b981', '#3b82f6', '#f59e0b', '#ef4444', '#8b5cf6'][index % 5]} />
                      ))}
                    </Pie>
                  </PieChart>
                ) : (
                  <BarChart 
                    data={activeChartData} 
                    margin={{ top: 15, right: 10, left: -10, bottom: 0 }}
                  >
                    <XAxis 
                      dataKey="name" 
                      axisLine={false} 
                      tickLine={false} 
                      tick={{ fontSize: 9, fill: '#94a3b8' }} 
                      interval={timeFilter === 'Month' ? 0 : timeFilter === 'Week' ? 0 : 'preserveStartEnd'}
                      tickFormatter={formatXAxisTick}
                    />
                    <YAxis 
                      axisLine={false} 
                      tickLine={false} 
                      tick={{ fontSize: 9, fill: '#94a3b8' }} 
                      tickFormatter={formatYAxisTick}
                      width={40}
                      domain={[0, chartMax / 0.95]}
                      allowDataOverflow={true}
                    />
                    <RechartsTooltip cursor={{ fill: 'transparent' }} content={<CustomTooltip />} />
                    {chartAvg > 0 && (
                      <ReferenceLine 
                        y={chartAvg} 
                        stroke="#10b981" 
                        strokeDasharray="4 4" 
                        strokeWidth={1.5}
                        label={(props: any) => {
                          const viewBox = props.viewBox || props;
                          if (!viewBox) return null;
                          const { x, y, width } = viewBox;
                          return (
                            <text
                              x={(x || 0) + (width || 0) - 4}
                              y={(y || props.y || 0) - 6}
                              fill="#10b981"
                              fontSize={9}
                              fontWeight="bold"
                              textAnchor="end"
                            >
                              Avg: {formatYAxisTick(chartAvg)}
                            </text>
                          );
                        }} 
                      />
                    )}
                    <Bar dataKey="value" fill="#10b981" radius={[4, 4, 0, 0]} barSize={barSize} />
                  </BarChart>
                )}
              </ResponsiveContainer>
            ) : (
            <div className="flex flex-col items-center justify-center h-full space-y-2">
              <div className="w-12 h-12 bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 rounded-full flex items-center justify-center mx-auto text-zinc-300">
                <PieChartIcon size={20} />
              </div>
              <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest">{t('noActivityData')}</p>
            </div>
          )}
          
          {isChartReady && totalSpent > 0 && statsTab === 'Personal' && graphType === 'Distribution' && hoveredPie && (
            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center">
              {hoveredPie.icon && (
                <div className="mb-1 mt-[-10px]">
                  <SiteIcon domain={hoveredPie.name} icon={hoveredPie.icon} size={20} />
                </div>
              )}
              <span className="text-[10px] font-bold text-slate-500 uppercase tracking-widest truncate w-24 px-1 leading-tight">{hoveredPie.name}</span>
              <span className="text-sm font-black text-slate-800 dark:text-zinc-100 leading-tight">{formatTime(hoveredPie.value)}</span>
            </div>
          )}
          </div>
        </Card>

        {FEATURE_FLAGS.ENABLE_RATING_TILE && <RatingTile />}

        {/* Top Sites */}
        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <h3 className="text-sm font-bold text-slate-500 uppercase tracking-wider">{t('websiteUsage')}</h3>
            {FEATURE_FLAGS.ENABLE_USAGE_LIMITS && topSites.length > 0 && (
              <button onClick={() => { navigate('/limits'); setLimitsTab('Sites'); }} className="text-xs font-semibold text-emerald-600 hover:underline">{t('manageAll')}</button>
            )}
          </div>
          {topSites.length > 0 ? topSites.map(site => {
            const originalSite = sites.find((s: any) => s.domain === (site.domain === 'Short Videos' ? '__short-videos__' : site.domain));
            const targetDomain = originalSite?.domain || site.domain;
            const isBlocked = originalSite?.isPermanentlyBlocked || rules.some((r: any) => r.isEnabled && r.methods?.blockNow && r.websites.some((w: string) => isDomainMatch(w, targetDomain)));
            const hasLimit = originalSite?.dailyLimit != null || rules.some((r: any) => r.isEnabled && (r.methods?.dailyLimits || r.methods?.manualSessionTimer || r.methods?.sessionLimit) && r.websites.some((w: string) => isDomainMatch(w, targetDomain)));
            
            return (
            <Card 
              key={site.id} 
              className="flex items-center justify-between p-3 py-2 hover:bg-white dark:hover:bg-zinc-800/50 transition-colors cursor-pointer group"
              onClick={() => {
                setSelectedSiteId(site.id);
              }}
            >
              <div className="flex items-center gap-3 flex-1 min-w-0 pr-2">
                <div className="w-10 h-10 rounded-xl bg-slate-200 dark:bg-zinc-800 flex items-center justify-center p-2 relative flex-shrink-0">
                   <SiteIcon domain={site.domain} icon={site.cachedIcon || site.icon} size={20} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="font-bold text-slate-800 dark:text-zinc-100 flex items-center gap-1.5 min-w-0">
                    <span className="truncate">{site.domain}</span>
                    {isBlocked && <Ban size={12} className="text-red-500 flex-shrink-0" strokeWidth={3} />}
                    {hasLimit && <Hourglass size={12} className="text-amber-500 flex-shrink-0" strokeWidth={3} />}
                  </div>
                  {site.domain === 'Short Videos' && originalSite?.shortVideosCount !== undefined && (
                    <div className="text-[11px] font-semibold text-rose-500 dark:text-rose-400 mt-0.5 truncate">
                      {originalSite.shortVideosCount} {originalSite.shortVideosCount === 1 ? 'video' : 'videos'} watched
                    </div>
                  )}
                </div>
              </div>
              <div className="text-right flex flex-col items-end justify-center gap-1 shrink-0 pl-2">
                {/* Time Display (visible by default, hidden on hover) */}
                <div className="font-bold text-slate-800 dark:text-zinc-100 group-hover:hidden block">
                  {formatTime(site.time)}
                </div>

                {/* Quick Actions Container (hidden by default, flex on hover) */}
                <div 
                  className="hidden group-hover:flex items-center gap-1.5 animate-in fade-in duration-200"
                  onClick={(e) => e.stopPropagation()}
                >
                  {/* Block Icon Button */}
                  <button
                    onClick={async (e) => {
                      e.stopPropagation();
                      const quickBlocksRule = rules.find((r: any) => r.id === 'quick-blocks');
                      if (quickBlocksRule) {
                        const isCurrentlyBlocked = quickBlocksRule.websites.includes(targetDomain);
                        const newWebsites = isCurrentlyBlocked 
                          ? quickBlocksRule.websites.filter((w: string) => w !== targetDomain) 
                          : [...quickBlocksRule.websites, targetDomain];
                        const updatedRule = { ...quickBlocksRule, websites: newWebsites };
                        setRules((prev: any[]) => prev.map((r: any) => r.id === 'quick-blocks' ? updatedRule : r));
                        await dbService.saveRule(updatedRule);
                      } else {
                        const newRule = {
                          id: 'quick-blocks',
                          name: 'Quick Blocks',
                          isEnabled: true,
                          websites: [targetDomain],
                          isSystem: true,
                          methods: { blockNow: true },
                          behavior: { showOverlay: true },
                          sharedPool: false
                        };
                        setRules((prev: any[]) => [...prev, newRule]);
                        await dbService.saveRule(newRule);
                      }
                    }}
                    title={rules.find(r => r.id === 'quick-blocks')?.websites.includes(targetDomain) ? "Remove from Quick Blocks" : "Add to Quick Blocks"}
                    className={cn(
                      "p-1.5 rounded-lg transition-colors",
                      rules.find(r => r.id === 'quick-blocks')?.websites.includes(targetDomain)
                        ? "text-rose-600 bg-rose-50 dark:bg-rose-500/10 hover:bg-rose-100 dark:hover:bg-rose-500/20"
                        : "text-zinc-400 hover:text-rose-500 hover:bg-slate-200 dark:hover:bg-zinc-800"
                    )}
                  >
                    <Ban size={14} />
                  </button>

                  {/* Set Limit Icon Button */}
                  <button
                    onClick={async (e) => {
                      e.stopPropagation();
                      const quickLimitsRule = rules.find((r: any) => r.id === 'quick-limits');
                      if (quickLimitsRule) {
                        const isCurrentlyLimited = quickLimitsRule.websites.includes(targetDomain);
                        const newWebsites = isCurrentlyLimited 
                          ? quickLimitsRule.websites.filter((w: string) => w !== targetDomain) 
                          : [...quickLimitsRule.websites, targetDomain];
                        const updatedRule = { ...quickLimitsRule, websites: newWebsites };
                        setRules((prev: any[]) => prev.map((r: any) => r.id === 'quick-limits' ? updatedRule : r));
                        await dbService.saveRule(updatedRule);
                      } else {
                        const newRule = {
                          id: 'quick-limits',
                          name: 'Daily Limits',
                          isEnabled: true,
                          websites: [targetDomain],
                          isSystem: true,
                          methods: { manualSessionTimer: true },
                          behavior: { showOverlay: true },
                          sharedPool: false
                        };
                        setRules((prev: any[]) => [...prev, newRule]);
                        await dbService.saveRule(newRule);
                      }
                    }}
                    title={rules.find(r => r.id === 'quick-limits')?.websites.includes(targetDomain) ? "Remove Daily Limit" : "Add to Daily Limits"}
                    className={cn(
                      "p-1.5 rounded-lg transition-colors",
                      rules.find(r => r.id === 'quick-limits')?.websites.includes(targetDomain)
                        ? "text-amber-600 bg-amber-50 dark:bg-amber-500/10 hover:bg-amber-100 dark:hover:bg-amber-500/20"
                        : "text-zinc-400 hover:text-amber-500 hover:bg-slate-200 dark:hover:bg-zinc-800"
                    )}
                  >
                    <Hourglass size={14} />
                  </button>

                  {/* Clear Usage Button */}
                  <button
                    onClick={async (e) => {
                      e.stopPropagation();
                      if (confirm(`Are you sure you want to clear today's usage stats for ${site.domain}?`)) {
                        const originalSite = sites.find((s: any) => s.domain === site.domain);
                        if (originalSite) {
                          setSites((prev: any[]) => prev.map((s: any) => s.id === originalSite.id ? { ...s, timeSpentToday: 0, hourlyUsage: {} } : s));
                          await dbService.patchSite(originalSite.id, {
                            timeSpentToday: 0,
                            hourlyUsage: {}
                          });
                        }
                      }
                    }}
                    title="Clear Today's Usage"
                    className="p-1.5 rounded-lg text-zinc-400 hover:text-emerald-600 hover:bg-slate-200 dark:hover:bg-zinc-800 transition-colors"
                  >
                    <RotateCcw size={14} />
                  </button>
                </div>
              </div>
            </Card>
            );
          }) : (
            <Card className="p-8 text-center border-dashed border-2 border-slate-200 dark:border-zinc-800 bg-transparent">
              <div className="w-12 h-12 bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 rounded-2xl flex items-center justify-center mx-auto mb-4 text-zinc-300">
                <Globe size={24} />
              </div>
              <h4 className="font-bold text-slate-800 dark:text-zinc-100 mb-1">{t('noSitesTracked')}</h4>
              <p className="text-xs text-slate-500 max-w-xs mx-auto">{t('exploreWebDesc')}</p>
            </Card>
          )}
        </div>
      </div>
    )}

    {statsTab === 'Friends' && (
      <div className="space-y-4 animate-in fade-in duration-300">
        
        <div className="flex gap-2">
          <button 
            onClick={() => {
              if (!user) {
                signIn().catch(console.error);
                return;
              }
              const actualFriendsCount = (friendsLeaderboard || []).filter(f => !f.isMe).length;
              if (!isPremium && actualFriendsCount >= 10) {
                navigate('/premium');
                return;
              }
              if (isPremium && actualFriendsCount >= 150) {
                alert("You have reached the maximum limit of 150 friends.");
                return;
              }
              setIsInviteModalOpen(true);
            }}
            className={cn(
              (!isPremium && (friendsLeaderboard || []).filter(f => !f.isMe).length >= 10)
                ? "flex-1 flex items-center justify-center gap-2 py-3 rounded-2xl font-bold text-[11px] uppercase tracking-wider shadow-md hover:shadow-lg transition-all active:scale-95 relative border border-amber-400 dark:border-amber-500 bg-amber-50 dark:bg-amber-500/10 hover:bg-amber-100 dark:hover:bg-amber-500/20 text-amber-950 dark:text-amber-200"
                : "flex-1 flex items-center justify-center gap-2 py-3 bg-zinc-900 dark:bg-white text-white dark:text-slate-800 rounded-2xl font-bold text-[11px] uppercase tracking-wider shadow-md hover:shadow-lg transition-all active:scale-95 relative",
              isFlickering && "ring-4 ring-emerald-500/70 dark:ring-emerald-400/80 animate-pulse scale-105 shadow-[0_0_20px_rgba(16,185,129,0.5)] z-10 duration-300"
            )}
          >
            <UserPlus size={16} />
            <span>{t('invite')}</span>
            {!isPremium && (friendsLeaderboard || []).filter(f => !f.isMe).length >= 10 && (
              <span className="absolute -top-2 -right-2 text-[16px] leading-none select-none">✨</span>
            )}
          </button>
          <button
            onClick={async () => {
              setIsSharingLoading(true);
              try {
                const next = !(userProfile?.sharingPreferences?.isPublic ?? true);
                await updateSharingPreferences(userProfile?.sharingPreferences?.shareTopSite ?? true, next);
                if (userProfile) {
                  setUserProfile({ ...userProfile, sharingPreferences: { ...userProfile.sharingPreferences, isPublic: next } });
                }
              } finally {
                setIsSharingLoading(false);
              }
            }}
            disabled={isSharingLoading}
            className={cn(
              "flex-1 flex items-center justify-center gap-2 py-3 rounded-2xl font-bold text-[11px] uppercase tracking-wider transition-all disabled:opacity-50",
              userProfile?.sharingPreferences?.isPublic 
                ? "bg-slate-200 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400 hover:bg-slate-300 dark:hover:bg-zinc-700"
                : "bg-emerald-50 dark:bg-emerald-900/20 text-emerald-600 hover:bg-emerald-100 dark:hover:bg-emerald-900/40" 
            )}
          >
            {isSharingLoading ? (
              <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin"></div>
            ) : userProfile?.sharingPreferences?.isPublic ? <EyeOff size={16} /> : <Eye size={16} />}
            <span>{isSharingLoading ? t('updating') : (userProfile?.sharingPreferences?.isPublic ? t('goPrivate') : t('goPublic'))}</span>
          </button>
        </div>

        <div className="space-y-2">
          {!user ? (
            <div className="text-center py-8 px-4 bg-white shadow-sm dark:shadow-none dark:bg-zinc-800/30 rounded-3xl border border-dashed border-slate-300 dark:border-zinc-700">
              <p className="text-xs text-slate-500 mb-6">{t('accountabilityHack')}</p>
              <button
                onClick={async () => {
                  setIsAuthLoading(true);
                  try {
                    await signIn();
                  } finally {
                    setIsAuthLoading(false);
                  }
                }}
                disabled={isAuthLoading}
                className="flex justify-center items-center gap-3 bg-white dark:bg-black hover:bg-white dark:hover:bg-zinc-900 border border-slate-300 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 mx-auto px-5 py-2.5 rounded-full font-bold text-sm transition-all shadow-sm active:scale-95 disabled:opacity-70"
              >
                {isAuthLoading ? (
                  <div className="w-4 h-4 border-2 border-zinc-800 dark:border-slate-300 border-t-transparent rounded-full animate-spin"></div>
                ) : (
                  <svg className="w-4 h-4" viewBox="0 0 24 24">
                    <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4" />
                    <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
                    <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
                    <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
                  </svg>
                )}
                {isAuthLoading ? 'Connecting...' : 'Continue with Google'}
              </button>
            </div>
          ) : isFetchingFriends && friendsLeaderboard.length === 0 ? (
            <div className="text-center py-8">
              <div className="w-6 h-6 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin mx-auto mb-3"></div>
              <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest">{t('syncing')}</p>
            </div>
          ) : (!userProfile?.sharingPreferences?.isPublic && !isPremium) ? (
            <div className="text-center py-10 px-6 bg-white shadow-sm dark:shadow-none dark:bg-zinc-800/30 rounded-3xl border border-dashed border-slate-300 dark:border-zinc-700">
              <Shield size={24} className="mx-auto mb-3 text-zinc-400" />
              <h4 className="text-sm font-bold text-slate-800 dark:text-zinc-100 mb-2">{t('privateModeActive')}</h4>
              <p className="text-[11px] text-slate-500 leading-relaxed mb-4">
                {t('privateModeFriendsNotice') || "In Private Mode, your stats aren't shared..."}
              </p>
              <div className="flex flex-col gap-2 max-w-[200px] mx-auto">
              <Button 
                variant="outline" 
                size="sm" 
                className="w-full text-[10px] border-emerald-500/30 text-emerald-600 hover:bg-emerald-500/10 disabled:opacity-50"
                disabled={isSharingLoading}
                onClick={async () => {
                  setIsSharingLoading(true);
                  try {
                    await updateSharingPreferences(userProfile?.sharingPreferences?.shareTopSite ?? true, true);
                    if (userProfile) {
                      setUserProfile({ ...userProfile, sharingPreferences: { ...userProfile.sharingPreferences, isPublic: true } });
                    }
                  } finally {
                    setIsSharingLoading(false);
                  }
                }}
              >
                {isSharingLoading ? (
                  <div className="w-3 h-3 border-2 border-emerald-600 border-t-transparent rounded-full animate-spin mr-2"></div>
                ) : null}
                {isSharingLoading ? t('updating') : t('goPublicToAccess')}
              </Button>
                <Button 
                  variant="primary" 
                  size="sm"
                  className="w-full bg-amber-500 hover:bg-amber-600 text-white border-none shadow-lg shadow-amber-500/20 px-2"
                  onClick={() => setShowPremiumModal(true)}
                >
                  <Crown size={14} className="mr-2 shrink-0" />
                  <span className="truncate">{t('upgradeToPremium')}</span>
                </Button>
              </div>
            </div>
          ) : friendsLeaderboard.length === 0 ? (
            <div className="text-center py-10 opacity-70">
              <Heart size={24} className="mx-auto mb-3 text-zinc-300" />
              <p className="text-[11px] text-slate-500">{t('addFriendsToCompete')}</p>
            </div>
          ) : (
            friendsLeaderboard.map((friend, idx) => {
              const fh = Math.floor(friend.totalFocusTime / 60);
              const fm = friend.totalFocusTime % 60;
              const totalStr = fh > 0 ? `${fh}hr ${fm}min` : `${fm}min`;
              
              const dh = Math.floor((friend.deepWorkMinutes || 0) / 60);
              const dm = (friend.deepWorkMinutes || 0) % 60;
              const deepStr = dh > 0 ? `${dh}hr ${dm}min` : `${dm}min`;

              return (
              <Card key={friend.uid} className={cn(
                "group relative flex items-center justify-between p-3 transition-all",
                friend.isMe ? "bg-emerald-500/5 border-emerald-500/30 shadow-none" : "hover:bg-white dark:hover:bg-zinc-800/50",
                friend.status === 'blocked' && "opacity-50 grayscale"
              )}>
                <div className="flex items-center gap-3 flex-1 min-w-0">
                  <img src={friend.photoURL || 'https://www.gravatar.com/avatar/?d=mp'} alt={friend.displayName} className="w-10 h-10 rounded-full border border-slate-200 dark:border-zinc-700 flex-shrink-0" referrerPolicy="no-referrer" />
                  <div className="flex-1 min-w-0 pr-2">
                    <div className="flex items-center gap-1.5 mb-1">
                      <div className={cn("text-sm font-bold truncate", friend.isMe ? "text-emerald-600 dark:text-emerald-400" : "text-slate-800 dark:text-zinc-100")}>
                        {friend.displayName}
                      </div>
                      {friend.isMe && <Zap size={12} className="text-emerald-500 flex-shrink-0" fill="currentColor" />}
                      {friend.status === 'restricted' && <EyeOff size={10} className="text-yellow-500 flex-shrink-0" />}
                      {friend.status === 'blocked' && <Ban size={10} className="text-red-500 flex-shrink-0" />}
                    </div>
                    <div className="text-xs text-slate-500 truncate tracking-wide">
                      {(friend.status === 'restricted' || friend.status === 'blocked') && !friend.isMe ? (
                         <span className="italic capitalize">{friend.status}</span>
                      ) : (
                         <><span className="font-semibold text-emerald-600 dark:text-emerald-400">{deepStr}</span> focus <span className="opacity-40 mx-1.5">•</span> {friend.friendCount || 0} friends</>
                      )}
                    </div>
                  </div>
                </div>
                
                <div className="flex flex-shrink-0 items-center justify-end min-w-[90px] pl-2">
                  <div className={cn("text-[15px] font-black transition-all", !friend.isMe && "group-hover:hidden", friend.isMe ? "text-emerald-600 dark:text-emerald-400" : "text-slate-800 dark:text-zinc-100")}>
                    {friend.status !== 'active' && !friend.isMe ? '-' : totalStr}
                  </div>

                  {!friend.isMe && (
                    <div className="hidden group-hover:flex items-center gap-0.5 animate-in fade-in zoom-in-95 duration-200">
                      <button 
                        onClick={async (e) => {
                          e.stopPropagation();
                          const isRestricted = friend.status === 'restricted';
                          const newStatus = isRestricted ? 'active' : 'restricted';
                          
                          if (navigator.onLine) {
                            if (isRestricted) await unrestrictFriend(friend.uid);
                            else await restrictFriend(friend.uid);
                          } else {
                            await dbService.queueFriendAction({ type: isRestricted ? 'UNRESTRICT' : 'RESTRICT', uid: friend.uid });
                          }
                        
                          const updatedFriend = { ...friend, status: newStatus, totalFocusTime: 0, deepWorkMinutes: 0 };
                          await dbService.updateFriend(updatedFriend);
                          setFriendsLeaderboard(prev => prev.map(f => f.uid === friend.uid ? updatedFriend : f));
                        }}
                        title={friend.status === 'restricted' ? "Unrestrict" : "Restrict"}
                        className="p-1.5 rounded-lg text-yellow-500 hover:text-yellow-600 hover:bg-yellow-100 dark:hover:bg-yellow-500/20 transition-colors"
                      >
                        {friend.status === 'restricted' ? <Eye size={16} /> : <EyeOff size={16} />}
                      </button>
                      
                      <button 
                        onClick={async (e) => {
                          e.stopPropagation();
                          const isBlocked = friend.status === 'blocked';
                          const newStatus = isBlocked ? 'active' : 'blocked';
                          
                          if (navigator.onLine) {
                            if (isBlocked) await unblockFriend(friend.uid);
                            else await blockFriend(friend.uid);
                          } else {
                            await dbService.queueFriendAction({ type: isBlocked ? 'UNBLOCK' : 'BLOCK', uid: friend.uid });
                          }
                        
                          const updatedFriend = { ...friend, status: newStatus, totalFocusTime: 0, deepWorkMinutes: 0 };
                          await dbService.updateFriend(updatedFriend);
                          setFriendsLeaderboard(prev => prev.map(f => f.uid === friend.uid ? updatedFriend : f));
                        }}
                        title={friend.status === 'blocked' ? "Unblock" : "Block"}
                        className={cn(
                          "p-1.5 rounded-lg transition-colors border",
                          friend.status === 'blocked' 
                            ? "text-zinc-400 hover:text-slate-500 hover:bg-slate-200 dark:hover:bg-zinc-800 border-slate-300 dark:border-zinc-700" 
                            : "text-red-400 hover:text-red-500 hover:bg-red-50 dark:text-red-500 border-transparent dark:hover:bg-red-500/20"
                        )}
                      >
                        <Ban size={16} />
                      </button>

                      <button 
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (navigator.onLine) {
                            await removeFriend(friend.uid);
                          } else {
                            await dbService.queueFriendAction({ type: 'REMOVE', uid: friend.uid });
                          }
                          await dbService.deleteFriend(friend.uid);
                          setFriendsLeaderboard(prev => prev.filter(f => f.uid !== friend.uid));
                        }}
                        title={t("removeTitle") || "Remove"}
                        className="p-1.5 rounded-lg text-zinc-400 hover:text-slate-600 hover:bg-slate-300 dark:hover:text-zinc-300 dark:hover:bg-zinc-700 transition-colors border border-transparent"
                      >
                        <UserMinus size={16} />
                      </button>
                    </div>
                  )}
                </div>
              </Card>
            )})
          )}
        </div>
        
        {user && (
          <div className="pt-2 flex justify-center">
            <button
              onClick={async () => {
                setIsAuthLoading(true);
                try {
                  await signOut();
                  setUser(null);
                  setUserProfile(null);
                } finally {
                  setIsAuthLoading(false);
                }
              }}
              disabled={isAuthLoading}
              className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-rose-500 hover:text-rose-600 transition-colors disabled:opacity-50"
            >
              {isAuthLoading ? (
                <div className="w-3 h-3 border-2 border-rose-500 border-t-transparent rounded-full animate-spin"></div>
              ) : <LogOut size={12} />}
              <span>{isAuthLoading ? 'Signing out...' : 'Sign Out'}</span>
            </button>
          </div>
        )}
      </div>
    )}

    {statsTab === 'Global' && (
      <div className="space-y-6 animate-in fade-in duration-300">
        <div className="grid grid-cols-2 gap-4">
          <Card className="p-4 text-center border-emerald-100 dark:border-emerald-900/30">
            <div className="text-3xl font-black text-emerald-500">
              {effectiveGlobalStats ? Math.round((effectiveGlobalStats.totalSeconds || 0) / 3600).toLocaleString() : '...'}
            </div>
            <div className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest mt-1">{t('totalCommunityHours')}</div>
          </Card>
          <Card className="p-4 text-center">
            <div className="text-3xl font-black text-slate-800 dark:text-white">
              {effectiveGlobalStats ? (effectiveGlobalStats.activeUsersCount || 0).toLocaleString() : '...'}
            </div>
            <div className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest mt-1">{t('activeSample')}</div>
          </Card>
        </div>

        <div className="space-y-2">
          {effectiveGlobalStats?.topSites?.slice(0, 25).map((site: any, idx: number) => {
            const userSite = sites.find(s => isDomainMatch(site.domain, s.domain));
            const userTime = userSite ? userSite.timeSpentToday : 0;
            
            return (
              <Card key={site.domain} className="flex items-center justify-between p-3 hover:bg-white dark:hover:bg-zinc-800/50 transition-colors border-zinc-50 dark:border-zinc-800/50">
                <div className="flex items-center gap-3 flex-1 min-w-0 pr-2">
                  <span className="text-sm font-black text-zinc-300 w-5 flex-shrink-0">#{idx + 1}</span>
                  <div className="w-8 h-8 rounded-lg bg-slate-200 dark:bg-zinc-800 flex items-center justify-center p-1.5 flex-shrink-0">
                    <SiteIcon domain={site.domain} size={20} />
                  </div>
                  <div className="font-bold text-sm text-slate-800 dark:text-zinc-100 truncate min-w-0 flex-1">
                    {site.domain}
                  </div>
                </div>
                
                <div className="text-right shrink-0 pl-2">
                  <div className="text-sm font-bold text-slate-800 dark:text-zinc-100">
                    {formatTime(site.avgTime || site.timeSpentToday || site.totalSeconds || 0)}
                  </div>
                  <div className="text-[10px] font-medium text-zinc-400 mt-0.5">
                    {userTime > 0 ? formatTime(userTime) : '0m'}
                  </div>
                </div>
              </Card>
            );
          })}

          {!effectiveGlobalStats && (
            <div className="text-center py-12 text-zinc-400">
              <p className="text-xs font-bold uppercase tracking-widest">{t('loadingGlobalInsights')}</p>
            </div>
          )}
          {effectiveGlobalStats && effectiveGlobalStats.topSites?.length === 0 && (
            <div className="text-center py-12 text-zinc-400">
              <p className="text-xs font-bold uppercase tracking-widest">{t('noDataForToday')}</p>
            </div>
          )}
        </div>
      </div>
    )}
  </div>
);
};
