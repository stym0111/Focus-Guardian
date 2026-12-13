import { openDB, IDBPDatabase } from 'idb';
import { TrackedSite, UsageHistory, UsageRule, FocusHistory, Settings, TimelineSegment, PomodoroTask } from '../types';
import { INITIAL_SITES, IS_EXTENSION } from '../constants';
import { normalizeRedirectUrl } from '../lib/utils';
import { cacheTheme } from '../lib/theme';
import { normalizeInferencePreference } from '../ai/config';

const DB_NAME = 'FocusExtensionDB';
const DB_VERSION = 16;

export interface SyncState {
  lastSyncTimestamp: string;
  syncId?: string;
  lastActiveUserSyncDate?: string; // YYYY-MM-DD
}

const DEFAULT_SETTINGS: Settings = {
  strictMode: false,
  safeSearch: false,
  notifications: true,
  theme: 'dark',
  wakeHour: 8,
  sleepHour: 22,
  focusAllowedSites: ['google.com', 'github.com', 'stackoverflow.com', 'notion.so'],
  isBlockAllExceptEnabled: false,
  selectedSound: 'rain',
  isSoundEnabled: true,
  soundVolume: 0.5,
  isVoiceEnabled: true,
  voiceURI: '',
  hasSeenRatingModal: false,
  appUsageScore: 0,
  uninstallProtection: false,
  shortBreakDuration: 5 * 60,
  longBreakDuration: 15 * 60,
  longBreakInterval: 4,
  autoStartBreaks: false,
  autoStartFocus: false,
  voiceVolume: 0.8,
  stayInControl: false,
  grayscaleMode: false,
  askEveryTime: true,
  aiInferenceMode: 'prefer_on_device',
  aiCloudModel: 'gemini-3.5-flash-lite',
};

const DEFAULT_SYNC_STATE: SyncState = {
  lastSyncTimestamp: new Date(0).toISOString(),
  syncId: Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15),
  lastActiveUserSyncDate: '',
};

export class DatabaseService {
  private db: Promise<IDBPDatabase>;
  private channel: BroadcastChannel;
  private listeners: (() => void)[] = [];

  constructor() {
    this.channel = new BroadcastChannel('db-sync');
    this.channel.onmessage = () => {
      this.listeners.forEach(cb => cb());
    };
    this.db = openDB(DB_NAME, DB_VERSION, {
      async upgrade(db, oldVersion, _newVersion, transaction) {
        // Sites store
        if (!db.objectStoreNames.contains('sites')) {
          db.createObjectStore('sites', { keyPath: 'id' });
        }
        // History store
        if (!db.objectStoreNames.contains('history')) {
          db.createObjectStore('history', { keyPath: 'date' });
        }
        // Settings store
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings');
        }
        // Sync state store
        if (!db.objectStoreNames.contains('sync')) {
          db.createObjectStore('sync');
        }
        // Rules store
        if (!db.objectStoreNames.contains('rules')) {
          db.createObjectStore('rules', { keyPath: 'id' });
        }
        // Friends store
        if (!db.objectStoreNames.contains('friends')) {
          db.createObjectStore('friends', { keyPath: 'uid' });
        }
        // Focus History store
        if (!db.objectStoreNames.contains('focusHistory')) {
          db.createObjectStore('focusHistory', { keyPath: 'id' });
        }
        // Screenshots store
        if (!db.objectStoreNames.contains('screenshots')) {
          db.createObjectStore('screenshots');
        }
        // Custom Sounds store
        if (!db.objectStoreNames.contains('sounds')) {
          db.createObjectStore('sounds', { keyPath: 'id' });
        }
        // Offline Friend Actions store
        if (!db.objectStoreNames.contains('offlineFriendActions')) {
          db.createObjectStore('offlineFriendActions', { autoIncrement: true });
        }
        // Timeline store
        if (!db.objectStoreNames.contains('timeline')) {
          db.createObjectStore('timeline', { keyPath: 'id', autoIncrement: true });
        }
        // Categories store
        if (!db.objectStoreNames.contains('categories')) {
          db.createObjectStore('categories');
        }
        // Pomodoro Tasks store
        if (!db.objectStoreNames.contains('pomodoroTasks')) {
          db.createObjectStore('pomodoroTasks', { keyPath: 'id' });
        }
        // Favicons store
        if (!db.objectStoreNames.contains('favicons')) {
          db.createObjectStore('favicons', { keyPath: 'domain' });
        }

        // Migrate legacy unconfigured 'system' default to 'dark' default once
        if (oldVersion > 0 && oldVersion < 16 && db.objectStoreNames.contains('settings')) {
          const settingsStore = transaction.objectStore('settings');
          const existingSettings = await settingsStore.get('main');
          if (existingSettings && existingSettings.theme === 'system') {
            await settingsStore.put({ ...existingSettings, theme: 'dark' }, 'main');
          }
        }
      },
    });
    this.initializeCategories();
  }

  onUpdate(callback: () => void) {
    this.listeners.push(callback);
    // Return an unsubscribe function
    return () => {
      this.listeners = this.listeners.filter(cb => cb !== callback);
    };
  }

  private notify() {
    this.channel.postMessage('update');
  }

  // --- Sites ---
  async getSites(): Promise<TrackedSite[]> {
    const db = await this.db;
    const sites = await db.getAll('sites');
    if (sites.length === 0) {
      if (!IS_EXTENSION) {
        // Seed initial sites if empty (dev/web environment)
        for (const site of INITIAL_SITES) {
          await db.put('sites', site);
        }
        return INITIAL_SITES;
      }
    }
    return sites;
  }

  async saveSite(site: TrackedSite): Promise<void> {
    const db = await this.db;
    await db.put('sites', site);
    this.notify();
  }

  async saveSites(sites: TrackedSite[]): Promise<void> {
    const db = await this.db;
    const tx = db.transaction('sites', 'readwrite');
    for (const site of sites) {
      await tx.store.put(site);
    }
    await tx.done;
    this.notify();
  }

  async deleteSite(id: string): Promise<void> {
    const db = await this.db;
    await db.delete('sites', id);
    this.notify();
  }

  async patchSite(id: string, patches: Partial<TrackedSite>): Promise<void> {
    const db = await this.db;
    const tx = db.transaction('sites', 'readwrite');
    const store = tx.objectStore('sites');
    const site = await store.get(id);
    if (site) {
      await store.put({ ...site, ...patches });
    }
    await tx.done;
    this.notify();
  }

  /**
   * Performs partial updates on multiple sites within a single transaction.
   * Prevents overwriting site-specific settings with stale data during usage flushes.
   */
  async patchSites(updates: { id: string, patches: Partial<TrackedSite> }[]): Promise<void> {
    const db = await this.db;
    const tx = db.transaction('sites', 'readwrite');
    const store = tx.objectStore('sites');
    
    // Concurrency improvement: Promise.all for reads
    const currentSites = await Promise.all(updates.map(u => store.get(u.id)));
    
    await Promise.all(updates.map((update, idx) => {
      const site = currentSites[idx];
      if (site) {
        return store.put({ ...site, ...update.patches });
      }
    }));
    
    await tx.done;
    this.notify();
  }

  // --- Rules ---
  async getRules(): Promise<UsageRule[]> {
    const db = await this.db;
    return db.getAll('rules');
  }

  async saveRule(rule: UsageRule): Promise<void> {
    const db = await this.db;
    await db.put('rules', rule);
    this.notify();
  }

  async deleteRule(id: string): Promise<void> {
    const db = await this.db;
    await db.delete('rules', id);
    this.notify();
  }

  // --- Friends ---
  async getFriends(): Promise<any[]> {
    const db = await this.db;
    return db.getAll('friends');
  }

  async saveFriends(friends: any[]): Promise<void> {
    const db = await this.db;
    const tx = db.transaction('friends', 'readwrite');
    await tx.store.clear();
    for (const friend of friends) {
      await tx.store.put(friend);
    }
    await tx.done;
    this.notify();
  }

  async updateFriend(friend: any): Promise<void> {
    const db = await this.db;
    const tx = db.transaction('friends', 'readwrite');
    await tx.store.put(friend);
    await tx.done;
    this.notify();
  }

  async deleteFriend(uid: string): Promise<void> {
    const db = await this.db;
    const tx = db.transaction('friends', 'readwrite');
    await tx.store.delete(uid);
    await tx.done;
    this.notify();
  }

  // --- Offline Friend Actions ---
  async queueFriendAction(action: { type: string, uid: string }): Promise<void> {
    const db = await this.db;
    const tx = db.transaction('offlineFriendActions', 'readwrite');
    await tx.store.add(action);
    await tx.done;
  }

  async syncOfflineFriendActions(
    handlers: {
      restrict: (uid: string) => Promise<void>,
      unrestrict: (uid: string) => Promise<void>,
      block: (uid: string) => Promise<void>,
      unblock: (uid: string) => Promise<void>,
      remove: (uid: string) => Promise<void>
    }
  ): Promise<void> {
    const db = await this.db;
    const actions = await db.getAll('offlineFriendActions');
    const keys = await db.getAllKeys('offlineFriendActions');
    
    for (let i = 0; i < actions.length; i++) {
      const action = actions[i];
      try {
        if (action.type === 'RESTRICT') await handlers.restrict(action.uid);
        if (action.type === 'UNRESTRICT') await handlers.unrestrict(action.uid);
        if (action.type === 'BLOCK') await handlers.block(action.uid);
        if (action.type === 'UNBLOCK') await handlers.unblock(action.uid);
        if (action.type === 'REMOVE') await handlers.remove(action.uid);
        
        const tx = db.transaction('offlineFriendActions', 'readwrite');
        await tx.store.delete(keys[i]);
        await tx.done;
      } catch (e) {
        console.error("Failed to sync offline friend action", action, e);
      }
    }
  }

  // --- History ---
  async getHistory(): Promise<UsageHistory[]> {
    const db = await this.db;
    return db.getAll('history');
  }

  async saveHistory(history: UsageHistory): Promise<void> {
    const db = await this.db;
    await db.put('history', history);
    this.notify();
  }

  async deleteHistory(date: string): Promise<void> {
    const db = await this.db;
    await db.delete('history', date);
    this.notify();
  }

  // --- Focus History ---
  async getFocusHistory(): Promise<FocusHistory[]> {
    const db = await this.db;
    return db.getAll('focusHistory');
  }

  async saveFocusHistory(history: FocusHistory): Promise<void> {
    const db = await this.db;
    await db.put('focusHistory', history);
    this.notify();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('focusHistoryUpdated'));
    }
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ lastFocusHistoryUpdated: Date.now() }).catch(() => {});
    }
  }

  async deleteFocusHistory(id: string): Promise<void> {
    const db = await this.db;
    await db.delete('focusHistory', id);
    this.notify();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('focusHistoryUpdated'));
    }
  }

  // --- Pomodoro Tasks ---
  async getPomodoroTasks(): Promise<PomodoroTask[]> {
    const db = await this.db;
    const tasks: PomodoroTask[] = await db.getAll('pomodoroTasks');
    
    // Seed tasks when pomodoroTasks store is completely empty
    if (!tasks || tasks.length === 0) {
      const seedTasks: PomodoroTask[] = [
        {
          id: 'seed-1',
          name: 'Read a chapter of a book',
          tags: ['Reading', 'Personal'],
          createdAt: Date.now() - 3000,
          targetSessions: 1,
          isCompleted: false,
          isSeed: true
        },
        {
          id: 'seed-2',
          name: 'Organize weekly schedule',
          tags: ['Planning', 'Life'],
          createdAt: Date.now() - 2000,
          targetSessions: 1,
          isCompleted: false,
          isSeed: true
        },
        {
          id: 'seed-3',
          name: 'Complete 20 mins of yoga',
          tags: ['Health', 'Wellness'],
          createdAt: Date.now() - 1000,
          targetSessions: 1,
          isCompleted: false,
          isSeed: true
        },
        {
          id: 'seed-4',
          name: 'Draft email response',
          tags: ['Work'],
          createdAt: Date.now(),
          targetSessions: 1,
          isCompleted: false,
          isSeed: true
        }
      ];
      for (const st of seedTasks) {
        await db.put('pomodoroTasks', st);
      }
      return seedTasks;
    }

    // Clean seed if user has created at least 1 custom (non-seed) task
    const userTasks = tasks.filter(t => !t.isSeed);
    if (userTasks.length > 0 && tasks.some(t => t.isSeed)) {
      const seedTasks = tasks.filter(t => t.isSeed);
      for (const st of seedTasks) {
        await db.delete('pomodoroTasks', st.id);
      }
      return userTasks;
    }

    return tasks;
  }

  async savePomodoroTask(task: PomodoroTask): Promise<void> {
    const db = await this.db;

    // When saving a user task, clean out any remaining seed tasks
    if (!task.isSeed) {
      const existing: PomodoroTask[] = await db.getAll('pomodoroTasks');
      for (const item of existing) {
        if (item.isSeed) {
          await db.delete('pomodoroTasks', item.id);
        }
      }
    }

    await db.put('pomodoroTasks', task);
    this.notify();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('pomodoroTasksUpdated'));
    }
  }

  async deletePomodoroTask(id: string): Promise<void> {
    const db = await this.db;
    await db.delete('pomodoroTasks', id);
    this.notify();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('pomodoroTasksUpdated'));
    }
  }

  // --- Settings ---
  getDefaultSettings(): Settings {
    return { ...DEFAULT_SETTINGS };
  }

  async getSettings(): Promise<Settings> {
    const db = await this.db;
    const settings = await db.get('settings', 'main');
    const merged = settings ? { ...DEFAULT_SETTINGS, ...settings } : { ...DEFAULT_SETTINGS };
    merged.aiInferenceMode = normalizeInferencePreference(merged.aiInferenceMode);
    return merged;
  }

  async saveSettings(settings: Settings): Promise<void> {
    const db = await this.db;
    await db.put('settings', settings, 'main');
    this.notify();
  }

  // --- Sync State ---
  async getSyncState(): Promise<SyncState> {
    const db = await this.db;
    const state = await db.get('sync', 'main');
    return state || DEFAULT_SYNC_STATE;
  }

  async saveSyncState(state: SyncState): Promise<void> {
    const db = await this.db;
    await db.put('sync', state, 'main');
    this.notify();
  }

  // --- Timeline ---
  async getTimelineSegments(): Promise<TimelineSegment[]> {
    const db = await this.db;
    return db.getAll('timeline');
  }

  async saveTimelineSegment(segment: TimelineSegment): Promise<void> {
    const db = await this.db;
    await db.put('timeline', segment);
    this.notify();
  }

  async saveTimelineSegments(segments: TimelineSegment[]): Promise<void> {
    const db = await this.db;
    const tx = db.transaction('timeline', 'readwrite');
    for (const segment of segments) {
      await tx.store.put(segment);
    }
    await tx.done;
    this.notify();
  }

  async clearTimeline(): Promise<void> {
    const db = await this.db;
    await db.clear('timeline');
    this.notify();
  }

  // --- Sounds ---
  async getSounds(): Promise<{ id: string; name: string; data: Blob; isBuiltIn?: boolean }[]> {
    const db = await this.db;
    return db.getAll('sounds');
  }

  async saveSound(sound: { id: string; name: string; data: Blob; isBuiltIn?: boolean }): Promise<void> {
    const db = await this.db;
    await db.put('sounds', sound);
    this.notify();
  }

  async deleteSound(id: string): Promise<void> {
    const db = await this.db;
    await db.delete('sounds', id);
    this.notify();
  }

  // --- Sync Data (Minimal data for server) ---
  async getSyncData() {
    const sites = await this.getSites();
    const totalSpent = sites
      .filter(s => s.domain !== '__media-playing__' && s.domain !== '__idle-time__' && s.domain !== '__short-videos__')
      .reduce((acc, s) => acc + s.timeSpentToday, 0);
    const state = await this.getSyncState();

    return {
      totalSpent,
      lastSyncTimestamp: state.lastSyncTimestamp
    };
  }

  // --- Categories ---
  async initializeCategories(force = false): Promise<void> {
    const db = await this.db;
    if (!force) {
      try {
        const count = await db.count('categories');
        if (count > 0) {
          return;
        }
      } catch (err) {
        console.warn("Failed to check categories count, attempting initialization:", err);
      }
    }

    try {
      let jsonUrl = '/website-categories.json';
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL) {
        jsonUrl = chrome.runtime.getURL('website-categories.json');
      }

      const response = await fetch(jsonUrl);
      if (!response.ok) {
        throw new Error(`Failed to fetch website categories: ${response.statusText}`);
      }

      const data = await response.json() as Record<string, string[]>;
      const categoryKeys = [
        "social",        // 0. Social Media
        "video",         // 1. Video Streaming
        "short_video",   // 2. Short-form Video
        "gaming",        // 3. Gaming
        "news",          // 4. News
        "shopping",      // 5. Shopping
        "entertainment", // 6. Entertainment
        "forums",        // 7. Forums & Communities
        "messaging",     // 8. Messaging & Chat
        "ai",            // 9. AI & Chatbots
        "adult",         // 10. Adult Content
        "gambling",      // 11. Gambling & Betting
        "dating",        // 12. Dating
        "travel",        // 13. Travel & Booking
        "others"         // 14. Others
      ];

      const tx = db.transaction('categories', 'readwrite');
      const store = tx.objectStore('categories');

      if (force) {
        await store.clear();
      }

      for (let i = 0; i < categoryKeys.length; i++) {
        const key = categoryKeys[i];
        const domains = data[key];
        if (domains && Array.isArray(domains)) {
          for (const domain of domains) {
            await store.put(i, domain);
          }
        }
      }

      await tx.done;
      console.log(`Successfully initialized categories in IndexedDB with ${categoryKeys.length} categories.`);
    } catch (error) {
      console.error("Failed to initialize website categories:", error);
    }
  }

  async getCategory(domain: string): Promise<number | undefined> {
    const db = await this.db;
    try {
      const cleanDomain = domain.toLowerCase().trim();
      const exactMatch = await db.get('categories', cleanDomain);
      if (exactMatch !== undefined) {
        return exactMatch;
      }

      const parts = cleanDomain.split('.');
      if (parts.length > 2) {
        for (let i = 1; i < parts.length - 1; i++) {
          const parentDomain = parts.slice(i).join('.');
          const parentMatch = await db.get('categories', parentDomain);
          if (parentMatch !== undefined) {
            return parentMatch;
          }
        }
      }

      return undefined;
    } catch (err) {
      console.error("Error getting category for domain:", domain, err);
      return undefined;
    }
  }

  async saveCategory(domain: string, categoryIndex: number): Promise<void> {
    const db = await this.db;
    const cleanDomain = domain.toLowerCase().trim();
    await db.put('categories', categoryIndex, cleanDomain);
    this.notify();
  }

  async deleteCategory(domain: string): Promise<void> {
    const db = await this.db;
    const cleanDomain = domain.toLowerCase().trim();
    await db.delete('categories', cleanDomain);
    this.notify();
  }

  // --- Favicons ---
  async getFavicon(domain: string): Promise<string | null> {
    try {
      const db = await this.db;
      const cleanDomain = domain.toLowerCase().trim();
      const res = await db.get('favicons', cleanDomain);
      return res ? res.dataUrl : null;
    } catch (err) {
      console.warn("Failed to get cached favicon for", domain, err);
      return null;
    }
  }

  async saveFavicon(domain: string, dataUrl: string): Promise<void> {
    try {
      const db = await this.db;
      const cleanDomain = domain.toLowerCase().trim();
      await db.put('favicons', { domain: cleanDomain, dataUrl, updatedAt: Date.now() });
      this.notify();
    } catch (err) {
      console.warn("Failed to save favicon to IndexedDB for", domain, err);
    }
  }

  async getFaviconsMap(): Promise<Record<string, string>> {
    try {
      const db = await this.db;
      const all = await db.getAll('favicons');
      const map: Record<string, string> = {};
      all.forEach(item => {
        if (item.domain && item.dataUrl) {
          map[item.domain] = item.dataUrl;
        }
      });
      return map;
    } catch (err) {
      return {};
    }
  }

  async clearAll(): Promise<void> {
    const db = await this.db;
    const tx = db.transaction(['sites', 'history', 'settings', 'sync', 'rules', 'focusHistory', 'screenshots', 'friends', 'sounds', 'timeline', 'categories', 'pomodoroTasks', 'favicons'], 'readwrite');
    await Promise.all([
      tx.objectStore('sites').clear(),
      tx.objectStore('history').clear(),
      tx.objectStore('settings').clear(),
      tx.objectStore('sync').clear(),
      tx.objectStore('rules').clear(),
      tx.objectStore('focusHistory').clear(),
      tx.objectStore('screenshots').clear(),
      tx.objectStore('friends').clear(),
      tx.objectStore('sounds').clear(),
      tx.objectStore('timeline').clear(),
      tx.objectStore('categories').clear(),
      tx.objectStore('pomodoroTasks').clear(),
      tx.objectStore('favicons').clear(),
    ]);
    await tx.done;

    // DATA-008: Clear explicit keys from chrome.storage.local for a complete reset
    if (typeof chrome !== 'undefined' && chrome.storage) {
      await new Promise<void>((resolve) => {
        const keysToRemove = [
          'sessionStarts', 'cooldowns', 'blockEvents', 'isFocusModeOn', 'pendingUsage', 'activeDomain',
          'lastTrackingTimestamp', 'lastHistorySaveDay', 'focusSession', 'focusAllowedSites',
          'isBlockAllExceptEnabled', 'focusClosedTabs', 'temporaryUnblocks', 'rules', 'settings',
          'blockedByOverlay', 'wakeHour', 'sleepHour', 'selectedSound', 'isSoundEnabled', 'soundVolume',
          'lastIdleStartTimestamp', 'lastMediaTrackingTimestamp', 'app_language', 'isPremium'
        ];
        chrome.storage.local.remove(keysToRemove, () => {
          resolve();
        });
      });
    }

    cacheTheme('dark');
    this.notify();
  }
}

export const dbService = new DatabaseService();
