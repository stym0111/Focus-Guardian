import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import App from './App.tsx';
import { I18nProvider } from './contexts/I18nContext';
import { applyThemeToDocument, readCachedTheme } from './lib/theme';
import './index.css';

applyThemeToDocument(readCachedTheme());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <HashRouter>
      <I18nProvider>
        <App />
      </I18nProvider>
    </HashRouter>
  </StrictMode>,
);
