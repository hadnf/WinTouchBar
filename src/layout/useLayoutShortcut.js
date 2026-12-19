import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

const HOLD_MS = 450;
const SLIDE_MS = 180;
const CLOSE_MS = 4000;
const EXTRA_HEIGHT = 52;

export function useLayoutShortcut(enabled, profile) {
  const [shortcut, setShortcut] = useState(null);
  const visible = useRef(false);
  const closing = useRef(false);
  const press = useRef(null);
  const suppressClick = useRef(false);
  const closeTimer = useRef(null);
  const geometry = useRef(Promise.resolve());

  const resize = (extraHeight) => {
    const request = geometry.current.then(() => invoke('set_layout_shortcut_height', { extraHeight }));
    geometry.current = request.catch((error) => console.error('Failed to resize layout shortcut:', error));
    return request;
  };

  const cancelPress = () => {
    window.clearTimeout(press.current?.timer);
    press.current = null;
  };

  const close = (immediate = false) => {
    cancelPress();
    window.clearTimeout(closeTimer.current);
    if (!visible.current) return geometry.current;
    closing.current = true;
    const finish = () => {
      visible.current = false;
      return resize(0).catch(() => {}).finally(() => {
        if (!visible.current) setShortcut(null);
      });
    };
    if (immediate) return finish();
    setShortcut((value) => value && { ...value, open: false });
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : SLIDE_MS;
    closeTimer.current = window.setTimeout(finish, duration);
    return geometry.current;
  };

  useEffect(() => {
    close(true);
  }, [enabled, profile]);

  useEffect(() => () => {
    cancelPress();
    window.clearTimeout(closeTimer.current);
  }, []);

  const onPointerDown = (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick.current = false;
    if (!enabled || event.target.closest('.layout-shortcut-slot')) return;
    if (visible.current) {
      close();
      return;
    }
    if (event.target.closest('[data-slider-long-press]')) return;
    const anchor = event.target.closest('.layout-shortcut-anchor');
    if (!anchor) return;
    const { pointerId, clientX, clientY } = event;
    cancelPress();
    press.current = {
      pointerId, clientX, clientY,
      timer: window.setTimeout(() => {
        cancelPress();
        if (!anchor.isConnected) return;
        const bounds = anchor.getBoundingClientRect();
        const width = Math.max(112, bounds.width);
        const left = Math.max(10, Math.min(window.innerWidth - width - 10, bounds.left + (bounds.width - width) / 2));
        suppressClick.current = true;
        visible.current = true;
        closing.current = false;
        setShortcut({ left, width, open: false });
        resize(Math.ceil(EXTRA_HEIGHT * window.devicePixelRatio)).then(() => {
          if (!visible.current || closing.current) return;
          setShortcut((value) => value && { ...value, open: true });
          closeTimer.current = window.setTimeout(close, CLOSE_MS);
        }).catch(() => close(true));
      }, HOLD_MS),
    };
  };

  const onPointerMove = (event) => {
    const current = press.current;
    if (current?.pointerId === event.pointerId &&
        Math.hypot(event.clientX - current.clientX, event.clientY - current.clientY) > 10) cancelPress();
  };
  const onPointerEnd = (event) => {
    if (press.current?.pointerId === event.pointerId) cancelPress();
  };
  const onClickCapture = (event) => {
    if (!suppressClick.current || event.target.closest('.layout-shortcut-slot')) return;
    suppressClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  return { shortcut, close, onPointerDown, onPointerMove, onPointerEnd, onClickCapture };
}
