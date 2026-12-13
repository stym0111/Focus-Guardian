import * as esbuild from 'esbuild';
import path from 'path';

const isDev = process.argv.includes('--dev');

const sharedDefine = {
  'process.env.EXTENSION_DEV': JSON.stringify(isDev),
};

async function buildContentScripts() {
  // 1. Minimal document_start core bundle injected in all tabs
  await esbuild.build({
    entryPoints: [path.resolve('src/content.ts')],
    outfile: path.resolve('dist/content.js'),
    bundle: true,
    minify: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome114'],
    define: sharedDefine,
    logLevel: 'info',
  });

  // 2. Modular lazy-injected overlay bundles (loaded on-demand via chrome.scripting.executeScript)
  const overlayEntries = {
    shadowHost: path.resolve('src/content/entries/shadowHostEntry.ts'),
    focusInvite: path.resolve('src/content/entries/focusInviteEntry.ts'),
    goalPrompt: path.resolve('src/content/entries/goalPromptEntry.ts'),
    completionCard: path.resolve('src/content/entries/completionCardEntry.ts'),
    celebration: path.resolve('src/content/entries/celebrationEntry.ts'),
    blockscreen: path.resolve('src/content/entries/blockscreenEntry.ts'),
    manualRules: path.resolve('src/content/entries/manualRulesEntry.ts'),
    askEveryTime: path.resolve('src/content/entries/askEveryTimeEntry.ts'),
  };

  await esbuild.build({
    entryPoints: overlayEntries,
    outdir: path.resolve('dist/overlays'),
    bundle: true,
    minify: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome114'],
    define: sharedDefine,
    logLevel: 'info',
  });

  // 3. Offscreen document script (audio playback + persistent on-device AI session cache)
  await esbuild.build({
    entryPoints: [path.resolve('src/offscreen.ts')],
    outfile: path.resolve('dist/offscreen.js'),
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    target: ['chrome114'],
    define: sharedDefine,
    logLevel: 'info',
  });
}

buildContentScripts().catch((err) => {
  console.error('Failed to build content scripts:', err);
  process.exit(1);
});
