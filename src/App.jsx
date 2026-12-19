import { languageKey, locale, t } from './i18n/index.js';
import { useState, useEffect, useMemo, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import "./App.css";
import { PROFILE_DEFINITIONS, TEXT_INPUT_PROFILE, TEXT_SELECTION_PROFILE, applyInheritedLayouts, createProfileDefinition, createTextProfileDefinitions,
  gameProfileRules, initialProfileLayout, isSystemProfile, isUserProfile, normalizeProfileMatch, normalizeTextInputWindowRules,
  orderedLayoutProfiles, resolveActiveProfile, shouldDetectTextSelection } from './profiles';
import { upgradeTextInputLayout } from './profiles/textInputLayout';
import { createTextFocusTracker, NO_TEXT_FOCUS } from './profiles/textFocusTracker';
import { CUSTOM_PROFILES_STORAGE_KEY, DELETED_PROFILES_STORAGE_KEY, LAYOUT_STORAGE_KEY, PROFILE_MATCH_STORAGE_KEY,
  deleteSavedProfiles } from './profiles/profileStorage';
import ProfileLayout from './layout/ProfileLayout';
import LayoutEditor from './layout/LayoutEditor';
import { restoreLayouts, serializeLayoutWidget } from './layout/editLayout';
import { isUsageGraph } from './layout/actionWidgets';
import { prepareLocalPlugins } from './layout/pluginDefinitions';
import { isWidgetGroup } from './layout/widgetGroups';
import { waitForEditorExit } from './layout/editorMotion';
import { listen } from '@tauri-apps/api/event';
import ProfileSettings from './ProfileSettings';
import { SystemStatusProvider } from './SystemStatusContext';
import { useLayoutShortcut } from './layout/useLayoutShortcut';

const WINDOW_TRANSITION_DURATION = 280;
const TEXT_INPUT_SWITCH_STORAGE_KEY = 'touchbar.text-input-switch.v1';
const TEXT_SELECTION_SWITCH_STORAGE_KEY = 'touchbar.text-selection-switch.v1';
const TEXT_INPUT_WINDOW_RULES_STORAGE_KEY = 'touchbar.text-input-window-rules.v1';
const DISABLED_PLUGINS_KEY = 'touchbar.disabled-plugins';

function readDisabledPlugins() {
  try {
    const saved = JSON.parse(localStorage.getItem(DISABLED_PLUGINS_KEY));
    return new Set(Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

function readDeletedProfiles() {
  try {
    const saved = JSON.parse(localStorage.getItem(DELETED_PROFILES_STORAGE_KEY));
    return new Set(Array.isArray(saved) ? saved.filter((name) => typeof name === 'string' && !isSystemProfile(name)) : []);
  } catch {
    return new Set();
  }
}

function readEnabledSetting(key) {
  try {
    return localStorage.getItem(key) !== 'false';
  } catch {
    return true;
  }
}

function readProfileDefinitions() {
  try {
    const saved = JSON.parse(localStorage.getItem(CUSTOM_PROFILES_STORAGE_KEY));
    const definitions = { ...PROFILE_DEFINITIONS };
    for (const entry of Array.isArray(saved) ? saved : []) {
      const rule = normalizeProfileMatch(entry?.defaultMatch);
      const label = typeof entry?.label === 'string' ? entry.label.trim().slice(0, 48) : '';
      if (rule && label && isUserProfile(entry.name)) {
        definitions[entry.name] = createProfileDefinition(entry.name, label, rule, entry.startsEmpty === true);
      }
    }
    for (const name of readDeletedProfiles()) delete definitions[name];
    for (const profile of Object.values(definitions).filter(({ name }) => isUserProfile(name))) {
      Object.assign(definitions, createTextProfileDefinitions(profile));
    }
    return definitions;
  } catch {
    return PROFILE_DEFINITIONS;
  }
}

function readProfileMatches() {
  try {
    const saved = JSON.parse(localStorage.getItem(PROFILE_MATCH_STORAGE_KEY));
    return Object.fromEntries(Object.values(readProfileDefinitions()).flatMap(({ name, defaultMatch }) => {
      const rule = defaultMatch && normalizeProfileMatch(saved?.[name]);
      return rule ? [[name, rule]] : [];
    }));
  } catch {
    return {};
  }
}

function readTextInputWindowRules() {
  try {
    const saved = JSON.parse(localStorage.getItem(TEXT_INPUT_WINDOW_RULES_STORAGE_KEY));
    return normalizeTextInputWindowRules(saved);
  } catch {
    return [];
  }
}

const readProfiles = (plugins) => {
  const definitions = readProfileDefinitions();
  const initial = Object.fromEntries(Object.entries(definitions).map(([name, definition]) => [name, initialProfileLayout(definition)]));
  try {
    const raw = JSON.parse(localStorage.getItem(LAYOUT_STORAGE_KEY));
    const restored = restoreLayouts(raw, definitions, plugins);
    if (restored[TEXT_INPUT_PROFILE]) {
      restored[TEXT_INPUT_PROFILE] = upgradeTextInputLayout(restored[TEXT_INPUT_PROFILE]);
    }
    return applyInheritedLayouts({ ...initial, ...restored });
  } catch {
    return applyInheritedLayouts(initial);
  }
};

const waitForWindowAnimation = () => new Promise((resolve) => {
  requestAnimationFrame(() => {
    setTimeout(resolve, WINDOW_TRANSITION_DURATION);
  });
});

const CollapsedBar = ({ onExpand, direction }) => {
  const outerStyle = {
    width: '100%',
    height: '100%',
    backgroundColor: '#000000b3',
    borderRadius: '15px',
    display: 'flex',
    alignItems: 'stretch',
    boxSizing: 'border-box',
    padding: '10px',
  };

  const innerButtonStyle = {
    width: '100%',
    height: '100%',
    backgroundColor: '#333',
    borderRadius: '8px',
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    cursor: 'pointer',
    color: '#fff',
    fontFamily: 'Arial, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Meiryo", sans-serif',
    fontSize: '1.5em',
    border: 'none',
  };

  return (
    <div style={outerStyle}>
      <button style={innerButtonStyle} onClick={onExpand} aria-label={t('Expand touch bar')}>
        <span className="collapse-chevron" data-direction={direction === 'left' ? 'right' : 'left'} aria-hidden="true" />
      </button>
    </div>
  );
};

function App() {
  const [collapseDirection, setCollapseDirection] = useState('none');
  const [foregroundTitle, setForegroundTitle] = useState('');
  const [gameActive, setGameActive] = useState(false);
  const [gameKnown, setGameKnown] = useState(false);
  const [profileMatches, setProfileMatches] = useState(readProfileMatches);
  const [windowTransition, setWindowTransition] = useState('idle');
  const profileDefinitions = useRef(null);
  if (!profileDefinitions.current) profileDefinitions.current = readProfileDefinitions();
  const [profiles, setProfiles] = useState(() => readProfiles());
  const profileGameRules = useMemo(() => gameProfileRules(profiles, profileMatches), [profiles, profileMatches]);
  const [textInputSwitch, setTextInputSwitch] = useState(() => readEnabledSetting(TEXT_INPUT_SWITCH_STORAGE_KEY));
  const [textSelectionSwitch, setTextSelectionSwitch] = useState(() => readEnabledSetting(TEXT_SELECTION_SWITCH_STORAGE_KEY));
  const [textInputWindowRules, setTextInputWindowRules] = useState(readTextInputWindowRules);
  const [textInputState, setTextInputState] = useState(NO_TEXT_FOCUS);
  const [usageWidgetsCovered, setUsageWidgetsCovered] = useState(false);
  const activeProfile = resolveActiveProfile(foregroundTitle, gameActive, profileMatches, profiles, {
    ...textInputState, automatic: textInputSwitch, useSelectionProfile: textSelectionSwitch, windowRules: textInputWindowRules,
  });
  const [pluginCatalog, setPluginCatalog] = useState({ plugins: new Map(), errors: [] });
  const [draft, setDraft] = useState(null);
  const [editProfile, setEditProfile] = useState('home');
  const [editBusy, setEditBusy] = useState(false);
  const [editClosing, setEditClosing] = useState(false);
  const [editError, setEditError] = useState('');
  const [profileSettingsOpen, setProfileSettingsOpen] = useState(false);
  const [profileSettingsProfile, setProfileSettingsProfile] = useState(null);
  const [profileSettingsRequested, setProfileSettingsRequested] = useState(false);
  const [profileSettingsError, setProfileSettingsError] = useState('');
  const [languageChanged, setLanguageChanged] = useState(false);
  const switchingToSettings = useRef(false);
  const isWindowAnimating = useRef(false);
  const cursorCapturePromiseRef = useRef(null);
  const editingRef = useRef(false);
  const openEditorRef = useRef(null);
  const pluginsLoaded = useRef(Promise.resolve());
  const textFocusRequest = useRef(null);
  const trackTextFocus = textInputSwitch && !gameActive && !draft && !profileSettingsOpen && !profileSettingsRequested;
  const detectSelection = trackTextFocus && shouldDetectTextSelection(foregroundTitle, profileMatches, profiles, {
    useSelectionProfile: textSelectionSwitch, windowRules: textInputWindowRules,
  });
  const layoutShortcut = useLayoutShortcut(
    !draft && !profileSettingsOpen && !profileSettingsRequested && !gameActive && collapseDirection === 'none' && windowTransition === 'idle',
    activeProfile,
  );

  useEffect(() => {
    const onLanguageChange = (event) => {
      if (event.key === languageKey) setLanguageChanged((event.newValue ?? 'en') !== locale);
    };
    window.addEventListener('storage', onLanguageChange);
    return () => window.removeEventListener('storage', onLanguageChange);
  }, []);

  useEffect(() => {
    if (languageChanged && !draft && !editBusy && !profileSettingsOpen && !profileSettingsRequested) {
      window.location.reload();
    }
  }, [languageChanged, draft, editBusy, profileSettingsOpen, profileSettingsRequested]);

  useEffect(() => {
    let disposed = false;
    invoke('set_game_profile_rules', { rules: profileGameRules }).catch((error) => {
      if (!disposed) setProfileSettingsError(t("Could not apply Game Mode for this profile. {}", error));
    });
    return () => { disposed = true; };
  }, [profileGameRules]);

  useEffect(() => {
    if (!trackTextFocus) {
      setTextInputState(NO_TEXT_FOCUS);
      return;
    }

    let disposed = false;
    let timer;
    const trackFocus = createTextFocusTracker();
    const checkFocus = async () => {
      const pending = textFocusRequest.current;
      if (pending && pending.detectSelection !== detectSelection) await pending.promise;
      if (disposed) return;
      textFocusRequest.current ??= {
        detectSelection,
        promise: invoke('get_text_input_state', { detectSelection })
          .catch(() => null)
          .finally(() => { textFocusRequest.current = null; }),
      };
      const sample = await textFocusRequest.current.promise;
      if (disposed) return;
      const { state, confirming } = trackFocus(sample, performance.now());
      setTextInputState((current) => current.focused === state.focused && current.selected === state.selected ? current : state);
      timer = window.setTimeout(checkFocus, confirming ? 120 : 350);
    };
    checkFocus();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [trackTextFocus, detectSelection]);

  useEffect(() => {
    let disposed = false;
    pluginsLoaded.current = invoke('list_local_plugins').then(({ actions, errors }) => {
      if (disposed) return;
      const prepared = prepareLocalPlugins(actions);
      const disabled = readDisabledPlugins();
      const plugins = new Map([...prepared.plugins].filter(([, plugin]) => !disabled.has(plugin.packageId)));
      setPluginCatalog({ plugins, errors: [...errors, ...prepared.errors] });
      setProfiles(readProfiles(plugins));
      return plugins;
    }).catch((error) => {
      if (!disposed) setPluginCatalog((current) => ({ ...current, errors: [String(error)] }));
    });
    return () => { disposed = true; };
  }, []);

  openEditorRef.current = async (profile = activeProfile, fromSettings = false) => {
    if ((editingRef.current && !fromSettings) || editBusy || isWindowAnimating.current ||
        (profileSettingsOpen && !fromSettings) || profileSettingsRequested || switchingToSettings.current) return;
    const resuming = fromSettings && !!draft;
    editingRef.current = true;
    setEditError('');
    setEditBusy(true);
    try {
      await layoutShortcut.close(true);
      const plugins = resuming ? null : await pluginsLoaded.current;
      const nextDraft = resuming ? draft : plugins ? readProfiles(plugins) : profiles;
      const options = orderedLayoutProfiles(nextDraft, profileMatches, {
        automatic: textInputSwitch, useSelectionProfile: textSelectionSwitch,
      });
      const parent = nextDraft[profile]?.parentProfile ?? (profile === TEXT_SELECTION_PROFILE ? TEXT_INPUT_PROFILE : null);
      const selection = options.find(({ name }) => name === profile) ?? options.find(({ name }) => name === parent);
      if (fromSettings) await invoke('set_widget_editor', { open: false });
      else await invoke('set_layout_editing', { editing: true, collapsed: null });
      setEditProfile(selection?.name ?? 'home');
      setDraft(nextDraft);
      setProfileSettingsOpen(false);
    } catch (error) {
      editingRef.current = resuming;
      if (fromSettings) setProfileSettingsError(t("Could not open the layout editor. {}", error));
      else console.error('Failed to open the layout editor:', error);
    } finally {
      setEditBusy(false);
    }
  };

  const finishEditing = async (save) => {
    if (editBusy) return;
    setEditBusy(true);
    setEditError('');
    const writeProfiles = (definitions) => {
      const positions = Object.fromEntries(Object.entries(definitions).filter(([, definition]) => !definition.inheritsLayout).map(([name, definition]) => [
        name, definition.widgets.map(serializeLayoutWidget),
      ]));
      localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(positions));
    };
    try {
      if (save) writeProfiles(draft);
      try {
        setEditClosing(true);
        await waitForEditorExit();
        await restoreBar();
      } catch (error) {
        if (save) writeProfiles(profiles);
        throw error;
      }
      if (save) setProfiles(draft);
      editingRef.current = false;
      setDraft(null);
    } catch (error) {
      setEditError(t("Could not finish editing the layout. {}", error));
    } finally {
      setEditClosing(false);
      setEditBusy(false);
    }
  };

  const restoreBar = () => invoke('set_layout_editing', {
    editing: false,
    collapsed: collapseDirection === 'none' ? null : collapseDirection,
  });

  const closeProfileSettings = async () => {
    if (editBusy) return;
    if (draft) {
      await openEditorRef.current(editProfile, true);
      return;
    }
    setEditBusy(true);
    setProfileSettingsError('');
    try {
      await restoreBar();
      setProfileSettingsOpen(false);
    } catch (error) {
      setProfileSettingsError(t("Could not close Settings. {}", error));
    } finally {
      setEditBusy(false);
    }
  };

  const showProfileSettings = async (profile) => {
    await invoke('set_widget_editor', { open: true });
    setProfileSettingsError('');
    setProfileSettingsProfile(profile);
    setProfileSettingsOpen(true);
  };

  const openLayoutProfileSettings = async () => {
    if (editBusy) return;
    setEditBusy(true);
    setEditError('');
    try {
      await showProfileSettings(editProfile);
    } catch (error) {
      setEditError(t("Could not open Profile Settings. {}", error));
    } finally {
      setEditBusy(false);
    }
  };

  const saveProfileMatch = (name, rule) => {
    const normalized = normalizeProfileMatch(rule);
    if (!profiles[name]?.defaultMatch || !normalized) return false;
    const matches = { ...profileMatches, [name]: normalized };
    try {
      localStorage.setItem(PROFILE_MATCH_STORAGE_KEY, JSON.stringify(matches));
      setProfileMatches(matches);
      setProfileSettingsError('');
      return true;
    } catch (error) {
      setProfileSettingsError(t("Could not save the matching rule. {}", error));
      return false;
    }
  };

  const saveTextInputOption = (key, setEnabled, enabled) => {
    try {
      localStorage.setItem(key, String(enabled));
      setEnabled(enabled);
      setProfileSettingsError('');
    } catch (error) {
      setProfileSettingsError(t("Could not save automatic switching. {}", error));
    }
  };

  const saveTextInputWindowRules = (rules) => {
    try {
      localStorage.setItem(TEXT_INPUT_WINDOW_RULES_STORAGE_KEY, JSON.stringify(rules));
      setTextInputWindowRules(rules);
      setProfileSettingsError('');
      return true;
    } catch (error) {
      setProfileSettingsError(t("Could not save the text input settings. {}", error));
      return false;
    }
  };

  const addTextInputWindowRule = (title, mode) => {
    const [rule] = normalizeTextInputWindowRules([{ title, mode, behavior: 'always' }]);
    if (!rule) return false;
    if (textInputWindowRules.some((entry) => entry.mode === rule.mode && entry.title.toLowerCase() === rule.title.toLowerCase())) {
      setProfileSettingsError(t("A rule with the same window title and match type already exists."));
      return false;
    }
    return saveTextInputWindowRules([...textInputWindowRules, rule]);
  };

  const addProfile = (label, rule) => {
    const name = `profile-${crypto.randomUUID()}`;
    const title = label.trim().slice(0, 48);
    const match = normalizeProfileMatch(rule);
    if (!title || !match) return null;
    if (Object.values(profiles).some((item) => item.label?.toLowerCase() === title.toLowerCase())) {
      setProfileSettingsError(t("A profile with this name already exists."));
      return null;
    }
    const definition = createProfileDefinition(name, title, match);
    try {
      const custom = Object.values(readProfileDefinitions()).filter(({ name }) => isUserProfile(name));
      localStorage.setItem(CUSTOM_PROFILES_STORAGE_KEY, JSON.stringify(
        [...custom, definition].map(({ name, label, defaultMatch, startsEmpty }) => ({ name, label, defaultMatch, startsEmpty })),
      ));
      const added = { [name]: definition, ...createTextProfileDefinitions(definition) };
      profileDefinitions.current = { ...profileDefinitions.current, ...added };
      const newLayouts = Object.fromEntries(Object.entries(added).map(([id, profile]) => [id, initialProfileLayout(profile)]));
      const addLayouts = (current) => applyInheritedLayouts({ ...current, ...newLayouts });
      setProfiles(addLayouts);
      setDraft((current) => current && addLayouts(current));
      setProfileSettingsError('');
      return name;
    } catch (error) {
      setProfileSettingsError(t("Could not add the profile. {}", error));
      return null;
    }
  };

  const deleteProfile = (name) => {
    if (isSystemProfile(name) || !Object.hasOwn(profiles, name)) return false;
    try {
      deleteSavedProfiles(localStorage, [name]);
      const withoutProfile = (entries) => Object.fromEntries(Object.entries(entries)
        .filter(([id, entry]) => id !== name && entry.parentProfile !== name));
      profileDefinitions.current = withoutProfile(profileDefinitions.current);
      setProfiles(withoutProfile);
      setDraft((current) => current && withoutProfile(current));
      setProfileMatches(withoutProfile);
      setProfileSettingsError('');
      return true;
    } catch (error) {
      setProfileSettingsError(t("Could not delete the profile. {}", error));
      return false;
    }
  };

  useEffect(() => {
    if (!profileSettingsRequested || editBusy || windowTransition !== 'idle' || switchingToSettings.current) return;
    switchingToSettings.current = true;
    setProfileSettingsRequested(false);
    const open = async () => {
      try {
        if (profileSettingsOpen) {
          await invoke('set_widget_editor', { open: true });
        } else if (draft) {
          await openLayoutProfileSettings();
        } else {
          await layoutShortcut.close(true);
          await invoke('set_layout_editing', { editing: true, collapsed: null });
          try {
            await showProfileSettings(activeProfile);
          } catch (error) {
            await restoreBar();
            throw error;
          }
        }
      } catch (error) {
        console.error('Failed to open profile settings:', error);
      } finally {
        switchingToSettings.current = false;
        setProfileSettingsRequested(false);
      }
    };
    open();
  }, [profileSettingsRequested, profileSettingsOpen, editBusy, windowTransition, draft]);

  useEffect(() => {
    // A WebView reload resets React state but keeps the native window bounds.
    invoke('set_layout_editing', { editing: false, collapsed: null })
      .catch((error) => console.error('Failed to restore the normal window size:', error));
  }, []);

  useEffect(() => {
    const preventNativeMenu = (event) => event.preventDefault();

    document.addEventListener('contextmenu', preventNativeMenu);
    document.addEventListener('dragstart', preventNativeMenu);

    return () => {
      document.removeEventListener('contextmenu', preventNativeMenu);
      document.removeEventListener('dragstart', preventNativeMenu);
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    const unlisteners = [];

    const syncGameMode = async () => {
      let receivedChange = false;
      const stop = await listen('game-mode-changed', (event) => {
        if (disposed) return;
        receivedChange = true;
        setGameActive(Boolean(event.payload));
        setGameKnown(true);
      });
      if (disposed) {
        stop();
        return;
      }
      unlisteners.push(stop);

      // A foreground game may already have been detected before React subscribed.
      const active = await invoke('get_game_mode');
      if (!disposed && !receivedChange && typeof active === 'boolean') {
        setGameActive(active);
        setGameKnown(true);
      }
    };
    syncGameMode().catch((error) => console.error('Failed to sync game mode:', error));

    const setupListeners = async () => {
      let receivedProfile = false;
      const stopProfileListener = await listen('foreground-title-changed', ({ payload }) => {
        if (disposed) return;
        receivedProfile = true;
        setForegroundTitle(payload);
      });

      const stopEditListener = await listen('edit-layout', () => openEditorRef.current());
      const stopProfileSettingsListener = await listen('open-profile-settings', () => setProfileSettingsRequested(true));
      if (disposed) {
        stopProfileListener();
        stopEditListener();
        stopProfileSettingsListener();
      } else {
        unlisteners.push(stopProfileListener, stopEditListener, stopProfileSettingsListener);
        const title = await invoke('get_foreground_title');
        if (!disposed && !receivedProfile) setForegroundTitle(title);
      }
    };

    setupListeners().catch((error) => console.error('Failed to sync the active profile:', error));
    return () => {
      disposed = true;
      unlisteners.forEach((stopListening) => stopListening());
    };
  }, []);

  const handleCollapse = async (direction) => {
    if (isWindowAnimating.current || editingRef.current || switchingToSettings.current) return;

    isWindowAnimating.current = true;
    setCollapseDirection(direction);
    setWindowTransition('collapsing');

    try {
      await layoutShortcut.close(true);
      await waitForWindowAnimation();
      await invoke('collapse_window', { direction });
    } catch (error) {
      console.error('Failed to collapse the window:', error);
      setCollapseDirection('none');
    } finally {
      setWindowTransition('idle');
      isWindowAnimating.current = false;
    }
  };

  const handleExpand = async () => {
    if (isWindowAnimating.current || editingRef.current || switchingToSettings.current) return;

    isWindowAnimating.current = true;

    try {
      await invoke('expand_window');
      setWindowTransition('expanding');
      await waitForWindowAnimation();
      setCollapseDirection('none');
    } catch (error) {
      console.error('Failed to expand the window:', error);
    } finally {
      setWindowTransition('idle');
      isWindowAnimating.current = false;
    }
  };

  const windowState = windowTransition !== 'idle'
    ? windowTransition
    : collapseDirection === 'none' ? 'expanded' : 'collapsed';

  const handleTouchStart = (event) => {
    if (event.pointerType !== 'touch' || gameActive || editingRef.current) return;
    cursorCapturePromiseRef.current = invoke('begin_touch_interaction').catch((error) => {
      console.error('Failed to capture the cursor position:', error);
    });
  };

  const handleTouchEnd = async (event) => {
    if (event.pointerType !== 'touch' || !cursorCapturePromiseRef.current) return;
    await cursorCapturePromiseRef.current;
    cursorCapturePromiseRef.current = null;
    // Let WebView2 finish dispatching the compatibility click first. Restoring
    // synchronously on pointer-up can otherwise be overwritten by that event.
    window.setTimeout(() => {
      invoke('end_touch_interaction').catch((error) => {
        console.error('Failed to restore the cursor position:', error);
      });
    }, 0);
  };

  const definition = profiles[activeProfile] || profiles.home;
  const statusVisible = !draft && !profileSettingsOpen && windowState !== 'collapsed';
  const activeWidgets = definition.widgets.flatMap((widget) => isWidgetGroup(widget) ? widget.members : [widget]);
  const pluginPermissions = new Set(statusVisible && gameKnown && !gameActive
    ? activeWidgets.flatMap((widget) => widget.plugin ? widget.grants ?? [] : []) : []);
  const graphMetrics = useMemo(() => {
    const metrics = new Set();
    for (const { widgets } of Object.values(profiles)) {
      for (const widget of widgets.flatMap((item) => isWidgetGroup(item) ? item.members : [item])) {
        if (isUsageGraph(widget)) metrics.add(widget.settings.metric);
        if (widget.type === 'fps-graph') metrics.add('fps');
      }
    }
    return metrics;
  }, [profiles]);
  const visibleGraphMetrics = new Set();
  const usageMetrics = new Set();
  const telemetryWidgets = new Set();
  if (statusVisible && !usageWidgetsCovered) {
    for (const widget of definition.widgets.flatMap((item) => isWidgetGroup(item) ? item.members : [item])) {
      if (isUsageGraph(widget)) visibleGraphMetrics.add(widget.settings.metric);
      if (widget.type === 'system-usage') usageMetrics.add(widget.settings.metric);
      telemetryWidgets.add(widget.type);
    }
  }
  const content = profileSettingsOpen ? (
    <ProfileSettings profiles={profiles} initialProfile={profileSettingsProfile} busy={editBusy}
      matches={profileMatches} onSaveMatch={saveProfileMatch} onAddProfile={addProfile}
      textInputSwitch={textInputSwitch} textSelectionSwitch={textSelectionSwitch}
      onTextInputSwitchChange={(enabled) => saveTextInputOption(TEXT_INPUT_SWITCH_STORAGE_KEY, setTextInputSwitch, enabled)}
      onTextSelectionSwitchChange={(enabled) => saveTextInputOption(TEXT_SELECTION_SWITCH_STORAGE_KEY, setTextSelectionSwitch, enabled)}
      textInputWindowRules={textInputWindowRules} onAddTextInputWindowRule={addTextInputWindowRule}
      onRemoveTextInputWindowRule={(rule) => saveTextInputWindowRules(textInputWindowRules.filter((item) => item !== rule))}
      onDeleteProfile={deleteProfile}
      errorMessage={profileSettingsError} onClose={closeProfileSettings}
      onEditLayout={(name) => openEditorRef.current(name, true)} />
  ) : draft ? (
    <LayoutEditor
      profiles={draft}
      pluginCatalog={pluginCatalog}
      gameActive={gameActive}
      gameKnown={gameKnown}
      profile={editProfile}
      profileOptions={orderedLayoutProfiles(draft, profileMatches, {
        automatic: textInputSwitch, useSelectionProfile: textSelectionSwitch,
      })}
      setProfile={setEditProfile}
      onChange={(widgets) => setDraft((current) => applyInheritedLayouts({
        ...current,
        [editProfile]: { ...current[editProfile], widgets, inheritsLayout: false },
      }))}
      onFinish={finishEditing}
      onOpenProfileSettings={openLayoutProfileSettings}
      busy={editBusy}
      closing={editClosing}
      error={editError}
    />
  ) : (
    <main
      className="container"
      data-window-state={windowState}
      data-collapse-direction={collapseDirection}
      data-game-active={gameActive}
      data-layout-shortcut={!!layoutShortcut.shortcut}
      style={layoutShortcut.shortcut ? { '--layout-bar-outline-height': `calc(${100 / window.devicePixelRatio}px - 4px)` } : undefined}
      onPointerDownCapture={(event) => {
        handleTouchStart(event);
        layoutShortcut.onPointerDown(event);
      }}
      onPointerMoveCapture={layoutShortcut.onPointerMove}
      onPointerUpCapture={(event) => {
        layoutShortcut.onPointerEnd(event);
        handleTouchEnd(event);
      }}
      onPointerCancelCapture={(event) => {
        layoutShortcut.onPointerEnd(event);
        handleTouchEnd(event);
      }}
      onPointerLeave={layoutShortcut.onPointerEnd}
      onClickCapture={layoutShortcut.onClickCapture}
    >
      {(gameActive || !gameKnown) && <div className="game-input-blocker" aria-label={t("Controls are disabled in Game Mode")} />}
      <div className="expanded-layer">
        <div
          className="profile-wrapper"
          style={{
            pointerEvents: windowState === 'expanded' ? 'auto' : 'none',
            height: layoutShortcut.shortcut ? `${100 / window.devicePixelRatio}px` : undefined,
            top: layoutShortcut.shortcut ? 'auto' : undefined,
            bottom: layoutShortcut.shortcut ? 0 : undefined,
          }}
        >
          <ProfileLayout
            definition={definition}
            widgetsVisible={statusVisible}
            pluginsActive={windowState === 'expanded' && gameKnown && !gameActive}
            gameActive={gameActive}
            gameKnown={gameKnown}
            profileId={activeProfile}
            onUsageWidgetsCoveredChange={setUsageWidgetsCovered}
            onCollapseLeft={() => handleCollapse('left')}
            onCollapseRight={() => handleCollapse('right')}
          />
        </div>
      </div>
      {layoutShortcut.shortcut && <div className="layout-edit-button-slot layout-shortcut-slot"
        data-open={layoutShortcut.shortcut.open}
        style={{
          left: layoutShortcut.shortcut.left,
          width: layoutShortcut.shortcut.width,
          bottom: `${100 / window.devicePixelRatio - 10}px`,
        }}>
        <button type="button" className="layout-edit-button" disabled={!layoutShortcut.shortcut.open}
          onClick={() => openEditorRef.current()}>{t("Edit Layout")}</button>
      </div>}

      {collapseDirection !== 'none' && (
        <div className="collapsed-layer">
          <CollapsedBar
            onExpand={handleExpand}
            direction={collapseDirection}
          />
        </div>
      )}
    </main>
  );

  return (
    <SystemStatusProvider
      cpuNeeded={usageMetrics.has('cpu') || pluginPermissions.has('system.usage')}
      gpuNeeded={usageMetrics.has('gpu')}
      memoryNeeded={usageMetrics.has('memory') || pluginPermissions.has('system.usage')}
      cpuGraphVisible={visibleGraphMetrics.has('cpu')}
      gpuGraphVisible={visibleGraphMetrics.has('gpu')}
      cpuGraphConfigured={graphMetrics.has('cpu')}
      gpuGraphConfigured={graphMetrics.has('gpu')}
      networkNeeded={telemetryWidgets.has('network-usage')}
      fpsNeeded={telemetryWidgets.has('fps')}
      fpsGraphVisible={telemetryWidgets.has('fps-graph')}
      fpsGraphConfigured={graphMetrics.has('fps')}
      clockNeeded={!!draft || (statusVisible && definition.widgets.some((widget) =>
        widget.type === 'clock' || (isWidgetGroup(widget) && widget.members.some(({ type }) => type === 'clock'))))}
      mediaNeeded={(statusVisible && activeWidgets.some(({ type }) => type === 'media')) ||
        pluginPermissions.has('media.read')}
    >
      {content}
    </SystemStatusProvider>
  );
}

export default App;
