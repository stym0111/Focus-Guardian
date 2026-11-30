import {
  getAI,
  getGenerativeModel,
  GoogleAIBackend,
  InferenceMode,
  type Content,
  type Part,
} from 'firebase/ai';
import { app } from '../firebase';
import {
  CLASSIFIER_SYSTEM_PROMPT,
  SUPREME_COURT_SYSTEM_PROMPT,
  buildClassifierUserPrompt,
  buildSupremeCourtContextBlock,
  type PageContextInput,
} from './prompts';
import {
  GUARDIAN_FUNCTION_DECLARATIONS,
  executeGuardianTool,
  type GuardianToolContext,
} from './tools';
import type { GuardianVerdictCode, Settings } from '../types';

export type AIInferencePreference = NonNullable<Settings['aiInferenceMode']>;
export type AICloudModel = NonNullable<Settings['aiCloudModel']>;
export type OnDeviceStatus = 'available' | 'downloadable' | 'downloading' | 'unavailable';

const ai = getAI(app, { backend: new GoogleAIBackend() });

const DEFAULT_CLOUD_MODEL: AICloudModel = 'gemini-2.5-flash-lite';

function mapInferenceMode(pref: AIInferencePreference = 'prefer_on_device'): InferenceMode {
  switch (pref) {
    case 'only_on_device':
      return InferenceMode.ONLY_ON_DEVICE;
    case 'only_in_cloud':
      return InferenceMode.ONLY_IN_CLOUD;
    case 'prefer_in_cloud':
      return InferenceMode.PREFER_IN_CLOUD;
    case 'prefer_on_device':
    default:
      return InferenceMode.PREFER_ON_DEVICE;
  }
}

/**
 * Checks local Chrome Prompt API (Gemini Nano) availability without triggering downloads.
 */
export async function checkOnDeviceAvailability(): Promise<OnDeviceStatus> {
  try {
    const g = globalThis as any;
    if (g.LanguageModel && typeof g.LanguageModel.availability === 'function') {
      const status = await g.LanguageModel.availability();
      if (status === 'available' || status === 'readily') return 'available';
      if (status === 'downloadable' || status === 'after-download') return 'downloadable';
      if (status === 'downloading') return 'downloading';
      return 'unavailable';
    }
    if (g.ai?.languageModel?.capabilities) {
      const caps = await g.ai.languageModel.capabilities();
      if (caps?.available === 'readily') return 'available';
      if (caps?.available === 'after-download') return 'downloadable';
      return 'unavailable';
    }
  } catch {
    // Ignore probe errors in unsupported browsers
  }
  return 'unavailable';
}

export interface ClassificationResult {
  verdict: GuardianVerdictCode;
  source: 'on_device' | 'in_cloud';
  rawText: string;
}

/**
 * AI #1 — Single-character (0 | 1 | 2 | 3) hybrid page classifier via Firebase AI Logic.
 * Uses local Gemini Nano on desktop when available and preferred, seamlessly falling back
 * to cloud Gemini via Firebase AI Logic.
 */
export async function classifyPageHybrid(
  input: PageContextInput,
  inferenceMode: AIInferencePreference = 'prefer_on_device',
  cloudModel: AICloudModel = DEFAULT_CLOUD_MODEL
): Promise<ClassificationResult> {
  const mode = mapInferenceMode(inferenceMode);
  const userPrompt = buildClassifierUserPrompt(input);

  const model = getGenerativeModel(ai, {
    mode,
    inCloudParams: {
      model: cloudModel,
      systemInstruction: CLASSIFIER_SYSTEM_PROMPT,
      generationConfig: {
        maxOutputTokens: 4,
        temperature: 0.1,
      },
    },
    onDeviceParams: {
      createOptions: {
        initialPrompts: [
          { role: 'system', content: [{ type: 'text', value: CLASSIFIER_SYSTEM_PROMPT }] },
        ],
        temperature: 0.1,
        topK: 3,
      },
    },
  });

  const result = await model.generateContent(userPrompt);
  const rawText = (result.response.text() || '').trim();
  const match = rawText.match(/[0-3]/);
  const verdict = (match ? parseInt(match[0], 10) : 1) as GuardianVerdictCode;
  const source: 'on_device' | 'in_cloud' =
    (result.response as any).inferenceSource === 'on_device' ? 'on_device' : 'in_cloud';

  return { verdict, source, rawText };
}

/**
 * Strips any internal [[TOOL:{...}]] directives from visible streaming text so
 * raw commands never flash in the chat UI.
 */
function stripInternalDirectives(fullText: string): {
  visibleText: string;
  toolDirectives: Array<{ name: string; args: Record<string, any> }>;
} {
  const toolDirectives: Array<{ name: string; args: Record<string, any> }> = [];
  let cleaned = fullText.replace(/\[\[TOOL:(\{[\s\S]*?\})\]\]/g, (_match, jsonStr) => {
    try {
      const parsed = JSON.parse(jsonStr);
      if (parsed && typeof parsed.name === 'string') {
        toolDirectives.push({ name: parsed.name, args: parsed.args || {} });
      }
    } catch {
      // Ignore malformed directive
    }
    return '';
  });

  // Hide an incomplete trailing `[[TOOL:...` marker while streaming
  const partialIdx = cleaned.indexOf('[[TOOL:');
  if (partialIdx !== -1) {
    cleaned = cleaned.slice(0, partialIdx);
  }
  const trailingBracketIdx = cleaned.lastIndexOf('[[');
  if (trailingBracketIdx !== -1 && trailingBracketIdx >= cleaned.length - 8) {
    cleaned = cleaned.slice(0, trailingBracketIdx);
  }

  return { visibleText: cleaned.trimStart(), toolDirectives };
}

export interface StreamSupremeCourtParams {
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  userMessage: string;
  contextSnapshot: Parameters<typeof buildSupremeCourtContextBlock>[0];
  toolContext: GuardianToolContext;
  inferenceMode?: AIInferencePreference;
  cloudModel?: AICloudModel;
  onTextUpdate: (visibleText: string) => void;
  onToolAction: (actionSummary: string) => void;
}

export interface StreamSupremeCourtResult {
  text: string;
  source: 'on_device' | 'in_cloud';
  toolActions: string[];
}

/**
 * AI #2 — Streaming "Supreme Court" Guardian AI chat with hybrid inference + real tool execution.
 * Automatically executes native Firebase AI Logic function calls (cloud) AND internal
 * [[TOOL:...]] calls (on-device Gemini Nano) while streaming only clean human prose.
 */
export async function streamSupremeCourtChat(
  params: StreamSupremeCourtParams
): Promise<StreamSupremeCourtResult> {
  const {
    history,
    userMessage,
    contextSnapshot,
    toolContext,
    inferenceMode = 'prefer_on_device',
    cloudModel = DEFAULT_CLOUD_MODEL,
    onTextUpdate,
    onToolAction,
  } = params;

  const mode = mapInferenceMode(inferenceMode);
  const contextHeader = buildSupremeCourtContextBlock(contextSnapshot);
  const systemPrompt = `${SUPREME_COURT_SYSTEM_PROMPT}\n\n${contextHeader}`;

  const model = getGenerativeModel(ai, {
    mode,
    inCloudParams: {
      model: cloudModel,
      systemInstruction: systemPrompt,
      tools: [{ functionDeclarations: GUARDIAN_FUNCTION_DECLARATIONS }],
      generationConfig: {
        temperature: 0.4,
      },
    },
    onDeviceParams: {
      createOptions: {
        initialPrompts: [{ role: 'system', content: [{ type: 'text', value: systemPrompt }] }],
        temperature: 0.4,
        topK: 16,
      },
    },
  });

  // Keep recent history compact (last 10 turns) for low latency & token efficiency
  const contents: Content[] = history.slice(-10).map((msg) => ({
    role: msg.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: msg.text }],
  }));
  contents.push({
    role: 'user',
    parts: [{ text: userMessage }],
  });

  const executedSummaries: string[] = [];
  let finalVisibleText = '';
  let lastSource: 'on_device' | 'in_cloud' = 'in_cloud';

  // Max 3 tool-execution rounds to guarantee bounded latency
  for (let round = 0; round < 3; round++) {
    const streamResult = await model.generateContentStream({ contents });
    let roundRawText = '';

    for await (const chunk of streamResult.stream) {
      let chunkText = '';
      try {
        chunkText = chunk.text() || '';
      } catch {
        chunkText = '';
      }
      if (chunkText) {
        roundRawText += chunkText;
        const { visibleText } = stripInternalDirectives(roundRawText);
        if (visibleText) {
          onTextUpdate(visibleText);
        }
      }
    }

    const aggregated = await streamResult.response;
    if ((aggregated as any).inferenceSource === 'on_device') {
      lastSource = 'on_device';
    } else {
      lastSource = 'in_cloud';
    }

    // 1. Check native Gemini function calls
    const nativeCalls =
      typeof aggregated.functionCalls === 'function' ? aggregated.functionCalls() : [];

    if (nativeCalls && nativeCalls.length > 0) {
      // Append model turn containing function calls
      const modelParts: Part[] = aggregated.candidates?.[0]?.content?.parts || [];
      contents.push({ role: 'model', parts: modelParts });

      const responseParts: Part[] = [];
      for (const call of nativeCalls) {
        const res = await executeGuardianTool(
          call.name,
          (call.args as Record<string, any>) || {},
          toolContext
        );
        executedSummaries.push(res.summary);
        onToolAction(res.summary);
        responseParts.push({
          functionResponse: {
            name: call.name,
            response: res.data,
          },
        });
      }
      contents.push({ role: 'function', parts: responseParts });
      continue;
    }

    // 2. Check on-device [[TOOL:...]] directives
    const { visibleText, toolDirectives } = stripInternalDirectives(roundRawText);
    if (toolDirectives.length > 0) {
      const resultsLog: string[] = [];
      for (const directive of toolDirectives) {
        const res = await executeGuardianTool(directive.name, directive.args, toolContext);
        executedSummaries.push(res.summary);
        onToolAction(res.summary);
        resultsLog.push(`Tool ${directive.name} result: ${JSON.stringify(res.data)}`);
      }
      contents.push({ role: 'model', parts: [{ text: visibleText || 'Checking...' }] });
      contents.push({
        role: 'user',
        parts: [
          {
            text: `[Internal Tool Results — do NOT print JSON or codes]\n${resultsLog.join('\n')}\nNow reply concisely to the user.`,
          },
        ],
      });
      continue;
    }

    finalVisibleText = visibleText;
    break;
  }

  return {
    text: finalVisibleText.trim() || 'Done.',
    source: lastSource,
    toolActions: executedSummaries,
  };
}
