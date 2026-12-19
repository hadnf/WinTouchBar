import { t } from './i18n/index.js';
import { useEffect, useId, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import WheelPicker from './components/WheelPicker';
import Dropdown from './components/Dropdown';

export default function WindowRuleAddCard({ onAdd, onWindowStatus, disabled, placeholder, hint }) {
  const id = useId();
  const [windows, setWindows] = useState([]);
  const [selectedWindow, setSelectedWindow] = useState('');
  const [manualTitle, setManualTitle] = useState('');
  const [matchMode, setMatchMode] = useState('contains');
  const [request, setRequest] = useState(0);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    invoke('list_visible_window_titles').then((titles) => {
      if (!active) return;
      setWindows(titles);
      setSelectedWindow((current) => titles.includes(current) ? current : (titles[0] || ''));
      (onWindowStatus ?? setStatus)('');
    }).catch((error) => {
      if (active) (onWindowStatus ?? setStatus)(String(error));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [request, onWindowStatus]);

  return (
    <section className="game-settings-card" aria-labelledby={`${id}-heading`}>
      <div className="section-heading">
        <h4 id={`${id}-heading`}>{t("Add a rule")}</h4>
        <button type="button" className="secondary-button" onClick={() => setRequest((current) => current + 1)}
          disabled={disabled || loading}>{loading ? t("Loading…") : t("Refresh")}</button>
      </div>
      <label htmlFor={`${id}-match`}>{t("Match type")}</label>
      <Dropdown id={`${id}-match`} value={matchMode} disabled={disabled} onChange={setMatchMode}>
        <option value="contains">{t("Contains")}</option>
        <option value="exact">{t("Exact match")}</option>
      </Dropdown>
      <label htmlFor={`${id}-window`}>{t("Open windows")}</label>
      <div className="add-row">
        <WheelPicker id={`${id}-window`} label={t("Open windows")} value={selectedWindow}
          disabled={disabled || !windows.length} onChange={setSelectedWindow} onSelect={setManualTitle}
          options={windows.length ? windows.map((title) => ({ value: title, label: title }))
            : [{ value: '', label: t("No windows available"), disabled: true }]} />
        <button type="button" onClick={() => onAdd(selectedWindow, matchMode)} disabled={disabled || !selectedWindow}>{t("Add")}</button>
      </div>
      <label htmlFor={`${id}-manual`}>{t("Enter manually")}</label>
      <form className="add-row" onSubmit={async (event) => {
        event.preventDefault();
        if (await onAdd(manualTitle, matchMode)) setManualTitle('');
      }}>
        <input id={`${id}-manual`} value={manualTitle} disabled={disabled}
          onChange={(event) => setManualTitle(event.target.value)} placeholder={placeholder} aria-label={t("Window title")} />
        <button type="submit" disabled={disabled || !manualTitle.trim()}>{t("Add")}</button>
      </form>
      <p className="hint">{hint}</p>
      {status && <p className="profile-settings-error" role="alert">{status}</p>}
    </section>
  );
}
