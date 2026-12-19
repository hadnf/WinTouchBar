import { useLayoutEffect, useMemo, useRef } from 'react';
import { USAGE_SAMPLE_LIMIT, useSystemUsageSamples } from '../SystemStatusContext';
import { usageMetrics } from './actionWidgets';

const previewSamples = [18, 26, 23, 22, 35, 49, 39, 41, 30, 32, 26, 20, 24, 37, 35,
  50, 59, 74, 60, 62, 42, 35, 39, 31, 33, 49, 44, 58, 54, 65];

export function SystemUsageGraph({ metric, gpuId, className, gridColumn, preview }) {
  const samples = useSystemUsageSamples();
  const values = useMemo(() => {
    if (preview) return previewSamples;
    if (metric === 'cpu') return samples.map((sample) => sample.cpu);
    const adapter = gpuId || samples.findLast((sample) => sample.first_gpu)?.first_gpu;
    return samples.map((sample) => sample.gpus?.[adapter]);
  }, [samples, metric, gpuId, preview]);
  return <MetricGraph values={values} metric={metric} label={usageMetrics[metric]} unit="%"
    className={className} gridColumn={gridColumn} />;
}

export function MetricGraph({ values, metric, label, unit = '', ceiling = 100, className, gridColumn, title }) {
  const value = values.at(-1);
  const canvasRef = useRef(null);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const draw = () => {
      const scale = window.devicePixelRatio || 1;
      const width = Math.round(canvas.clientWidth * scale);
      const height = Math.round(canvas.clientHeight * scale);
      if (!width || !height) return;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) return;
      context.clearRect(0, 0, width, height);
      context.lineWidth = 1.5 * scale;
      context.lineJoin = 'round';
      context.lineCap = 'round';
      context.strokeStyle = context.fillStyle = getComputedStyle(canvas).color;
      context.beginPath();
      const inset = context.lineWidth / 2;
      const step = (width - 2 * inset) / (USAGE_SAMPLE_LIMIT - 1);
      const offset = USAGE_SAMPLE_LIMIT - values.length;
      values.forEach((reading, index) => {
        if (reading == null) return;
        const x = inset + (offset + index) * step;
        const y = inset + (1 - reading / ceiling) * (height - 2 * inset);
        if (values[index - 1] != null) {
          context.lineTo(x, y);
        } else {
          context.moveTo(x, y);
          if (values[index + 1] == null) context.fillRect(x - inset, y - inset, 2 * inset, 2 * inset);
        }
      });
      context.stroke();
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [values, ceiling]);

  return (
    <div className={['system-usage-widget', 'system-usage-graph', className].filter(Boolean).join(' ')}
      data-metric={metric} style={{ gridColumn }} title={title}>
      <div className="system-usage-graph-plot" aria-hidden="true">
        <canvas ref={canvasRef} />
      </div>
      <div className="system-usage-graph-reading">
        <span>{label}</span>
        <strong>{value == null ? `—${unit}` : `${Math.round(value)}${unit}`}</strong>
      </div>
    </div>
  );
}
