import { t } from '../i18n/index.js';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './WheelPicker.css';

function isOutsideDialog(event) {
  if (event.target !== event.currentTarget) return false;
  const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
  return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
}

export default function WheelPicker({ id, label, options, value, disabled, onChange, onSelect, alignTopLeft = false }) {
  const dialogId = useId();
  const dialog = useRef(null);
  const wheel = useRef(null);
  const scrollTarget = useRef(null);
  const pressedOutside = useRef(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const currentLabel = options.find((option) => option.value === value)?.label ?? value;
  const available = options.filter((option) => !option.disabled);
  const unavailable = disabled || !available.length;

  useLayoutEffect(() => {
    if (unavailable && dialog.current.open) dialog.current.close();
  }, [unavailable]);

  const centeredIndex = () => {
    const list = wheel.current;
    const rowHeight = list.firstElementChild?.getBoundingClientRect().height;
    if (!rowHeight) return 0;
    return Math.max(0, Math.min(available.length - 1, Math.round(list.scrollTop / rowHeight)));
  };

  const updateHighlight = () => {
    wheel.current.style.setProperty('--wheel-scroll', `${wheel.current.scrollTop}px`);
  };

  const center = (index, smooth = false) => {
    const list = wheel.current;
    const rowHeight = list.firstElementChild?.getBoundingClientRect().height ?? 0;
    const top = index * rowHeight;
    if (smooth && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      scrollTarget.current = { index, top };
      list.scrollTo({ top, behavior: 'smooth' });
      return;
    }
    scrollTarget.current = null;
    list.scrollTo({ top, behavior: 'instant' });
    updateHighlight();
    setActiveIndex(index);
  };

  const open = () => {
    pressedOutside.current = false;
    dialog.current.showModal();
    center(Math.max(0, available.findIndex((option) => option.value === value)));
    wheel.current.focus({ preventScroll: true });
  };

  const select = () => {
    const option = available[scrollTarget.current?.index ?? centeredIndex()];
    dialog.current.close();
    if (!option) return;
    if (option.value !== value) onChange?.(option.value);
    onSelect?.(option.value);
  };

  const onWheelKey = (event) => {
    const current = scrollTarget.current?.index ?? centeredIndex();
    const next = {
      ArrowUp: current - 1,
      ArrowDown: current + 1,
      Home: 0,
      End: available.length - 1,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      center(Math.max(0, Math.min(available.length - 1, next)));
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      select();
    }
  };

  return <>
    <button id={id} type="button" className="wheel-picker-trigger"
      aria-haspopup="dialog" aria-controls={dialogId} aria-label={`${label} ${currentLabel}`} title={currentLabel}
      disabled={unavailable} onClick={open}>
      <span>{currentLabel}</span>
    </button>
    {createPortal(<dialog id={dialogId} className="wheel-picker-dialog" data-align-top-left={alignTopLeft}
      ref={dialog} aria-labelledby={`${dialogId}-title`}
      onPointerDown={(event) => {
        pressedOutside.current = event.isPrimary && event.button === 0 && isOutsideDialog(event);
      }}
      onPointerCancel={() => { pressedOutside.current = false; }}
      onClick={(event) => {
        const dismiss = pressedOutside.current && isOutsideDialog(event);
        pressedOutside.current = false;
        if (!dismiss) return;
        event.stopPropagation();
        event.currentTarget.close();
      }}
      onKeyDown={(event) => { if (event.key === 'Escape') event.stopPropagation(); }}>
      <h2 id={`${dialogId}-title`}>{t("Select {}", label)}</h2>
      <div className="wheel-picker-frame">
        <div ref={wheel} className="wheel-picker-list" tabIndex={0} role="listbox"
          aria-labelledby={`${dialogId}-title`} aria-activedescendant={`${dialogId}-option-${activeIndex}`}
          onPointerDown={() => { scrollTarget.current = null; }}
          onWheel={() => { scrollTarget.current = null; }}
          onScroll={() => {
            if (scrollTarget.current && Math.abs(wheel.current.scrollTop - scrollTarget.current.top) < 1) {
              scrollTarget.current = null;
            }
            setActiveIndex(centeredIndex());
            updateHighlight();
          }} onKeyDown={onWheelKey}>
          {available.map(({ value: optionValue, label: optionLabel }, index) => <div key={optionValue} id={`${dialogId}-option-${index}`}
            className="wheel-picker-option" role="option" aria-selected={activeIndex === index}
            style={{ '--wheel-option-index': index }}
            onClick={() => { center(index, true); wheel.current.focus({ preventScroll: true }); }}>
            <span title={optionLabel}>{optionLabel}</span>
          </div>)}
        </div>
      </div>
      <div className="wheel-picker-actions">
        <button type="button" onClick={() => dialog.current.close()}>{t("Cancel")}</button>
        <button type="button" className="wheel-picker-confirm" onClick={select}>{t("Select")}</button>
      </div>
    </dialog>, document.body)}
  </>;
}
