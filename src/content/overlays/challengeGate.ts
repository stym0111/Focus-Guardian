import { getShadowRoot, lockScroll, setPrimaryOverlayInput } from '../shadowHost';
import { ICONS } from '../types';

export function showChallengeGate(domain: string) {
  const root = getShadowRoot();
  if (root.getElementById('focus-challenge-gate')) return;
  lockScroll();

  const sentences = [
    chrome?.i18n?.getMessage('csIntent1') || 'I am choosing to use this site intentionally.',
    chrome?.i18n?.getMessage('csIntent2') || 'My focus is my most valuable resource.',
    chrome?.i18n?.getMessage('csIntent3') || 'I will be mindful of my time spent here.'
  ];
  const targetSentence = sentences[Math.floor(Math.random() * sentences.length)];
  const words = targetSentence.split(' ');

  const overlay = document.createElement('div');
  overlay.id = 'focus-challenge-gate';
  overlay.className = 'overlay';

  overlay.innerHTML = `
    <div class="content-container">
      <div class="icon-wrapper">${ICONS.brain}</div>
      <h2 class="title">${chrome?.i18n?.getMessage('csMindfulIntervention') || 'Mindful Intervention'}</h2>
      <p class="subtitle">${(chrome?.i18n?.getMessage('csConfirmIntent') || 'Before proceeding to {domain}, confirm your intention by typing the phrase below.').replace('{domain}', domain)}</p>
      
      <div class="challenge-sentence" id="phrase-display">
        ${words.map(w => `<span class="word">${w}</span>`).join('')}
      </div>
      
      <textarea id="challenge-input" class="input-field" placeholder="${chrome?.i18n?.getMessage('csStartTyping') || 'Start typing here...'}" spellcheck="false" autocomplete="off"></textarea>
      
      <div class="btn-group">
        <button id="challenge-cancel" class="btn btn-secondary" style="flex: 1;">${chrome?.i18n?.getMessage('csCancelLeave') || 'Cancel & Leave'}</button>
        <button id="challenge-submit" class="btn btn-primary" style="flex: 2;" disabled>${chrome?.i18n?.getMessage('csUnlockAccess') || 'Unlock Access'}</button>
      </div>
    </div>
  `;

  root.appendChild(overlay);
  
  const input = overlay.querySelector('#challenge-input') as HTMLTextAreaElement;
  const submit = overlay.querySelector('#challenge-submit') as HTMLButtonElement;
  const cancel = overlay.querySelector('#challenge-cancel') as HTMLButtonElement;
  const wordSpans = overlay.querySelectorAll('.word');

  setPrimaryOverlayInput(input);
  input.focus({ preventScroll: true });

  // Prevent pasting and copying
  input.addEventListener('paste', (e) => e.preventDefault());
  input.addEventListener('copy', (e) => e.preventDefault());

  const normalize = (str: string) => str.toLowerCase().replace(/[.,\/#!$%\^&\*;:{}=\-_`~()]/g, "");

  input.addEventListener('input', () => {
    const val = input.value;
    const inputWords = val.trim().split(/\s+/).map(normalize);
    const targetWords = words.map(normalize);
    
    let isPerfectSoFar = true;

    wordSpans.forEach((span, index) => {
      span.classList.remove('correct', 'incorrect');
      if (index < inputWords.length) {
        if (inputWords[index] === targetWords[index]) {
          span.classList.add('correct');
        } else if (index < inputWords.length - 1 || val.endsWith(' ')) {
          // Only mark incorrect if a word is complete
          span.classList.add('incorrect');
          isPerfectSoFar = false;
        }
      }
    });

    if (val.length > 0 && !isPerfectSoFar) {
      input.classList.remove('shake');
      void input.offsetWidth; // trigger reflow
      input.classList.add('shake');
    }

    const normalizedVal = inputWords.join('');
    const normalizedTarget = targetWords.join('');
    
    if (normalizedVal === normalizedTarget && inputWords.length === targetWords.length) {
      submit.disabled = false;
      input.style.borderColor = '#10b981';
      input.style.boxShadow = '0 0 0 4px rgba(16, 185, 129, 0.15)';
    } else {
      submit.disabled = true;
      input.style.borderColor = 'rgba(255,255,255,0.15)';
      input.style.boxShadow = 'none';
    }
  });

  submit.addEventListener('click', () => {
    submit.disabled = true;
    submit.innerHTML = `<div class="spinner"></div> ${chrome?.i18n?.getMessage('csUnlocking') || 'Unlocking...'}`;
    chrome.runtime.sendMessage({ type: 'CHALLENGE_PASSED', domain }, () => {
      window.location.reload();
    });
  });

  cancel.addEventListener('click', () => {
    window.history.length > 1 ? window.history.back() : window.location.href = chrome.runtime.getURL('index.html#/blocked');
  });
}
