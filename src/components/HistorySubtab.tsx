import React, { useState, useMemo, useEffect } from 'react';
import { useAppContext } from '../contexts/AppContext';
import { useTranslation } from '../contexts/I18nContext';
import { Play, Pause, Trash2, Search, Calendar, Plus, CalendarX2, ListTodo, Clock } from 'lucide-react';
import { cn } from '../lib/utils';
import { dbService } from '../services/db';
import { FocusHistory, PomodoroTask } from '../types';

function extractTagsAndName(input: string) {
  const tagRegex = /#([^\s#]+)/g;
  const tags: string[] = [];
  let match;
  while ((match = tagRegex.exec(input)) !== null) {
    const rawTag = match[1];
    if (rawTag && !tags.some(t => t.toLowerCase() === rawTag.toLowerCase())) {
      tags.push(rawTag);
    }
  }
  const name = input.replace(tagRegex, '').replace(/\s+/g, ' ').trim();
  return { name, tags };
}

interface HistorySubtabProps {
  onSwitchToPomodoro?: () => void;
}

export const HistorySubtab: React.FC<HistorySubtabProps> = ({ onSwitchToPomodoro }) => {
  const { t } = useTranslation();
  const {
    focusHistory = [],
    pomodoroTasks = [],
    setPomodoroTasks,
    focusSession,
    setFocusSession,
    startSession
  } = useAppContext() as any;

  const [viewMode, setViewMode] = useState<'day' | 'task'>('task');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editTaskInput, setEditTaskInput] = useState('');

  const handleToggleSearchTag = (tag: string) => {
    const cleanTag = tag.replace(/^#/, '');
    setSearchQuery(prev => {
      const words = prev.trim().split(/\s+/).filter(Boolean);
      const exists = words.some(w => w.replace(/^#/, '').toLowerCase() === cleanTag.toLowerCase());

      if (exists) {
        const remaining = words.filter(w => w.replace(/^#/, '').toLowerCase() !== cleanTag.toLowerCase());
        return remaining.join(' ');
      } else {
        const newTagStr = `#${cleanTag}`;
        return prev.trim() ? `${prev.trim()} ${newTagStr}` : newTagStr;
      }
    });
  };

  // Auto-refresh tasks from DB if needed
  useEffect(() => {
    const fetchTasks = async () => {
      const tasks = await dbService.getPomodoroTasks();
      if (tasks && setPomodoroTasks) {
        setPomodoroTasks(tasks);
      }
    };
    fetchTasks();
  }, []);

  const handleAddItem = async () => {
    if (viewMode === 'task') {
      const text = searchQuery.trim();
      const { name, tags } = extractTagsAndName(text || 'New Task');
      const newTask: PomodoroTask = {
        id: Math.random().toString(36).substr(2, 9),
        name: name || 'New Task',
        tags,
        createdAt: Date.now(),
        targetSessions: 1,
        isCompleted: false
      };
      await dbService.savePomodoroTask(newTask);
      setSearchQuery('');
      if (!text) {
        setEditingTaskId(newTask.id);
        setEditTaskInput(''); // Do not show 'New Task' in editable container while typing
      }
    } else {
      // Day view: add a pomodoro history entry
      const newEntry: FocusHistory = {
        id: Math.random().toString(36).substr(2, 9),
        startTime: Date.now(),
        duration: 1500, // 25 min default
        targetDuration: 1500,
        mode: 'Pomodoro',
        completed: true,
        task: searchQuery.trim() || 'Focus Session'
      };
      await dbService.saveFocusHistory(newEntry);
      setSearchQuery('');
    }
  };

  const handleUpdateTask = async (task: PomodoroTask) => {
    const text = editTaskInput.trim();
    const { name, tags } = extractTagsAndName(text);
    const finalName = name || (task.name === 'New Task' ? 'New Task' : (task.name || 'New Task'));
    const updated = { ...task, name: finalName, tags };
    await dbService.savePomodoroTask(updated);
    setEditingTaskId(null);
  };

  const handleDeleteTask = async (id: string) => {
    await dbService.deletePomodoroTask(id);
  };

  const handleDeleteHistory = async (id: string) => {
    await dbService.deleteFocusHistory(id);
  };

  const handlePlayPauseTask = (task: PomodoroTask) => {
    const isThisTaskActive = focusSession.isActive && (focusSession.taskId === task.id || focusSession.task?.toLowerCase() === task.name.toLowerCase());
    if (isThisTaskActive) {
      startSession(true);
    } else {
      setFocusSession((prev: any) => ({
        ...prev,
        task: task.name,
        taskId: task.id,
        isActive: false
      }));
      setTimeout(() => {
        startSession(true);
      }, 50);

      if (onSwitchToPomodoro) {
        onSwitchToPomodoro();
      }
    }
  };

  // Safe helpers
  const getSafeDuration = (session: Partial<FocusHistory>) => {
    if (!session) return 0;
    const dur = Number(session.duration);
    if (!isNaN(dur) && dur >= 0) return dur;
    const target = Number(session.targetDuration);
    if (!isNaN(target) && target >= 0) return target;
    return 0;
  };
  const getSafeStartTime = (session: Partial<FocusHistory>) => {
    if (!session) return Date.now();
    const st = Number(session.startTime);
    if (!isNaN(st) && st > 0) return st;
    return Date.now();
  };
  const getIsoDateKey = (timestamp: number) => {
    const d = new Date(timestamp);
    if (isNaN(d.getTime())) return '1970-01-01';
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  // Combine live session with history
  let combinedHistory = [...focusHistory];
  const isCurrentlyActive = focusSession.isActive || (focusSession.remainingTime < focusSession.duration && focusSession.remainingTime > 0);
  if (isCurrentlyActive) {
    const activeId = focusSession.sessionId || 'active-session';
    const activeStartTime = getSafeStartTime(focusSession as any);
    const elapsedSeconds = Math.max(0, focusSession.duration - focusSession.remainingTime);

    const liveEntry: FocusHistory = {
      id: activeId,
      startTime: activeStartTime,
      duration: elapsedSeconds,
      targetDuration: focusSession.duration,
      mode: focusSession.mode,
      completed: false,
      task: focusSession.task,
      taskId: focusSession.taskId
    };

    const existingIdx = combinedHistory.findIndex(h => {
      if (h.id === activeId) return true;
      if (activeStartTime && Math.abs(getSafeStartTime(h) - activeStartTime) < 3000) return true;
      return false;
    });

    if (existingIdx !== -1) {
      combinedHistory[existingIdx] = liveEntry;
    } else {
      combinedHistory = combinedHistory.filter(h => h.id !== activeId && Math.abs(getSafeStartTime(h) - activeStartTime) >= 3000);
      combinedHistory.unshift(liveEntry);
    }
  }

  // Filter history by search and date
  const filteredHistory = useMemo(() => {
    const rawQ = searchQuery.toLowerCase().trim();
    const q = rawQ.replace(/^#/, '');
    return combinedHistory.filter(h => {
      const matchText = h.task ? h.task.toLowerCase().replace(/^#/, '').includes(q) : false;
      const matchDate = selectedDate ? getIsoDateKey(getSafeStartTime(h)) === selectedDate : true;
      return (q === '' || matchText) && matchDate;
    });
  }, [combinedHistory, searchQuery, selectedDate]);

  // Aggregate stats per task
  const taskStats = useMemo(() => {
    const stats: Record<string, { totalTime: number, sessions: number }> = {};
    const nameToIdMap: Record<string, string> = {};
    pomodoroTasks.forEach((t: PomodoroTask) => {
      if (t.name) nameToIdMap[t.name.toLowerCase().trim()] = t.id;
    });

    combinedHistory.forEach(h => {
      const targetId = h.taskId || (h.task ? nameToIdMap[h.task.toLowerCase().trim()] : undefined);
      if (targetId) {
        if (!stats[targetId]) stats[targetId] = { totalTime: 0, sessions: 0 };
        stats[targetId].totalTime += getSafeDuration(h);
        if (h.completed) stats[targetId].sessions += 1;
      }
    });
    return stats;
  }, [combinedHistory, pomodoroTasks]);

  const filteredTasks = useMemo(() => {
    const rawQ = searchQuery.toLowerCase().trim();
    if (!rawQ) return pomodoroTasks.slice().sort((a: PomodoroTask, b: PomodoroTask) => b.createdAt - a.createdAt);

    const terms = rawQ.split(/\s+/).filter(Boolean).map(term => term.replace(/^#/, ''));

    return pomodoroTasks.filter((t: PomodoroTask) => {
      const taskName = t.name.toLowerCase();
      const taskTags = t.tags.map(tag => tag.toLowerCase().replace(/^#/, ''));

      return terms.every(term => 
        taskName.includes(term) || taskTags.some(tag => tag.includes(term))
      );
    }).sort((a: PomodoroTask, b: PomodoroTask) => b.createdAt - a.createdAt);
  }, [pomodoroTasks, searchQuery]);

  // Group history by date
  const groupedHistory = useMemo(() => {
    const grouped = filteredHistory.reduce((acc, session) => {
      const st = getSafeStartTime(session);
      const isoKey = getIsoDateKey(st);
      
      if (!acc[isoKey]) {
        acc[isoKey] = { isoKey, sessions: [], totalDuration: 0 };
      }
      acc[isoKey].sessions.push(session);

      const safeDur = getSafeDuration(session);
      if (session.completed || safeDur > 0) {
        acc[isoKey].totalDuration += safeDur;
      }
      return acc;
    }, {} as Record<string, { isoKey: string, sessions: FocusHistory[], totalDuration: number }>);

    Object.values(grouped).forEach((g: any) => g.sessions.sort((a: any, b: any) => getSafeStartTime(b) - getSafeStartTime(a)));
    return grouped;
  }, [filteredHistory]);

  const sortedIsoKeys = Object.keys(groupedHistory).sort((a, b) => b.localeCompare(a));

  const formatHM = (d: Date) => {
    if (isNaN(d.getTime())) return '--:--';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  };

  const getGroupDisplayLabel = (isoKey: string) => {
    const todayIso = getIsoDateKey(Date.now());
    const yesterdayIso = getIsoDateKey(Date.now() - 86400000);
    if (isoKey === todayIso) return t('todayFilter') || 'Today';
    if (isoKey === yesterdayIso) return t('yesterdayFilter') || 'Yesterday';
    const parts = isoKey.split('-');
    if (parts.length === 3) {
      const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
      if (!isNaN(d.getTime())) {
        return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
      }
    }
    return isoKey;
  };

  return (
    <div className="w-full space-y-3">
      {/* Combined Single-Line Toolbar Header */}
      <div className="flex items-center gap-1.5 w-full">
        {/* Search Bar */}
        <div className="flex-1 flex items-center bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 border border-slate-300 dark:border-zinc-800 rounded-xl px-2.5 py-1.5 min-w-0">
          <Search size={15} className="text-zinc-400 shrink-0 mr-1.5" />
          <input 
            type="text" 
            placeholder={viewMode === 'task' ? "Search tasks..." : "Search history..."}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddItem();
              }
            }}
            className="w-full bg-transparent text-sm outline-none text-slate-800 dark:text-white placeholder:text-zinc-400 min-w-0"
          />
        </div>

        {/* Action 1: Plus button (out of search bar, no border) */}
        <button
          type="button"
          onClick={handleAddItem}
          title={viewMode === 'task' ? "Add new task" : "Add history entry"}
          className="p-2 hover:bg-slate-200 dark:hover:bg-zinc-800 text-slate-600 dark:text-zinc-300 rounded-xl transition-colors shrink-0"
        >
          <Plus size={18} />
        </button>

        {/* Action 2: Day/Task View Switch (out of search bar, no border) */}
        <button
          type="button"
          onClick={() => setViewMode(prev => prev === 'task' ? 'day' : 'task')}
          title={viewMode === 'task' ? "Switch to Day View" : "Switch to Task View"}
          className={cn(
            "p-2 hover:bg-slate-200 dark:hover:bg-zinc-800 rounded-xl transition-colors shrink-0",
            viewMode === 'task' ? "text-emerald-600 dark:text-emerald-400" : "text-sky-600 dark:text-sky-400"
          )}
        >
          {viewMode === 'task' ? <ListTodo size={18} /> : <Clock size={18} />}
        </button>

        {/* Action 3: Calendar Date Picker (out of search bar, no border) */}
        <div className="relative shrink-0 flex items-center">
          <input
            type="date"
            value={selectedDate || ''}
            onChange={(e) => setSelectedDate(e.target.value || null)}
            className="opacity-0 absolute inset-0 w-full h-full cursor-pointer z-10"
            title={selectedDate ? `Date filter active: ${selectedDate}` : "Filter by date"}
          />
          <button
            type="button"
            className={cn(
              "p-2 hover:bg-slate-200 dark:hover:bg-zinc-800 rounded-xl transition-colors shrink-0",
              selectedDate ? "text-emerald-600 dark:text-emerald-400" : "text-slate-600 dark:text-zinc-300"
            )}
            title={selectedDate ? `Clear date filter (${selectedDate})` : "Filter by date"}
          >
            {selectedDate ? (
              <CalendarX2 
                size={18} 
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedDate(null);
                }} 
              />
            ) : (
              <Calendar size={18} />
            )}
          </button>
        </div>
      </div>

      {viewMode === 'task' && (
        <div className="space-y-0.5 divide-y divide-zinc-100 dark:divide-zinc-800/50">
          {filteredTasks.length === 0 ? (
            <div className="text-center py-8 text-zinc-400 text-sm">
              No tasks found. Type above and click + to add one!
            </div>
          ) : (
            filteredTasks.map((task: PomodoroTask) => {
              const stats = taskStats[task.id] || { totalTime: 0, sessions: 0 };
              const totalM = Math.floor(stats.totalTime / 60);
              const isThisTaskActive = focusSession.isActive && (focusSession.taskId === task.id || focusSession.task?.toLowerCase() === task.name.toLowerCase());

              return (
                <div key={task.id} className="group relative bg-transparent py-2 px-2 flex items-center gap-3 hover:bg-slate-200/50 dark:hover:bg-zinc-800/40 rounded-xl transition-colors">
                  <button 
                    onClick={() => handlePlayPauseTask(task)}
                    title={isThisTaskActive ? "Pause current session" : "Start Pomodoro timer for this task"}
                    className={cn(
                      "w-8 h-8 shrink-0 rounded-full flex items-center justify-center transition-colors",
                      isThisTaskActive ? "bg-amber-100 text-amber-600 dark:bg-amber-900/30 dark:text-amber-400" : "bg-slate-200 text-slate-600 hover:bg-emerald-100 hover:text-emerald-600 dark:bg-zinc-800 dark:text-zinc-400 dark:hover:bg-emerald-900/30 dark:hover:text-emerald-400"
                    )}
                  >
                    {isThisTaskActive ? <Pause size={15} className="fill-current" /> : <Play size={15} className="ml-0.5 fill-current" />}
                  </button>
                  
                  <div className="flex-1 min-w-0">
                    {editingTaskId === task.id ? (
                      <textarea
                        autoFocus
                        rows={2}
                        value={editTaskInput}
                        placeholder="Task name #tag1 #tag2"
                        onChange={(e) => setEditTaskInput(e.target.value)}
                        onBlur={() => handleUpdateTask(task)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            handleUpdateTask(task);
                          }
                          if (e.key === 'Escape') setEditingTaskId(null);
                        }}
                        className="w-full bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border border-slate-300 dark:border-zinc-700 outline-none text-sm font-medium p-1.5 rounded-lg text-slate-800 dark:text-white resize-none"
                      />
                    ) : (
                      <div className="py-0.5">
                        {/* Only first line (task name) triggers editing */}
                        <div 
                          className="text-sm font-medium text-slate-800 dark:text-white truncate cursor-text hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingTaskId(task.id);
                            const rawName = task.name === 'New Task' ? '' : task.name;
                            const tagString = task.tags.length ? task.tags.map(t => `#${t}`).join(' ') : '';
                            const initialValue = rawName ? (tagString ? `${rawName} ${tagString}` : rawName) : tagString;
                            setEditTaskInput(initialValue);
                          }}
                          title="Click to edit task name and tags"
                        >
                          {task.name}
                        </div>
                        {/* Bottom line with sessions count and sharp fully-rounded no-fill tags */}
                        <div className="flex items-center gap-2 mt-0.5 flex-wrap text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                          <span>{stats.sessions}/{task.targetSessions || 1} sessions</span>
                          {task.tags.map(tag => {
                            const cleanTag = tag.replace(/^#/, '');
                            return (
                              <button
                                key={tag}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleToggleSearchTag(cleanTag);
                                }}
                                title={`Toggle search filter for tag ${cleanTag}`}
                                className="px-2 py-0.5 text-[10px] font-medium tracking-wide border border-slate-300 dark:border-zinc-700/80 text-slate-600 dark:text-zinc-400 bg-transparent rounded-full hover:border-zinc-400 dark:hover:border-zinc-500 hover:text-slate-800 dark:hover:text-white transition-colors cursor-pointer"
                              >
                                {cleanTag}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Total time / Delete button right container */}
                  <div className="flex items-center justify-end w-12 shrink-0">
                    {editingTaskId === task.id ? (
                      <span className="text-sm font-semibold tabular-nums text-slate-800 dark:text-white">
                        {totalM}m
                      </span>
                    ) : (
                      <>
                        <span className="group-hover:hidden text-sm font-semibold tabular-nums text-slate-800 dark:text-white">
                          {totalM}m
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteTask(task.id);
                          }}
                          title="Delete task"
                          className="hidden group-hover:flex w-7 h-7 items-center justify-center rounded-lg text-zinc-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
                        >
                          <Trash2 size={15} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {viewMode === 'day' && (
        <div className="space-y-4">
          {sortedIsoKeys.length === 0 ? (
            <div className="text-center py-8 text-zinc-400 text-sm">
              No history found.
            </div>
          ) : (
            sortedIsoKeys.map(isoKey => {
              const data = groupedHistory[isoKey];
              const safeTotal = isNaN(data.totalDuration) || data.totalDuration < 0 ? 0 : data.totalDuration;
              const totalM = Math.floor(safeTotal / 60);

              return (
                <div key={isoKey} className="w-full">
                  <div className="w-full py-2 flex items-center justify-between border-b border-slate-200 dark:border-zinc-800 px-1 mb-2 group/day">
                    <span className="text-sm font-semibold tracking-tight text-slate-800 dark:text-white capitalize">
                      {getGroupDisplayLabel(isoKey)}
                    </span>
                    <div className="flex items-center gap-3">
                      <span className="text-[12px] font-medium text-emerald-600 dark:text-emerald-400">
                        {totalM}m focus
                      </span>
                      <button
                        onClick={async () => {
                          if (confirm('Delete all history for this day?')) {
                            for (const s of data.sessions) {
                              if (s.id !== 'active-session') await dbService.deleteFocusHistory(s.id);
                            }
                          }
                        }}
                        className="opacity-0 group-hover/day:opacity-100 text-zinc-400 hover:text-red-500 transition-opacity"
                        title="Delete Day History"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1">
                    {data.sessions.map((session) => {
                      const st = getSafeStartTime(session);
                      const dur = getSafeDuration(session);
                      const startTime = new Date(st);
                      
                      const isLive = session.id === (focusSession.sessionId || 'active-session') && isCurrentlyActive;
                      const isCanceled = !session.completed && !isLive;
                      const minutesFocused = Math.floor(dur / 60);

                      return (
                        <div key={session.id} className="group flex items-center justify-between py-2 px-3 rounded-xl hover:bg-white dark:hover:bg-zinc-800/50 transition-colors">
                          <div className="flex flex-col flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className={cn(
                                "text-[12px] font-medium shrink-0",
                                isLive ? "text-emerald-600 dark:text-emerald-400" : "text-zinc-400"
                              )}>
                                {formatHM(startTime)}
                              </span>
                              {session.task && (
                                <span className="text-sm font-medium text-slate-600 dark:text-zinc-300 truncate">
                                  {session.task}
                                </span>
                              )}
                            </div>
                          </div>
                          
                          <div className="flex items-center gap-3 shrink-0">
                            <span className={cn(
                              "font-medium tabular-nums text-sm",
                              isLive ? "text-emerald-600 dark:text-emerald-400" : "text-slate-600 dark:text-zinc-400"
                            )}>
                              {minutesFocused > 0 ? `${minutesFocused}m` : '<1m'}
                            </span>
                            <button
                              onClick={() => handleDeleteHistory(session.id)}
                              title="Delete history entry"
                              className="opacity-0 group-hover:opacity-100 text-zinc-400 hover:text-red-500 transition-opacity"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};

