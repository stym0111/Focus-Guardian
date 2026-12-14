/**
 * Shadow DOM styling for focus overlays.
 * Only injected when an overlay is actually displayed to save memory and CPU on harmless tabs.
 */
export function injectFocusStyles(root: ShadowRoot) {
  if (root.getElementById('focus-styles')) return;

  // Add font link to parent document head only if we are displaying an overlay
  if (typeof document !== 'undefined' && document.head && !document.querySelector('link[href*="fonts.googleapis.com/css2?family=Inter"]')) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Space+Grotesk:wght@500;600;700&display=swap';
    document.head.appendChild(link);
  }

  const cssText = `
    :host { all: initial; font-size: 16px !important; color-scheme: dark; }
    
    @keyframes fadeIn { from { opacity: 0; backdrop-filter: blur(0px); } to { opacity: 1; backdrop-filter: blur(40px); } }
    @keyframes slideUp { from { transform: translateY(30px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
    @keyframes shake { 0%, 100% { transform: translateX(0); } 20%, 60% { transform: translateX(-5px); } 40%, 80% { transform: translateX(5px); } }
    @keyframes morph { 0% { border-radius: 60% 40% 30% 70%/60% 30% 70% 40%; } 50% { border-radius: 30% 60% 70% 40%/50% 60% 30% 60%; } 100% { border-radius: 60% 40% 30% 70%/60% 30% 70% 40%; } }
    @keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
    @keyframes fgCaretBlink { 0%, 49% { opacity: 1; } 50%, 100% { opacity: 0; } }
    @keyframes fgStreamPulse { 0%, 100% { opacity: 0.45; } 50% { opacity: 0.85; } }

    .fg-stream-caret {
      display: inline-block;
      width: 2px;
      height: 1.05em;
      margin-left: 4px;
      vertical-align: text-bottom;
      border-radius: 1px;
      background: rgba(16, 185, 129, 0.9);
      animation: fgCaretBlink 0.9s steps(1) infinite;
    }

    .fg-stream-placeholder {
      color: rgba(255, 255, 255, 0.56);
      font-style: italic;
      animation: fgStreamPulse 1.4s ease-in-out infinite;
    }

    .overlay {
      all: initial;
      font-size: 16px;
      line-height: normal;
      position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
      background: rgba(10, 10, 10, 0.92); color: #fafafa; color-scheme: dark;
      font-family: 'Inter', system-ui, -apple-system, sans-serif;
      animation: fadeIn 0.4s ease-out forwards;
      padding: clamp(16px, 5vw, 64px); box-sizing: border-box;
      backdrop-filter: blur(40px); -webkit-backdrop-filter: blur(40px);
      flex-direction: column;
    }

    /* Ambient Glow Background Effect */
    .overlay::before {
      content: ''; position: absolute; width: 60vw; height: 60vw; 
      background: radial-gradient(circle, rgba(255, 255, 255, 0.03) 0%, transparent 70%);
      top: 50%; left: 50%; transform: translate(-50%, -50%); z-index: -1; pointer-events: none;
    }

    .content-container {
      width: 100%; max-width: 640px; text-align: center;
      animation: slideUp 0.6s cubic-bezier(0.16, 1, 0.3, 1) forwards;
      position: relative; z-index: 10;
      display: flex; flex-direction: column; align-items: center; justify-content: center;
    }

    .icon-wrapper {
      width: 64px; height: 64px;
      display: flex; align-items: center; justify-content: center; margin: 0 auto 32px auto;
      color: rgba(255,255,255,0.9);
      background: rgba(255,255,255,0.05); border-radius: 20px;
      border: 1px solid rgba(255,255,255,0.1);
    }
    
    .domain-logo {
      width: 64px; height: 64px; border-radius: 16px; margin: 0 auto 24px auto;
      object-fit: contain; background: white; padding: 4px; border: 1px solid rgba(255,255,255,0.2);
    }

    .title { 
      font-family: 'Space Grotesk', sans-serif; font-size: clamp(32px, 5vw, 48px); 
      font-weight: 700; margin: 0 0 16px 0; letter-spacing: -0.03em; line-height: 1.1; 
    }
    .subtitle { 
      font-size: clamp(17.6px, 2.5vw, 20px); color: rgba(255,255,255,0.7); 
      line-height: 1.6; margin: 0 0 40px 0; font-weight: 400; max-width: 500px;
    }

    .quote-box {
      margin-top: 48px; padding-top: 32px; border-top: 1px solid rgba(255,255,255,0.1);
      font-style: italic; color: rgba(255,255,255,0.5); font-size: 16px; line-height: 1.5;
    }

    /* Challenge Gate Specifics */
    .challenge-sentence {
      font-family: 'Space Grotesk', sans-serif; font-size: 24px; line-height: 1.4; color: #fff;
      margin-bottom: 32px; text-align: left; padding: 32px; background: rgba(255,255,255,0.03); 
      border-radius: 16px; border: 1px solid rgba(255,255,255,0.05); position: relative;
      user-select: none;
      -webkit-user-select: none;
    }
    .challenge-sentence .word { display: inline-block; margin-right: 0.3em; transition: color 0.2s; }
    .challenge-sentence .word.correct { color: #10b981; }
    .challenge-sentence .word.incorrect { color: #ef4444; border-bottom: 2px solid #ef4444; }

    .input-field {
      width: 100%; padding: 24px; background: rgba(0, 0, 0, 0.5); border: 1px solid rgba(255, 255, 255, 0.15);
      border-radius: 16px; color: white; font-size: 20px; transition: all 0.2s ease;
      font-family: inherit; box-sizing: border-box; outline: none; margin-bottom: 24px; 
    }
    textarea.input-field { text-align: left; height: 140px; resize: none; line-height: 1.5; }
    .input-field:focus,
    .input-field:focus-visible { outline: none; border-color: rgba(255, 255, 255, 0.42); background: rgba(0, 0, 0, 0.68); box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.08); }
    .input-field.shake { animation: shake 0.4s cubic-bezier(.36,.07,.19,.97) both; border-color: #ef4444; }

    /* Button System */
    .btn {
      width: 100%; padding: 20px 24px; border: none; border-radius: 16px; font-weight: 600; font-size: 18.4px;
      cursor: pointer; transition: all 0.2s ease; display: inline-flex; align-items: center; justify-content: center; gap: 12px;
      font-family: 'Inter', sans-serif;
    }
    .btn-primary { background: #fff; color: #000; box-shadow: 0 4px 14px rgba(255, 255, 255, 0.15); }
    .btn-primary:not(:disabled):hover { background: #f0f0f0; transform: translateY(-2px); box-shadow: 0 6px 20px rgba(255, 255, 255, 0.25); }
    .btn-primary:disabled { background: rgba(255,255,255,0.1); color: rgba(255,255,255,0.3); cursor: not-allowed; box-shadow: none; transform: none; }
    
    .btn-secondary { background: rgba(255,255,255,0.05); color: white; border: 1px solid rgba(255,255,255,0.1); }
    .btn-secondary:hover { background: rgba(255,255,255,0.1); }
    
    .btn-peek { background: transparent; color: #a1a1aa; border: none; font-size: 16px; text-decoration: underline; margin-top: 16px; }
    .btn-peek:hover { color: white; }

    /* 2-Minute Wrap-Up Button on Block Screen */
    .btn-wrapup {
      background: rgba(255, 255, 255, 0.08);
      color: #e0e7ff;
      border: 1px solid rgba(255, 255, 255, 0.15);
      border-radius: 14px;
      padding: 14px 22px;
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 10px;
      margin-top: 20px;
      transition: all 0.2s ease;
      font-family: 'Inter', system-ui, sans-serif;
    }
    .btn-wrapup:hover {
      background: rgba(255, 255, 255, 0.16);
      border-color: rgba(99, 102, 241, 0.5);
      color: #ffffff;
      transform: translateY(-1px);
    }

    /* Wrap-Up Floating Top Pill Banner */
    .wrapup-banner {
      position: fixed;
      top: 16px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 2147483647;
      display: flex;
      align-items: center;
      gap: 16px;
      background: rgba(18, 18, 24, 0.94);
      border: 1px solid rgba(234, 179, 8, 0.4);
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.6), 0 0 20px rgba(234, 179, 8, 0.15);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      padding: 10px 20px;
      border-radius: 9999px;
      color: #fef08a;
      font-family: 'Inter', system-ui, sans-serif;
      font-size: 14px;
      animation: slideDown 0.3s cubic-bezier(0.16, 1, 0.3, 1) forwards;
      pointer-events: auto;
    }
    .wrapup-banner strong {
      font-family: 'Space Grotesk', monospace;
      font-size: 15px;
      color: #ffffff;
      letter-spacing: -0.02em;
    }
    .btn-lock-now {
      background: rgba(255, 255, 255, 0.12);
      border: 1px solid rgba(255, 255, 255, 0.2);
      color: #ffffff;
      padding: 6px 14px;
      border-radius: 9999px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.2s;
    }
    .btn-lock-now:hover {
      background: #ef4444;
      border-color: #ef4444;
      color: white;
    }

    /* Pre-block 1-Minute Warning Toast */
    .preblock-toast {
      position: fixed;
      top: 20px;
      right: 20px;
      z-index: 2147483647;
      display: flex;
      align-items: center;
      gap: 12px;
      background: rgba(24, 24, 27, 0.96);
      border: 1px solid rgba(234, 179, 8, 0.45);
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5), 0 0 20px rgba(234, 179, 8, 0.15);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      padding: 14px 20px;
      border-radius: 16px;
      color: #fafafa;
      font-family: 'Inter', system-ui, sans-serif;
      font-size: 13.5px;
      line-height: 1.4;
      animation: slideInRight 0.35s cubic-bezier(0.16, 1, 0.3, 1) forwards;
      pointer-events: auto;
      max-width: 360px;
    }
    .preblock-toast.fade-out {
      animation: fadeOut 0.4s ease-out forwards;
    }
    @keyframes slideDown { from { transform: translate(-50%, -40px); opacity: 0; } to { transform: translate(-50%, 0); opacity: 1; } }
    @keyframes slideInRight { from { transform: translateX(60px); opacity: 0; } to { transform: translateX(0); opacity: 1; } }
    @keyframes fadeOut { from { opacity: 1; } to { opacity: 0; } }

    .btn-group { display: flex; gap: 16px; width: 100%; flex-wrap: wrap; }

    /* Chips for Timer */
    .chip-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; width: 100%; margin-bottom: 40px; }
    .time-chip { 
      padding: 24px 16px; border-radius: 16px; background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.1);
      color: white; font-size: 20px; font-weight: 500; cursor: pointer; transition: all 0.2s; font-family: 'Space Grotesk', sans-serif;
    }
    .time-chip:hover { background: rgba(255,255,255,0.1); border-color: rgba(255,255,255,0.2); }
    .time-chip.selected { background: #10b981; border-color: #10b981; color: #052e16; font-weight: 700; }

    /* Big Timer Display */
    .timer-value { font-family: 'Space Grotesk', monospace; font-size: clamp(64px, 8vw, 96px); font-weight: 700; color: #fff; font-variant-numeric: tabular-nums; line-height: 1; letter-spacing: -0.05em; margin-bottom: 32px; }

    /* Breathing Circle */
    .breathe-wrapper { position: relative; display: inline-block; margin-bottom: 64px; }
    .breathe-circle {
      width: clamp(240px, 40vw, 320px); height: clamp(240px, 40vw, 320px); border-radius: 50%;
      background: radial-gradient(circle, rgba(99, 102, 241, 0.2) 0%, transparent 60%);
      border: 2px solid rgba(99, 102, 241, 0.4); display: flex; align-items: center; justify-content: center;
      transition: all linear; margin: auto;
    }
    .breathe-text { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); font-family: 'Space Grotesk', sans-serif; font-size: 32px; font-weight: 600; color: #e0e7ff; text-align: center; }

    .spinner { border: 3px solid rgba(255,255,255,0.1); border-top: 3px solid currentColor; border-radius: 50%; width: 20px; height: 20px; animation: spin 1s linear infinite; }

    /* Non-intrusive Floating Cards (no dimming backdrop, page stays interactive) */
    .fg-floating-card {
      all: initial;
      box-sizing: border-box;
      position: fixed;
      top: 20px;
      right: 20px;
      z-index: 2147483647;
      width: 356px;
      max-width: calc(100vw - 32px);
      background: rgba(16, 17, 22, 0.96);
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 18px;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(16, 185, 129, 0.08);
      backdrop-filter: blur(22px);
      -webkit-backdrop-filter: blur(22px);
      padding: 18px;
      color: #fafafa;
      font-family: 'Inter', system-ui, -apple-system, sans-serif;
      font-size: 14px;
      line-height: 1.45;
      pointer-events: auto;
      animation: slideInRight 0.32s cubic-bezier(0.16, 1, 0.3, 1) forwards;
    }

    .fg-floating-card * {
      box-sizing: border-box;
    }

    .fg-card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 12px;
    }

    .fg-brand {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }

    .fg-brand-logo {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      object-fit: cover;
      flex-shrink: 0;
      box-shadow: 0 2px 8px rgba(0,0,0,0.3);
    }

    .fg-brand-name {
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: rgba(255, 255, 255, 0.72);
    }

    .fg-close-btn {
      width: 30px;
      height: 30px;
      border-radius: 10px;
      border: 1px solid rgba(255, 255, 255, 0.1);
      background: rgba(255, 255, 255, 0.05);
      color: rgba(255, 255, 255, 0.72);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: all 0.16s ease;
      padding: 0;
      flex-shrink: 0;
    }

    .fg-close-btn:hover {
      background: rgba(255, 255, 255, 0.14);
      color: #ffffff;
    }

    .fg-overlay-close-btn {
      position: fixed;
      top: 24px;
      right: 24px;
      z-index: 30;
      width: 40px;
      height: 40px;
      border-radius: 12px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.07);
      color: rgba(255, 255, 255, 0.8);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: all 0.18s ease;
      padding: 0;
    }

    .fg-overlay-close-btn:hover {
      background: rgba(255, 255, 255, 0.16);
      color: #ffffff;
      transform: scale(1.04);
    }

    .fg-card-title {
      font-family: 'Space Grotesk', system-ui, sans-serif;
      font-size: 17px;
      font-weight: 700;
      color: #ffffff;
      margin: 0 0 4px 0;
      letter-spacing: -0.02em;
    }

    .fg-card-desc {
      font-size: 13px;
      color: rgba(255, 255, 255, 0.68);
      margin: 0 0 14px 0;
      line-height: 1.45;
    }

    .fg-card-actions {
      display: flex;
      gap: 8px;
      align-items: center;
    }

    .fg-btn-sm {
      flex: 1;
      padding: 10px 14px;
      border-radius: 11px;
      font-family: 'Inter', system-ui, sans-serif;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      border: none;
      transition: all 0.16s ease;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
    }

    .fg-btn-muted {
      background: rgba(255, 255, 255, 0.07);
      color: rgba(255, 255, 255, 0.85);
      border: 1px solid rgba(255, 255, 255, 0.12);
    }

    .fg-btn-muted:hover {
      background: rgba(255, 255, 255, 0.13);
      color: #ffffff;
    }

    .fg-btn-emerald {
      background: #10b981;
      color: #052e16;
      font-weight: 700;
      box-shadow: 0 4px 14px rgba(16, 185, 129, 0.28);
    }

    .fg-btn-emerald:hover {
      background: #34d399;
      transform: translateY(-1px);
    }

    .fg-extend-chip {
      padding: 6px 10px;
      border-radius: 9px;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.12);
      color: rgba(255, 255, 255, 0.86);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.15s ease;
      font-family: 'Inter', system-ui, sans-serif;
    }

    .fg-extend-chip.selected {
      background: rgba(16, 185, 129, 0.18);
      border-color: #10b981;
      color: #6ee7b7;
    }

    .fg-stepper-row {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 12px;
    }

    .fg-stepper-btn {
      height: 34px;
      min-width: 34px;
      padding: 0 10px;
      border-radius: 9px;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.14);
      color: rgba(255, 255, 255, 0.9);
      font-family: 'Inter', system-ui, sans-serif;
      font-size: 15px;
      font-weight: 700;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: all 0.15s ease;
    }

    .fg-stepper-btn:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.14);
      border-color: rgba(255, 255, 255, 0.28);
      color: #ffffff;
    }

    .fg-stepper-btn:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }

    .fg-stepper-value {
      flex: 1;
      height: 34px;
      border-radius: 9px;
      background: rgba(16, 185, 129, 0.14);
      border: 1px solid rgba(16, 185, 129, 0.42);
      color: #6ee7b7;
      font-family: 'Space Grotesk', 'Inter', system-ui, sans-serif;
      font-size: 13px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      user-select: none;
    }

    .fg-celebration-card {
      width: 100%;
      max-width: 520px;
      background: rgba(18, 20, 26, 0.94);
      border: 1px solid rgba(16, 185, 129, 0.35);
      border-radius: 24px;
      padding: 32px;
      box-shadow: 0 28px 70px rgba(0, 0, 0, 0.6), 0 0 40px rgba(16, 185, 129, 0.14);
      text-align: center;
      position: relative;
      z-index: 20;
      animation: slideUp 0.5s cubic-bezier(0.16, 1, 0.3, 1) forwards;
    }

    .fg-stats-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
      margin: 22px 0 24px 0;
    }

    .fg-stat-box {
      padding: 14px 10px;
      border-radius: 14px;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(255, 255, 255, 0.09);
    }

    .fg-stat-val {
      font-family: 'Space Grotesk', system-ui, sans-serif;
      font-size: 22px;
      font-weight: 700;
      color: #ffffff;
      line-height: 1.15;
    }

    .fg-stat-lbl {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: rgba(255, 255, 255, 0.55);
      margin-top: 4px;
    }
  `;

  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(cssText);
    root.adoptedStyleSheets = [sheet];
  } catch (e) {
    const style = document.createElement('style');
    style.id = 'focus-styles';
    style.textContent = cssText;
    root.appendChild(style);
  }
}
