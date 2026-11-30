import { useNavigate, useLocation } from 'react-router-dom';
import { useAppContext } from '../contexts/AppContext';
import { useTranslation } from '../contexts/I18nContext';
import React, { useRef } from 'react';
import { Globe, Timer, Plus, Trash2, Shield, ChevronLeft, Clock, X, Download, ExternalLink, Zap, Search, Hourglass, Type, Activity, XCircle, Monitor, Settings, Lock, Info } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn, normalizeDomain, normalizeRedirectUrl } from '../lib/utils';
import { Button, SiteIcon, Card } from './ui';
import { dbService } from '../services/db';
import { UsageRule, ScheduledBlock, Page } from '../types';

export interface RuleEditorProps {
  rules: UsageRule[];
  selectedRuleId: string | null;
  setSelectedRuleId: (id: string | null) => void;
  setActivePage: React.Dispatch<React.SetStateAction<Page>>;
  setRules: React.Dispatch<React.SetStateAction<UsageRule[]>>;
}

const RedirectInput = ({
  redirectUrl,
  onSave,
  placeholder
}: {
  redirectUrl: string;
  onSave: (url: string) => void;
  placeholder: string;
}) => {
  const [localValue, setLocalValue] = React.useState(redirectUrl || '');
  const isFocusedRef = React.useRef(false);

  React.useEffect(() => {
    if (!isFocusedRef.current) {
      setLocalValue(redirectUrl || '');
    }
  }, [redirectUrl]);

  const handleBlur = () => {
    isFocusedRef.current = false;
    const raw = localValue.trim();
    if (!raw) {
      setLocalValue('');
      if (redirectUrl !== '') {
        onSave('');
      }
      return;
    }
    const normalized = normalizeRedirectUrl(raw);
    setLocalValue(normalized);
    if (normalized !== redirectUrl) {
      onSave(normalized);
    }
  };

  return (
    <input
      type="text"
      placeholder={placeholder}
      value={localValue}
      onFocus={() => { isFocusedRef.current = true; }}
      onChange={(e) => setLocalValue(e.target.value)}
      onBlur={handleBlur}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur();
        }
      }}
      className="w-full bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-lg px-3 py-2 text-xs font-bold focus:ring-2 focus:ring-emerald-500 outline-none"
    />
  );
};

export const RuleEditor = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation();
  const { 
    rules = [],
  selectedRuleId,
  setSelectedRuleId,
  setActivePage,
  setRules,
  isPremium
   } = useAppContext() as any;

const [exceptionModalDomain, setExceptionModalDomain] = React.useState<string | null>(null);

const rule = rules.find(r => r.id === selectedRuleId);
if (!rule) {
  return (
    <div className="flex flex-col items-center justify-center py-20 animate-in fade-in duration-500">
      <div className="w-16 h-16 bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 rounded-3xl flex items-center justify-center text-zinc-300 mb-6">
        <Search size={32} />
      </div>
      <h3 className="text-xl font-bold text-slate-800 dark:text-white mb-2">{t('ruleNotFound') || 'Rule Not Found'}</h3>
      <p className="text-slate-500 dark:text-zinc-400 text-sm mb-8 max-w-[280px] text-center">
        {t("ruleNotFoundDesc")}
      </p>
      <Button 
        variant="primary" 
        onClick={() => {
          setSelectedRuleId(null);
          navigate('/limits');
        }}
      >
        {t("backToUsageLimits") || "Back to Usage Limits"}
      </Button>
    </div>
  );
}

const updateRule = (updates: Partial<UsageRule>) => {
  const updatedRule = { ...rule, ...updates };
  setRules(prev => prev.map(r => r.id === rule.id ? updatedRule : r));
  dbService.saveRule(updatedRule);
};

const updateMethod = (methodKey: keyof UsageRule['methods'], value: any) => {
  updateRule({
    methods: {
      ...rule.methods,
      [methodKey]: value
    }
  });
};

const updateBehavior = (behaviorKey: string, value: boolean) => {
  // Radio-like behavior: only one can be true
  const newBehavior = {
    closeTab: false,
    blockRequest: false,
    showOverlay: false,
    redirect: false,
    gentleNudge: false,
    password: false,
    passwordValue: rule.behavior?.passwordValue || '',
    passwordMasked: rule.behavior?.passwordMasked || false,
    redirectUrl: rule.behavior?.redirectUrl || ''
  };
  
  if (value) {
    (newBehavior as any)[behaviorKey] = true;
  } else {
    // If unchecking, default to showOverlay
    newBehavior.showOverlay = true;
  }

  updateRule({
    behavior: newBehavior
  });
};

return (
  <div className="space-y-6 animate-in fade-in slide-in-from-right-4 duration-300 pb-24">
    <div className="flex items-center justify-between sticky top-0 bg-slate-100/80 dark:bg-zinc-950/80 backdrop-blur-md py-4 z-10">
      <div className="flex items-center gap-3">
        <button onClick={() => { setSelectedRuleId(null); navigate('/limits'); }} className="p-2 -ml-2 text-zinc-400 hover:text-slate-800 dark:hover:text-white">
          <ChevronLeft size={24} />
        </button>
        <h2 className="text-lg font-black tracking-tight">{t('editRule') || 'Edit Rule'}</h2>
      </div>
      <div className="flex items-center gap-1">
        <button 
          onClick={() => {
            const data = JSON.stringify(rule, null, 2);
            const blob = new Blob([data], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${rule.name.toLowerCase().replace(/\s+/g, '-')}-rule.json`;
            a.click();
          }}
          className="p-2 text-zinc-400 hover:text-emerald-500 rounded-xl transition-colors"
          title={t('exportRule') || 'Export Rule'}
        >
          <Download size={20} />
        </button>
        {!rule.isSystem && (
          <button 
            onClick={() => {
              setRules(prev => prev.filter(r => r.id !== rule.id));
              dbService.deleteRule(rule.id);
              setSelectedRuleId(null);
              navigate('/limits');
            }}
            className="p-2 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10 rounded-xl transition-colors"
            title={t('deleteRule') || 'Delete Rule'}
          >
            <Trash2 size={20} />
          </button>
        )}
      </div>
    </div>

    <div className="space-y-6">
      {/* Basic Info */}
      <Card className="p-4 space-y-4">
        <div>
          <label className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider block mb-2">{t('ruleNameLabel') || 'Rule Name'}</label>
          <input 
            type="text" 
            value={rule.name}
            onChange={(e) => updateRule({ name: e.target.value })}
            placeholder={t('eGRuleName') || 'e.g., Social Media Focus'}
            className="w-full bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-xl px-4 py-3 text-sm focus:ring-2 focus:ring-emerald-500 font-bold"
          />
        </div>
        <div className="flex items-center justify-between pt-2">
          <div className="flex items-center gap-2">
            <div className={cn("w-2 h-2 rounded-full", rule.isEnabled ? "bg-emerald-500" : "bg-zinc-300")} />
            <span className="text-sm font-bold">{t('ruleEnabled') || 'Rule Enabled'}</span>
          </div>
          <input 
            type="checkbox" 
            checked={rule.isEnabled}
            onChange={(e) => updateRule({ isEnabled: e.target.checked })}
            className="w-10 h-5 rounded-full bg-zinc-200 checked:bg-emerald-500 appearance-none transition-all cursor-pointer relative after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-white after:rounded-full after:transition-all checked:after:left-5.5" 
          />
        </div>
      </Card>

      {/* Websites */}
      <div className="space-y-3">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-sm font-bold text-slate-500 uppercase tracking-wider">{t('websites') || 'Websites'}</h3>
          <span className="text-[10px] font-bold text-zinc-400">{rule.websites.length} {t('addedLabel') || 'Added'}</span>
        </div>
        <Card className="p-4 space-y-4">
          <div className="flex gap-2">
            <input 
              type="text" 
              placeholder={t('addDomainOrPattern') || 'Add domain or pattern (e.g., twitter.com)'}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const rawVal = (e.target as HTMLInputElement).value;
                  const val = normalizeDomain(rawVal);
                  if (val && !rule.websites.includes(val)) {
                    updateRule({ websites: [...rule.websites, val] });
                    (e.target as HTMLInputElement).value = '';
                  }
                }
              }}
              className="flex-1 bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-xl px-4 py-2 text-sm focus:ring-2 focus:ring-emerald-500"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            {rule.websites.map(domain => (
              <div key={domain} className="flex items-center gap-2 bg-slate-200 dark:bg-zinc-800 px-3 py-1.5 rounded-xl group">
                <SiteIcon domain={domain} size={16} />
                <span className="text-xs font-bold">{domain}</span>
                <button 
                  onClick={() => setExceptionModalDomain(domain)}
                  className="text-zinc-400 hover:text-emerald-500 transition-colors ml-1 focus:outline-none"
                  title="Configure Allowlist Exceptions"
                >
                  <Settings size={14} />
                </button>
                <button 
                  onClick={() => updateRule({ websites: rule.websites.filter(d => d !== domain) })}
                  className="text-zinc-400 hover:text-rose-500 transition-colors"
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        </Card>
      </div>

      {/* Blocking Triggers */}
      <div className="space-y-4">
        <h3 className="text-sm font-bold text-slate-500 uppercase tracking-wider px-1">{t('blockingMethods') || 'Blocking Triggers'}</h3>
        
        {/* 1. Block Now */}
        <Card className="p-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-500/10 flex items-center justify-center text-rose-500">
              <Shield size={20} />
            </div>
            <div>
              <div className="font-bold text-sm">{t('blockNow') || 'Block Now'}</div>
              <div className="text-[10px] text-slate-500 uppercase font-bold tracking-tight">{t('instantZeroAccess') || 'Instant zero access'}</div>
            </div>
          </div>
          <input 
            type="checkbox" 
            checked={!!rule.methods.blockNow}
            onChange={(e) => updateMethod('blockNow', e.target.checked)}
            className="w-10 h-5 rounded-full bg-zinc-200 checked:bg-rose-500 appearance-none transition-all cursor-pointer relative after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-white after:rounded-full after:transition-all checked:after:left-5.5" 
          />
        </Card>

        {/* 2. Scheduled Blocking */}
        <Card className="p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-500/10 flex items-center justify-center text-amber-500">
                <Clock size={20} />
              </div>
              <div>
                <div className="font-bold text-sm">{t('scheduledBlocking') || 'Scheduled Blocking'}</div>
                <div className="text-[10px] text-slate-500 uppercase font-bold tracking-tight">{t('timeBasedRestriction') || 'Time-based restriction'}</div>
              </div>
            </div>
            <button 
              onClick={() => {
                const newSchedule: ScheduledBlock = {
                  id: Math.random().toString(36).substr(2, 9),
                  startTime: "09:00",
                  endTime: "17:00",
                  days: [1, 2, 3, 4, 5],
                  isActive: true
                };
                updateMethod('schedules', [...(rule.methods.schedules || []), newSchedule]);
              }}
              className="p-2 bg-slate-200 dark:bg-zinc-800 rounded-xl text-slate-600 hover:bg-slate-300 transition-all"
            >
              <Plus size={18} />
            </button>
          </div>
          
          <div className="space-y-3">
            {rule.methods.schedules?.map(schedule => (
              <div key={schedule.id} className="bg-white shadow-sm dark:shadow-none dark:bg-zinc-900/50 p-3 rounded-2xl border border-slate-200 dark:border-zinc-800">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <input type="time" value={schedule.startTime} onChange={(e) => updateMethod('schedules', rule.methods.schedules?.map(s => s.id === schedule.id ? { ...s, startTime: e.target.value } : s))} className="bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-lg px-2 py-1 text-xs font-bold" />
                    <span className="text-zinc-400">{t("toWord") || "to"}</span>
                    <input type="time" value={schedule.endTime} onChange={(e) => updateMethod('schedules', rule.methods.schedules?.map(s => s.id === schedule.id ? { ...s, endTime: e.target.value } : s))} className="bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-lg px-2 py-1 text-xs font-bold" />
                  </div>
                  <button onClick={() => updateMethod('schedules', rule.methods.schedules?.filter(s => s.id !== schedule.id))} className="text-rose-400 hover:text-rose-600"><Trash2 size={14} /></button>
                </div>
                <div className="flex justify-between">
                  {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((day, i) => (
                    <button key={i} onClick={() => {
                      const days = schedule.days.includes(i) ? schedule.days.filter(d => d !== i) : [...schedule.days, i];
                      updateMethod('schedules', rule.methods.schedules?.map(s => s.id === schedule.id ? { ...s, days } : s));
                    }} className={cn("w-7 h-7 rounded-lg text-[10px] font-bold transition-all", schedule.days.includes(i) ? "bg-emerald-500 text-white" : "bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 text-zinc-400")}>{day}</button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Card>

        {/* 3. Usage Limits (Custom per day) */}
        <Card className="p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 flex items-center justify-center text-emerald-500">
                <Hourglass size={20} />
              </div>
              <div>
                <div className="font-bold text-sm">{t('usageLimit') || 'Usage Limit'}</div>
                <div className="text-[10px] text-slate-500 uppercase font-bold tracking-tight">{t('dailyAllowance') || 'Daily allowance'}</div>
              </div>
            </div>
            <input 
              type="checkbox" 
              checked={!!rule.methods.dailyLimits}
              onChange={(e) => updateMethod('dailyLimits', e.target.checked ? { 0: 60*60, 1: 60*60, 2: 60*60, 3: 60*60, 4: 60*60, 5: 60*60, 6: 60*60 } : undefined)}
              className="w-10 h-5 rounded-full bg-zinc-200 checked:bg-emerald-500 appearance-none transition-all cursor-pointer relative after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-white after:rounded-full after:transition-all checked:after:left-5.5" 
            />
          </div>
          <AnimatePresence>
            {rule.methods.dailyLimits && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="overflow-hidden"
              >
                <div className="space-y-3 pt-4 mt-4 border-t border-zinc-50 dark:border-zinc-800/50">
                  {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day, i) => (
                    <div key={i} className="flex items-center justify-between text-xs">
                      <span className="font-bold text-slate-500">{day}</span>
                      <div className="flex items-center gap-2">
                        <input 
                          type="number" 
                          value={rule.methods.dailyLimits?.[i] ? Math.floor(rule.methods.dailyLimits[i]! / 60) : ''}
                          onChange={(e) => {
                            const val = parseInt(e.target.value);
                            updateMethod('dailyLimits', { ...rule.methods.dailyLimits, [i]: isNaN(val) ? null : val * 60 });
                          }}
                          className="w-16 bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-lg px-2 py-1 text-right font-bold"
                        />
                        <span className="text-[10px] text-zinc-400 font-bold uppercase">{t("minAbbr") || "min"}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </Card>

        {/* 4. Session Limit */}
        <Card className="p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-500/10 flex items-center justify-center text-blue-500">
                <Zap size={20} />
              </div>
              <div>
                <div className="font-bold text-sm">{t('sessionLimit') || 'Session Limit'}</div>
                <div className="text-[10px] text-slate-500 uppercase font-bold tracking-tight">{t('maxTimePerVisit') || 'Max time per visit'}</div>
              </div>
            </div>
            <input 
              type="checkbox" 
              checked={!!rule.methods.sessionLimit}
              onChange={(e) => updateMethod('sessionLimit', e.target.checked ? { duration: 10 * 60, cooldown: 5 * 60 } : undefined)}
              className="w-10 h-5 rounded-full bg-zinc-200 checked:bg-blue-500 appearance-none transition-all cursor-pointer relative after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-white after:rounded-full after:transition-all checked:after:left-5.5" 
            />
          </div>
          <AnimatePresence>
            {rule.methods.sessionLimit && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="overflow-hidden"
              >
                <div className="grid grid-cols-2 gap-4 pt-4 mt-4 border-t border-zinc-50 dark:border-zinc-800/50">
                  <div>
                    <label className="text-[10px] font-bold text-zinc-400 uppercase block mb-1">{t('durationMin') || 'Duration (min)'}</label>
                    <input type="number" value={rule.methods.sessionLimit.duration / 60} onChange={(e) => updateMethod('sessionLimit', { ...rule.methods.sessionLimit!, duration: parseInt(e.target.value) * 60 })} className="w-full bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-lg px-3 py-2 text-xs font-bold" />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-zinc-400 uppercase block mb-1">{t('cooldownMin') || 'Cooldown (min)'}</label>
                    <input type="number" value={rule.methods.sessionLimit.cooldown / 60} onChange={(e) => updateMethod('sessionLimit', { ...rule.methods.sessionLimit!, cooldown: parseInt(e.target.value) * 60 })} className="w-full bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-lg px-3 py-2 text-xs font-bold" />
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </Card>

        {/* 5. Manual Session Timer */}
        <Card className="p-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 flex items-center justify-center text-indigo-500">
              <Timer size={20} />
            </div>
            <div>
              <div className="font-bold text-sm">{t('manualTimer') || 'Manual Timer'}</div>
              <div className="text-[10px] text-slate-500 uppercase font-bold tracking-tight">{t('promptForTimeOnOpen') || 'Prompt for time on open'}</div>
            </div>
          </div>
          <input 
            type="checkbox" 
            checked={!!rule.methods.manualSessionTimer}
            onChange={(e) => updateMethod('manualSessionTimer', e.target.checked)}
            className="w-10 h-5 rounded-full bg-zinc-200 checked:bg-indigo-500 appearance-none transition-all cursor-pointer relative after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-white after:rounded-full after:transition-all checked:after:left-5.5" 
          />
        </Card>

        {/* 6. Challenge Gate */}
        <Card className="p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-slate-200 dark:bg-zinc-800 flex items-center justify-center text-slate-800 dark:text-white">
                <Type size={20} />
              </div>
              <div>
                <div className="font-bold text-sm">{t('challengeGate') || 'Challenge Gate'}</div>
                <div className="text-[10px] text-slate-500 uppercase font-bold tracking-tight">{t('typeSentencesToEnter') || 'Type sentences to enter'}</div>
              </div>
            </div>
            <input 
              type="checkbox" 
              checked={!!rule.methods.challengeGate}
              onChange={(e) => updateMethod('challengeGate', e.target.checked ? { sentences: ["I am focusing on my goals.", "Distractions are temporary."] } : undefined)}
              className="w-10 h-5 rounded-full bg-zinc-200 checked:bg-zinc-900 dark:checked:bg-white appearance-none transition-all cursor-pointer relative after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-white dark:after:bg-zinc-900 after:rounded-full after:transition-all checked:after:left-5.5" 
            />
          </div>
          <AnimatePresence>
            {rule.methods.challengeGate && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="overflow-hidden"
              >
                <div className="space-y-2 pt-4 mt-4 border-t border-zinc-50 dark:border-zinc-800/50">
                  {rule.methods.challengeGate.sentences.map((s, idx) => (
                    <div key={idx} className="flex gap-2">
                      <input type="text" value={s} onChange={(e) => {
                        const newSentences = [...rule.methods.challengeGate!.sentences];
                        newSentences[idx] = e.target.value;
                        updateMethod('challengeGate', { sentences: newSentences });
                      }} className="flex-1 bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-lg px-3 py-2 text-xs" />
                      <button onClick={() => updateMethod('challengeGate', { sentences: rule.methods.challengeGate!.sentences.filter((_, i) => i !== idx) })} className="text-rose-500"><X size={14} /></button>
                    </div>
                  ))}
                  <Button variant="ghost" className="w-full text-[10px] font-bold uppercase" onClick={() => updateMethod('challengeGate', { sentences: [...rule.methods.challengeGate!.sentences, ""] })}>{t('addSentence') || 'Add Sentence'}</Button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </Card>

        {/* 7. Interrupt Mode */}
        <Card className="p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-100 dark:bg-rose-500/20 flex items-center justify-center text-rose-600">
                <Activity size={20} />
              </div>
              <div>
                <div className="font-bold text-sm">{t('interruptMode') || 'Interrupt Mode'}</div>
                <div className="text-[10px] text-slate-500 uppercase font-bold tracking-tight">{t('randomFocusChecks') || 'Random focus checks'}</div>
              </div>
            </div>
            <input 
              type="checkbox" 
              checked={!!rule.methods.interruptMode}
              onChange={(e) => updateMethod('interruptMode', e.target.checked ? { frequencyMinutes: 20, waitSeconds: 10 } : undefined)}
              className="w-10 h-5 rounded-full bg-zinc-200 checked:bg-rose-600 appearance-none transition-all cursor-pointer relative after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-white after:rounded-full after:transition-all checked:after:left-5.5" 
            />
          </div>
          <AnimatePresence>
            {rule.methods.interruptMode && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="overflow-hidden"
              >
                <div className="grid grid-cols-2 gap-4 pt-4 mt-4 border-t border-zinc-50 dark:border-zinc-800/50">
                  <div>
                    <label className="text-[10px] font-bold text-zinc-400 uppercase block mb-1">{t('everyMin') || 'Every (min)'}</label>
                    <input 
                      type="number" 
                      min="1"
                      value={rule.methods.interruptMode.frequencyMinutes} 
                      onChange={(e) => {
                        let val = parseInt(e.target.value);
                        updateMethod('interruptMode', { ...rule.methods.interruptMode!, frequencyMinutes: isNaN(val) ? 1 : val });
                      }}
                      onBlur={(e) => {
                        let val = parseInt(e.target.value);
                        if (isNaN(val) || val < 1) val = 1;
                        updateMethod('interruptMode', { ...rule.methods.interruptMode!, frequencyMinutes: val });
                      }}
                      className="w-full bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-lg px-3 py-2 text-xs font-bold" 
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-zinc-400 uppercase block mb-1">{t('waitSec') || 'Wait (sec)'}</label>
                    <input type="number" value={rule.methods.interruptMode.waitSeconds} onChange={(e) => updateMethod('interruptMode', { ...rule.methods.interruptMode!, waitSeconds: parseInt(e.target.value) })} className="w-full bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-lg px-3 py-2 text-xs font-bold" />
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </Card>
      </div>

      {/* Advanced Section: Blocking Methods */}
      <div className="space-y-4">
        <h3 className="text-sm font-bold text-slate-500 uppercase tracking-wider px-1">{t('blockingBehavior') || 'Blocking methods'}</h3>
        <Card className="p-4 space-y-2 divide-y divide-zinc-50 dark:divide-zinc-800">
          {[
            { id: 'closeTab', label: t('closeTab') || 'Close Tab', icon: <XCircle size={16} /> },
            { id: 'redirect', label: t('redirectUrl') || 'Redirect to URL', icon: <ExternalLink size={16} /> },
            { id: 'showOverlay', label: t('showOverlay') || 'Show Blockscreen Overlay', icon: <Monitor size={16} /> },
            { id: 'blockRequest', label: t('blockRequest') || 'Block Request (DNR)', icon: <Globe size={16} /> },
            { id: 'gentleNudge', label: 'Gentle Nudge Notification', icon: <Monitor size={16} /> },
            { id: 'password', label: 'Password Protection', icon: <Lock size={16} /> },
          ].map((item) => (
            <div key={item.id} className="flex flex-col gap-4 py-3 first:pt-0 last:pb-0">
              <div 
                className="flex items-center justify-between cursor-pointer group"
                onClick={() => updateBehavior(item.id, true)}
              >
                <div className="flex items-center gap-3">
                  <div className={cn(
                    "w-8 h-8 rounded-lg flex items-center justify-center transition-colors",
                    rule.behavior?.[item.id as keyof UsageRule['behavior']] 
                      ? "bg-emerald-500 text-white" 
                      : "bg-slate-200 dark:bg-zinc-800 text-slate-500 group-hover:bg-slate-300 dark:group-hover:bg-zinc-700"
                  )}>
                    {item.icon}
                  </div>
                  <div className="flex items-center gap-2">
                    <div className={cn(
                      "text-sm font-bold transition-colors",
                      rule.behavior?.[item.id as keyof UsageRule['behavior']] ? "text-emerald-600 dark:text-emerald-400" : "text-slate-800 dark:text-zinc-100"
                    )}>
                      {item.label}
                    </div>
                    {item.id === 'password' && (
                      <div className="relative group/tooltip flex items-center" onClick={(e) => e.stopPropagation()}>
                        <Info size={14} className="text-zinc-400 hover:text-slate-500 dark:text-slate-500 dark:hover:text-zinc-400 cursor-help" />
                        <div className="absolute left-1/2 bottom-full mb-2 -translate-x-1/2 hidden group-hover/tooltip:block bg-zinc-950 dark:bg-zinc-900 text-white text-[11px] leading-snug rounded-lg px-2.5 py-1.5 w-48 text-center shadow-lg pointer-events-none z-50">
                          This is not 100% effective. Determined people can bypass.
                          <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-zinc-950 dark:border-t-zinc-900" />
                        </div>
                      </div>
                    )}
                  </div>
                </div>
                <div className={cn(
                  "w-5 h-5 rounded-full border-2 flex items-center justify-center transition-all",
                  rule.behavior?.[item.id as keyof UsageRule['behavior']] 
                    ? "border-emerald-500 bg-emerald-500" 
                    : "border-zinc-300 dark:border-zinc-600"
                )}>
                  {rule.behavior?.[item.id as keyof UsageRule['behavior']] && (
                    <div className="w-2 h-2 rounded-full bg-white" />
                  )}
                </div>
              </div>
              <AnimatePresence>
              {item.id === 'redirect' && rule.behavior?.redirect && (
                <motion.div 
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  className="overflow-hidden"
                >
                  <div className="pl-11 pt-2 pb-1">
                    <RedirectInput
                      placeholder={t("urlPlaceholder") || "https://khanacademy.org"}
                      redirectUrl={rule.behavior?.redirectUrl || ''}
                      onSave={(normalizedUrl) => updateRule({
                        behavior: {
                          ...rule.behavior!,
                          redirectUrl: normalizedUrl
                        }
                      })}
                    />
                  </div>
                </motion.div>
              )}
              {item.id === 'password' && rule.behavior?.password && (
                <motion.div 
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  className="overflow-hidden"
                >
                  <div className="pl-11 pt-2 pb-1 space-y-2">
                    {rule.behavior?.passwordMasked && rule.behavior?.passwordValue ? (
                      <div className="flex items-center gap-2">
                        <input 
                          type="password" 
                          disabled
                          value="••••••••"
                          className="flex-1 bg-slate-200 dark:bg-zinc-800 text-zinc-400 border-none rounded-lg px-3 py-2 text-xs font-bold outline-none cursor-not-allowed"
                        />
                        <button
                          onClick={() => {
                            updateRule({
                              behavior: {
                                ...rule.behavior!,
                                passwordValue: '',
                                passwordMasked: false
                              }
                            });
                          }}
                          className="px-3 py-2 bg-rose-50 hover:bg-rose-100 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 text-rose-500 rounded-lg text-xs font-bold transition-colors"
                        >
                          Reset
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1">
                        <input 
                          type="text" 
                          placeholder="Type password..."
                          value={rule.behavior?.passwordValue || ''}
                          onChange={(e) => updateRule({
                            behavior: {
                              ...rule.behavior!,
                              passwordValue: e.target.value,
                              passwordMasked: false
                            }
                          })}
                          className="w-full bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-lg px-3 py-2 text-xs font-bold focus:ring-2 focus:ring-emerald-500 outline-none"
                        />
                        <p className="text-[10px] text-slate-500 font-bold uppercase tracking-tight">Plain text (will be masked after you close the sidepanel)</p>
                      </div>
                    )}
                  </div>
                </motion.div>
              )}
              </AnimatePresence>
            </div>
          ))}
        </Card>
      </div>

      <AnimatePresence>
        {exceptionModalDomain && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex py-10 justify-center overflow-y-auto px-4"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="mt-auto mb-auto w-full max-w-md bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 rounded-[2rem] shadow-2xl p-6 relative"
            >
              <button 
                onClick={() => setExceptionModalDomain(null)}
                className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center rounded-full bg-slate-200 hover:bg-slate-300 dark:bg-zinc-800 dark:hover:bg-zinc-700 transition"
              >
                <X size={16} />
              </button>

              <div className="flex items-center gap-2 mb-4 pr-8">
                 <SiteIcon domain={exceptionModalDomain} size={24} />
                 <h2 className="text-lg font-bold text-slate-800 dark:text-white">Allowlist</h2>
                 <span className="text-xs px-2 py-0.5 bg-slate-200 dark:bg-zinc-800 rounded-md font-mono text-slate-500">{exceptionModalDomain}</span>
              </div>

              <div className="space-y-3">
                <div>
                  <p className="text-sm text-slate-500 leading-tight mb-2">One URL per line. Use * in URLs for wildcard. Add a display name in brackets after the URL.</p>
                  <textarea 
                    defaultValue={(rule.exceptions && rule.exceptions[exceptionModalDomain]) ? rule.exceptions[exceptionModalDomain].join('\n') : ''}
                    onBlur={(e) => {
                      if (!isPremium) return;
                      const lines = e.target.value.split('\n').map(l => l.trim()).filter(Boolean);
                      updateRule({
                        exceptions: {
                          ...(rule.exceptions || {}),
                          [exceptionModalDomain]: lines
                        }
                      });
                    }}
                    placeholder={`https://${exceptionModalDomain}/direct/* (Chat Page)\nhttps://${exceptionModalDomain}/messages/*`}
                    className="w-full bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-xl p-4 text-sm font-mono min-h-[160px] focus:ring-2 focus:ring-emerald-500 resize-none outline-none leading-relaxed"
                  />
                </div>

                <Button 
                  variant="primary" 
                  className={`w-full relative ${
                    !isPremium 
                      ? 'border border-amber-400 dark:border-amber-500 bg-amber-50/60 dark:bg-amber-500/10 hover:bg-amber-100/60 dark:hover:bg-amber-500/20 text-amber-950 dark:text-amber-200' 
                      : ''
                  }`}
                  onClick={() => {
                    if (!isPremium) {
                      setExceptionModalDomain(null);
                      navigate('/premium');
                      return;
                    }
                    setExceptionModalDomain(null);
                  }}
                >
                  Save Allowlist
                  {!isPremium && (
                    <span className="absolute -top-2 -right-2 text-[16px] leading-none select-none">✨</span>
                  )}
                </Button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  </div>
);
};
