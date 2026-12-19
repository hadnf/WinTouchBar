import { useState } from 'react';
import ClockWidget from '../components/ClockWidget';
import WheelPicker from '../components/WheelPicker';
import { t } from '../i18n/index.js';
import { normalizeClockSettings } from './clockSettings';

const hourFormats = [
  { value: 'system', label: t('Use Windows regional format') },
  { value: 'twelve', label: t('12-hour') },
  { value: 'twentyFour', label: t('24-hour') },
];

export default function ClockEditor({ widget, onClose, busy, closing, errorMessage }) {
  const [settings, setSettings] = useState(() => normalizeClockSettings(widget.settings));
  const update = (patch) => setSettings((current) => ({ ...current, ...patch }));

  return (
    <div className="widget-editor-backdrop" data-closing={closing} inert={closing}>
      <form className="widget-editor" role="dialog" aria-modal="true" aria-labelledby="clock-editor-title"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onClose(settings);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !busy) {
            event.preventDefault();
            onClose();
          }
        }}>
        <h2 id="clock-editor-title">{t('Edit Clock')}</h2>
        <div className="widget-editor-preview" inert>
          <ClockWidget settings={settings} />
        </div>
        <label className="widget-editor-field">
          <span>{t('Time format')}</span>
          <WheelPicker label={t('Time format')} options={hourFormats} value={settings.hourFormat}
            disabled={busy} onChange={(hourFormat) => update({ hourFormat })} />
        </label>
        <label className="widget-editor-check">
          <input type="checkbox" checked={settings.showDate} disabled={busy}
            onChange={(event) => update({ showDate: event.target.checked })} />
          {t('Show date')}
        </label>
        <label className="widget-editor-check">
          <input type="checkbox" checked={settings.showWeekday} disabled={busy}
            onChange={(event) => update({ showWeekday: event.target.checked })} />
          {t('Show weekday')}
        </label>
        {errorMessage && <p role="alert">{errorMessage}</p>}
        <div className="layout-actions">
          <button type="button" disabled={busy} onClick={() => onClose()}>{t('Cancel')}</button>
          <button type="submit" className="layout-done" disabled={busy}>{t('Apply')}</button>
        </div>
      </form>
    </div>
  );
}
