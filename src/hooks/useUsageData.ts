import { useMemo } from 'react';
import { TrackedSite, UsageHistory } from '../types';
import { IS_EXTENSION } from '../constants';

interface UseUsageDataProps {
  sites: TrackedSite[];
  history: UsageHistory[];
  timeFilter: 'Today' | 'Week' | 'Month' | 'Custom';
  currentDateOffset: number;
  startDate: string | null;
  endDate: string | null;
  sleepHour: number;
  wakeHour: number;
}

export function useUsageData({
  sites,
  history,
  timeFilter,
  currentDateOffset,
  startDate,
  endDate,
  sleepHour,
  wakeHour
}: UseUsageDataProps) {
  const totalTimeToday = useMemo(() => (sites || [])
    .filter(s => s.domain !== '__media-playing__' && s.domain !== '__idle-time__' && s.domain !== '__short-videos__')
    .reduce((acc, s) => acc + (Number(s.timeSpentToday) || 0), 0), [sites]);

  const activeDates = useMemo(() => {
    let dates: string[] = [];
    
    const getLocalYYYYMMDD = (d: Date) => {
      const pad = (n: number) => n.toString().padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    };

    if (timeFilter === 'Today') {
      const d = new Date();
      d.setDate(d.getDate() + currentDateOffset);
      dates = [getLocalYYYYMMDD(d)];
    } else if (timeFilter === 'Week') {
      const startOfWeek = new Date();
      startOfWeek.setHours(12, 0, 0, 0); // avoid DST timezone shifts
      const day = startOfWeek.getDay();
      const diff = startOfWeek.getDate() - day + (currentDateOffset * 7);
      startOfWeek.setDate(diff);
      dates = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(startOfWeek);
        d.setDate(d.getDate() + i);
        return getLocalYYYYMMDD(d);
      });
    } else if (timeFilter === 'Month') {
      const d = new Date();
      d.setHours(12, 0, 0, 0); // avoid DST timezone shifts
      d.setMonth(d.getMonth() + currentDateOffset, 1);
      const daysInMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      dates = Array.from({ length: daysInMonth }, (_, i) => {
        const day = new Date(d);
        day.setDate(i + 1);
        return getLocalYYYYMMDD(day);
      });
    } else if (timeFilter === 'Custom' && startDate && endDate) {
      const start = new Date(startDate);
      const end = new Date(endDate);
      const diff = Math.floor((end.getTime() - start.getTime()) / (1000 * 3600 * 24));
      const count = Math.min(60, diff + 1); // Cap at 60 days
      dates = Array.from({ length: count }, (_, i) => {
        const d = new Date(start);
        d.setDate(d.getDate() + i);
        return getLocalYYYYMMDD(d);
      });
    } else {
      dates = Array.from({ length: 7 }, (_, i) => {
        const d = new Date();
        d.setDate(d.getDate() - (6 - i));
        return getLocalYYYYMMDD(d);
      });
    }
    return dates;
  }, [timeFilter, currentDateOffset, startDate, endDate]);

  const rangeSites = useMemo(() => {
    const d = new Date();
    const pad = (n: number) => n.toString().padStart(2, '0');
    const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const isOnlyToday = activeDates.length === 1 && activeDates[0] === today;
    
    if (isOnlyToday) {
      return [...sites]
        .filter(s => (s.timeSpentToday || 0) >= 0) // Filter negligible usage (< 0s)
        .sort((a, b) => (b.timeSpentToday || 0) - (a.timeSpentToday || 0))
        .map(s => {
          let iconStr = s.icon;
          let domainName = s.domain;
          if (s.domain === '__media-playing__') {
             iconStr = 'lucide-music';
             domainName = 'Media Playing';
          } else if (s.domain === '__idle-time__') {
             iconStr = 'lucide-moon';
             domainName = 'Idle Time';
          } else if (s.domain === '__short-videos__') {
             iconStr = 'lucide-film';
             domainName = 'Short Videos';
          }
          return { ...s, domain: domainName, icon: iconStr, time: s.timeSpentToday };
        });
    }

    // Aggregate from history
    const aggregated: Record<string, { domain: string, time: number, icon: string, id: string }> = {};
    const siteMap = new Map(sites.map(s => [s.domain, s]));
    
    activeDates.forEach(date => {
      const entry = history.find(h => h.date === date);
      if (entry) {
        entry.sites.forEach(s => {
          if (!aggregated[s.domain]) {
            const originalSite = siteMap.get(s.domain);
            const isSystem = s.domain === '__media-playing__' || s.domain === '__idle-time__' || s.domain === '__short-videos__';
            let iconStr = originalSite?.cachedIcon || originalSite?.icon || (isSystem ? '' : `https://icon.horse/icon/${s.domain}`);
            let domainName = s.domain;
            if (s.domain === '__media-playing__') {
               iconStr = 'lucide-music';
               domainName = 'Media Playing';
            } else if (s.domain === '__idle-time__') {
               iconStr = 'lucide-moon';
               domainName = 'Idle Time';
            } else if (s.domain === '__short-videos__') {
               iconStr = 'lucide-film';
               domainName = 'Short Videos';
            }
            aggregated[s.domain] = { 
              domain: domainName, 
              time: 0, 
              icon: iconStr,
              id: originalSite?.id || s.domain
            };
          }
          aggregated[s.domain].time += s.time;
        });
      }
      
      // Also include current live usage if today is in range
      if (date === today) {
        sites.forEach(s => {
          if (!aggregated[s.domain]) {
            let iconStr = s.icon;
            let domainName = s.domain;
            if (s.domain === '__media-playing__') {
               iconStr = 'lucide-music';
               domainName = 'Media Playing';
            } else if (s.domain === '__idle-time__') {
               iconStr = 'lucide-moon';
               domainName = 'Idle Time';
            } else if (s.domain === '__short-videos__') {
               iconStr = 'lucide-film';
               domainName = 'Short Videos';
            }
            aggregated[s.domain] = { 
              domain: domainName, 
              time: 0, 
              icon: iconStr,
              id: s.id
            };
          }
          aggregated[s.domain].time += (s.timeSpentToday || 0);
        });
      }
    });

    return Object.values(aggregated)
      .filter(s => s.time >= 2) // Filter negligible usage (< 2s)
      .sort((a, b) => b.time - a.time);
  }, [activeDates, history, sites]);

  const topSites = rangeSites;
  
  const barData = useMemo(() => {
    return activeDates.map(date => {
      const d = new Date(date);
      let label = '';
      if (timeFilter === 'Month' || (timeFilter === 'Custom' && activeDates.length > 7)) {
        label = d.getDate().toString();
      } else {
        label = d.toLocaleDateString('en-US', { weekday: 'short' });
      }
      
      const entry = history.find(h => h.date === date);
      const now = new Date();
      const pad = (n: number) => n.toString().padStart(2, '0');
      const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      let total = entry ? (entry.totalTime / 60) : 0;
      
      if (date === today) {
        total += (totalTimeToday / 60);
      }

      return {
        name: label,
        fullName: date,
        time: total
      };
    });
  }, [history, activeDates, timeFilter, totalTimeToday]);

  const trendData = useMemo(() => {
    // 1. Weekly/Monthly View: Show Daily Trends
    if (timeFilter !== 'Today') {
      return barData.map(d => ({ 
        name: d.name, 
        minutes: d.time 
      }));
    }

    const relevantHours: number[] = [];
    if (sleepHour < wakeHour) {
      for (let i = wakeHour; i < 24; i++) relevantHours.push(i);
      for (let i = 0; i <= sleepHour; i++) relevantHours.push(i);
    } else {
      for (let i = wakeHour; i <= sleepHour; i++) relevantHours.push(i);
    }

    // 2. Today View: Show Hourly Trends
    if (IS_EXTENSION) {
      const data: { name: string; minutes: number }[] = [];
      const aggregated: { [hour: number]: number } = {};
      sites.forEach(site => {
        if (site.domain !== '__media-playing__' && site.domain !== '__idle-time__' && site.domain !== '__short-videos__' && site.hourlyUsage) {
          Object.entries(site.hourlyUsage).forEach(([hour, seconds]) => {
            const h = parseInt(hour);
            aggregated[h] = (aggregated[h] || 0) + (seconds as number);
          });
        }
      });

      relevantHours.forEach(i => {
        const displayHour = i % 12 || 12;
        const ampm = i < 12 ? 'AM' : 'PM';
        const seconds = aggregated[i] || 0;
        data.push({ 
          name: `${displayHour}${ampm}`, 
          minutes: (seconds / 60)
        });
      });
      return data;
    }
    
    // Mock data for development/preview environment ONLY
    const data: { name: string; minutes: number }[] = [];
    
    relevantHours.forEach(i => {
      const displayHour = i % 12 || 12;
      const ampm = i < 12 ? 'AM' : 'PM';
      let minutes = 0;
      
      // Deterministic pseudo-random curve that looks realistic
      const distanceToNoon = Math.abs(14 - i);
      const base = Math.max(0, 45 - (distanceToNoon * 4));
      const noise = (Math.sin(i * 1.5) * 15);
      minutes = Math.max(0, Math.floor(base + noise));
      
      data.push({ name: `${displayHour}${ampm}`, minutes });
    });
    return data;
  }, [timeFilter, wakeHour, sleepHour, sites, barData]);

  const wakingHourData = useMemo(() => {
    // This chart ALWAYS shows hourly distribution
    const relevantHours: number[] = [];
    if (sleepHour < wakeHour) {
      for (let i = wakeHour; i < 24; i++) relevantHours.push(i);
      for (let i = 0; i <= sleepHour; i++) relevantHours.push(i);
    } else {
      for (let i = wakeHour; i <= sleepHour; i++) relevantHours.push(i);
    }

    if (IS_EXTENSION) {
      const data: { name: string; time: number }[] = [];
      const aggregated: { [hour: number]: number } = {};
      sites.forEach(site => {
        if (site.domain !== '__media-playing__' && site.domain !== '__idle-time__' && site.domain !== '__short-videos__' && site.hourlyUsage) {
          Object.entries(site.hourlyUsage).forEach(([hour, seconds]) => {
            const h = parseInt(hour);
            aggregated[h] = (aggregated[h] || 0) + (seconds as number);
          });
        }
      });

      relevantHours.forEach(i => {
        const displayHour = i % 12 || 12;
        const ampm = i < 12 ? 'AM' : 'PM';
        const seconds = aggregated[i] || 0;
        data.push({ 
          name: `${displayHour}${ampm}`, 
          time: (seconds / 60)
        });
      });
      return data;
    }

    // Mock data for development environment ONLY
    return relevantHours.map(i => {
      const displayHour = i % 12 || 12;
      const ampm = i < 12 ? 'AM' : 'PM';
      
      // Deterministic mock data to stop the re-render animation bug
      const distanceToNoon = Math.abs(15 - i);
      const base = Math.max(5, 50 - (distanceToNoon * 5));
      const noise = (Math.cos(i * 2.1) * 10);
      
      return {
        name: `${displayHour}${ampm}`,
        time: Math.max(0, Math.floor(base + noise))
      };
    });
  }, [wakeHour, sleepHour, sites]);

  return {
    totalTimeToday,
    activeDates,
    rangeSites,
    topSites,
    barData,
    trendData,
    wakingHourData
  };
}
