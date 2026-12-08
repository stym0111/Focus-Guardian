const audioContexts = {};
let currentAudio = null;
let nextAudio = null;
let currentAudioUrl = null;

async function getCustomSoundDataUrl(id) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('FocusExtensionDB');
    request.onsuccess = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('sounds')) {
        resolve(null);
        return;
      }
      const tx = db.transaction('sounds', 'readonly');
      const store = tx.objectStore('sounds');
      const req = store.get(id);
      req.onsuccess = () => {
        if (req.result && req.result.data) {
          const blob = req.result.data;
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

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target !== 'offscreen') return;

  if (message.type === 'PLAY_AUDIO') {
    (async () => {
      const targetUrl = message.audioUrl;
      const volume = message.volume;

      if (currentAudio && currentAudioUrl === targetUrl) {
        currentAudio.volume = volume;
        return;
      }

      let playUrl = targetUrl;
      if (targetUrl.startsWith('IDB:')) {
        const id = targetUrl.replace('IDB:', '');
        const blobUrl = await getCustomSoundDataUrl(id);
        if (!blobUrl) return; // failed to load custom sound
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
      currentAudio.play();
    })();
    return true; // async response not needed but doesn't hurt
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
  }

  if (message.type === 'SET_VOLUME') {
    if (currentAudio) {
      currentAudio.volume = message.volume;
    }
  }
});
