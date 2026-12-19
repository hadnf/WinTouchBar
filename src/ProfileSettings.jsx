import { t } from './i18n/index.js';
import { useRef, useState } from 'react';
import GameSettings from './GameSettings';
import WindowRuleAddCard from './WindowRuleAddCard';
import WindowTitlePicker from './WindowTitlePicker';
import Dropdown from './components/Dropdown';
import { isSystemProfile, isUserProfile, orderedProfiles, TEXT_INPUT_PROFILE, TEXT_SELECTION_PROFILE } from './profiles';
import './GameSettings.css';

function ProfileMatchEditor({ profile, rule, onSave, busy }) {
  const [draft, setDraft] = useState(rule);
  const [saveNotice, setSaveNotice] = useState(0);
  const saveCount = useRef(0);
  const update = (change) => {
    setDraft({ ...draft, ...change });
    setSaveNotice(0);
  };

  return (
    <form className="game-settings profile-match-form" onSubmit={(event) => {
      event.preventDefault();
      setSaveNotice(onSave(profile.name, draft) ? ++saveCount.current : 0);
    }}>
      <section className="game-settings-card profile-match-card" aria-labelledby="profile-match-title">
        <h3 id="profile-match-title">{t("Window matching")}</h3>
        <div className="profile-match-fields">
          <label>
            <span>{t("Window title")}</span>
            <input value={draft.title} maxLength={256} disabled={busy} onChange={(event) => update({ title: event.target.value })} />
          </label>
          <label>
            <span>{t("Match type")}</span>
            <Dropdown aria-label={t("Match type")} value={draft.mode} disabled={busy} onChange={(mode) => update({ mode })}>
              <option value="contains">{t("Contains")}</option>
              <option value="exact">{t("Exact match")}</option>
            </Dropdown>
          </label>
        </div>
        <p className="hint">{t("Matching is case-insensitive. Save an empty title to turn off automatic switching.")}</p>
      </section>
      <section className="game-settings-card profile-match-card" aria-labelledby="profile-input-modes-title">
        <h3 id="profile-input-modes-title">{t("Text input profiles")}</h3>
        <div className="profile-input-modes">
          <label>
            <span>{t("While typing")}</span>
            <Dropdown aria-label={t("Profile while typing")} value={draft.textInputMode ?? 'shared'} disabled={busy}
              onChange={(textInputMode) => update({ textInputMode })}>
              <option value="keep">{t("Keep using this profile")}</option>
              <option value="shared">{t("Switch to the shared Typing profile")}</option>
              <option value="dedicated">{t("Switch to a dedicated profile")}</option>
            </Dropdown>
          </label>
          <label>
            <span>{t("While text is selected")}</span>
            <Dropdown aria-label={t("Profile while text is selected")} value={draft.textSelectionMode ?? 'same'} disabled={busy}
              onChange={(textSelectionMode) => update({ textSelectionMode })}>
              <option value="same">{t("Use the same setting as when typing")}</option>
              <option value="dedicated">{t("Use a dedicated text selection profile")}</option>
            </Dropdown>
          </label>
        </div>
      </section>
      {isUserProfile(profile.name) && <section className="game-settings-card profile-match-card" aria-labelledby="profile-game-mode-title">
        <h3 id="profile-game-mode-title">{t("Game Mode")}</h3>
        <label className="profile-game-option">
          <input type="checkbox" checked={draft.gameMode === true} disabled={busy}
            onChange={(event) => update({ gameMode: event.target.checked })} />
          {t("Use Game Mode for this profile")}
        </label>
      </section>}
      <div className="profile-match-actions">
        <span role="status">
          {saveNotice > 0 && <span key={saveNotice} className="profile-save-notice"
            onAnimationEnd={() => setSaveNotice((current) => current === saveNotice ? 0 : current)}>
            {t("Settings saved.")}
          </span>}
        </span>
        <button type="submit" disabled={busy}>{t("Save")}</button>
      </div>
    </form>
  );
}

function TextInputWindowList({ rules, disabled, onRemove }) {
  return (
    <section className="game-settings-card text-input-window-list" aria-labelledby="text-input-window-always" aria-disabled={disabled}>
      <h4 id="text-input-window-always">{t("Always use the Text Input profile")}</h4>
      <p className="hint">{t("Matching windows use the Text Input profile regardless of input detection or automatic switching settings.")}</p>
      <div className="registered-list">
        {rules.length === 0 && <p className="empty-message">{t("No rules added.")}</p>}
        {rules.map((rule) => (
          <div className="registered-item" key={`${rule.mode}-${rule.title}`}>
            <div className="text-input-window-title">
              <span>{rule.title}</span>
              <span className="game-match-mode">{rule.mode === 'exact' ? t("Exact match") : t("Contains")}</span>
            </div>
            <button type="button" className="remove-button" disabled={disabled} onClick={() => onRemove(rule)}
              aria-label={t("Delete {}", rule.title)}>{t("Delete")}</button>
          </div>
        ))}
      </div>
    </section>
  );
}

function TextInputWindowSettings({ enabled, onSwitch, selectionEnabled, onSelectionSwitch, rules, onAdd, onRemove, busy, errorMessage }) {
  const [pendingRemoval, setPendingRemoval] = useState(null);
  const [removalFailed, setRemovalFailed] = useState(false);
  const removeDialog = useRef(null);
  const requestRemove = (rule) => {
    setPendingRemoval(rule);
    setRemovalFailed(false);
    removeDialog.current.showModal();
  };
  return (
    <section className="game-settings text-input-window-settings">
      <div className="profile-input-switches">
        <label className="profile-input-switch">
          <input type="checkbox" checked={enabled} disabled={busy} onChange={(event) => onSwitch(event.target.checked)} />
          {t("Switch automatically when a text field gets focus")}
        </label>
        <label className="profile-input-switch">
          <input type="checkbox" checked={selectionEnabled} disabled={busy || !enabled}
            aria-describedby="common-text-selection-hint"
            onChange={(event) => onSelectionSwitch(event.target.checked)} />
          {t("Use the shared text selection profile")}
        </label>
      </div>
      <p id="common-text-selection-hint" className="hint">
        {t("Turning this off uses the shared Typing profile. Dedicated settings for individual profiles still apply.")}
      </p>
      <div className="text-input-window-columns">
        <TextInputWindowList rules={rules} disabled={busy} onRemove={requestRemove} />
        <WindowRuleAddCard disabled={busy} onAdd={onAdd}
          placeholder={t("e.g., Notepad")} hint={t("If the title changes, use the part that stays the same with Contains.")} />
      </div>
      <p className="hint">{t("Game Mode keeps the original profile visible.")}</p>
      <dialog ref={removeDialog} className="game-delete-dialog" aria-labelledby="text-input-window-remove-title"
        aria-describedby={pendingRemoval ? 'text-input-window-remove-target' : undefined}
        onClose={() => setPendingRemoval(null)}
        onKeyDown={(event) => { if (event.key === 'Escape') event.stopPropagation(); }}>
        <h4 id="text-input-window-remove-title">{t("Remove this window rule?")}</h4>
        <p id="text-input-window-remove-target">{pendingRemoval?.title}</p>
        {removalFailed && errorMessage && <p className="profile-settings-error" role="alert">{errorMessage}</p>}
        <div className="registered-rule-actions">
          <button type="button" className="secondary-button" autoFocus onClick={() => removeDialog.current.close()}>{t("Cancel")}</button>
          <button type="button" className="danger-button" disabled={busy || !pendingRemoval} onClick={() => {
            if (onRemove(pendingRemoval)) removeDialog.current.close();
            else setRemovalFailed(true);
          }}>{t("Delete")}</button>
        </div>
      </dialog>
    </section>
  );
}

export default function ProfileSettings({ profiles, initialProfile, matches, onSaveMatch, onAddProfile, onDeleteProfile,
  textInputSwitch, onTextInputSwitchChange, textSelectionSwitch, onTextSelectionSwitchChange,
  textInputWindowRules, onAddTextInputWindowRule, onRemoveTextInputWindowRule,
  onEditLayout, onClose, busy, errorMessage }) {
  const [selectedProfile, setSelectedProfile] = useState(() =>
    profiles[initialProfile]?.parentProfile ?? (initialProfile === TEXT_SELECTION_PROFILE ? TEXT_INPUT_PROFILE : initialProfile));
  const [newProfile, setNewProfile] = useState(null);
  const deleteDialog = useRef(null);
  const profile = profiles[selectedProfile] ?? profiles.home;
  const profileList = orderedProfiles(profiles, { includeTextSelection: false });

  return (
    <main className="profile-settings" onKeyDown={(event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !busy) {
        event.preventDefault();
        onClose();
      }
    }}>
      <header className="profile-settings-header">
        <h1>{t("Profile Settings")}</h1>
        <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>{t("Close")}</button>
      </header>
      <div className="profile-settings-body">
        <nav className="profile-settings-nav" aria-label={t("Profiles")}>
          <div className="profile-settings-nav-list">
            {profileList.map(({ name, label }) => (
              <button key={name} type="button" aria-pressed={!newProfile && profile.name === name}
                disabled={busy} onClick={() => { setNewProfile(null); setSelectedProfile(name); }}>{label ?? name}</button>
            ))}
          </div>
          <button type="button" aria-pressed={!!newProfile} disabled={busy}
            onClick={() => setNewProfile({ label: '', title: '', mode: 'contains', gameMode: false })}>{t("＋ Add Profile")}</button>
        </nav>
        {newProfile ? <section className="profile-settings-content" aria-labelledby="profile-add-title">
          <h2 id="profile-add-title">{t("Add Profile")}</h2>
          <form className="game-settings profile-add-form" onSubmit={(event) => {
            event.preventDefault();
            const name = onAddProfile(newProfile.label, newProfile);
            if (name) {
              setSelectedProfile(name);
              setNewProfile(null);
            }
          }}>
            <label>{t("Profile name")}
              <input value={newProfile.label} maxLength={48}
                onChange={(event) => setNewProfile({ ...newProfile, label: event.target.value })} />
            </label>
            <WindowTitlePicker disabled={busy} onSelect={(title) => setNewProfile((current) => ({ ...current, title }))} />
            <label>{t("Window title")}
              <input value={newProfile.title} maxLength={256}
                onChange={(event) => setNewProfile({ ...newProfile, title: event.target.value })} />
            </label>
            <label>{t("Match type")}
              <Dropdown aria-label={t("Match type")} value={newProfile.mode} disabled={busy}
                onChange={(mode) => setNewProfile({ ...newProfile, mode })}>
                <option value="contains">{t("Contains")}</option>
                <option value="exact">{t("Exact match")}</option>
              </Dropdown>
            </label>
            <label className="profile-game-option">
              <input type="checkbox" checked={newProfile.gameMode} disabled={busy}
                onChange={(event) => setNewProfile({ ...newProfile, gameMode: event.target.checked })} />
              {t("Use Game Mode for this profile")}
            </label>
            <div className="registered-rule-actions">
              <button type="button" className="secondary-button" onClick={() => setNewProfile(null)}>{t("Cancel")}</button>
              <button type="submit" disabled={busy || !newProfile.label.trim()}>{t("Add")}</button>
            </div>
          </form>
          {errorMessage && <p className="profile-settings-error" role="alert">{errorMessage}</p>}
        </section> : <section className="profile-settings-content" data-profile={profile.name} aria-labelledby="profile-settings-selection">
          <header className="profile-settings-selection">
            <div>
              <h2 id="profile-settings-selection">{profile.label ?? profile.name}</h2>
              {profile.name === 'game' && <p>{t("Used when a registered game has no dedicated profile.")}</p>}
            </div>
            <div className="registered-rule-actions">
              {!isSystemProfile(profile.name) && <button type="button" className="secondary-button" disabled={busy}
                onClick={() => deleteDialog.current.showModal()}>{t("Delete")}</button>}
              <button type="button" disabled={busy} onClick={() => onEditLayout(profile.name)}>{t("Edit this profile’s layout")}</button>
            </div>
          </header>
          {profile.defaultMatch && <ProfileMatchEditor key={profile.name} profile={profile}
            rule={matches[profile.name] ?? profile.defaultMatch} onSave={onSaveMatch} busy={busy} />}
          {profile.name === 'game' && <GameSettings />}
          {profile.name === TEXT_INPUT_PROFILE && <TextInputWindowSettings enabled={textInputSwitch}
            selectionEnabled={textSelectionSwitch} onSelectionSwitch={onTextSelectionSwitchChange}
            onSwitch={onTextInputSwitchChange} rules={textInputWindowRules} onAdd={onAddTextInputWindowRule}
            onRemove={onRemoveTextInputWindowRule} busy={busy} errorMessage={errorMessage} />}
          {errorMessage && <p className="profile-settings-error" role="alert">{errorMessage}</p>}
        </section>}
      </div>
      <dialog className="game-delete-dialog" ref={deleteDialog} aria-labelledby="profile-delete-title"
        onKeyDown={(event) => { if (event.key === 'Escape') event.stopPropagation(); }}>
        <h4 id="profile-delete-title">{t("Delete this profile?")}</h4>
        <p>{profile.label ?? profile.name}</p>
        {errorMessage && <p className="profile-settings-error" role="alert">{errorMessage}</p>}
        <div className="registered-rule-actions">
          <button type="button" className="secondary-button" autoFocus onClick={() => deleteDialog.current.close()}>{t("Cancel")}</button>
          <button type="button" className="danger-button" onClick={() => {
            if (!onDeleteProfile(profile.name)) return;
            deleteDialog.current.close();
            setSelectedProfile('game');
          }}>{t("Delete")}</button>
        </div>
      </dialog>
    </main>
  );
}
