import type { FunctionDeclaration } from 'firebase/ai';
import { focusTools } from './tools/focusTools';
import { usageStatsTools } from './tools/usageStatsTools';
import { settingsTools } from './tools/settingsTools';
import { appealTools } from './tools/appealTools';
import { tabTools } from './tools/tabTools';
import { rulesTools } from './tools/rulesTools';
import type { GuardianIntentCategory, GuardianToolSpec } from './types';

const ALL_GUARDIAN_TOOLS: GuardianToolSpec[] = [
  ...focusTools,
  ...usageStatsTools,
  ...settingsTools,
  ...appealTools,
  ...tabTools,
  ...rulesTools,
];

const TOOL_MAP = new Map<string, GuardianToolSpec>(
  ALL_GUARDIAN_TOOLS.map((spec) => [spec.name, spec])
);

export const guardianToolRegistry = {
  getAllTools(): GuardianToolSpec[] {
    return ALL_GUARDIAN_TOOLS;
  },

  getTool(name: string): GuardianToolSpec | undefined {
    return TOOL_MAP.get(name);
  },

  getAllDeclarations(): FunctionDeclaration[] {
    return ALL_GUARDIAN_TOOLS.map((t) => t.declaration);
  },

  /**
   * Selects ONLY tools relevant to the active conversation intents so small on-device
   * models (Gemini Nano) stay fast, accurate, and don't trigger spurious calls.
   * Returns an empty array for pure greetings or general coaching questions.
   */
  selectToolsForIntents(intents: Iterable<GuardianIntentCategory>): GuardianToolSpec[] {
    const active = new Set(intents);
    active.delete('general');
    if (active.size === 0) return [];

    return ALL_GUARDIAN_TOOLS.filter((tool) =>
      tool.categories.some((cat) => active.has(cat))
    );
  },
};
