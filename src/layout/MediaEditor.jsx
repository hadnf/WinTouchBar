import { useState } from 'react';
import { t } from '../i18n/index.js';
import { useMediaStatus } from '../SystemStatusContext';
import { MediaArtwork, MediaProgress } from '../components/MediaVisuals';
import previousIcon from '../assets/media_prev.png';
import nextIcon from '../assets/media_next.png';
import { normalizeMediaSettings } from './mediaSettings';

export function MediaPreview({ settings, demonstrate = false }) {
  const { metadata, artwork, unavailable } = useMediaStatus();
  const { spinningArtwork, showProgress } = normalizeMediaSettings(settings);

  return <div className="layout-media-preview">
    <div><img src={previousIcon} alt="" /></div>
    <div className="layout-media-info">
      <MediaArtwork artwork={artwork} spinningArtwork={spinningArtwork} playing={demonstrate} alt="" />
      <div className="layout-media-text">
        <p className="media-title">{metadata?.title ?? (unavailable ? t("Media info unavailable") : t("Nothing playing"))}</p>
        {metadata?.artist && <p className="media-artist">{metadata.artist}</p>}
      </div>
    </div>
    <div><img src={nextIcon} alt="" /></div>
    {showProgress && <MediaProgress fraction={0.42} />}
  </div>;
}

export default function MediaEditor({ widget, onClose, busy, closing, errorMessage }) {
  const [settings, setSettings] = useState(() => normalizeMediaSettings(widget.settings));
  const update = (patch) => setSettings((current) => ({ ...current, ...patch }));

  return (
    <div className="widget-editor-backdrop" data-closing={closing} inert={closing}>
      <form className="widget-editor" role="dialog" aria-modal="true" aria-labelledby="media-editor-title"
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
        <h2 id="media-editor-title">{t('Edit Media Controls')}</h2>
        <div className="widget-editor-preview media-editor-preview" inert>
          <MediaPreview settings={settings} demonstrate />
        </div>
        <label className="widget-editor-check">
          <input type="checkbox" checked={settings.spinningArtwork} disabled={busy}
            onChange={(event) => update({ spinningArtwork: event.target.checked })} />
          {t('Show artwork as a CD (spins during playback)')}
        </label>
        <label className="widget-editor-check">
          <input type="checkbox" checked={settings.showProgress} disabled={busy}
            onChange={(event) => update({ showProgress: event.target.checked })} />
          {t('Show playback progress')}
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
