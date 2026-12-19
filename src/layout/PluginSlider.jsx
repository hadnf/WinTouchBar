import { t } from '../i18n/index.js';
import { useLayoutEffect, useRef, useState } from 'react';
import { ExpandedSlider, useReportedSliderExpansion } from '../components/ExpandedSlider';
import { useSliderTriggerGesture } from '../components/useSliderTriggerGesture';
import '../components/AudioVolumeControl.css';

export function PluginSlider({ widget, context, display = {}, iconSource, onGesture, externalValue, host }) {
  const { id, plugin, displayLabel: name = plugin.name } = widget;
  const { slider } = plugin;
  const { active, onSliderPhaseChange } = context;
  const [value, setValue] = useState(slider.initial);
  const current = useRef(slider.initial);
  const committed = useRef(slider.initial);
  const changing = useRef(false);
  const frame = useRef(null);
  const anchor = useRef(null);
  const sliderRef = useRef(null);
  const { phase, geometry, open, close } = useReportedSliderExpansion(anchor, { id, active, onPhaseChange: onSliderPhaseChange });
  const { min, max, step, longPressDrag } = slider;
  const update = (next) => {
    current.current = next;
    setValue(next);
  };
  useLayoutEffect(() => {
    if (!externalValue || changing.current) return;
    const { value: next } = externalValue;
    const maximumStep = Math.floor((max - min) / step + 1e-8);
    const steps = Math.min(maximumStep, Math.max(0, Math.round((next - min) / step)));
    committed.current = Number((min + steps * step).toPrecision(15));
    update(committed.current);
  }, [externalValue, max, min, step]);

  const change = (next) => {
    if (next === current.current) return;
    if (!changing.current) onGesture?.('start');
    changing.current = true;
    update(next);
    if (host) host.change?.(next);
    else frame.current ??= requestAnimationFrame(() => {
      frame.current = null;
      onGesture?.('change', { value: current.current });
    });
  };
  const finish = (cancelled, reason = 'gesture') => {
    if (!changing.current) return;
    changing.current = false;
    cancelAnimationFrame(frame.current);
    frame.current = null;
    if (cancelled) {
      update(committed.current);
      onGesture?.('cancel', { reason, value: committed.current });
    } else {
      committed.current = current.current;
      onGesture?.('commit', { value: current.current });
    }
  };
  useLayoutEffect(() => {
    if (!active) finish(true, 'inactive');
  }, [active]);
  useLayoutEffect(() => () => cancelAnimationFrame(frame.current), []);

  const openPanel = () => {
    host?.refresh?.();
    open();
  };
  const { isPressing, triggerHandlers } = useSliderTriggerGesture({
    enabled: !!active && longPressDrag, phase, value, sliderRef, open: openPanel, close,
    onFinish: finish,
    onDrag: (origin, fraction) => {
      const next = Math.min(max, Math.max(min, origin + fraction * (max - min)));
      // Use the browser's range sanitization to apply the same step as direct input.
      const range = sliderRef.current;
      range.valueAsNumber = next;
      change(range.valueAsNumber);
    },
  });

  const title = display.title ?? name;
  return <>
    <button ref={anchor} type="button"
      className={['audio-trigger-source', context.className, isPressing && 'is-pressing'].filter(Boolean).join(' ')}
      style={{ gridColumn: context.gridColumn, color: display.color }} aria-label={`${title} ${value}`} aria-expanded={phase !== 'closed'}
      data-slider-long-press={active && longPressDrag ? '' : undefined}
      title={title} {...(longPressDrag ? triggerHandlers : { onClick: active ? openPanel : undefined })}>
      {host?.icon ?? (iconSource ? <img className="audio-headphone-icon" src={iconSource} alt="" /> :
        display.icon ?? display.title ?? value)}
    </button>
    {active && <ExpandedSlider phase={phase} geometry={geometry} sliderRef={sliderRef}
      min={min} max={max} step={step} value={value}
      label={title} onValueChange={change} onCommit={() => finish(false)} onCancel={() => finish(true)}
      onKeyUp={() => finish(false)} onBlur={() => active && finish(false)}
      before={host?.before} after={<output className="audio-volume-value local-slider-value">{host?.format?.(value) ?? value}</output>}
      closeLabel={t("Close {}", title)} closeHandlers={host ? triggerHandlers : { onClick: () => { finish(true, 'closed'); close(); } }} />}
  </>;
}
