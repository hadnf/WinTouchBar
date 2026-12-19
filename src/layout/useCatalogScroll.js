import { useLayoutEffect, useRef } from 'react';

const THUMB_IDLE_DELAY = 750;
const PAN_THRESHOLD = 6;
const MAX_PULL = 64;
const clamp = (value, max) => Math.max(0, Math.min(value, max));
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function scrollMetrics(viewport) {
  const { clientHeight, scrollHeight, scrollTop } = viewport;
  const max = Math.max(0, scrollHeight - clientHeight);
  const thumbHeight = Math.min(clientHeight, Math.max(24, clientHeight ** 2 / Math.max(1, scrollHeight)));
  return { max, thumbHeight, travel: clientHeight - thumbHeight, scrollTop: clamp(scrollTop, max) };
}

export function useCatalogScroll() {
  const frame = useRef(null);
  const viewport = useRef(null);
  const content = useRef(null);
  const thumb = useRef(null);
  const touch = useRef(null);
  const thumbDrag = useRef(null);
  const idleTimer = useRef(null);
  const glideFrame = useRef(null);

  const syncThumb = () => {
    const { max, thumbHeight, travel, scrollTop } = scrollMetrics(viewport.current);
    thumb.current.hidden = max < 1;
    thumb.current.style.height = `${thumbHeight}px`;
    thumb.current.style.top = `${max > 0 ? travel * scrollTop / max : 0}px`;
  };

  useLayoutEffect(() => {
    const observer = new ResizeObserver(syncThumb);
    observer.observe(viewport.current);
    observer.observe(content.current);
    syncThumb();
    return () => {
      observer.disconnect();
      window.clearTimeout(idleTimer.current);
      cancelAnimationFrame(glideFrame.current);
    };
  }, []);

  const revealThumb = () => {
    const element = frame.current;
    element.dataset.scrolling = 'true';
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => { delete element.dataset.scrolling; }, THUMB_IDLE_DELAY);
  };

  const pull = (offset) => {
    const element = frame.current;
    if (offset) element.dataset.edge = offset > 0 ? 'top' : 'bottom';
    element.style.setProperty('--catalog-pull', `${offset}px`);
    element.style.setProperty('--catalog-thumb-scale', 1 - Math.abs(offset) / (MAX_PULL * 1.6));
  };

  const beginTouch = (event) => {
    if (!event.isPrimary || event.pointerType !== 'touch' || thumbDrag.current || touch.current) return;
    cancelAnimationFrame(glideFrame.current);
    if (event.target.closest('.layout-catalog-tile')) return;
    frame.current.dataset.pulling = 'true';
    pull(0);
    touch.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      lastY: event.clientY,
      lastTime: event.timeStamp,
      position: viewport.current.scrollTop,
      velocity: 0,
      offset: 0,
      animate: !reducedMotion(),
    };
  };

  const panTouch = (event) => {
    const current = touch.current;
    if (current?.id !== event.pointerId) return;
    if (!current.panning) {
      if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < PAN_THRESHOLD) return;
      current.panning = true;
      frame.current.dataset.panning = 'true';
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const delta = current.lastY - event.clientY;
    const elapsed = Math.max(1, event.timeStamp - current.lastTime);
    const { max } = scrollMetrics(viewport.current);
    current.velocity = elapsed > 80 ? 0 : current.velocity * .35 + delta / elapsed * .65;
    current.lastTime = event.timeStamp;
    current.lastY = event.clientY;
    current.position += delta;
    const top = clamp(current.position, max);
    if (!current.animate || !max) current.position = top;
    const excess = top - current.position;
    current.offset = MAX_PULL * excess / (MAX_PULL * 2 + Math.abs(excess));
    viewport.current.scrollTop = top;
    pull(current.offset);
    syncThumb();
    revealThumb();
  };

  const glide = (startVelocity) => {
    let velocity = Math.sign(startVelocity) * Math.min(3, Math.abs(startVelocity));
    let position = viewport.current.scrollTop;
    let lastFrame = performance.now();
    const step = (now) => {
      const elapsed = Math.max(0, Math.min(now - lastFrame, 32));
      lastFrame = now;
      const { max } = scrollMetrics(viewport.current);
      const next = position + velocity * elapsed;
      position = clamp(next, max);
      viewport.current.scrollTop = position;
      velocity *= Math.exp(-elapsed / 140);
      if (position === next && Math.abs(velocity) > .04) glideFrame.current = requestAnimationFrame(step);
    };
    glideFrame.current = requestAnimationFrame(step);
  };

  const endTouch = (event) => {
    const current = touch.current;
    if (current?.id !== event.pointerId) return;
    touch.current = null;
    delete frame.current.dataset.pulling;
    delete frame.current.dataset.panning;
    pull(0);
    if (!current.panning) return;
    revealThumb();
    if (event.type === 'pointerup' && current.animate && !current.offset &&
        event.timeStamp - current.lastTime < 80 && Math.abs(current.velocity) > .12) {
      glide(current.velocity);
    }
  };

  const beginThumbDrag = (event) => {
    if (event.button !== 0 || !event.isPrimary || touch.current || thumbDrag.current) return;
    const { max, travel, scrollTop } = scrollMetrics(viewport.current);
    if (!travel || !max) return;
    event.preventDefault();
    cancelAnimationFrame(glideFrame.current);
    thumbDrag.current = { id: event.pointerId, y: event.clientY, scrollTop };
    frame.current.dataset.draggingThumb = 'true';
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveThumbDrag = (event) => {
    const drag = thumbDrag.current;
    if (drag?.id !== event.pointerId) return;
    const { max, travel } = scrollMetrics(viewport.current);
    if (!travel || !max) return;
    viewport.current.scrollTop = clamp(drag.scrollTop + (event.clientY - drag.y) * max / travel, max);
    syncThumb();
  };

  const endThumbDrag = (event) => {
    if (thumbDrag.current?.id !== event.pointerId) return;
    thumbDrag.current = null;
    delete frame.current.dataset.draggingThumb;
    revealThumb();
  };

  return {
    frame,
    content,
    viewportProps: {
      ref: viewport,
      onScroll: () => { syncThumb(); revealThumb(); },
      onWheel: () => cancelAnimationFrame(glideFrame.current),
      onPointerDownCapture: beginTouch,
      onPointerMove: panTouch,
      onPointerUp: endTouch,
      onPointerCancel: endTouch,
      onLostPointerCapture: (event) => { if (event.target === viewport.current) endTouch(event); },
    },
    thumbProps: {
      ref: thumb,
      onPointerDown: beginThumbDrag,
      onPointerMove: moveThumbDrag,
      onPointerUp: endThumbDrag,
      onPointerCancel: endThumbDrag,
      onLostPointerCapture: endThumbDrag,
    },
  };
}
