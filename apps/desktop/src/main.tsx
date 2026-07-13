import { createRoot } from 'react-dom/client';
import { APP_DISPLAY_NAME } from '@moide/protocol';
import App from './App';
import { I18nProvider } from './i18n/I18nProvider';
import { ThemeProvider, applyInitialTheme } from './theme/ThemeProvider';
import { TerminalPrefsProvider } from './theme/TerminalPrefsProvider';
import './styles.css';

document.title = APP_DISPLAY_NAME;
applyInitialTheme();

// No StrictMode on purpose: the app manages external resources (WebSocket,
// PTY terminals) and StrictMode's dev double-mount would duplicate attach/detach.
createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <I18nProvider>
      <TerminalPrefsProvider>
        <App />
      </TerminalPrefsProvider>
    </I18nProvider>
  </ThemeProvider>,
);
