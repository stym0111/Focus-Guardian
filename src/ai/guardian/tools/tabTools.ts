import { Schema } from 'firebase/ai';
import { getDomainFromUrl } from '../../../lib/utils';
import type { GuardianToolEnv, GuardianToolSpec, OpenTabInfo } from '../types';

export async function queryChromeOpenTabsFallback(): Promise<OpenTabInfo[]> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
    return [];
  }
  try {
    let focusedWindowId: number | undefined;
    if (chrome.windows?.getLastFocused) {
      try {
        const lastFocused = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
        if (lastFocused?.id !== undefined) {
          focusedWindowId = lastFocused.id;
        }
      } catch {
        try {
          const fallbackWin = await chrome.windows.getLastFocused();
          if (fallbackWin?.id !== undefined) {
            focusedWindowId = fallbackWin.id;
          }
        } catch {
          // Ignore window lookup errors
        }
      }
    }

    const tabs = await chrome.tabs.query({});
    return tabs
      .filter((t) => Boolean(t.url || (t as any).pendingUrl))
      .map((t) => {
        const url = t.url || (t as any).pendingUrl || '';
        const domain = getDomainFromUrl(url) || '';
        const active = Boolean(t.active);
        const isFocused =
          focusedWindowId !== undefined
            ? active && t.windowId === focusedWindowId
            : active;
        return {
          id: t.id,
          windowId: t.windowId,
          title: (t.title || '').trim(),
          url,
          domain,
          active,
          isFocused,
          audible: Boolean(t.audible),
        };
      });
  } catch {
    return [];
  }
}

export async function resolveOpenTabsFromEnv(env: GuardianToolEnv): Promise<OpenTabInfo[]> {
  if (env.getOpenTabs) {
    return env.getOpenTabs();
  }
  return queryChromeOpenTabsFallback();
}

export const tabTools: GuardianToolSpec[] = [
  {
    name: 'get_open_tabs',
    description:
      'List currently open browser tabs (URL, domain, title, active/focused state) and identify the active focused tab. Use when asked about open tabs, the current/focused tab, or to look up the exact domain/URL of a site mentioned by name (e.g. "instagram").',
    categories: ['tabs', 'appeal'],
    riskLevel: 'read_only',
    localSignature: 'get_open_tabs(query?: string)',
    declaration: {
      name: 'get_open_tabs',
      description:
        'List all open Chrome tabs, their URLs/domains/titles, and which tab is currently focused. Optionally filter by domain or keyword.',
      parameters: Schema.object({
        properties: {
          query: Schema.string({
            description: 'Optional site name, domain, or title keyword filter (e.g. "instagram")',
          }),
        },
        optionalProperties: ['query'],
      }),
    },
    validateArgs: (raw) => {
      const query = typeof raw.query === 'string' ? raw.query.trim().toLowerCase().slice(0, 80) : '';
      return { ok: true, args: query ? { query } : {} };
    },
    execute: async (args, env) => {
      const allTabs = await resolveOpenTabsFromEnv(env);
      const focusedTab =
        allTabs.find((t) => t.isFocused) || allTabs.find((t) => t.active) || null;

      const q = (args.query || '').toLowerCase();
      const filtered = q
        ? allTabs.filter(
            (t) =>
              t.domain.toLowerCase().includes(q) ||
              t.url.toLowerCase().includes(q) ||
              t.title.toLowerCase().includes(q)
          )
        : allTabs;

      const compactTabs = filtered.slice(0, 40).map((t) => ({
        title: t.title.slice(0, 100),
        domain: t.domain,
        url: t.url.slice(0, 220),
        active: t.active,
        isFocused: t.isFocused,
        ...(t.audible ? { audible: true } : {}),
      }));

      return {
        summary: q
          ? `Found ${filtered.length} open tab(s) matching "${q}"`
          : `Checked ${allTabs.length} open tab(s)`,
        data: {
          ok: true,
          openTabCount: allTabs.length,
          matchedCount: filtered.length,
          focusedTab: focusedTab
            ? {
                title: focusedTab.title.slice(0, 100),
                domain: focusedTab.domain,
                url: focusedTab.url.slice(0, 220),
                audible: focusedTab.audible || false,
              }
            : null,
          tabs: compactTabs,
        },
      };
    },
  },
];
