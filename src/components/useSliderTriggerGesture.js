import { useEffect, useRef, useState } from 'react';

const LONG_PRESS_DURATION = 220;

export function useSliderTriggerGesture({ enabled = true, phase, value, sliderRef, open, close, onDrag, onStart, onFinish }) {
  const [isPressing, setIsPressing] = useState(false);
  const timer = useRef(null);
  const gestureRef = useRef(null);

  useEffect(() => {
    if (!enabled) setIsPressing(false);
    return () => {
      window.clearTimeout(timer.current);
      gestureRef.current = null;
    };
  }, [enabled]);

  const toggle = () => {
    if (phase === 'closed') open();
    else if (phase !== 'closing') close();
  };

  if (!enabled) return { isPressing: false, triggerHandlers: {} };

  const updateDrag = (gesture, clientX) => {
    const slider = sliderRef.current;
    if (!slider) return;
    const dragRange = Math.max(360, slider.getBoundingClientRect().width * 0.65);
    onDrag(gesture.originValue, (clientX - gesture.originX) / dragRange);
  };

  const finish = (event, cancelled = false) => {
    const gesture = gestureRef.current;
    if (gesture?.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    window.clearTimeout(timer.current);
    setIsPressing(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (gesture.longPress) {
      if (!cancelled && (gesture.moved || event.clientX !== gesture.originX)) updateDrag(gesture, event.clientX);
      onFinish?.(cancelled);
      close();
    } else if (!cancelled) {
      toggle();
    }
  };

  return {
    isPressing,
    triggerHandlers: {
      onPointerDown: (event) => {
        if (phase === 'closing' || gestureRef.current || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setIsPressing(true);
        const gesture = { pointerId: event.pointerId, lastX: event.clientX };
        gestureRef.current = gesture;
        if (phase === 'closed') {
          timer.current = window.setTimeout(() => {
            if (gestureRef.current !== gesture) return;
            gesture.longPress = true;
            gesture.originX = gesture.lastX;
            gesture.originValue = value;
            open();
            onStart?.();
          }, LONG_PRESS_DURATION);
        }
      },
      onPointerMove: (event) => {
        const gesture = gestureRef.current;
        if (gesture?.pointerId !== event.pointerId) return;
        gesture.lastX = event.clientX;
        if (gesture.longPress) {
          gesture.moved = true;
          updateDrag(gesture, event.clientX);
        }
      },
      onPointerUp: finish,
      onPointerCancel: (event) => finish(event, true),
      onLostPointerCapture: (event) => finish(event, true),
      onClick: (event) => { if (event.detail === 0) toggle(); },
    },
  };
}
