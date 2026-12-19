import { useLayoutEffect, useRef } from 'react';
import Button from '../components/Button';
import './PluginAction.css';

const longPressMs = 450;

export function PluginTile({ kind, context, display, iconSource, title, onTap, onLongPress, tileProps, children }) {
  const gesture = useRef(null);
  const suppressClick = useRef(false);
  const timer = useRef(null);
  const cancel = () => {
    clearTimeout(timer.current);
    gesture.current = null;
  };
  useLayoutEffect(() => {
    if (!context.active) cancel();
    return cancel;
  }, [context.active]);

  const style = { '--plugin-color': display.color, '--plugin-progress': display.progress };
  const content = <>
    {iconSource ? <img src={iconSource} alt="" /> : display.icon && <span aria-hidden="true">{display.icon}</span>}
    <span className="plugin-tile-title">{display.title ?? title}</span>
    {display.subtitle && <small>{display.subtitle}</small>}
    {display.value !== undefined && <output>{display.value}</output>}
    {display.progress !== undefined && <span className="plugin-tile-progress" aria-hidden="true" />}
    {children}
  </>;
  const className = ['plugin-tile', context.className].filter(Boolean).join(' ');
  if (kind === 'indicator') {
    return <div className={className} style={{ ...style, gridColumn: context.gridColumn }} title={title}
      {...tileProps}>{content}</div>;
  }
  return <Button type="button" className={className} gridColumn={context.gridColumn} title={title}
    aria-label={display.title || title} style={style} {...tileProps}
    data-slider-long-press={context.active && onLongPress ? '' : undefined}
    onPointerDown={context.active && onLongPress ? (event) => {
      if (!event.isTrusted || event.button !== 0 || gesture.current) return;
      const current = { id: event.pointerId, x: event.clientX, y: event.clientY, held: false };
      suppressClick.current = false;
      gesture.current = current;
      event.currentTarget.setPointerCapture(event.pointerId);
      timer.current = setTimeout(() => {
        if (gesture.current === current) {
          current.held = true;
          onLongPress();
        }
      }, longPressMs);
    } : undefined}
    onPointerMove={(event) => {
      const current = gesture.current;
      if (current?.id === event.pointerId && Math.hypot(current.x - event.clientX, current.y - event.clientY) > 10) {
        clearTimeout(timer.current);
        current.held = true;
      }
    }}
    onPointerUp={(event) => {
      if (gesture.current?.id !== event.pointerId) return;
      suppressClick.current = gesture.current.held;
      cancel();
    }}
    onPointerCancel={cancel} onLostPointerCapture={cancel}
    onClick={context.active && onTap ? (event) => {
      const held = suppressClick.current;
      suppressClick.current = false;
      cancel();
      if (event.isTrusted && (!held || event.detail === 0)) onTap();
    } : undefined}>
    {content}
  </Button>;
}
