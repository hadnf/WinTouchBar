import { t } from '../i18n/index.js';
import { hotkeyTemplate, normalizeAppearance, restoreHotkey } from './hotkeyWidget.js';
import { builtinWidget, pluginDefinitionFor } from './pluginDefinitions.js';
import { isPaletteList } from './paletteItems.js';

const openAppTemplate = builtinWidget('open-app', 2, {
  id: 'open-app-template',
  settings: { path: '', icon: 'file', label: t("Open App"), labelPosition: 'bottom' },
});
const openWebsiteTemplate = builtinWidget('open-website', 2, {
  id: 'open-website-template',
  settings: { url: '', icon: 'globe', label: t("Website"), labelPosition: 'bottom' },
});

export const usageMetrics = { cpu: 'CPU', gpu: 'GPU', memory: t("Memory") };
export const usageStyles = { number: t("Number"), gauge: t("Ring") };
const usageTemplate = builtinWidget('system-usage', 2, {
  id: 'system-usage-template',
  settings: { metric: 'cpu', displayStyle: 'number' },
});

const graphTemplates = ['cpu', 'gpu'].map((metric) => builtinWidget(`${metric}-graph`, 2, {
  id: `${metric}-graph-template`,
  settings: { metric },
}));

export const emojiPickerTemplate = builtinWidget('emoji-picker', 2, { id: 'emoji-picker-template' });
export const runningAppsAlignments = { left: t("Align left"), center: t("Center"), right: t("Align right") };
export const runningAppsTemplate = builtinWidget('running-apps', 2, { settings: { alignment: 'left' } });
export const textSnippetsTemplate = builtinWidget('text-snippets', 2, {
  id: 'text-snippets-template',
  settings: { phrases: [t('Hello!'), t('Thank you!')].map((insertText) => ({ insertText })) },
});
export const windowMoveModes = { fit: t("Keep the touch bar clear"), maximize: t("Maximize") };
const moveWindowTemplate = builtinWidget('move-window', 2, { settings: { mode: 'fit' } });
const telemetryTemplates = [
  builtinWidget('network-usage', 2),
  builtinWidget('fps', 2),
  builtinWidget('fps-graph', 2),
];
export const actionTemplates = [
  hotkeyTemplate, openAppTemplate, openWebsiteTemplate, moveWindowTemplate, usageTemplate,
  ...graphTemplates, ...telemetryTemplates,
];
export const isActionWidget = ({ type }) => type === 'emoji-picker' || type === 'text-snippets' || type === 'running-apps' ||
  actionTemplates.some((template) => template.type === type);
export const isUsageGraph = ({ type }) => type === 'cpu-graph' || type === 'gpu-graph';
export const hasWidgetEditor = (widget) => {
  const definition = pluginDefinitionFor(widget);
  return !!(definition?.editor || (widget.type === 'local-plugin' && definition));
};
export const defaultIconFor = ({ type }) => actionTemplates.find((template) => template.type === type).settings.icon;

export function createActionWidget(template) {
  return { ...template, id: `${template.type}-${crypto.randomUUID()}`,
    ...(template.type === 'local-plugin' && { displayLabel: template.plugin?.name }) };
}

export function normalizeOpenApp(settings = {}) {
  return {
    ...normalizeAppearance(settings, openAppTemplate.settings),
    path: typeof settings.path === 'string' ? settings.path : '',
  };
}

export function normalizeOpenWebsite(settings = {}) {
  const input = typeof settings.url === 'string' ? settings.url.trim() : '';
  const url = /^https?:\/\//i.test(input) && URL.canParse(input) ? new URL(input) : null;
  return {
    ...normalizeAppearance(settings, openWebsiteTemplate.settings),
    url: url && ['https:', 'http:'].includes(url.protocol) && url.hostname ? url.href : '',
  };
}

export function restoreActionWidget(entry) {
  const telemetry = telemetryTemplates.find(({ type }) => type === entry?.type);
  if (telemetry && typeof entry.id === 'string' && entry.id.startsWith(`${telemetry.type}-`) &&
      /^[\da-f-]{36}$/i.test(entry.id.slice(telemetry.type.length + 1))) {
    return { ...telemetry, id: entry.id };
  }
  if (entry?.type === 'running-apps' && entry.id === runningAppsTemplate.id) {
    const { alignment } = entry.settings ?? {};
    return Object.hasOwn(runningAppsAlignments, alignment)
      ? { ...runningAppsTemplate, settings: { alignment } } : runningAppsTemplate;
  }
  if (entry?.type === 'move-window' && typeof entry.id === 'string' && /^move-window-[\da-f-]{36}$/i.test(entry.id)) {
    const { mode } = entry.settings ?? {};
    return { ...moveWindowTemplate, id: entry.id,
      settings: Object.hasOwn(windowMoveModes, mode) ? { mode } : moveWindowTemplate.settings };
  }
  if (entry?.type === 'emoji-picker' && typeof entry.id === 'string' && /^emoji-picker-[\da-f-]{36}$/i.test(entry.id)) {
    return { ...emojiPickerTemplate, id: entry.id };
  }
  if (entry?.type === 'text-snippets' && typeof entry.id === 'string' && /^text-snippets-[\da-f-]{36}$/i.test(entry.id)) {
    const { phrases } = entry.settings ?? {};
    const settings = isPaletteList(phrases, true) && phrases.every(({ items }) => items === undefined)
      ? { phrases } : textSnippetsTemplate.settings;
    return { ...textSnippetsTemplate, id: entry.id, settings };
  }
  if (entry && isUsageGraph(entry) && typeof entry.id === 'string' &&
      /^(?:cpu|gpu)-graph-[\da-f-]{36}$/i.test(entry.id) && entry.id.startsWith(`${entry.type}-`)) {
    const template = graphTemplates.find(({ type }) => type === entry.type);
    const { gpuId } = entry.settings ?? {};
    const validGpu = entry.type === 'gpu-graph' && typeof gpuId === 'string' && /^[\da-f:]{1,64}$/i.test(gpuId);
    return { ...template, id: entry.id, settings: { ...template.settings, ...(validGpu ? { gpuId } : {}) } };
  }
  if (entry?.type === 'system-usage' && /^system-usage-[\da-f-]{36}$/i.test(entry.id)) {
    const { metric, gpuId, displayStyle } = entry.settings ?? {};
    const restoredStyle = displayStyle === 'bar' ? 'gauge' : displayStyle;
    return {
      ...usageTemplate, id: entry.id,
      settings: {
        metric: Object.hasOwn(usageMetrics, metric) ? metric : usageTemplate.settings.metric,
        displayStyle: Object.hasOwn(usageStyles, restoredStyle) ? restoredStyle : usageTemplate.settings.displayStyle,
        ...(typeof gpuId === 'string' && /^[\da-f:]{1,64}$/i.test(gpuId) ? { gpuId } : {}),
      },
    };
  }
  if (entry?.type === 'open-app' && typeof entry.id === 'string' &&
      /^open-app-[\da-f-]{36}$/i.test(entry.id)) {
    return { ...openAppTemplate, id: entry.id, settings: normalizeOpenApp(entry.settings ?? {}) };
  }
  if (entry?.type === 'open-website' && typeof entry.id === 'string' &&
      /^open-website-[\da-f-]{36}$/i.test(entry.id)) {
    return { ...openWebsiteTemplate, id: entry.id, settings: normalizeOpenWebsite(entry.settings ?? {}) };
  }
  return restoreHotkey(entry);
}
