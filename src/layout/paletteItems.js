export const MAX_PALETTE_ITEMS = 256;
export const MAX_INSERT_TEXT_LENGTH = 1024;

export function isPaletteList(items, allowEmpty = false) {
  const lists = [[items, allowEmpty, 1]];
  const ids = new Set();
  let total = 0;
  while (lists.length) {
    const [entries, emptyAllowed, depth] = lists.pop();
    if (!Array.isArray(entries) || (!emptyAllowed && !entries.length) || entries.length > MAX_PALETTE_ITEMS) return false;
    total += entries.length;
    if (total > 2048 || depth > 8) return false;
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' ||
          (entry.label !== undefined && (typeof entry.label !== 'string' || !entry.label.trim() || entry.label.length > 64)) ||
          (entry.icon !== undefined && (typeof entry.icon !== 'string' || !entry.icon.trim() || entry.icon.length > 32))) {
        return false;
      }
      if (Object.hasOwn(entry, 'items')) {
        if (entry.label === undefined || Object.hasOwn(entry, 'insertText') || Object.hasOwn(entry, 'id')) return false;
        lists.push([entry.items, false, depth + 1]);
      } else if (Object.hasOwn(entry, 'id')) {
        if (typeof entry.id !== 'string' || !/^[a-zA-Z0-9][\w.-]{0,63}$/.test(entry.id) ||
          !entry.label || ids.has(entry.id) || Object.hasOwn(entry, 'insertText')) return false;
        ids.add(entry.id);
      } else if (typeof entry.insertText !== 'string' || !entry.insertText.length ||
          entry.insertText.length > MAX_INSERT_TEXT_LENGTH || /\p{Cc}/u.test(entry.insertText)) {
        return false;
      }
    }
  }
  return true;
}

export function isPaletteDefinition(palette) {
  return Array.isArray(palette) ? isPaletteList(palette, true)
    : typeof palette?.settingsKey === 'string' && /^[a-zA-Z][\w-]{0,63}$/.test(palette.settingsKey);
}

export function resolvePaletteItems(palette, settings) {
  if (Array.isArray(palette)) return palette;
  const items = palette && settings && Object.hasOwn(settings, palette.settingsKey) ? settings[palette.settingsKey] : [];
  return isPaletteList(items, true) ? items : [];
}

export const paletteHasText = (items) =>
  items.some((entry) => entry.items ? paletteHasText(entry.items) : typeof entry.insertText === 'string');
