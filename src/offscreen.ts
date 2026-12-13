import {
  clearOnDeviceSessionCache,
  runOnDeviceLanguageModel,
  runOnDeviceLanguageModelStream,
  warmUpBaseSession,
} from './ai/localModel';

let currentAudio: HTMLAudioElement | null = null;
let currentAudioUrl: string | null = null;
const activePromptControllers = new Map<string, AbortController>();

async function getCustomSoundDataUrl(id: string): Promise<string | null> {
  return new Promise((resolve) => {
    const request = indexedDB.open('FocusExtensionDB');
    request.onsuccess = (e: any) => {
      const db = e.target.result as IDBDatabase;
      if (!db.objectStoreNames.contains('sounds')) {
        resolve(null);
        return;
      }
      const tx = db.transaction('sounds', 'readonly');
      const store = tx.objectStore('sounds');
      const req = store.get(id);
      req.onsuccess = () => {
        if (req.result && req.result.data) {
          const blob = req.result.data as Blob;
          const url = URL.createObjectURL(blob);
          resolve(url);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    };
    request.onerror = () => resolve(null);
  });
}

function serializeError(err: unknown): { name: string; message: string } {
  if (err && typeof err === 'object') {
    return {
      name: String((err as any).name || 'Error'),
      message: String((err as any).message || err),
    };
  }
  return { name: 'Error', message: String(err) };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target !== 'offscreen') return;

  if (message.type === 'PLAY_AUDIO') {
    (async () => {
      const targetUrl = message.audioUrl as string;
      const volume = Number(message.volume ?? 0.5);

      if (currentAudio && currentAudioUrl === targetUrl) {
        currentAudio.volume = volume;
        return;
      }

      let playUrl = targetUrl;
      if (targetUrl.startsWith('IDB:')) {
        const id = targetUrl.replace('IDB:', '');
        const blobUrl = await getCustomSoundDataUrl(id);
        if (!blobUrl) return;
        playUrl = blobUrl;
      }

      if (currentAudio) {
        currentAudio.pause();
        if (currentAudio.src.startsWith('blob:')) {
          URL.revokeObjectURL(currentAudio.src);
        }
      }

      currentAudioUrl = targetUrl;
      currentAudio = new Audio(playUrl);
      currentAudio.volume = volume;
      currentAudio.loop = true;
      await currentAudio.play().catch(() => {});
    })();
    return true;
  }

  if (message.type === 'STOP_AUDIO') {
    if (currentAudio) {
      currentAudio.pause();
      if (currentAudio.src.startsWith('blob:')) {
        URL.revokeObjectURL(currentAudio.src);
      }
    }
    currentAudio = null;
    currentAudioUrl = null;
    return;
  }

  if (message.type === 'SET_VOLUME') {
    if (currentAudio) {
      currentAudio.volume = Number(message.volume ?? 0.5);
    }
    return;
  }

  if (message.type === 'OFFSCREEN_AI_PREWARM') {
    warmUpBaseSession(message.params || {})
      .then((warmed) => sendResponse({ warmed }))
      .catch(() => sendResponse({ warmed: false }));
    return true;
  }

  if (message.type === 'OFFSCREEN_AI_CLEAR_CACHE') {
    clearOnDeviceSessionCache();
    sendResponse({ ok: true });
    return;
  }

  if (message.type === 'OFFSCREEN_AI_ABORT' && message.requestId) {
    const ctrl = activePromptControllers.get(String(message.requestId));
    if (ctrl) {
      ctrl.abort();
      activePromptControllers.delete(String(message.requestId));
    }
    sendResponse({ ok: true });
    return;
  }

  if (message.type === 'OFFSCREEN_AI_PROMPT' && message.params) {
    const requestId = String(message.requestId || '');
    const controller = new AbortController();
    if (requestId) {
      activePromptControllers.set(requestId, controller);
    }

    runOnDeviceLanguageModel({
      ...message.params,
      signal: controller.signal,
    })
      .then((result) => {
        sendResponse({ result });
      })
      .catch((err) => {
        sendResponse({ error: serializeError(err) });
      })
      .finally(() => {
        if (requestId) {
          activePromptControllers.delete(requestId);
        }
      });
    return true;
  }
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'offscreen-ai-stream') return;

  const controller = new AbortController();
  let disconnected = false;

  port.onDisconnect.addListener(() => {
    disconnected = true;
    controller.abort();
  });

  port.onMessage.addListener((msg: any) => {
    if (!msg || msg.type !== 'RUN_STREAM' || !msg.params) return;

    runOnDeviceLanguageModelStream({
      ...msg.params,
      signal: controller.signal,
      onChunk: (delta, accumulated) => {
        if (disconnected) return;
        try {
          port.postMessage({ type: 'CHUNK', delta, accumulated });
        } catch {
          disconnected = true;
          controller.abort();
        }
      },
    })
      .then((result) => {
        if (disconnected) return;
        try {
          port.postMessage({ type: 'DONE', result });
        } catch {
          // Ignore disconnect race
        }
      })
      .catch((err) => {
        if (disconnected) return;
        try {
          port.postMessage({ type: 'ERROR', error: serializeError(err) });
        } catch {
          // Ignore disconnect race
        }
      });
  });
});
