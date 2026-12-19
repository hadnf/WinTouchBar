import { t } from '../i18n/index.js';
import defaultArtwork from '../assets/default_artwork.png';
import './MediaControl.css';

export function MediaArtwork({ artwork, spinningArtwork, playing, onClick, alt }) {
  return (
    <div className="media-artwork-wrapper" data-disc={spinningArtwork} data-playing={playing} onClick={onClick}>
      <img src={artwork || defaultArtwork} alt={alt} className="media-artwork" />
    </div>
  );
}

export function MediaProgress({ fraction }) {
  return <progress className="media-progress" max={1} value={fraction} aria-label={t('Playback position')} />;
}
