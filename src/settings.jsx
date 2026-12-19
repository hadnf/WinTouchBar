import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import AppSettings from './AppSettings';
import { locale } from './i18n/index.js';

document.documentElement.lang = locale;
invoke('set_ui_locale', { locale }).catch((error) => console.error('Could not set the native UI language:', error));
createRoot(document.getElementById('root')).render(<AppSettings />);
