import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

const ClockContext = createContext(null);
const MediaStatusContext = createContext(null);
const emptySamples = [];
const SystemUsageContext = createContext(emptySamples);
const emptyTelemetry = { network: null, fps: null, fpsSamples: emptySamples };
const GameTelemetryContext = createContext(emptyTelemetry);
const emptyUsage = {};
export const USAGE_SAMPLE_LIMIT = 30;
const GRAPH_SAMPLING_GRACE_MS = 60_000;

const getArtworkSource = (metadata) => {
  if (metadata?.artworkData) {
    const prefix = metadata.artworkData.startsWith('iVBO')
      ? 'data:image/png;base64,'
      : 'data:image/jpeg;base64,';
    return prefix + metadata.artworkData;
  }
  return '';
};

function useGraphSampling(visible, configured) {
  const [recentlyVisible, setRecentlyVisible] = useState(visible);

  useEffect(() => {
    if (visible || !configured) {
      setRecentlyVisible(visible);
      return;
    }
    if (!recentlyVisible) return;
    const timer = window.setTimeout(() => setRecentlyVisible(false), GRAPH_SAMPLING_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [visible, configured, recentlyVisible]);

  return visible || (configured && recentlyVisible);
}

export const SystemStatusProvider = ({ children, clockNeeded, mediaNeeded, cpuNeeded = false, gpuNeeded = false,
  memoryNeeded = false, cpuGraphVisible = false, gpuGraphVisible = false, cpuGraphConfigured = false,
  gpuGraphConfigured = false, networkNeeded = false, fpsNeeded = false, fpsGraphVisible = false,
  fpsGraphConfigured = false }) => {
  const [clock, setClock] = useState(() => ({ time: new Date(), display: null }));
  const [metadata, setMetadata] = useState(null);
  const [artwork, setArtwork] = useState('');
  const [mediaUnavailable, setMediaUnavailable] = useState(false);
  const mediaRequest = useRef(null);
  const [usageSamples, setUsageSamples] = useState(emptySamples);
  const usageRequest = useRef(null);
  const wasSampling = useRef(false);
  const sampleCpuGraph = useGraphSampling(cpuGraphVisible, cpuGraphConfigured);
  const sampleGpuGraph = useGraphSampling(gpuGraphVisible, gpuGraphConfigured);
  const sampleFpsGraph = useGraphSampling(fpsGraphVisible, fpsGraphConfigured);
  const sampleFps = fpsNeeded || sampleFpsGraph;
  const cpu = cpuNeeded || sampleCpuGraph;
  const gpu = gpuNeeded || sampleGpuGraph;
  const usageNeeded = cpu || gpu || memoryNeeded;
  const [telemetry, setTelemetry] = useState(emptyTelemetry);
  const telemetryRequest = useRef(null);
  const wasReadingTelemetry = useRef(false);

  useEffect(() => {
    const needed = networkNeeded || sampleFps;
    if (!needed) {
      setTelemetry(emptyTelemetry);
      if (!wasReadingTelemetry.current) return;
    }
    wasReadingTelemetry.current = needed;
    let disposed = false;
    let timer;
    const read = async () => {
      if (telemetryRequest.current) await telemetryRequest.current;
      if (disposed) return;
      telemetryRequest.current = invoke('get_game_telemetry', { network: networkNeeded, fps: sampleFps })
        .catch(() => emptyTelemetry)
        .finally(() => { telemetryRequest.current = null; });
      const { network, fps } = await telemetryRequest.current;
      if (disposed || !needed) return;
      setTelemetry((previous) => ({
        network, fps,
        fpsSamples: fps?.target == null ? emptySamples : [
          ...(previous.fps?.target === fps.target ? previous.fpsSamples.slice(1 - USAGE_SAMPLE_LIMIT) : []),
          fps.value,
        ],
      }));
      timer = window.setTimeout(read, 1000);
    };
    read();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [networkNeeded, sampleFps]);

  useEffect(() => {
    if (!clockNeeded) return;
    let active = true;
    let previousMinute;
    let previousOffset;
    const updateClock = () => {
      const time = new Date();
      const minute = Math.floor(time.getTime() / 60_000);
      const offset = time.getTimezoneOffset();
      if (minute === previousMinute && offset === previousOffset) return;
      previousMinute = minute;
      previousOffset = offset;
      const update = (display) => {
        if (active && minute === previousMinute && offset === previousOffset) setClock({ time, display });
      };
      invoke('get_clock_display').then(update).catch(() => update(null));
    };
    updateClock();
    const timerId = window.setInterval(updateClock, 1000);
    return () => {
      active = false;
      window.clearInterval(timerId);
    };
  }, [clockNeeded]);

  useEffect(() => {
    let disposed = false;
    let timerId = null;

    const updateMediaStatus = async () => {
      try {
        if (!mediaNeeded) return;
        // Reuse an in-flight request if visibility changes before it finishes.
        mediaRequest.current ??= invoke('get_media_metadata')
          .finally(() => { mediaRequest.current = null; });
        const nextMetadata = await mediaRequest.current;
        if (!disposed) {
          setMetadata(nextMetadata);
          setArtwork(getArtworkSource(nextMetadata));
          setMediaUnavailable(false);
        }
      } catch {
        if (!disposed) {
          setMetadata(null);
          setArtwork('');
          setMediaUnavailable(true);
        }
      } finally {
        if (!disposed) {
          // Schedule after the previous request finishes so slow IPC calls can
          // never accumulate on the WebView UI thread.
          timerId = window.setTimeout(updateMediaStatus, 1000);
        }
      }
    };

    updateMediaStatus();
    return () => {
      disposed = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [mediaNeeded]);

  const mediaStatus = useMemo(() => ({ metadata, artwork, unavailable: mediaUnavailable }), [metadata, artwork, mediaUnavailable]);

  useEffect(() => {
    if (!usageNeeded) {
      setUsageSamples(emptySamples);
      if (!wasSampling.current) return;
    }
    wasSampling.current = usageNeeded;
    let disposed = false;
    let timerId;
    const sample = async () => {
      // A new set of metrics must wait for any previous request before sampling or releasing counters.
      if (usageRequest.current) await usageRequest.current;
      if (disposed) return;
      usageRequest.current = invoke('get_system_usage', { cpu, gpu, memory: memoryNeeded })
        .catch(() => emptyUsage)
        .finally(() => { usageRequest.current = null; });
      const value = await usageRequest.current;
      if (!disposed && usageNeeded) {
        setUsageSamples((samples) => [...samples.slice(1 - USAGE_SAMPLE_LIMIT), value]);
        timerId = window.setTimeout(sample, 1000);
      }
    };
    sample();
    return () => {
      disposed = true;
      window.clearTimeout(timerId);
    };
  }, [cpu, gpu, memoryNeeded, usageNeeded]);

  return (
    <ClockContext.Provider value={clock}>
      <MediaStatusContext.Provider value={mediaStatus}>
        <SystemUsageContext.Provider value={usageSamples}>
          <GameTelemetryContext.Provider value={telemetry}>{children}</GameTelemetryContext.Provider>
        </SystemUsageContext.Provider>
      </MediaStatusContext.Provider>
    </ClockContext.Provider>
  );
};

export const useSystemUsageSamples = () => useContext(SystemUsageContext);
export const useSystemUsage = () => useSystemUsageSamples().at(-1) ?? emptyUsage;
export const useGameTelemetry = () => useContext(GameTelemetryContext);

export const useClock = () => {
  const context = useContext(ClockContext);
  if (!context) throw new Error('useClock must be used inside SystemStatusProvider.');
  return context;
};

export const useMediaStatus = () => {
  const context = useContext(MediaStatusContext);
  if (!context) throw new Error('useMediaStatus must be used inside SystemStatusProvider.');
  return context;
};
