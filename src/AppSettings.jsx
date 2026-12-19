import { languageKey, languages, locale, t } from './i18n/index.js';
import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import WheelPicker from './components/WheelPicker';
import './AppSettings.css';

export default function AppSettings() {
  const [saveError, setSaveError] = useState('');
  const [startup, setStartup] = useState(undefined);
  const [savingStartup, setSavingStartup] = useState(false);
  const [startupError, setStartupError] = useState('');

  useEffect(() => {
    let active = true;
    invoke('get_startup_state').then((enabled) => {
      if (active) setStartup(enabled);
    }).catch((error) => {
      if (active) setStartupError(t("Could not read the startup setting. {}", error));
    });
    return () => { active = false; };
  }, []);

  const changeLanguage = (value) => {
    try {
      localStorage.setItem(languageKey, value);
      window.location.reload();
    } catch {
      setSaveError(t("Could not save the language setting."));
    }
  };

  const changeStartup = async (enabled) => {
    setSavingStartup(true);
    setStartupError('');
    try {
      setStartup(await invoke('set_startup_enabled', { enabled }));
    } catch (error) {
      setStartupError(t("Could not change the startup setting. {}", error));
    } finally {
      setSavingStartup(false);
    }
  };

  const close = () => getCurrentWindow().close().catch(console.error);

  return (
    <main className="app-settings" onKeyDown={(event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        close();
      }
    }}>
      <label className="app-settings-row">
        <span>{t("Language")}</span>
        <WheelPicker label={t("Language")} value={locale} options={languages} onChange={changeLanguage} />
      </label>
      {saveError && <p className="app-settings-error" role="alert">{saveError}</p>}
      <label className="app-settings-row app-settings-startup">
        <input type="checkbox" checked={startup === true}
          disabled={startup == null || savingStartup}
          aria-describedby={startup === null ? 'startup-unavailable' : undefined}
          onChange={(event) => changeStartup(event.target.checked)} />
        <span>{t("Launch when I sign in to Windows")}</span>
      </label>
      {startup === null && <p id="startup-unavailable">{t("Startup can be configured in the release build.")}</p>}
      {startupError && <p className="app-settings-error" role="alert">{startupError}</p>}
    </main>
  );
}
