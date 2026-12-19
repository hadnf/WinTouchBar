import { t } from './i18n/index.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import WindowRuleAddCard from './WindowRuleAddCard';
import Dropdown from './components/Dropdown';

const GameSettings = () => {
  const [patterns, setPatterns] = useState([]);
  const [status, setStatus] = useState('');
  const [editedRule, setEditedRule] = useState(null);
  const [deleteRule, setDeleteRule] = useState(null);
  const deleteDialog = useRef(null);
  const [saving, setSaving] = useState(false);
  const saveInFlight = useRef(false);

  const loadPatterns = useCallback(async () => {
    try {
      setPatterns(await invoke('get_game_title_patterns'));
    } catch (error) {
      setStatus(String(error));
    }
  }, []);

  useEffect(() => {
    loadPatterns();
  }, [loadPatterns]);

  const savePatterns = async (nextPatterns) => {
    if (saveInFlight.current) return false;
    saveInFlight.current = true;
    setSaving(true);
    try {
      await invoke('save_game_title_patterns', { patterns: nextPatterns });
      setPatterns(nextPatterns);
      setStatus(t("Saved. Changes will affect game detection within a few seconds."));
      return true;
    } catch (error) {
      setStatus(String(error));
      return false;
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };

  const saveRule = async (value, mode, index = -1) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (patterns.some((rule, i) => i !== index && rule.mode === mode && rule.title.toLowerCase() === trimmed.toLowerCase())) {
      setStatus(t("This matching text is already registered."));
      return false;
    }
    const rule = { title: trimmed, mode };
    return savePatterns(index < 0 ? [...patterns, rule] : patterns.map((item, i) => i === index ? rule : item));
  };

  const removePattern = (index) => {
    return savePatterns(patterns.filter((_, patternIndex) => patternIndex !== index));
  };

  useEffect(() => {
    if (deleteRule && !deleteDialog.current.open) deleteDialog.current.showModal();
  }, [deleteRule]);

  return (
    <section className="game-settings" aria-labelledby="game-settings-title">
      <header>
        <h3 id="game-settings-title">{t("Game windows")}</h3>
        <p>{t("Game Mode starts when a registered window comes to the foreground. A green border appears in Game Mode. If the window has its own profile, that profile’s settings take priority.")}</p>
        <p className="game-mode-note">
          {t("Touch bar controls are disabled in Game Mode to prevent false positives from anti-cheat software.")}
        </p>
      </header>

      <div className="game-settings-columns">
      <section className="game-settings-card">
        <h4>{t("Registered")}</h4>
        <div className="registered-list">
          {patterns.length === 0 && <p className="empty-message">{t("No rules added.")}</p>}
          {patterns.map(({ title, mode }, index) => editedRule?.index === index ? (
            <form className="registered-rule-editor" key={`${mode}-${title}`} onSubmit={async (event) => {
              event.preventDefault();
              if (await saveRule(editedRule.title, editedRule.mode, index)) setEditedRule(null);
            }}>
              <label>{t("Window title")}
                <input value={editedRule.title} disabled={saving}
                  onChange={(event) => setEditedRule({ ...editedRule, title: event.target.value })} />
              </label>
              <label>{t("Match type")}
                <Dropdown aria-label={t("Match type")} value={editedRule.mode} disabled={saving}
                  onChange={(mode) => setEditedRule({ ...editedRule, mode })}>
                  <option value="contains">{t("Contains")}</option>
                  <option value="exact">{t("Exact match")}</option>
                </Dropdown>
              </label>
              <div className="registered-rule-actions">
                <button type="button" className="secondary-button" disabled={saving} onClick={() => setEditedRule(null)}>{t("Cancel")}</button>
                <button type="submit" disabled={saving || !editedRule.title.trim()}>{t("Save")}</button>
              </div>
            </form>
          ) : (
            <div className="registered-item" key={`${mode}-${title}`}>
              <button type="button" className="registered-rule-button" disabled={saving}
                onClick={() => { setEditedRule({ index, title, mode }); setStatus(''); }}>
                <span>{title}</span>
                <span className="game-match-mode">{mode === 'exact' ? t("Exact match") : t("Contains")}</span>
              </button>
              <button type="button" className="remove-button" disabled={saving || !!editedRule}
                onClick={() => { setStatus(''); setDeleteRule({ index, title }); }}>{t("Delete")}</button>
            </div>
          ))}
        </div>
      </section>

      <WindowRuleAddCard onAdd={saveRule} onWindowStatus={setStatus} disabled={saving} placeholder={t("Game window title")}
        hint={t("If a game’s title changes, enter the part that stays the same.")} />
      </div>

      <footer role="status">{status}</footer>
      <dialog ref={deleteDialog} className="game-delete-dialog" aria-labelledby="game-delete-title"
        onClose={() => setDeleteRule(null)} onCancel={(event) => {
          event.stopPropagation();
          if (saving) event.preventDefault();
        }}
        onKeyDown={(event) => { if (event.key === 'Escape') event.stopPropagation(); }}>
        <h4 id="game-delete-title">{t("Remove this game rule?")}</h4>
        <p>{deleteRule?.title}</p>
        <div className="registered-rule-actions">
          <button type="button" className="secondary-button" autoFocus disabled={saving}
            onClick={() => deleteDialog.current.close()}>{t("Cancel")}</button>
          <button type="button" className="danger-button" disabled={saving} onClick={async () => {
            if (deleteRule && await removePattern(deleteRule.index)) deleteDialog.current?.close();
          }}>{t("Delete")}</button>
        </div>
      </dialog>
    </section>
  );
};

export default GameSettings;
