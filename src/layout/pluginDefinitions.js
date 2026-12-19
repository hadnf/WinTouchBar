import { locale, localizedName, t } from '../i18n/index.js';
import { MAX_WIDGET_SPAN } from './widgetWidths.js';
import { isPaletteDefinition } from './paletteItems.js';
import { defaultClockSettings, normalizeClockSettings } from './clockSettings.js';
import { normalizeMediaSettings } from './mediaSettings.js';

export const builtinPlugins = {
  clock: { id: 'builtin.clock', kind: 'indicator', name: t("Clock"), span: 3, maxInstances: null, editor: 'builtin' },
  'running-apps': { id: 'builtin.running-apps', name: t("Running Apps"), span: 9, minSpan: 4, allowInGroup: false, editor: 'builtin' },
  'move-window': { id: 'builtin.move-window', name: t("Move Window"), span: 3, maxInstances: null, editor: 'builtin' },
  volume: { id: 'builtin.volume', kind: 'slider', name: t("Volume"), span: 2, maxInstances: null, allowInGroup: false,
    slider: { min: 0, max: 1, step: 0.01, initial: 0.5, longPressDrag: true } },
  media: { id: 'builtin.media', name: t("Media"), span: 7, minSpan: 5, allowInGroup: false, editor: 'builtin' },
  hotkey: { id: 'builtin.hotkey', kind: 'button', name: t("Hotkey"), span: 2, maxInstances: null, editor: 'builtin' },
  'emoji-picker': { id: 'builtin.emoji-picker', kind: 'menu', trusted: true, name: t("Emoji Picker"), icon: '😀', span: 3, minSpan: 1,
    maxInstances: null, showCollapseButtons: true },
  'text-snippets': { id: 'builtin.text-snippets', kind: 'menu', trusted: true, name: t("Text Snippets"), span: 3, minSpan: 1,
    maxInstances: null, showCollapseButtons: true, editor: 'builtin', palette: { settingsKey: 'phrases' } },
  'open-app': { id: 'builtin.open-app', kind: 'button', name: t("Open App"), span: 2, maxInstances: null, editor: 'builtin' },
  'open-website': { id: 'builtin.open-website', kind: 'button', name: t("Website"), span: 2, maxInstances: null, editor: 'builtin' },
  'system-usage': { id: 'builtin.system-usage', kind: 'indicator', name: t("Utilization"), span: 3, maxInstances: null, editor: 'builtin' },
  'cpu-graph': { id: 'builtin.cpu-graph', name: t("CPU Graph"), span: 4, minSpan: 4, maxInstances: null },
  'gpu-graph': { id: 'builtin.gpu-graph', name: t("GPU Graph"), span: 4, minSpan: 4, maxInstances: null, editor: 'builtin' },
  'network-usage': { id: 'builtin.network-usage', name: t("Network Traffic"), span: 3, maxInstances: null },
  fps: { id: 'builtin.fps', kind: 'indicator', name: 'FPS', span: 3, maxInstances: null },
  'fps-graph': { id: 'builtin.fps-graph', name: t("FPS Graph"), span: 4, minSpan: 4, maxInstances: null },
};

export const pluginDefinitionFor = (widget) => widget.type === 'local-plugin'
  ? widget.plugin : Object.hasOwn(builtinPlugins, widget.type) ? builtinPlugins[widget.type] : undefined;

export function builtinWidget(type, column, overrides = {}) {
  const { id, span, minSpan } = builtinPlugins[type];
  return { id: type, type, pluginId: id, minSpan, placement: { column, span },
    ...(type === 'clock' && { settings: defaultClockSettings }),
    ...(type === 'media' && { settings: normalizeMediaSettings() }), ...overrides };
}

export const isRepeatableUtilityWidget = ({ type }) => type === 'clock' || type === 'volume';

export function restoreUtilityWidget(entry) {
  if (!entry || !isRepeatableUtilityWidget(entry) || typeof entry.id !== 'string') return undefined;
  const originalClock = entry.type === 'clock' && entry.id === 'clock';
  const placedUtility = entry.id.startsWith(`${entry.type}-`) && /^(?:clock|volume)-[\da-f-]{36}$/i.test(entry.id);
  if (!originalClock && !placedUtility) return undefined;
  return builtinWidget(entry.type, 2, {
    id: entry.id,
    ...(entry.type === 'clock' && { settings: normalizeClockSettings(entry.settings) }),
  });
}

export function jsonSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  try {
    const json = JSON.stringify(value);
    return json.length <= 32_768 ? JSON.parse(json) : null;
  } catch {
    return null;
  }
}

function normalizeSlider(slider) {
  if (!slider || typeof slider !== 'object' || Array.isArray(slider)) return null;
  const { min = 0, max = 100, step = 1, initial = min, longPressDrag = false } = slider;
  if (![min, max, step, initial].every(Number.isFinite) || typeof longPressDrag !== 'boolean') return null;
  const span = max - min;
  const initialStep = (initial - min) / step;
  if (!Number.isFinite(span) || !Number.isFinite(initialStep) || span <= 0 ||
      step <= 0 || step > span || initial < min || initial > max ||
      Math.abs(Math.round(initialStep) - initialStep) > 1e-8) return null;
  return { min, max, step, initial, longPressDrag };
}

const actionKinds = ['button', 'slider', 'menu', 'indicator'];
const fieldTypes = ['text', 'number', 'boolean', 'select'];
const permissionsList = ['profile.read', 'system.usage', 'audio.read', 'media.read', 'text.insert'];

function normalizePermissions(value) {
  if (!Array.isArray(value) || value.length > 16) return null;
  return value.every((permission) => {
    if (permissionsList.includes(permission)) return true;
    if (typeof permission !== 'string' || !permission.startsWith('network:')) return false;
    const origin = permission.slice(8);
    if (!URL.canParse(origin)) return false;
    const url = new URL(origin);
    return url.protocol === 'https:' && url.origin === origin;
  }) ? [...new Set(value)] : null;
}

function validSettingsFields(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.keys(fields).length > 32) return false;
  return Object.entries(fields).every(([key, field]) =>
    /^[a-zA-Z][\w-]{0,63}$/.test(key) && !Object.hasOwn(Object.prototype, key) &&
    field && fieldTypes.includes(field.type) && typeof field.label === 'string' &&
    (field.type !== 'select' || (Array.isArray(field.options) && field.options.length > 0 &&
      field.options.every((option) => typeof option?.value === 'string' && typeof option?.label === 'string'))) &&
    ['min', 'max', 'step'].every((name) => field[name] === undefined || Number.isFinite(field[name])) &&
    (field.min ?? -Infinity) <= (field.max ?? Infinity) && (field.step === undefined || field.step > 0));
}

export function prepareLocalPlugins(actions) {
  const plugins = new Map();
  const errors = [];
  for (const entry of actions) {
    const { id, name, names, kind, pluginName, pluginNames, pluginVersion, icon, iconSvg, images, script, palette, slider,
      showCollapseButtons, editor, settingsFields = {}, permissions = [], longPress = false,
      defaultSettings = {}, settingsByLocale,
      settingsVersion = 1, width = {}, maxInstances = null, allowInGroup = true } = entry;
    const { initial = 2, min = 1, max = MAX_WIDGET_SPAN } = width ?? {};
    const settings = jsonSettings(defaultSettings);
    const localizedSettings = jsonSettings(settingsByLocale?.[locale]);
    const sliderConfig = normalizeSlider(slider);
    const requestedPermissions = normalizePermissions(permissions);
    if (!/^[a-z0-9][a-z0-9.-]{0,79}\/[a-z0-9][a-z0-9.-]{0,79}$/.test(id) ||
        typeof name !== 'string' || !name.trim() || name.length > 64 ||
        (icon !== undefined && (typeof icon !== 'string' || icon.length > 16)) ||
        !actionKinds.includes(kind) || (script !== undefined && typeof script !== 'string') ||
        (palette !== undefined && (kind !== 'menu' || !isPaletteDefinition(palette))) ||
        (kind === 'menu' && !palette && script === undefined) ||
        (kind === 'slider' ? !sliderConfig : slider !== undefined) ||
        (showCollapseButtons !== undefined && (kind !== 'menu' || typeof showCollapseButtons !== 'boolean')) ||
        (typeof longPress !== 'boolean' || (longPress && kind !== 'button')) ||
        (editor !== undefined && typeof editor !== 'string') ||
        !validSettingsFields(settingsFields) || !requestedPermissions ||
        ![initial, min, max].every(Number.isInteger) || min < 1 || min > initial || initial > max ||
        max > MAX_WIDGET_SPAN || !Number.isSafeInteger(settingsVersion) || settingsVersion < 1 ||
        (maxInstances !== null && (!Number.isInteger(maxInstances) || maxInstances < 1 || maxInstances > MAX_WIDGET_SPAN)) ||
        typeof allowInGroup !== 'boolean' || !settings || plugins.has(id)) {
      errors.push(t("{}: Invalid definition or duplicate ID.", id));
      continue;
    }
    const packageId = id.split('/')[0];
    const packageName = localizedName(
      typeof pluginName === 'string' && pluginName.trim() ? pluginName.slice(0, 64) : packageId, pluginNames);
    plugins.set(id, { id, kind, name: localizedName(name, names), packageId, packageName, pluginVersion, icon, iconSvg, images, script,
      palette, slider: sliderConfig, longPress, showCollapseButtons, editor, settingsFields, permissions: requestedPermissions,
      settings: localizedSettings ? jsonSettings({ ...settings, ...localizedSettings }) ?? settings : settings,
      settingsVersion, initial, min, max, maxInstances, allowInGroup });
  }
  return { plugins, errors };
}

export function localPluginTemplate(plugin) {
  return {
    id: plugin.id,
    type: 'local-plugin',
    pluginId: plugin.id,
    plugin,
    placement: { column: 2, span: plugin.initial },
    minSpan: plugin.min,
    maxSpan: plugin.max,
    settings: plugin.settings,
    grants: [],
    settingsVersion: plugin.settingsVersion,
  };
}

export function restoreLocalPlugin(entry, plugins) {
  if (entry?.type !== 'local-plugin' || typeof entry.pluginId !== 'string' ||
      typeof entry.id !== 'string' || !/^local-plugin-[\da-f-]{36}$/i.test(entry.id)) return undefined;
  const plugin = plugins.get(entry.pluginId);
  const settings = jsonSettings(entry.settings);
  if (!plugin) {
    return { ...entry, placement: { column: 2, span: 2 }, settings: settings ?? {} };
  }
  const template = localPluginTemplate(plugin);
  return { ...template, id: entry.id, settings: { ...template.settings, ...settings },
    grants: validPluginGrants(plugin, entry.grants),
    ...(typeof entry.displayLabel === 'string' && { displayLabel: entry.displayLabel.slice(0, 64) }),
    settingsVersion: entry.settingsVersion ?? template.settingsVersion };
}

export function validPluginGrants(plugin, grants) {
  return Array.isArray(grants) ? plugin.permissions.filter((permission) => grants.includes(permission)) : [];
}
