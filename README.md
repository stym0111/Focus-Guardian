# Focus Guardian

**An AI-powered Chrome extension that understands *why* you're on a webpage—so it blocks distractions without blocking your work.**

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)
![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-emerald.svg)
![Firebase AI Logic](https://img.shields.io/badge/Firebase-AI%20Logic-orange.svg)

---

## Why Focus Guardian? (AI Context vs. Traditional Blockers)

Traditional website blockers are **domain-blind and rigid**:

| Situation | Traditional Rule-Based Blocker | Focus Guardian (AI-Powered) |
| :--- | :--- | :--- |
| **YouTube tutorial during a coding sprint** | Blocks all of `youtube.com`—or forces you to unblock the whole site | Reads the page title & visible context against your focus goal and **allows the tutorial** |
| **YouTube Shorts / entertainment rabbit hole** | Allows it if `youtube.com` is unblocked | Detects distraction vs. goal and **pauses the page immediately** |
| **Login, 2FA, OAuth, Docs, Payment portals** | Breaks workflows under strict allowlists | Recognizes neutral utilities & auth flows and **never locks you out** |
| **Urgent or borderline detour** | Forces you to turn off the blocker or edit static rules | Lets you **appeal in-context to Guardian AI** for a time-boxed exception |
| **Taking a break** | Honor system or hard lockouts | **Stay in Control** checks today's usage & focus history before granting a bounded break |

Instead of maintaining brittle blocklists and allowlists for every task, you state **one clear focus goal** (for example, *"Refactor authentication flow — 45 min"*). Focus Guardian continuously aligns your browsing with that goal—and acts as a calm, grounded coach when you need flexibility or accountability.

---

## Key Features & Value Proposition

### 1. Context-Aware Focus Engine (AI #1)
- **First-Site Goal Commitment**: When no session is active, a clean Shadow-DOM overlay invites you to commit to one specific goal, duration, and optional **Strict Mode**.
- **Real-Time Page Evaluation**: Evaluates eligible web pages using URL, normalized title, and a compact visible text excerpt (~100 words) against your active goal—producing a fast 4-way decision:
  - `0` **Allow**: Supports your goal or is a neutral utility (login/2FA/SSO, docs, code, search, notes, payment, utilities).
  - `1` **Wait & Watch**: Mixed/ambiguous pages (homepages, search feeds, broad wikis) are allowed provisionally and re-checked via `chrome.alarms` after 2 minutes.
  - `2` **Ask Justification**: Borderline detours pause with an *Explain to Guardian AI* prompt.
  - `3` **Block**: Clear unrelated distractions pause behind a Shadow-DOM blockscreen with media auto-paused and an *Appeal with Guardian AI* button.
- **Zero-Churn Caching & Race Guards**: Session-scoped verdict cache (`decisionCache.ts`) with content fingerprinting prevents redundant AI calls on unchanged pages while re-evaluating automatically on SPA navigations (e.g., switching YouTube videos).

### 2. Guardian AI — Your Side-Panel Focus Coach & Arbiter (AI #2)
Clicking **Appeal with Guardian AI** (or opening the **Guardian AI** tab in the Chrome Side Panel) gives you a conversational partner grounded in real extension state:
- **Seamless Appeal Handoff**: Opens the Chrome Side Panel directly to the Guardian AI thread with the blocked URL, page title, excerpt, and active goal already attached.
- **Natural-Language Site Control & Tab Awareness**: Ask *"Which tab am I currently focused on?"* or *"Block Instagram"*—Guardian AI queries your open Chrome tabs (`get_open_tabs`), resolves the exact domain/URL, and applies session-scoped blocks or time-boxed allows (`allow_site` / `block_site`) that immediately dismiss or enforce overlays.
- **Session & Guardrail Management**: Start, extend, update goals, or end focus sessions; grant bounded **Controlled Breaks** (`grant_controlled_break`) only after auditing today's usage stats; inspect/explain settings; and enforce confirmation cards before relaxing Strict Mode or SafeSearch.
- **Adaptive Coaching Modes**: Switch between **Balanced**, **Strict**, and **Gentle** postures per conversation thread.

### 3. Deep Work, Digital Wellbeing & Productivity Suite
- **Unified Focus & Deep Work Timer**: Synchronized Pomodoro/Deep Work countdowns, task tagging, live extension badge timers, and Focus History tracking.
- **Usage Analytics & Timeline**: Daily, weekly, and monthly screen-time breakdowns, site-level stats, short-video tracking (`YouTube Shorts`, `Instagram Reels`, `TikTok`, etc.), and chronological browsing timelines.
- **Ambient Soundscapes & Voice Cues**: Offscreen audio playback (`rain`, `fire`, `breeze`, and custom sounds) plus optional `chrome.tts` focus milestone announcements.
- **Optional Classic Rule & Safety Controls**: SafeSearch enforcement via `declarativeNetRequest`, optional domain rules/schedules/cooldowns, and Firebase Auth + Firestore cloud profile & friend accountability.

---

## How Firebase AI Logic Is Used

Focus Guardian uses **Firebase AI Logic** (`firebase/ai`) as its unified inference backbone across both background classification and side-panel coaching, combining **on-device speed/privacy** with **cloud reliability**:

1. **Centralized Hybrid AI Service (`src/ai/service.ts`)**
   - Uses `getAI(app, { backend })` (supporting both `GoogleAIBackend` for the Gemini Developer API and `VertexAIBackend`) and `getGenerativeModel(ai, { mode, inCloudParams, onDeviceParams })`.
   - Supports four user-configurable inference modes (`prefer_on_device`, `prefer_in_cloud`, `only_on_device`, `only_in_cloud`) and cloud model selection (`gemini-2.5-flash-lite` default or `gemini-2.5-flash`).
   - Hardened with **Firebase App Check** (`CustomProvider` / development debug token support in `src/ai/appCheck.ts`) and automatic bidirectional fallback between on-device and cloud inference.

2. **On-Device Gemini Nano via Chrome Prompt API (`src/ai/localModel.ts`)**
   - Configures `onDeviceParams.createOptions` with explicit `expectedInputs` and `expectedOutputs` language specifications (`['de', 'en', 'es', 'fr', 'ja']`, defaulting to `'en'`) for optimal output quality and safety attestation.
   - Provides availability diagnostics (`available`, `downloadable`, `downloading`, `unavailable`) and user-activated model warmup/download progress monitoring in Settings.

3. **Two Specialized AI Pipelines**
   - **AI #1 (`src/ai/focusDecision.ts`)**: Single-turn classification (`temperature: 0.1`, `thinkingBudget: 0`, `maxOutputTokens: 16`) with strict output parsing that always fails safe to `0` (Allow) on malformed responses or network errors.
   - **AI #2 (`src/ai/guardian/orchestrator.ts`)**: Multi-round streaming tool orchestrator. In cloud mode it uses Firebase AI Logic **native Gemini Function Calling** (`FunctionDeclaration` + `Schema`); when running on-device via Gemini Nano, it injects intent-scoped tool signatures (`[[TOOL:{"name":...,"args":...}]]`) and strips internal directives from the stream in real time so raw syntax never flashes in the chat UI.

---

## Architecture

```text
+-------------------------------------------------------------------+
|                     Web Page (Content Script)                     |
|  - SPA URL & Title Observers (pushState / popstate / hashchange)  |
|  - Visible Context Extractor (URL, title, ~95-word snippet)       |
|  - Shadow DOM Overlays (Goal Prompt, Blockscreen + Appeal CTA)    |
+---------------------------------+---------------------------------+
                                  | chrome.runtime messages & storage
                                  v
+-------------------------------------------------------------------+
|              Background Service Worker (MV3)                      |
|  - Session & Deep Work State Synchronization                      |
|  - AI #1 Orchestration (focusDecision.ts) + Race Guards           |
|  - Session Decision Cache (decisionCache.ts) + Wait/Watch Alarms  |
|  - Instant Side Panel Appeal Handoff (chrome.sidePanel.open)      |
|  - Usage Tracking, Badge Timer, DNR Rules & Offscreen Audio       |
+----------------+---------------------------------+----------------+
                 |                                 |
                 v                                 v
+---------------------------------+   +-----------------------------+
|   Chrome Side Panel (React)     |   |   Firebase AI Logic & Cloud |
|  - Usage Stats & Timeline       |   |  - On-Device Gemini Nano    |
|  - Deep Work Timer & Settings   +<->+  - Cloud Gemini 2.5 Flash   |
|  - Guardian AI (AI #2 Chat UI)  |   |  - App Check, Auth,         |
|  - Tool Registry & Executor     |   |    Firestore Sync           |
+---------------------------------+   +-----------------------------+
```

### Core Modules
- `src/ai/` — Centralized Firebase AI Logic client (`service.ts`), hybrid config (`config.ts`), Chrome Prompt API diagnostics/warmup (`localModel.ts`), App Check (`appCheck.ts`), token-optimized classifier prompts (`prompts.ts`), and AI #1 evaluator (`focusDecision.ts`).
- `src/ai/guardian/` — Modular AI #2 architecture: intent-driven prompt builder (`promptManager.ts`), sliding-window + rolling-summary memory (`contextManager.ts`), tool registry & validated executor (`toolRegistry.ts`, `toolExecutor.ts`), multi-round streaming orchestrator (`orchestrator.ts`), and domain tool suites (`tools/focusTools.ts`, `tools/appealTools.ts`, `tools/tabTools.ts`, `tools/usageStatsTools.ts`, `tools/settingsTools.ts`).
- `src/background.ts` & `src/background/` — MV3 service worker, session lifecycle, tab evaluation, appeal handoff, alarms, usage tracking, and `declarativeNetRequest` rules.
- `src/content/` — Isolated Shadow-DOM UI overlays (`goalPrompt.ts`, `blockscreen.ts`, `challengeGate.ts`, `manualSession.ts`, `interrupt.ts`), short-video interception (`shorts.ts`), and storage/message listeners.
- `src/components/` — React 19 + Tailwind CSS v4 side-panel UI (`guardian/`, `UsageStats.tsx`, `DeepWork.tsx`, `TimelineSheet.tsx`, `SettingsPage.tsx`).

---

## Getting Started

### Prerequisites
- **Node.js** (v18+ recommended) and **npm**
- **Google Chrome** (Manifest V3; optionally enable Chrome's Built-in AI / Prompt API flags if testing on-device Gemini Nano)
- A **Firebase project** configured in `firebase-applet-config.json` with Firebase AI Logic enabled

### Installation & Configuration

1. **Install dependencies**:
   ```bash
   npm install
   ```

2. **Configure environment variables** (optional for custom backends / App Check):
   Copy `.env.example` to `.env` and adjust as needed:
   ```env
   VITE_FIREBASE_AI_BACKEND="google_ai"        # "google_ai" or "vertex_ai"
   VITE_FIREBASE_VERTEX_LOCATION="us-central1"
   VITE_FIREBASE_ENABLE_APPCHECK_DEBUG="false"
   ```

3. **Type-check & build the extension**:
   ```bash
   npm run lint
   npm run build        # Production bundle -> dist/
   # or
   npm run build:dev    # Development bundle -> dist/
   ```

4. **Load in Chrome**:
   - Open `chrome://extensions`
   - Enable **Developer mode**
   - Click **Load unpacked** and select the generated `dist/` folder
   - Click the **Focus Guardian** toolbar icon to open the Side Panel

---

## License

Licensed under the **Apache License, Version 2.0**. See [LICENSE](LICENSE) for the full license text.

Copyright 2026 satyam (`satyam.73210@gmail.com`).
