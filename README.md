# 🛡️ Focus Guardian

**Reclaim your hours, silence digital noise, and turn your browser into a calm, high-output sanctuary.**

Focus Guardian is an intelligent, privacy-first **Chrome Side Panel** extension and Hybrid AI focus companion. Unlike rigid website blockers that blindly lock down entire domains or rely on exhausting willpower, Focus Guardian understands *what* you are trying to accomplish—protecting your attention from algorithmic rabbit holes on platforms like **Instagram, Reddit, X, and LinkedIn** while keeping genuine research, learning, and work uninterrupted.

---

## 💡 The Problems It Solves (and How)

Modern browsers are designed around infinite feeds, notification loops, and context switching. Traditional blockers often fail because they fight the wrong battle:

* **Context-Blind Blocking → Intent-Aware Intelligence:**
  Standard blockers treat every visit the same. If you block Reddit or LinkedIn outright, you lose access to a critical debugging thread or an important client message; if you leave them open, you risk losing an hour to your home feed. Focus Guardian evaluates the actual webpage context against your active goal—allowing what supports your task and gently intercepting detours in real time.
* **Willpower Exhaustion & Decision Fatigue → Effortless Guardrails:**
  Resisting persuasive algorithms takes constant mental energy. By introducing mindful friction—like *Ask Every Time* intention prompts, automatic *Grayscale Mode* on distracting feeds, and *Strict Mode* locks—Focus Guardian removes the daily tug-of-war so staying on track becomes automatic.
* **Time Blindness & Silent Burnout → Structured Flow & Recovery:**
  Without clear boundaries, five minutes of scrolling turns into an hour, or hyperfocus turns into exhaustion. Guided Deep Work sprints, visual timelines, and earned *Controlled Breaks* create a sustainable rhythm of intense focus followed by guilt-free rest.
* **Cluttered Productivity Dashboards → One Side Panel, Zero Friction:**
  Productivity tools shouldn't become another distraction. Focus Guardian lives cleanly in Chrome's native Side Panel alongside your work, paired with a conversational AI companion that adjusts rules, explains habits, and manages sessions through natural language.

---

## ✨ Core Highlights

### 🧠 Contextual Focus Engine & Mindful Friction
Set a quick focus intention—such as *"Review pull requests"* or *"Study organic chemistry"*—and let Focus Guardian watch over your session. When you drift onto an unrelated feed on Instagram, X, or Reddit, it steps in immediately with a contextual nudge and gives you a transparent path to appeal if you genuinely need access for your work.

### ⏱️ Deep Work & Guided Flow Sessions
Launch customizable **Pomodoro** or open-ended Deep Work sprints right from the side panel. Pair sessions with task tracking, optional **Stay in Control** session chaining, **Strict Mode** commitments, calming ambient soundscapes (rain, fire, breeze, or custom audio), and gentle voice cues so you can lock into flow without clock-watching.

### 💬 Guardian AI Companion
Chat directly with **Guardian AI**, an agentic focus coach built into the side panel. Ask how much time you spent today, request a 10-minute controlled break, toggle grayscale or dark mode, create site limits, or appeal a blocked page—all in plain conversation, with interactive controls rendered inline whenever you need them.

### 📊 Smart Limits & Habit Clarity
Automatic, passive time tracking turns raw browsing into clean, actionable charts across daily, weekly, and custom views. Create flexible daily allowances, session/cooldown timers, scheduled focus blocks, and short-video counters—plus optional friend challenges and global leaderboards if you thrive on shared accountability.

---

## ⚙️ Hybrid AI Architecture & Technical Design

Focus Guardian is engineered around a **Hybrid AI** pipeline that unites **on-device intelligence** with **cloud-scale reasoning**, giving you sub-second speed, offline resilience, and strong privacy guarantees without sacrificing capability.

### 1. Dual-Tier Execution (On-Device + Cloud)
* **On-Device Edge Inference:** Powered by **Chrome's Built-in AI (Gemini Nano via the Prompt API)**, Focus Guardian runs classification and conversational coaching directly on your machine—delivering zero-latency, zero-cost, offline-capable responses where your browsing context never leaves your device.
* **Cloud Reasoning & Fallback:** Powered by **Firebase AI Logic** (supporting both the **Gemini Developer API** and **Vertex AI** backends with **Gemini 3.5 Flash-Lite**, **Gemini 3.8 Flash**, and **Gemini 4 Hydrogen**), cloud inference handles complex reasoning, multi-step tool calling, and seamless fallback whenever on-device hardware support isn't available.

### 2. Three Configurable Inference Modes
* **On-Device First (Default):** Executes locally on Gemini Nano first, automatically failing over to Cloud Gemini if the local model is unavailable, still downloading, or handling native tool calls.
* **Cloud First:** Prioritizes Cloud Gemini for rich multi-turn reasoning and tool execution, gracefully falling back to on-device Gemini Nano if connectivity drops.
* **On-Device Only:** Enforces strict 100% local execution with zero external network calls—ideal for privacy-sensitive workflows and offline travel.

### 3. Persistent Offscreen Session & KV-Cache Warming
Manifest V3 extension service workers are ephemeral and suspend when idle. To eliminate cold-start delays, Focus Guardian maintains a dedicated **Chrome Offscreen Document** that pre-warms base Gemini Nano sessions with prefilled system instructions. Active requests clone the warm base session—preserving the prefilled KV cache—and use cooperative `AbortSignal` cancellation so rapid tab switches never wedge the local inference queue.

### 4. Two-Stage Adaptive Classification & 0ms Fast-Path
To keep CPU, memory, and token usage whisper-quiet during active browsing:
* **0ms Deterministic Fast-Path:** Essential authentication/SSO/2FA flows, blank search pages, active allowlists, and explicit manual rules resolve instantaneously without invoking any model.
* **Progressive Two-Stage Evaluation:** Stage 1 inspects lightweight metadata (domain, URL, title) and streams a verdict immediately—only requesting deeper page headings and a compact text excerpt in Stage 2 when the surface context is genuinely ambiguous.
* **FNV-1a Fingerprinting & Decision Caching:** Normalized page titles and content excerpts are hashed deterministically so returning to an already-evaluated tab hits a cached decision at 0ms, while meaningful content changes trigger fresh verification.

### 5. Hardware-Aware Timeouts, Circuit Breakers & Intent-Scoped Tools
* **Adaptive Timeouts & Cooldowns:** Reads browser hardware hints (CPU concurrency and device memory) alongside an exponential moving average (EMA) of warm prompt latencies to tune on-device timeouts per machine, backed by per-role circuit-breaker cooldowns.
* **Intent-Scoped Tool Selection:** For Guardian AI conversations, an intent router injects only the tools relevant to the user's request (focus control, stats, rules, settings, open tabs, breaks, or appeals)—keeping context compact for on-device execution and routing native function declarations cleanly in the cloud.
* **MV3-Safe Security & Dynamic Governance:** Cloud AI calls are protected by **Firebase App Check** using a Manifest V3-compliant `CustomProvider` backed by a stateless **Cloudflare Worker** (minting standard and single-use tokens without remote scripts), while **Firebase Remote Config** syncs supported cloud models to local storage for zero-downtime updates.

---

## 🌟 Built for Every Mind: Time, Attention & Mental Wellbeing

Focus Guardian doesn't just add hours back to your calendar—it protects the quality of your waking hours, your emotional bandwidth, and your **mental peace**:

* **🎓 Students & Researchers:** Stay immersed in lecture notes, academic papers, and tutorials without losing study momentum to social feeds—protecting both exam readiness and sleep schedules.
* **💻 Developers, Designers & Knowledge Workers:** Safeguard multi-hour deep work blocks for debugging, writing, and architecture. Reclaim up to **10+ hours a week** previously lost to micro-context switches.
* **🚀 Creators, Freelancers & Remote Professionals:** Separate focused creation from social promotion on Instagram, X, or LinkedIn using timed allowances, so networking never spirals into mindless scrolling.
* **🧘 People Navigating ADHD, Anxiety, Burnout, or Digital Overwhelm:**
  * **Counteracts Time Blindness:** Visual timers, gentle voice check-ins, and *Ask Every Time* prompts anchor your awareness in the present moment before an hour disappears.
  * **Calms Dopamine Overstimulation:** *Grayscale Mode* strips away hyper-stimulating visual triggers on social platforms, while ambient rain or breeze soundscapes create a soothing sensory environment.
  * **Reduces Doomscrolling Anxiety:** By interrupting compulsive feed-checking loops and replacing guilt with structured *Controlled Breaks*, Focus Guardian helps lower baseline stress and restore a healthier, more compassionate relationship with technology.

---

## 🚀 Getting Started

### Installation (Local Extension Build)

**Prerequisites:**
* **Node.js** (v18 or newer recommended) and **npm**
* **Google Chrome**

**Build & Load Steps:**
1. **Clone the repository** and open the project directory in your terminal.
2. **Install dependencies:**
   ```bash
   npm install
   ```
3. **Build the extension:**
   ```bash
   npm run build
   ```
   This compiles the Side Panel UI, background service worker, content scripts, offscreen runtime, and localization assets into the output directory.
4. **Load into Chrome:**
   * Open `chrome://extensions/` in Google Chrome.
   * Enable **Developer mode** using the toggle in the top-right corner.
   * Click **Load unpacked** and select the generated `dist` folder.
5. **Pin Focus Guardian** from the Chrome Extensions toolbar icon for instant access anytime.

---

### How to Use Focus Guardian

1. **Open the Side Panel:** Click the Focus Guardian icon in your Chrome toolbar to launch the workspace alongside any tab.
2. **Set Your First Focus Session:** Head to the **Deep Work** tab, enter what you are working on (e.g., *"Draft quarterly report"*), choose a Pomodoro or custom duration, and press start.
3. **Browse Normally—With a Shield:** Stay on relevant docs and tools effortlessly. If you drift onto an unrelated social feed, Focus Guardian will step in—and if you actually need the page for your goal, you can appeal right on the spot.
4. **Configure Smart Limits & Calm Modes:** Visit **Usage Limits** and **Settings** to set daily allowances for sites like Instagram, Reddit, or X, enable **Grayscale Mode**, turn on **Ask Every Time**, or pick an ambient soundscape.
5. **Talk to Guardian AI:** Open the **Guardian AI** tab to ask questions about your screen time, start or extend sessions, adjust settings by chat, or request a short break.
6. **Optional Cloud Sync & On-Device AI:**
   * **Sign in with Google** in Settings to sync your stats, rules, and preferences across devices and enable Cloud Gemini AI fallback.
   * **Enable On-Device Gemini Nano** in the AI Model Preference setting to download and run private, offline-ready inference directly inside Chrome.

---

## 🛠️ Core Technologies

* **UI & Visualization:** React 19, TypeScript, Tailwind CSS v4, Motion, Lucide Icons, Recharts, D3
* **Extension Platform:** Chrome Extensions Manifest V3 (Side Panel API, Service Worker, Offscreen Documents, Declarative Net Request, Alarms, Scripting, Storage, Text-to-Speech, and multi-language localization across 15+ languages)
* **Hybrid AI:** Chrome Built-in AI (Gemini Nano Prompt API), Firebase AI Logic (Gemini Developer API & Vertex AI backends)
* **Cloud, Auth & Security:** Firebase Authentication, Cloud Firestore, Firebase Remote Config, Firebase App Check (`CustomProvider`), Cloudflare Workers
* **Local Storage & Build Pipeline:** IndexedDB (`idb`), Vite, esbuild

---

*Take back your browser. Protect your peace. Do your most meaningful work.*
