import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { calculateExpansionGeometry } from '../layout/expansionGeometry';
import './ExpandedSlider.css';

const TRANSITION_DURATION = 320;

export function useSliderExpansion(anchorRef, preferredWidthRatio) {
  const [phase, setPhase] = useState('closed');
  const [geometry, setGeometry] = useState(null);
  const timer = useRef(null);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const open = useCallback(() => {
    if (!anchorRef.current) return;
    window.clearTimeout(timer.current);
    const bounds = anchorRef.current.getBoundingClientRect();
    setGeometry(calculateExpansionGeometry(bounds, { preferredWidthRatio }));
    setPhase('opening');
    timer.current = window.setTimeout(() => setPhase('open'), TRANSITION_DURATION);
  }, [anchorRef, preferredWidthRatio]);

  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    setPhase('closing');
    timer.current = window.setTimeout(() => setPhase('closed'), TRANSITION_DURATION);
  }, []);

  return { phase, geometry, open, close };
}

export function useReportedSliderExpansion(anchorRef, { id, active, onPhaseChange }) {
  const expansion = useSliderExpansion(anchorRef, 0.47);
  const { phase, close } = expansion;
  const owner = useRef(null);

  useLayoutEffect(() => {
    if (!active && (phase === 'opening' || phase === 'open')) close();
    onPhaseChange?.(id, active ? phase : 'closed', owner);
  }, [active, close, id, onPhaseChange, phase]);

  useLayoutEffect(() => () => onPhaseChange?.(id, 'closed', owner), [id, onPhaseChange]);

  return expansion;
}

const panelStyles = {
  audio: {
    overlay: 'audio-volume-overlay',
    background: 'audio-panel-background',
    content: 'audio-slider-area',
    close: 'audio-trigger-button',
    icon: <span className="audio-close-icon" aria-hidden="true">×</span>,
  },
  'media-seek': {
    overlay: 'media-seek-overlay',
    background: 'media-seek-background',
    content: 'media-seek-content',
    close: 'media-seek-close',
    icon: '×',
  },
};

export function ExpandedSlider({ variant = 'audio', phase, geometry, sliderRef,
  value, min, max, step, disabled, label, onValueChange, onCommit, before, after, message,
  closeLabel, closeHandlers, onSliderPointerDown, onCancel = onCommit, onBlur, onKeyUp }) {
  if (phase === 'closed' || !geometry) return null;
  const classes = panelStyles[variant];
  const directionClass = variant === 'media-seek' ? 'media' : variant;
  const panel = { left: geometry.panelLeft, width: geometry.panelWidth };
  const sliderValue = Math.min(max, Math.max(min, value));
  const progress = max > min ? (sliderValue - min) / (max - min) : 0;

  return createPortal(
    <div className={`${classes.overlay} ${variant}-${phase} ${directionClass}-expand-${geometry.direction}`}
      inert={phase === 'closing'}>
      <div className={classes.background} style={panel} />
      <div className={classes.content} style={panel}>
        {before}
        <input ref={sliderRef} className="expanded-slider-range" type="range"
          min={min} max={max} step={step} value={sliderValue} disabled={disabled}
          aria-label={label} style={{ '--slider-progress': progress }}
          onInput={(event) => onValueChange(Number(event.currentTarget.value))}
          onPointerDown={onSliderPointerDown} onPointerUp={onCommit} onPointerCancel={onCancel}
          onBlur={onBlur} onKeyUp={onKeyUp} />
        {after}
        {message}
      </div>
      <button type="button" className={classes.close}
        style={{ left: geometry.anchorLeft, width: geometry.anchorWidth }}
        aria-label={closeLabel} {...closeHandlers}>{classes.icon}</button>
    </div>, document.body,
  );
}
