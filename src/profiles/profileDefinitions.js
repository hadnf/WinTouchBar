import { t } from '../i18n/index.js';
import { hotkeyTemplate, navigationIcons } from '../layout/hotkeyWidget.js';
import { groupTemplate } from '../layout/widgetGroups.js';
import { builtinWidget } from '../layout/pluginDefinitions.js';
import { runningAppsTemplate } from '../layout/actionWidgets.js';

const presetId = (type, number) => `${type}-00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;

const profileHotkey = (id, icon, modifiers, key, column = 2) => ({
  ...hotkeyTemplate,
  id: presetId('hotkey', id),
  placement: { ...hotkeyTemplate.placement, column },
  settings: {
    ...hotkeyTemplate.settings,
    icon,
    label: '',
    steps: [{ modifiers: Array.isArray(modifiers) ? modifiers : [modifiers], keys: [key] }],
  },
});

const profileGroup = (id, column, members) => ({
  ...groupTemplate,
  id: presetId('widget-group', id),
  placement: { column, span: members.reduce((span, member) => span + member.placement.span, 0) },
  members,
});

const browserNavigation = profileGroup(1, 2, [
  profileHotkey(1, 'back', 'alt', 'arrowleft'),
  profileHotkey(2, 'reload', 'control', 'r'),
  profileHotkey(3, 'forward', 'alt', 'arrowright'),
]);
const browserHome = profileHotkey(4, 'home', 'alt', 'home', 8);
const searchHotkey = profileHotkey(5, 'keyboard', 'control', 't', 10);
const browserSearch = {
  ...searchHotkey,
  placement: { ...searchHotkey.placement, span: 10 },
  settings: { ...searchHotkey.settings, label: t('Search or type URL'), labelPosition: 'center' },
};

const clock = builtinWidget('clock', 20);
const rightControls = [
  builtinWidget('volume', 23),
  builtinWidget('media', 25),
  { id: 'collapse-right', type: 'collapse', direction: 'right', placement: { column: 32, span: 1 } },
];
const commonRightWidgets = [clock, ...rightControls];

const collapseLeft = { id: 'collapse-left', type: 'collapse', direction: 'left', placement: { column: 1, span: 1 } };
export const standardWidgets = [collapseLeft, ...commonRightWidgets];

const runningApps = { ...runningAppsTemplate, placement: { column: 10, span: 10 } };
const desktopNavigation = profileGroup(2, 2, [
  profileHotkey(18, 'back', ['control', 'meta'], 'arrowleft'),
  profileHotkey(19, 'forward', ['control', 'meta'], 'arrowright'),
]);
const moveWindow = builtinWidget('move-window', 6, {
  id: presetId('move-window', 1),
  placement: { column: 6, span: 2 },
  settings: { mode: 'fit' },
});
const taskManager = profileHotkey(20, 'task-manager', ['control', 'shift'], 'escape', 8);

export const homeDefinition = {
  name: 'home',
  label: t("Normal"),
  widgets: [collapseLeft, desktopNavigation, moveWindow, taskManager, runningApps, ...commonRightWidgets],
};

export const gameDefinition = {
  name: 'game',
  label: t("Game"),
  widgets: [
    collapseLeft,
    builtinWidget('cpu-graph', 2, { id: presetId('cpu-graph', 1), settings: { metric: 'cpu' } }),
    builtinWidget('gpu-graph', 6, { id: presetId('gpu-graph', 1), settings: { metric: 'gpu' } }),
    builtinWidget('fps-graph', 10, { id: presetId('fps-graph', 1) }),
    builtinWidget('fps', 14, { id: presetId('fps', 1) }),
    builtinWidget('network-usage', 17, { id: presetId('network-usage', 1) }),
    ...commonRightWidgets,
  ],
};

function textEditingHotkey(id, icon, key, column, modifier = 'control') {
  const widget = profileHotkey(id, icon, modifier, key, column);
  return {
    ...widget,
    placement: { ...widget.placement, span: 3 },
    settings: { ...widget.settings, label: navigationIcons[icon].label },
  };
}

const defaultTextInputHotkeys = [
  [6, 'undo', 'z'], [7, 'redo', 'y'], [10, 'cut', 'x'], [8, 'copy', 'c'], [9, 'paste', 'v'],
].map(([id, icon, key], index) => textEditingHotkey(id, icon, key, 2 + index * 3));

export const textInputHotkeys = [
  ...defaultTextInputHotkeys,
  textEditingHotkey(11, 'bold', 'b'),
  textEditingHotkey(12, 'italic', 'i'),
  textEditingHotkey(13, 'underline', 'u'),
  textEditingHotkey(14, 'link', 'k'),
  textEditingHotkey(15, 'select-all', 'a'),
  textEditingHotkey(16, 'find', 'f'),
  textEditingHotkey(17, 'microphone', 'h', 2, 'meta'),
];

const textShortcutAt = (icon, column) => {
  const shortcut = textInputHotkeys.find(({ settings }) => settings.icon === icon);
  return { ...shortcut, placement: { ...shortcut.placement, column } };
};
const editHistory = profileGroup(3, 2, [textShortcutAt('undo', 2), textShortcutAt('redo', 5)]);

export const textInputDefinition = {
  name: 'text-input',
  label: t("Text Input"),
  widgets: [
    collapseLeft,
    editHistory,
    textShortcutAt('paste', 8),
    textShortcutAt('select-all', 11),
    textShortcutAt('find', 14),
    textShortcutAt('microphone', 17),
    builtinWidget('emoji-picker', 20, { id: presetId('emoji-picker', 1) }),
    ...rightControls,
  ],
};

export const textSelectionDefinition = {
  name: 'text-selection',
  label: t("Text Selection"),
  widgets: [
    collapseLeft,
    editHistory,
    textShortcutAt('cut', 8),
    textShortcutAt('copy', 11),
    textShortcutAt('bold', 14),
    textShortcutAt('italic', 17),
    textShortcutAt('underline', 20),
    ...rightControls,
  ],
};

export const chromeDefaultWidgets = [collapseLeft, browserNavigation, browserHome, runningApps, ...commonRightWidgets];

export const legacyChromeDefinition = {
  name: 'chrome',
  label: 'Chrome',
  defaultMatch: { title: 'Google Chrome', mode: 'contains' },
  legacyWidgets: { 'browser-navigation': browserNavigation, 'browser-home': browserHome, 'new-tab': browserSearch },
  widgets: [
    { id: 'collapse-left', type: 'collapse', direction: 'left', placement: { column: 1, span: 1 } },
    browserNavigation,
    browserHome,
    browserSearch,
    ...commonRightWidgets,
  ],
};
