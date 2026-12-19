import { t } from '../i18n/index.js';
import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import WheelPicker from '../components/WheelPicker';
import { useSystemUsage } from '../SystemStatusContext';
import { isUsageGraph, usageMetrics, usageStyles } from './actionWidgets';
import { SystemUsageGraph } from './SystemUsageGraph';
import { PluginTile } from './PluginTile';

const metricOptions = Object.entries(usageMetrics).map(([value, label]) => ({ value, label }));
const styleOptions = Object.entries(usageStyles).map(([value, label]) => ({ value, label }));

export function SystemUsageWidget({ metric, gpuId, displayStyle = 'number', className, gridColumn, previewValue }) {
  const usage = useSystemUsage();
  const value = previewValue ?? (metric === 'gpu' ? usage.gpus?.[gpuId || usage.default_gpu] : usage[metric]);
  return (
    <PluginTile kind="indicator"
      context={{ className: ['system-usage-widget', className].filter(Boolean).join(' '), gridColumn }}
      title={usageMetrics[metric]} display={{ title: '' }}
      tileProps={{ 'data-display-style': displayStyle, style: { gridColumn, '--usage-level': `${value ?? 0}%` } }}>
      {displayStyle === 'gauge' && <div className="system-usage-gauge" aria-hidden="true" />}
      <strong>{value == null ? '—%' : `${value}%`}</strong>
      <span>{usageMetrics[metric]}</span>
    </PluginTile>
  );
}

export function SystemUsageEditor({ widget, onClose, busy, closing, errorMessage }) {
  const graph = isUsageGraph(widget);
  const [metric, setMetric] = useState(widget.settings.metric);
  const [displayStyle, setDisplayStyle] = useState(() =>
    Object.hasOwn(usageStyles, widget.settings.displayStyle) ? widget.settings.displayStyle : 'number');
  const [gpuId, setGpuId] = useState(widget.settings.gpuId ?? '');
  const [adapters, setAdapters] = useState(null);
  const [gpuError, setGpuError] = useState('');
  useEffect(() => {
    if (metric !== 'gpu' || adapters || gpuError) return;
    let active = true;
    invoke('list_usage_gpus').then((items) => {
      if (active) setAdapters(items);
    }).catch(() => {
      if (active) setGpuError(t("Could not load the GPU list."));
    });
    return () => { active = false; };
  }, [metric, adapters, gpuError]);
  const selectedGpu = gpuId || (!graph && adapters?.length === 1 ? adapters[0].id : '');
  const validGpu = metric !== 'gpu' || (graph && !selectedGpu) || adapters?.some(({ id }) => id === selectedGpu);
  return (
    <div className="widget-editor-backdrop" data-closing={closing} inert={closing}>
      <form className="widget-editor" role="dialog" aria-modal="true" aria-labelledby="system-usage-title"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && validGpu) onClose({ metric, ...(!graph && { displayStyle }), ...(selectedGpu ? { gpuId: selectedGpu } : {}) });
        }}
        onKeyDown={(event) => { if (event.key === 'Escape' && !busy) { event.preventDefault(); onClose(); } }}>
        <h2 id="system-usage-title">{graph ? t("Edit GPU Graph") : t("Edit Utilization")}</h2>
        <div className="widget-editor-preview" inert>
          {graph ? <SystemUsageGraph metric={metric} preview /> :
            <SystemUsageWidget metric={metric} displayStyle={displayStyle} previewValue={65} />}
        </div>
        {!graph && <label className="widget-editor-field">
          <span>{t("Metric")}</span>
          <WheelPicker label={t("Metric")} value={metric} disabled={busy} onChange={setMetric} options={metricOptions} />
        </label>}
        {!graph && <label className="widget-editor-field">
          <span>{t("Display style")}</span>
          <WheelPicker label={t("Display style")} value={displayStyle} disabled={busy} onChange={setDisplayStyle} options={styleOptions} />
        </label>}
        {metric === 'gpu' && <label className="widget-editor-field">
          <span>{t("GPU to display")}</span>
          <WheelPicker label={t("GPU to display")} value={selectedGpu} disabled={busy || (!graph && !adapters?.length)}
            onChange={setGpuId} options={[
              { value: '', disabled: !graph, label: graph ? t("Automatic") : adapters ? (adapters.length ? t("Select a GPU") : t("No GPU detected")) : t("Loading…") },
              ...(selectedGpu && !validGpu ? [{ value: selectedGpu, label: t("Saved GPU not found"), disabled: true }] : []),
              ...(adapters ?? []).map(({ id, name }) => ({ value: id, label: name })),
            ]} />
        </label>}
        {(errorMessage || (metric === 'gpu' && gpuError)) && <p role="alert">{errorMessage || gpuError}</p>}
        <div className="layout-actions">
          <button type="button" disabled={busy} onClick={() => onClose()}>{t("Cancel")}</button>
          <button type="submit" className="layout-done" disabled={busy || !validGpu}>{t("Apply")}</button>
        </div>
      </form>
    </div>
  );
}
