import { t } from '../i18n/index.js';
import { builtinWidget } from './pluginDefinitions.js';

export const hotkeyTemplate = builtinWidget('hotkey', 2, {
  id: 'hotkey-template',
  settings: { steps: [], icon: 'keyboard', label: t("Hotkey"), labelPosition: 'bottom' },
});

export const hotkeyModifiers = [
  ['control', 'Ctrl'], ['alt', 'Alt'], ['shift', 'Shift'], ['meta', 'Win'],
];

const hotkeyKeys = [
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('').map((key) => [key.toLowerCase(), key]),
  ...Array.from({ length: 24 }, (_, i) => [`f${i + 1}`, `F${i + 1}`]),
  ['enter', 'Enter'], ['escape', 'Esc'], ['tab', 'Tab'], ['space', 'Space'],
  ['backspace', 'Backspace'], ['del', 'Delete'], ['insert', 'Insert'],
  ['home', 'Home'], ['end', 'End'], ['pgup', 'Page Up'], ['pgdown', 'Page Down'],
  ['arrowleft', '←'], ['arrowright', '→'], ['arrowup', '↑'], ['arrowdown', '↓'],
];

export const navigationIcons = {
  back: { label: t("Back"), src: new URL('../assets/icon/back.svg', import.meta.url).href },
  reload: { label: t("Refresh"), src: new URL('../assets/icon/reload.svg', import.meta.url).href },
  forward: { label: t("Forward"), src: new URL('../assets/icon/forward.svg', import.meta.url).href },
  home: { label: t("Home"), src: new URL('../assets/icon/home.svg', import.meta.url).href },
  undo: { label: t("Undo"), src: new URL('../assets/icon/undo.svg', import.meta.url).href },
  redo: { label: t("Redo"), src: new URL('../assets/icon/redo.svg', import.meta.url).href },
  cut: { label: t("Cut"), src: new URL('../assets/icon/cut.svg', import.meta.url).href },
  copy: { label: t("Copy"), src: new URL('../assets/icon/copy.svg', import.meta.url).href },
  paste: { label: t("Paste"), src: new URL('../assets/icon/paste.svg', import.meta.url).href },
  bold: { label: t("Bold"), src: new URL('../assets/icon/bold.svg', import.meta.url).href },
  italic: { label: t("Italic"), src: new URL('../assets/icon/italic.svg', import.meta.url).href },
  underline: { label: t("Underline"), src: new URL('../assets/icon/underline.svg', import.meta.url).href },
  link: { label: t("Link"), src: new URL('../assets/icon/link.svg', import.meta.url).href },
  globe: { label: t("Website"), src: new URL('../assets/icon/globe.svg', import.meta.url).href },
  'select-all': { label: t("Select All"), src: new URL('../assets/icon/select-all.svg', import.meta.url).href },
  find: { label: t("Find"), src: new URL('../assets/icon/find.svg', import.meta.url).href },
  microphone: { label: t("Voice Typing"), src: new URL('../assets/icon/microphone.svg', import.meta.url).href },
  'task-manager': { label: t("Task Manager"), src: new URL('../assets/icon/task-manager.svg', import.meta.url).href },
};

export function captureHotkey(event) {
  const aliases = { ' ': 'space', delete: 'del', pageup: 'pgup', pagedown: 'pgdown' };
  const value = event.key.toLowerCase();
  const key = Object.hasOwn(aliases, value) ? aliases[value] : value;
  const flags = [event.ctrlKey, event.altKey, event.shiftKey, event.metaKey];
  const physicalKey = /^(Key[A-Z]|Digit[0-9])$/.test(event.code)
    ? event.code.slice(-1).toLowerCase() : key;
  if (!hotkeyKeys.some(([id]) => id === physicalKey)) return null;
  return { key: physicalKey, modifiers: hotkeyModifiers.filter((_, i) => flags[i]).map(([id]) => id) };
}

export function formatHotkey({ key, keys = [key], modifiers }) {
  const names = new Map(hotkeyModifiers);
  return [...modifiers.map((id) => names.get(id)),
    ...keys.map((value) => hotkeyKeys.find(([id]) => id === value)?.[1])].join(' + ');
}

export function normalizeHotkey(settings) {
  const input = settings ?? {};
  return {
    ...normalizeAppearance(input, hotkeyTemplate.settings),
    steps: (Array.isArray(input.steps) ? input.steps : [input]).slice(0, 12)
      .filter(Boolean)
      .map(({ key, keys, modifiers }) => ({
        keys: [...new Set((Array.isArray(keys) ? keys : [key])
          .filter((value) => hotkeyKeys.some(([id]) => id === value)))].slice(0, 12),
        modifiers: hotkeyModifiers.map(([id]) => id)
          .filter((id) => Array.isArray(modifiers) && modifiers.includes(id)),
      })).filter((step) => step.keys.length),
  };
}

export function normalizeAppearance(input, defaults) {
  const icon = typeof input.icon === 'string' ? input.icon : '';
  return {
    icon: icon === defaults.icon || Object.hasOwn(navigationIcons, icon) ||
      (icon.length <= 275000 && /^data:image\/(png|jpeg|webp|svg\+xml);base64,[\w+/=]+$/.test(icon))
      ? icon : defaults.icon,
    label: typeof input.label === 'string' ? input.label.slice(0, 40) : defaults.label,
    labelPosition: ['top', 'center', 'bottom'].includes(input.labelPosition) ? input.labelPosition : 'bottom',
    iconPath: /^data:image\//.test(icon) && typeof input.iconPath === 'string'
      ? input.iconPath : null,
  };
}

export function restoreHotkey(entry) {
  if (!['shortcut', 'hotkey'].includes(entry?.type) || typeof entry.id !== 'string' ||
      !/^(shortcut|hotkey)-[\da-f-]{36}$/i.test(entry.id)) return undefined;
  const settings = normalizeHotkey(entry.settings);
  if (settings.label === 'ショートカット') settings.label = 'Hotkey';
  return { ...hotkeyTemplate, id: entry.id.replace(/^shortcut-/, 'hotkey-'), settings };
}
