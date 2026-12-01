import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { startLang } from './lib/i18n';
import './styles.css';

startLang(); // the saved language and its direction, before the first page is drawn

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* the page's base is `/shop/` now and `/` on a sub-domain: the router follows the base the build was made with */}
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || '/'}>
      <App />
    </BrowserRouter>
  </StrictMode>,
);

// A service worker with no caching, only so the browser can offer to install the shop on a phone.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL }).catch(() => undefined);
}
