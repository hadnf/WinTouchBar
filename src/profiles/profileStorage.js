import { restoreLayouts, serializeLayoutWidget } from '../layout/editLayout.js';
import { chromeDefaultWidgets, legacyChromeDefinition, textInputDefinition } from './profileDefinitions.js';
import { runningAppsTemplate } from '../layout/actionWidgets.js';
import { isSystemProfile, isUserProfile, TEXT_PROFILE_STATES, textProfileName } from './index.js';

export const LAYOUT_STORAGE_KEY = 'touchbar.layouts.v1';
export const PROFILE_MATCH_STORAGE_KEY = 'touchbar.profile-matches.v1';
export const CUSTOM_PROFILES_STORAGE_KEY = 'touchbar.custom-profiles.v1';
export const DELETED_PROFILES_STORAGE_KEY = 'touchbar.deleted-profiles.v1';

const CHROME_MIGRATION_KEY = 'touchbar.chrome-profile-migrated.v1';
const RUNNING_APPS_MIGRATION_KEY = 'touchbar.running-apps-layout.v1';
const CHROME_PROFILE_ID = 'profile-3d3399cf-b1fd-456d-965e-55b48628e6e7';

export function deleteSavedProfiles(storage, names = []) {
  const keys = [CUSTOM_PROFILES_STORAGE_KEY, LAYOUT_STORAGE_KEY, PROFILE_MATCH_STORAGE_KEY, DELETED_PROFILES_STORAGE_KEY];
  const before = keys.map((key) => storage.getItem(key));
  const values = before.map((value) => value === null ? null : JSON.parse(value));
  const [custom, layouts, matches, deleted] = values;
  if ((custom !== null && !Array.isArray(custom)) || (deleted !== null && !Array.isArray(deleted)) ||
      [layouts, matches].some((value) => value !== null && (typeof value !== 'object' || Array.isArray(value)))) {
    throw new Error('Invalid saved profile data.');
  }
  const removed = new Set([...(deleted ?? []), ...names]
    .filter((name) => typeof name === 'string' && !isSystemProfile(name)));
  if (removed.has(CHROME_PROFILE_ID)) removed.add(legacyChromeDefinition.name);
  if (!removed.size) return;
  for (const name of [...removed].filter(isUserProfile)) {
    for (const { state } of TEXT_PROFILE_STATES) removed.add(textProfileName(name, state));
  }
  const withoutRemoved = (entries) => Object.fromEntries(
    Object.entries(entries).filter(([name]) => !removed.has(name)),
  );
  const after = [
    custom === null ? null : custom.filter((profile) => !removed.has(profile?.name)),
    layouts === null ? null : withoutRemoved(layouts),
    matches === null ? null : withoutRemoved(matches),
    [...removed],
  ].map((value) => value === null ? null : JSON.stringify(value));
  const written = [];
  try {
    keys.forEach((key, index) => {
      if (before[index] === after[index]) return;
      storage.setItem(key, after[index]);
      written.push(index);
    });
  } catch (error) {
    const failures = [error];
    for (const index of written.reverse()) {
      try {
        if (before[index] === null) storage.removeItem(keys[index]);
        else storage.setItem(keys[index], before[index]);
      } catch (rollbackError) {
        failures.push(rollbackError);
      }
    }
    if (failures.length > 1) throw new AggregateError(failures, 'Failed to restore saved profile data.');
    throw error;
  }
}

function readSavedValue(storage, key) {
  const value = storage.getItem(key);
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function saveInitialTextLayout(storage) {
  const layouts = readSavedValue(storage, LAYOUT_STORAGE_KEY);
  if (Array.isArray(layouts?.[textInputDefinition.name])) return;
  storage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({
    ...layouts,
    [textInputDefinition.name]: textInputDefinition.widgets.map(serializeLayoutWidget),
  }));
}

export function migrateRunningAppsLayout(storage) {
  if (storage.getItem(RUNNING_APPS_MIGRATION_KEY)) return;
  const layouts = readSavedValue(storage, LAYOUT_STORAGE_KEY);
  const { id, column, span } = serializeLayoutWidget(runningAppsTemplate);
  if (Array.isArray(layouts?.home) && layouts.home.every((entry) => entry?.id !== id &&
      Number.isInteger(entry?.column) && Number.isInteger(entry?.span) &&
      (entry.column + entry.span <= column || entry.column >= column + span))) {
    storage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({
      ...layouts, home: [...layouts.home, serializeLayoutWidget(runningAppsTemplate)],
    }));
  }
  storage.setItem(RUNNING_APPS_MIGRATION_KEY, 'true');
}

export function migrateChromeProfile(storage) {
  if (storage.getItem(CHROME_MIGRATION_KEY)) return;

  const { name: legacyName, label, defaultMatch, legacyWidgets } = legacyChromeDefinition;
  const deleted = readSavedValue(storage, DELETED_PROFILES_STORAGE_KEY);
  if (Array.isArray(deleted) && (deleted.includes(legacyName) || deleted.includes(CHROME_PROFILE_ID))) {
    storage.setItem(CHROME_MIGRATION_KEY, 'true');
    return;
  }

  const savedProfiles = readSavedValue(storage, CUSTOM_PROFILES_STORAGE_KEY);
  const customProfiles = Array.isArray(savedProfiles) ? savedProfiles : [];
  if (!customProfiles.some((profile) => profile?.name === CHROME_PROFILE_ID)) {
    const layouts = readSavedValue(storage, LAYOUT_STORAGE_KEY);
    if (!Array.isArray(layouts?.[CHROME_PROFILE_ID])) {
      let savedLayout = layouts?.[legacyName];
      if (Array.isArray(savedLayout) && savedLayout.some((entry) => Object.hasOwn(legacyWidgets, entry?.id))) {
        savedLayout = restoreLayouts(layouts, { [legacyName]: legacyChromeDefinition })[legacyName]
          ?.widgets.map(serializeLayoutWidget);
      }
      storage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({
        ...layouts,
        [CHROME_PROFILE_ID]: Array.isArray(savedLayout) ? savedLayout : chromeDefaultWidgets.map(serializeLayoutWidget),
      }));
    }

    const matches = readSavedValue(storage, PROFILE_MATCH_STORAGE_KEY);
    if (matches?.[legacyName] && !Object.hasOwn(matches, CHROME_PROFILE_ID)) {
      storage.setItem(PROFILE_MATCH_STORAGE_KEY, JSON.stringify({
        ...matches,
        [CHROME_PROFILE_ID]: matches[legacyName],
      }));
    }
    storage.setItem(CUSTOM_PROFILES_STORAGE_KEY, JSON.stringify([
      { name: CHROME_PROFILE_ID, label, defaultMatch },
      ...customProfiles,
    ]));
  }
  storage.setItem(CHROME_MIGRATION_KEY, 'true');
}
