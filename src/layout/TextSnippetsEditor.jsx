import { t } from '../i18n/index.js';
import { useState } from 'react';
import { isPaletteList, MAX_INSERT_TEXT_LENGTH, MAX_PALETTE_ITEMS } from './paletteItems.js';
import { jsonSettings } from './pluginDefinitions.js';

export function TextSnippetsEditor({ widget, busy, closing, errorMessage, onClose }) {
  const [text, setText] = useState(() => widget.settings.phrases.map(({ insertText }) => insertText).join('\n'));
  const phrases = text.split('\n').filter((line) => line.trim()).map((insertText) => ({ insertText }));
  const settings = { phrases };
  const valid = isPaletteList(phrases, true) && !!jsonSettings(settings);

  return (
    <div className="widget-editor-backdrop" data-closing={closing} inert={closing}>
      <form className="widget-editor" role="dialog" aria-modal="true" aria-labelledby="text-snippets-editor-title"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && valid) onClose(settings);
        }}>
        <h2 id="text-snippets-editor-title">{t("Edit Text Snippets")}</h2>
        <label className="text-snippets-field">
          <span>{t("One entry per line")}</span>
          <textarea rows={8} value={text} disabled={busy} onChange={(event) => setText(event.target.value)} />
        </label>
        {(!valid || errorMessage) && <p role="alert">{errorMessage ||
          t("Up to {} entries, {} characters per entry, and 32 KB in total. Control characters such as tabs are unsupported.", MAX_PALETTE_ITEMS, MAX_INSERT_TEXT_LENGTH)}</p>}
        <div className="layout-actions">
          <button type="button" disabled={busy} onClick={() => onClose()}>{t("Cancel")}</button>
          <button type="submit" className="layout-done" disabled={busy || !valid}>{t("Apply")}</button>
        </div>
      </form>
    </div>
  );
}
