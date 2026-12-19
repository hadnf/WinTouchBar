import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

const clampVolume = (value) => Math.min(1, Math.max(0, value));

export function useSystemVolume(needed) {
  const [volume, setVolume] = useState(0.5);
  const revision = useRef(0);
  const frame = useRef(null);
  const pendingVolume = useRef(null);
  const write = useRef(null);

  const refreshVolume = useCallback(async () => {
    if (pendingVolume.current !== null) return;
    const request = ++revision.current;
    try {
      await write.current;
      const state = await invoke('get_system_volume');
      if (revision.current === request) setVolume(clampVolume(state.level));
    } catch (error) {
      console.error('Failed to read system volume:', error);
    }
  }, []);

  useEffect(() => {
    if (needed) refreshVolume();
  }, [needed, refreshVolume]);

  useEffect(() => () => {
    revision.current += 1;
    pendingVolume.current = null;
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
  }, []);

  const flushVolume = () => {
    frame.current = null;
    if (write.current || pendingVolume.current === null) return;
    const volume = pendingVolume.current;
    pendingVolume.current = null;
    write.current = invoke('set_system_volume', { volume }).catch((error) => {
      console.error('Failed to set system volume:', error);
    }).finally(() => {
      write.current = null;
      if (pendingVolume.current !== null && frame.current === null) {
        frame.current = requestAnimationFrame(flushVolume);
      }
    });
  };

  const sendVolume = (value) => {
    const next = clampVolume(value);
    revision.current += 1;
    setVolume(next);
    pendingVolume.current = next;
    if (frame.current === null && !write.current) frame.current = requestAnimationFrame(flushVolume);
  };

  const sliderValue = useMemo(() => ({ value: volume }), [volume]);
  return { volume, sliderValue, refreshVolume, sendVolume };
}
