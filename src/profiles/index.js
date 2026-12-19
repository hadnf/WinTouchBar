import { t } from '../i18n/index.js';
import { gameDefinition, homeDefinition, standardWidgets, textInputDefinition, textSelectionDefinition } from './profileDefinitions';
import { isFixedWidget } from '../layout/editLayout.js';

export const PROFILE_DEFINITIONS = {
  [homeDefinition.name]: homeDefinition,
  [gameDefinition.name]: gameDefinition,
  [textInputDefinition.name]: textInputDefinition,
  [textSelectionDefinition.name]: textSelectionDefinition,
};

export const TEXT_INPUT_PROFILE = textInputDefinition.name;
export const TEXT_SELECTION_PROFILE = textSelectionDefinition.name;
export const TEXT_PROFILE_STATES = [
  { state: TEXT_INPUT_PROFILE, setting: 'textInputMode', label: t("Typing") },
  { state: TEXT_SELECTION_PROFILE, setting: 'textSelectionMode', label: t("Text Selection") },
];
const systemProfiles = new Set(Object.keys(PROFILE_DEFINITIONS));

export const isSystemProfile = (name) => systemProfiles.has(name);
export const isUserProfile = (name) => typeof name === 'string' && /^profile-[\da-f-]{36}$/i.test(name);

export function orderedProfiles(profiles, { includeTextSelection = true } = {}) {
  return [
    ...Array.from(systemProfiles)
      .filter((name) => includeTextSelection || name !== TEXT_SELECTION_PROFILE)
      .map((name) => profiles[name]).filter(Boolean),
    ...Object.values(profiles).filter(({ name, parentProfile }) => !isSystemProfile(name) && !parentProfile),
  ];
}

export const textProfileName = (name, state) => `${name}:${state}`;

export function createTextProfileDefinitions(profile) {
  return Object.fromEntries(TEXT_PROFILE_STATES.map(({ state, label }) => {
    const name = textProfileName(profile.name, state);
    return [name, { name, label: `${profile.label}(${label})`, parentProfile: profile.name, inputState: state,
      widgets: PROFILE_DEFINITIONS[state].widgets }];
  }));
}

export function orderedLayoutProfiles(profiles, matches, { automatic, useSelectionProfile }) {
  return orderedProfiles(profiles, { includeTextSelection: automatic && useSelectionProfile }).flatMap((profile) => [
    profile,
    ...(automatic && isUserProfile(profile.name) ? TEXT_PROFILE_STATES.flatMap(({ state, setting }) => {
      const rule = matches[profile.name] ?? profile.defaultMatch;
      const variant = profiles[textProfileName(profile.name, state)];
      return variant && rule?.[setting] === 'dedicated' ? [variant] : [];
    }) : []),
  ]);
}

const normalizeTextProfileMode = (mode) => mode === 'keep' || mode === 'dedicated' ? mode : 'shared';

export function normalizeProfileMatch(rule) {
  if (typeof rule?.title !== 'string' || !['contains', 'exact'].includes(rule.mode)) return undefined;
  return {
    title: rule.title.trim().slice(0, 256), mode: rule.mode, gameMode: rule.gameMode === true,
    textInputMode: normalizeTextProfileMode(rule.textInputMode),
    textSelectionMode: rule.textSelectionMode === 'dedicated' ? 'dedicated' : 'same',
  };
}

export function gameProfileRules(profiles, matches) {
  return Object.values(profiles).flatMap(({ name, defaultMatch }) => {
    if (!isUserProfile(name)) return [];
    const rule = matches[name] ?? defaultMatch;
    return rule?.title ? [{ title: rule.title, mode: rule.mode, gameMode: rule.gameMode === true }] : [];
  });
}

export function normalizeTextInputWindowRules(rules) {
  if (!Array.isArray(rules)) return [];
  return rules.flatMap((entry) => {
    const title = typeof entry?.title === 'string' ? entry.title.trim() : '';
    return title && (entry.mode === 'contains' || entry.mode === 'exact') &&
      entry.behavior === 'always'
      ? [{ title, mode: entry.mode, behavior: 'always' }] : [];
  });
}

export function createProfileDefinition(name, label, defaultMatch, startsEmpty = true) {
  return { name, label, defaultMatch, ...(startsEmpty && { startsEmpty: true }), widgets: [...standardWidgets] };
}

export function initialProfileLayout(definition) {
  if (definition.inputState) return { ...definition, inheritsLayout: true };
  return definition.startsEmpty
    ? { ...definition, widgets: definition.widgets.filter(isFixedWidget) }
    : definition;
}

export function applyInheritedLayouts(profiles) {
  return Object.fromEntries(Object.entries(profiles).map(([name, profile]) => [
    name, profile.inheritsLayout ? { ...profile, widgets: profiles[profile.inputState].widgets } : profile,
  ]));
}

function resolveWindowProfile(windowTitle, gameActive, matches, profiles) {
  const title = windowTitle.trim().toLowerCase();
  let partial = null;
  for (const profile of Object.values(profiles)) {
    if (!profile.defaultMatch) continue;
    const rule = matches[profile.name] ?? profile.defaultMatch;
    const expected = rule.title.toLowerCase();
    if (!expected) continue;
    if (rule.mode === 'exact' && title === expected) return profile.name;
    if (rule.mode === 'contains' && title.includes(expected)) partial ??= profile.name;
  }
  return partial ?? (gameActive ? gameDefinition.name : homeDefinition.name);
}

function isTextInputWindow(windowTitle, rules) {
  const title = windowTitle.trim().toLowerCase();
  return rules.some(({ title: expected, mode, behavior }) => behavior === 'always' &&
    (mode === 'exact' ? title === expected.toLowerCase() : title.includes(expected.toLowerCase())));
}

function focusedTextProfiles(profile, matches, profiles, useSelectionProfile) {
  const rule = matches[profile] ?? profiles[profile]?.defaultMatch;
  const dedicatedInput = textProfileName(profile, TEXT_INPUT_PROFILE);
  const dedicatedSelection = textProfileName(profile, TEXT_SELECTION_PROFILE);
  let input = TEXT_INPUT_PROFILE;
  if (rule?.textInputMode === 'keep') input = profile;
  if (rule?.textInputMode === 'dedicated' && profiles[dedicatedInput]) input = dedicatedInput;
  if (rule?.textSelectionMode === 'dedicated' && profiles[dedicatedSelection]) {
    return { input, selection: dedicatedSelection };
  }
  const useSharedSelection = input === TEXT_INPUT_PROFILE && useSelectionProfile && profiles[TEXT_SELECTION_PROFILE];
  return { input, selection: useSharedSelection ? TEXT_SELECTION_PROFILE : null };
}

export function shouldDetectTextSelection(windowTitle, matches, profiles, { useSelectionProfile, windowRules }) {
  if (!profiles[TEXT_INPUT_PROFILE] || isTextInputWindow(windowTitle, windowRules)) return false;
  const profile = resolveWindowProfile(windowTitle, false, matches, profiles);
  return !!focusedTextProfiles(profile, matches, profiles, useSelectionProfile).selection;
}

export function resolveActiveProfile(windowTitle, gameActive, matches = {}, profiles = PROFILE_DEFINITIONS,
  { focused = false, selected = false, automatic = false, useSelectionProfile = false, windowRules = [] } = {}) {
  const profile = resolveWindowProfile(windowTitle, gameActive, matches, profiles);
  if (gameActive || !profiles[TEXT_INPUT_PROFILE]) return profile;
  if (isTextInputWindow(windowTitle, windowRules)) return TEXT_INPUT_PROFILE;
  if (!automatic || !focused) return profile;
  const { input, selection } = focusedTextProfiles(profile, matches, profiles, useSelectionProfile);
  return selected && selection ? selection : input;
}
