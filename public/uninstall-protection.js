document.addEventListener('DOMContentLoaded', () => {
  const pageTitle = document.getElementById('page-title');
  const pageSubtitle = document.getElementById('page-subtitle');
  const btnToggleView = document.getElementById('btn-toggle-view');

  let currentMode = 'enable'; // 'enable' or 'disable'
  let countdownInterval = null;

  function startCountdown(buttonId, defaultText) {
    // Clear any existing countdown
    if (countdownInterval) {
      clearInterval(countdownInterval);
      countdownInterval = null;
    }

    const button = document.getElementById(buttonId);
    if (!button) return;

    let secondsLeft = 20;
    button.disabled = true;
    button.textContent = `${defaultText} (${secondsLeft}s)`;

    countdownInterval = setInterval(() => {
      secondsLeft--;
      if (secondsLeft <= 0) {
        clearInterval(countdownInterval);
        countdownInterval = null;
        button.disabled = false;
        button.textContent = defaultText;
      } else {
        button.textContent = `${defaultText} (${secondsLeft}s)`;
      }
    }, 1000);
  }

  // Helper to switch active screen
  function showScreen(screenId) {
    // Clear any active countdown timer first
    if (countdownInterval) {
      clearInterval(countdownInterval);
      countdownInterval = null;
    }

    document.querySelectorAll('.screen').forEach(screen => {
      screen.classList.remove('active');
    });
    const activeScreen = document.getElementById(screenId);
    if (activeScreen) {
      activeScreen.classList.add('active');
    }

    // Update headings and switch button based on active screen/mode
    if (screenId.includes('enable')) {
      currentMode = 'enable';
      pageTitle.textContent = 'Enable Uninstall Protection';
      pageSubtitle.textContent = 'Configure administrative settings to prevent extension removal';
      if (btnToggleView) {
        btnToggleView.textContent = 'Disable Uninstall Protection';
      }

      // Start countdown if we are on pre-screen
      if (screenId === 'screen-enable-pre') {
        startCountdown('btn-enable-continue', 'Continue Setup');
      }
    } else if (screenId.includes('disable')) {
      currentMode = 'disable';
      pageTitle.textContent = 'Disable Uninstall Protection';
      pageSubtitle.textContent = 'Follow these steps to revert administrative policies';
      if (btnToggleView) {
        btnToggleView.textContent = 'Enable Uninstall Protection';
      }

      // Start countdown if we are on pre-screen
      if (screenId === 'screen-disable-pre') {
        startCountdown('btn-disable-continue', 'Show Guide');
      }
    }
  }

  // Detect mode based on extension installType or URL query params
  function init() {
    const urlParams = new URLSearchParams(window.location.search);
    const forceMode = urlParams.get('mode');

    if (forceMode === 'disable') {
      showScreen('screen-disable-pre');
    } else if (forceMode === 'enable') {
      showScreen('screen-enable-pre');
    } else if (typeof chrome !== 'undefined' && chrome.management && chrome.management.getSelf) {
      chrome.management.getSelf((info) => {
        if (info && info.installType === 'admin') {
          showScreen('screen-disable-pre');
        } else {
          showScreen('screen-enable-pre');
        }
      });
    } else {
      // Dev/fallback mode
      showScreen('screen-enable-pre');
    }
  }

  // Handle Enable Pre-screen Continue button
  const btnEnableContinue = document.getElementById('btn-enable-continue');
  if (btnEnableContinue) {
    btnEnableContinue.addEventListener('click', () => {
      showScreen('screen-enable-guide');
    });
  }

  // Handle Disable Pre-screen button clicks
  const btnDisableContinue = document.getElementById('btn-disable-continue');
  if (btnDisableContinue) {
    btnDisableContinue.addEventListener('click', () => {
      showScreen('screen-disable-guide');
    });
  }

  // Handle Manual Toggle switch at the bottom
  if (btnToggleView) {
    btnToggleView.addEventListener('click', () => {
      if (currentMode === 'enable') {
        showScreen('screen-disable-pre');
      } else {
        showScreen('screen-enable-pre');
      }
    });
  }

  // Setup Clipboard copy listeners for inline badges
  document.querySelectorAll('.copy-badge').forEach(badge => {
    badge.addEventListener('click', () => {
      const textToCopy = badge.getAttribute('data-copy');
      if (textToCopy) {
        navigator.clipboard.writeText(textToCopy).then(() => {
          badge.classList.add('copied');

          setTimeout(() => {
            badge.classList.remove('copied');
          }, 1200);
        }).catch(err => {
          console.error('Failed to copy text:', err);
        });
      }
    });
  });

  // Run detection
  init();
});
