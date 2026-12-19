import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { deleteSavedProfiles, migrateChromeProfile, migrateRunningAppsLayout, saveInitialTextLayout } from "./profiles/profileStorage";
import { locale } from './i18n/index.js';
import { invoke } from '@tauri-apps/api/core';

document.documentElement.lang = locale;
invoke('set_ui_locale', { locale }).catch((error) => console.error('Could not set the native UI language:', error));

try {
  deleteSavedProfiles(window.localStorage);
} catch (error) {
  console.error("Failed to clean up deleted profiles:", error);
}

try {
  migrateChromeProfile(window.localStorage);
} catch (error) {
  console.error("Failed to migrate the Chrome profile:", error);
}

try {
  migrateRunningAppsLayout(window.localStorage);
} catch (error) {
  console.error("Failed to add the running apps widget:", error);
}

try {
  saveInitialTextLayout(window.localStorage);
} catch (error) {
  console.error('Failed to save the initial Text Input layout:', error);
}

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
