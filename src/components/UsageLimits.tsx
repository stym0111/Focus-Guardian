import { useNavigate, useLocation } from 'react-router-dom';
import { useAppContext } from '../contexts/AppContext';
import { useTranslation } from '../contexts/I18nContext';
import React, { useState } from 'react';
import { Timer, Settings as SettingsIcon, Pause, Plus, Trash2, Shield, ChevronRight, Clock, Upload, Zap, Search, Hourglass, Layers, Type, Activity, Globe } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn, normalizeDomain } from '../lib/utils';
import { Button, SiteIcon, Card } from './ui';
import { Modal } from './Modal';
import { dbService } from '../services/db';
import { UsageRule, Page, Settings } from '../types';

export interface UsageLimitsProps {
  activePage: Page;
  setLimitsTab: React.Dispatch<React.SetStateAction<'Sites' | 'Rules' | 'General'>>;
  limitsTab: 'Sites' | 'Rules' | 'General';
  setRules: React.Dispatch<React.SetStateAction<UsageRule[]>>;
  setSelectedRuleId: (id: string | null) => void;
  setActivePage: React.Dispatch<React.SetStateAction<Page>>;
  increaseUsageScore: () => void;
  rules: UsageRule[];
  strictModeCountdown: number | null;
  settings: Settings | null;
  toggleStrictMode: (enabled: boolean) => void;
  updateSettings: (patches: Partial<Settings>) => void;
  exportData: () => Promise<void>;
  resetData: () => Promise<void>;
}

export const UsageLimits = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { t, language, setLanguage, availableLanguages } = useTranslation();
  const { 
    activePage,
  setLimitsTab,
  limitsTab,
  setRules,
  setSelectedRuleId,
  setActivePage,
  increaseUsageScore,
  rules = [],
  strictModeCountdown,
  settings,
  toggleStrictMode,
  updateSettings,
  exportData,
  resetData,
  isPremium,
  setShowPremiumModal
   } = useAppContext() as any;

  const [isAdminInstalled, setIsAdminInstalled] = useState(false);
  const [appVersion, setAppVersion] = useState<string>(() => {
    return (typeof chrome !== 'undefined' && chrome.runtime?.getManifest?.()?.version) || localStorage.getItem('extensionVersion') || "1.4.0";
  });

  React.useEffect(() => {
    if (typeof chrome !== 'undefined' && chrome.management && chrome.management.getSelf) {
      chrome.management.getSelf((info) => {
        if (info && info.installType === 'admin') {
          setIsAdminInstalled(true);
        }
      });
    }
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.get(['extensionVersion'], (res) => {
        if (res?.extensionVersion) {
          setAppVersion(res.extensionVersion);
        }
      });
    }
  }, []);


  const handleImportRules = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    
    // Clear the value immediately to unlock the input element for future selections
    e.target.value = '';
    
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const imported = JSON.parse(event.target?.result as string);
        const newRules = Array.isArray(imported) ? imported : [imported];
        if (!isPremium && (rules?.length || 0) + newRules.length > 5) {
          navigate('/premium');
          return;
        }
        const rulesToSave: UsageRule[] = [];
        for (const r of newRules) {
          const ruleWithId = {
            ...r,
            id: crypto.randomUUID()
          };
          await dbService.saveRule(ruleWithId);
          rulesToSave.push(ruleWithId);
        }
        setRules(prev => [...prev, ...rulesToSave]);
      } catch (err) {
        console.error("Failed to import rules:", err);
      }
    };
    reader.readAsText(file);
  };

  const handleCreateRule = async () => {
    if (!isPremium && (rules?.length || 0) >= 5) {
      navigate('/premium');
      return;
    }

    const newRule: UsageRule = {
      id: crypto.randomUUID(),
      name: t('newRule'),
      isEnabled: true,
      websites: [],
      methods: {},
      behavior: {
        closeTab: false,
        blockRequest: false,
        showOverlay: true,
        redirect: false,
        gentleNudge: false
      },
      sharedPool: false
    };
    await dbService.saveRule(newRule);
    setRules(prev => [...prev, newRule]);
    setSelectedRuleId(newRule.id);
    navigate('/rules');
    increaseUsageScore();
  };

return (
  <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
    {/* Sub Navigation */}
    <div className="flex bg-slate-200 dark:bg-zinc-800 p-1 rounded-2xl">
      {(['Rules', 'General'] as const).map(tab => (
        <button
          key={tab}
          onClick={() => setLimitsTab(tab as any)}
          className={cn(
            "flex-1 py-2 text-sm font-bold rounded-xl transition-all",
            (limitsTab === tab || (limitsTab === 'Sites' && tab === 'Rules'))
              ? "bg-white dark:bg-zinc-700 text-slate-800 dark:text-white shadow-sm" 
              : "text-slate-500 hover:text-slate-600"
          )}
        >
          {tab === 'Rules' ? (t('rulesTab') || 'Rules') : (t('generalTab') || 'General')}</button>
      ))}
    </div>

    <AnimatePresence mode="wait">
      {limitsTab !== 'General' && (
        <motion.div
          key="rules"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -10 }}
          transition={{ duration: 0.2 }}
          className="space-y-6"
        >
          <div className="flex items-center justify-between px-1">
          <h3 className="text-sm font-bold text-slate-500 uppercase tracking-wider">{t('activeRules')}</h3>
          <div className="flex gap-2">
            <input
              type="file"
              id="import-rules"
              className="hidden"
              accept=".json"
              onChange={handleImportRules}
            />
            <button 
              onClick={() => document.getElementById('import-rules')?.click()}
              className="p-2 text-zinc-400 hover:text-emerald-500 transition-colors"
              title={t('importRules')}
            >
              <Upload size={18} />
            </button>
            <Button 
              variant="secondary" 
              className={`px-3 py-1.5 text-xs relative ${
                (!isPremium && (rules?.length || 0) >= 5) 
                  ? 'border border-amber-400 dark:border-amber-500 bg-amber-50/60 dark:bg-amber-500/10 hover:bg-amber-100/60 dark:hover:bg-amber-500/20 text-amber-950 dark:text-amber-200' 
                  : ''
              }`} 
              onClick={handleCreateRule}
            >
              <Plus size={14} /> {t("createRule")}
              {!isPremium && (rules?.length || 0) >= 5 && (
                <span className="absolute -top-2 -right-2 text-[16px] leading-none select-none">✨</span>
              )}
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4">
          {rules.length > 0 ? rules.map(rule => {
            const isActive = rule.isEnabled;
            const websiteCount = rule.websites.length;
            
            return (
              <Card 
                key={rule.id} 
                className={cn(
                  "p-5 space-y-4 cursor-pointer hover:border-emerald-200 dark:hover:border-emerald-800 transition-all group relative overflow-hidden",
                  !isActive && "opacity-60 grayscale-[0.5]"
                )}
                onClick={() => {
                  setSelectedRuleId(rule.id);
                  navigate('/rules');
                }}
              >
                {!isActive && (
                  <div className="absolute top-0 left-0 w-1 h-full bg-zinc-300" />
                )}
                {isActive && (
                  <div className="absolute top-0 left-0 w-1 h-full bg-emerald-500" />
                )}

                <div className="flex items-center justify-between">
                  <div className="space-y-1">
                    <h4 className="font-black text-lg tracking-tight group-hover:text-emerald-600 transition-colors">{rule.name}</h4>
                    <div className="flex items-center gap-2">
                      <div className="flex -space-x-2">
                        {rule.websites.slice(0, 3).map(domain => (
                          <div key={domain} className="w-6 h-6 rounded-lg bg-slate-200 dark:bg-zinc-800 border-2 border-white dark:border-zinc-900 p-1 flex items-center justify-center">
                            <SiteIcon domain={domain} size={12} />
                          </div>
                        ))}
                        {websiteCount > 3 && (
                          <div className="w-6 h-6 rounded-lg bg-slate-200 dark:bg-zinc-800 border-2 border-white dark:border-zinc-900 flex items-center justify-center text-[8px] font-bold text-slate-500">
                            +{websiteCount - 3}
                          </div>
                        )}
                      </div>
                      <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest">
                        {websiteCount} {websiteCount === 1 ? t('website') : t('websites')}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-2">
                    <input 
                      type="checkbox" 
                      checked={rule.isEnabled}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        const updatedRule = { ...rule, isEnabled: checked };
                        setRules(prev => prev.map(r => r.id === rule.id ? updatedRule : r));
                        dbService.saveRule(updatedRule);
                      }}
                      className="w-10 h-5 rounded-full bg-zinc-200 checked:bg-emerald-500 appearance-none transition-all cursor-pointer relative after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-white after:rounded-full after:transition-all checked:after:left-5.5" 
                    />
                    <div className="flex flex-wrap gap-1.5 justify-end">
                      {rule.methods.blockNow && (
                        <div className="p-1.5 rounded-lg bg-rose-50 dark:bg-rose-500/10 text-rose-500 shadow-sm border border-rose-100 dark:border-rose-500/20" title={t('blockNow')}>
                          <Shield size={14} />
                        </div>
                      )}
                      {rule.methods.schedules && rule.methods.schedules.length > 0 && (
                        <div className="p-1.5 rounded-lg bg-amber-50 dark:bg-amber-500/10 text-amber-500 shadow-sm border border-amber-100 dark:border-amber-500/20" title={t('scheduled')}>
                          <Clock size={14} />
                        </div>
                      )}
                      {rule.methods.dailyLimits && (
                        <div className="p-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-500/10 text-emerald-500 shadow-sm border border-emerald-100 dark:border-emerald-500/20" title={t('dailyLimit') || 'Daily Limit'}>
                          <Hourglass size={14} />
                        </div>
                      )}
                      {rule.methods.sessionLimit && (
                        <div className="p-1.5 rounded-lg bg-blue-50 dark:bg-blue-500/10 text-blue-500 shadow-sm border border-blue-100 dark:border-blue-500/20" title={t('sessionLimit')}>
                          <Zap size={14} />
                        </div>
                      )}
                      {rule.methods.manualSessionTimer && (
                        <div className="p-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-500/10 text-indigo-500 shadow-sm border border-indigo-100 dark:border-indigo-500/20" title={t('manualTimer')}>
                          <Timer size={14} />
                        </div>
                      )}
                      {rule.methods.challengeGate && (
                        <div className="p-1.5 rounded-lg bg-slate-200 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400 shadow-sm border border-slate-300 dark:border-zinc-700" title={t('challengeGate')}>
                          <Type size={14} />
                        </div>
                      )}
                      {rule.methods.interruptMode && (
                        <div className="p-1.5 rounded-lg bg-purple-50 dark:bg-purple-500/10 text-purple-500 shadow-sm border border-purple-100 dark:border-purple-500/20" title={t('interruptMode')}>
                          <Activity size={14} />
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-4 border-t border-zinc-50 dark:border-zinc-800">
                  <div className="flex items-center gap-4">
                    <div className="flex items-center gap-1.5">
                      <div className={cn("w-1.5 h-1.5 rounded-full", isActive ? "bg-emerald-500" : "bg-zinc-300")} />
                      <span className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">{isActive ? t('activeState') : t('pausedState')}</span>
                    </div>
                  </div>
                  <ChevronRight size={16} className="text-zinc-300 group-hover:text-emerald-500 transition-all group-hover:translate-x-1" />
                </div>
              </Card>
            );
          }) : (
            <div className="text-center py-12 space-y-4">
              <div className="w-16 h-16 bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 rounded-3xl flex items-center justify-center mx-auto text-zinc-300">
                <Layers size={32} />
              </div>
              <div className="space-y-1">
                <h4 className="font-bold text-slate-800 dark:text-zinc-100">{t('noRulesDefined')}</h4>
                <p className="text-xs text-slate-500">{t('createRulesDesc')}</p>
              </div>
              <Button variant="primary" className="mx-auto" onClick={handleCreateRule}>
                {t("createFirstRule")}
              </Button>
            </div>
          )}
        </div>
      </motion.div>
    )}

    {limitsTab === 'General' && (
      <motion.div
        key="general"
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -10 }}
        transition={{ duration: 0.2 }}
        className="space-y-6"
      >
        <div className="space-y-4">
          <h3 className="text-sm font-bold text-slate-500 uppercase tracking-wider px-1">{t('languageSettings') || 'Language'}</h3>
          <Card className="p-0 overflow-hidden">
            <div className="p-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-emerald-50 text-emerald-600 rounded-lg dark:bg-emerald-500/10 dark:text-emerald-400">
                  <Globe size={18} />
                </div>
                <div>
                  <div className="font-bold text-sm">{t("appLanguage") || "App Language"}</div>
                  <div className="text-xs text-slate-500">{t("changeUiDisplayLanguage") || "Change UI display language"}</div>
                </div>
              </div>
              <select 
                value={language} 
                onChange={(e) => setLanguage(e.target.value as any)}
                className="bg-slate-200 dark:bg-zinc-800 text-slate-800 dark:text-zinc-100 text-sm font-bold py-2 px-3 rounded-xl border-none outline-none cursor-pointer hover:bg-slate-300 dark:hover:bg-zinc-700 transition"
              >
                {availableLanguages.map(lang => (
                  <option key={lang.code} value={lang.code}>
                    {lang.label}
                  </option>
                ))}
              </select>
            </div>
          </Card>
        </div>

        <div className="space-y-4">
          <h3 className="text-sm font-bold text-slate-500 uppercase tracking-wider px-1">{t("generalTab") || "General"}</h3>
          <Card className="divide-y divide-zinc-50 dark:divide-zinc-800 p-0 overflow-hidden">
            <div className="p-4 flex items-center justify-between">
              <div>
                <div className="font-bold text-sm">{t('strictMode')}</div>
                <div className="text-xs text-slate-500">
                  {strictModeCountdown !== null 
                    ? `Disabling in ${strictModeCountdown}s...` 
                    : (t("cannotDisableLimits") || "Cannot disable limits during focus")}
                </div>
              </div>
              <input 
                type="checkbox" 
                checked={settings?.strictMode || false}
                disabled={strictModeCountdown !== null}
                onClick={(e) => {
                  if (!isPremium && !settings?.strictMode) {
                    e.preventDefault();
                    setShowPremiumModal(true);
                  }
                }}
                onChange={(e) => {
                  if (isPremium || settings?.strictMode) {
                    toggleStrictMode(e.target.checked);
                  }
                }}
                className="w-10 h-5 rounded-full bg-zinc-200 checked:bg-emerald-500 appearance-none transition-all cursor-pointer relative after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-white after:rounded-full after:transition-all checked:after:left-[22px] disabled:opacity-50" 
              />
            </div>
            <div className="p-4 flex items-center justify-between">
              <div>
                <div className="font-bold text-sm">{t('safeSearch')}</div>
                <div className="text-xs text-slate-500">{t('enforceSafeSearch')}</div>
              </div>
              <input 
                type="checkbox" 
                checked={settings?.safeSearch || false}
                onChange={(e) => updateSettings({ safeSearch: e.target.checked })}
                className="w-10 h-5 rounded-full bg-zinc-200 checked:bg-emerald-500 appearance-none transition-all cursor-pointer relative after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-white after:rounded-full after:transition-all checked:after:left-5.5" 
              />
            </div>
            <div className="p-4 flex items-center justify-between">
              <div>
                <div className="font-bold text-sm">{t('notifications')}</div>
                <div className="text-xs text-slate-500">{t('alertWhenLimitReached')}</div>
              </div>
              <input 
                type="checkbox" 
                checked={settings?.notifications || false}
                onChange={(e) => updateSettings({ notifications: e.target.checked })}
                className="w-10 h-5 rounded-full bg-zinc-200 checked:bg-emerald-500 appearance-none transition-all cursor-pointer relative after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-white after:rounded-full after:transition-all checked:after:left-5.5" 
              />
            </div>
            <div 
              className="p-4 flex items-center justify-between cursor-pointer hover:bg-white dark:hover:bg-zinc-800/30 transition-colors"
              onClick={() => {
                const url = typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL 
                  ? chrome.runtime.getURL('uninstall-protection.html') 
                  : '/uninstall-protection.html';
                
                if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
                  chrome.tabs.create({ url });
                } else {
                  window.open(url, '_blank');
                }
              }}
            >
              <div>
                <div className="font-bold text-sm">{t('uninstallProtection') || 'Uninstall Protection'}</div>
                <div className="text-xs text-slate-500">
                  {isAdminInstalled 
                    ? (t('uninstallProtectionActive') || 'Uninstall protection is active (force-installed)') 
                    : (t('uninstallProtectionDesc') || 'Prevent accidental or impulsive removal of the extension')}
                </div>
              </div>
              <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                <input 
                  type="checkbox" 
                  checked={isAdminInstalled}
                  onChange={() => {
                    const url = typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL 
                      ? chrome.runtime.getURL('uninstall-protection.html') 
                      : '/uninstall-protection.html';
                    
                    if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
                      chrome.tabs.create({ url });
                    } else {
                      window.open(url, '_blank');
                    }
                  }}
                  className="w-10 h-5 rounded-full bg-zinc-200 checked:bg-emerald-500 appearance-none transition-all cursor-pointer relative after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-white after:rounded-full after:transition-all checked:after:left-5.5" 
                />
              </div>
            </div>
          </Card>
        </div>

        <div className="space-y-4">
          <h3 className="text-sm font-bold text-slate-500 uppercase tracking-wider px-1">{t('dataTitle')}</h3>
          <Card className="p-0 overflow-hidden">
            <button 
              onClick={exportData}
              className="w-full p-4 flex items-center justify-between hover:bg-white dark:hover:bg-zinc-800/50 transition-colors"
            >
              <div className="font-bold text-sm">{t('exportData')}</div>
              <ChevronRight size={18} className="text-zinc-400" />
            </button>
            <button 
              onClick={resetData}
              className="w-full p-4 flex items-center justify-between hover:bg-white dark:hover:bg-zinc-800/50 transition-colors text-rose-500"
            >
              <div className="font-bold text-sm">{t('resetAllData')}</div>
              <Trash2 size={18} />
            </button>
          </Card>
        </div>

        <div className="text-center pt-4">
          <div className="text-xs text-zinc-400">{t("focusVersionLabel") || "Focus"} v{appVersion}</div>
          <div className="text-[10px] text-zinc-400 mt-1">{t("madeForDeepWork") || "Made for deep work"}</div>
        </div>
      </motion.div>
    )}
    </AnimatePresence>
  </div>
);
};
