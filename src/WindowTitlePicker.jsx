import { t } from './i18n/index.js';
import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import WheelPicker from './components/WheelPicker';

export default function WindowTitlePicker({ onSelect, disabled }) {
  const [titles, setTitles] = useState([]);
  const [request, setRequest] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    invoke('list_visible_window_titles').then((windows) => {
      if (active) setTitles(windows);
    }).catch(() => {
      if (active) setError(t("Could not load the window list."));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [request]);

  return (
    <div className="profile-window-picker">
      <label htmlFor="profile-open-window">{t("Open windows")}</label>
      <div className="add-row">
        <WheelPicker id="profile-open-window" label={t("Open windows")} value=""
          disabled={disabled || loading || !titles.length} onSelect={onSelect}
          options={[
            { value: '', disabled: true, label: loading ? t("Loading…") : titles.length ? t("Select a window") : t("No windows available") },
            ...titles.map((title) => ({ value: title, label: title })),
          ]} />
        <button type="button" className="secondary-button" disabled={disabled || loading}
          onClick={() => setRequest((current) => current + 1)}>{t("Refresh")}</button>
      </div>
      {error && <p className="profile-settings-error" role="alert">{error}</p>}
    </div>
  );
}
