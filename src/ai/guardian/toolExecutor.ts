import { guardianToolRegistry } from './toolRegistry';
import { resolveEnvRules } from './tools/utils';
import type { GuardianToolEnv, GuardianToolExecutionResult } from './types';

export interface ExecuteToolOptions {
  /**
   * Must be true only when the user explicitly confirmed a consequential action
   * (e.g. via confirmation card or confirmed follow-up).
   */
  confirmed?: boolean;
}

export const guardianToolExecutor = {
  async execute(
    name: string,
    rawArgs: Record<string, any> = {},
    env: GuardianToolEnv,
    options?: ExecuteToolOptions
  ): Promise<GuardianToolExecutionResult> {
    const spec = guardianToolRegistry.getTool(name);
    if (!spec) {
      return {
        ok: false,
        tool: name,
        riskLevel: 'read_only',
        summary: `Unknown tool: ${name}`,
        error: `Unknown tool "${name}".`,
        data: { ok: false, error: `Unknown tool "${name}".` },
      };
    }

    const normalizedRaw = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const validation = spec.validateArgs(normalizedRaw);
    if (validation.ok === false) {
      return {
        ok: false,
        tool: spec.name,
        riskLevel: spec.riskLevel,
        summary: `Invalid ${spec.name} arguments`,
        error: validation.error,
        data: { ok: false, error: validation.error },
      };
    }

    if (!options?.confirmed && spec.requiresConfirmation) {
      // Ensure lazy-loaded rules are hydrated before synchronous confirmation checks
      if (spec.categories.includes('rules') && (!env.rules || env.rules.length === 0) && env.getRules) {
        await resolveEnvRules(env).catch(() => []);
      }
      const confirmationAction = spec.requiresConfirmation(validation.args, env);
      if (confirmationAction) {
        return {
          ok: true,
          tool: spec.name,
          riskLevel: spec.riskLevel,
          summary: `Confirmation required for ${spec.name}`,
          requiresConfirmation: true,
          confirmationAction,
          data: {
            ok: false,
            status: 'confirmation_required',
            message: confirmationAction.summary,
          },
        };
      }
    }

    try {
      const result = await spec.execute(validation.args, env);
      const isOk = result.data?.ok !== false;
      return {
        ok: isOk,
        tool: spec.name,
        riskLevel: spec.riskLevel,
        summary: result.summary,
        data: result.data,
        ...(result.renderSettingIds?.length ? { renderSettingIds: result.renderSettingIds } : {}),
        ...(isOk ? {} : { error: result.data?.error }),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        tool: spec.name,
        riskLevel: spec.riskLevel,
        summary: `Tool ${spec.name} failed`,
        error: message,
        data: { ok: false, error: `Execution failed: ${message}` },
      };
    }
  },
};
