import { t } from '../i18n/index.js';
import { useGameTelemetry } from '../SystemStatusContext';
import { MetricGraph } from './SystemUsageGraph';
import { PluginTile } from './PluginTile';
import './GameTelemetryWidgets.css';

const exampleTraffic = { connected: true, uploadBps: 850_000, downloadBps: 5_200_000 };
const exampleFps = [
  81, 84, 88, 92, 93, 89, 85, 80, 74, 72, 76, 82, 87, 88, 85, 81, 76, 74,
  78, 83, 85, 84, 76, 75, 87, 91, 92, 85, 89, 90,
];
const fpsInstallMessage = t("Install PresentMon Service");
const fpsMessages = {
  unavailable: t("Could not connect to Intel PresentMon Service."),
  noData: t("Could not read the active app’s displayed FPS."),
};

function formatRate(bps) {
  if (bps == null) return '—';
  if (bps === 0) return '0 bps';
  const divisor = bps >= 1_000_000_000 ? 1_000_000_000 : bps >= 1_000_000 ? 1_000_000 : bps >= 1000 ? 1000 : 1;
  const unit = { 1: 'bps', 1000: 'kbps', 1000000: 'Mbps', 1000000000: 'Gbps' }[divisor];
  return `${Number((bps / divisor).toFixed(1))} ${unit}`;
}

export function NetworkUsageWidget({ className, gridColumn, preview }) {
  const { network } = useGameTelemetry();
  const traffic = preview ? exampleTraffic : network;
  const directions = [
    { label: t("Upload"), direction: 'up', rate: traffic?.uploadBps },
    { label: t("Download"), direction: 'down', rate: traffic?.downloadBps },
  ];
  const description = traffic?.connected === false ? t("Network disconnected")
    : directions.map(({ label, rate }) => `${label} ${formatRate(rate)}`).join('、');
  return <div className={['system-usage-widget', 'network-usage-widget', className].filter(Boolean).join(' ')}
    style={{ gridColumn }} title={description} aria-label={description}>
    {directions.map(({ direction, rate }) => (
      <div className="network-usage-direction" key={direction} data-direction={direction}>
        <svg className="network-usage-arrow" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
          <path d="M12 2 22 12h-6v10H8V12H2Z" />
        </svg>
        <strong>{formatRate(rate)}</strong>
      </div>
    ))}
  </div>;
}

export function FpsWidget({ graph, className, gridColumn, preview }) {
  const { fps, fpsSamples } = useGameTelemetry();
  if (!preview && fps?.status === 'missing') {
    return <div className={['system-usage-widget', className].filter(Boolean).join(' ')}
      style={{ gridColumn }} title={fpsInstallMessage}>
      <p className="fps-install-message">{fpsInstallMessage}</p>
    </div>;
  }
  const value = preview ? exampleFps.at(-1) : fps?.value;
  const title = preview ? undefined : fpsMessages[fps?.status];
  if (graph) {
    const samples = preview ? exampleFps : fpsSamples;
    const ceiling = Math.max(60, Math.ceil(Math.max(0, ...samples) / 30) * 30);
    return <MetricGraph values={samples} ceiling={ceiling} metric="fps" label="FPS"
      className={className} gridColumn={gridColumn} title={title} />;
  }
  return <PluginTile kind="indicator"
    context={{ className: ['system-usage-widget', className].filter(Boolean).join(' '), gridColumn }}
    title={title} display={{ title: '' }}>
    <strong>{value == null ? '—' : Math.round(value)}</strong>
    <span>FPS</span>
  </PluginTile>;
}
