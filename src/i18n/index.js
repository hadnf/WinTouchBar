import messages from './messages.json';
import emojiMessages from './emoji.json';

export const languageKey = 'touchbar.language.v1';
export const languages = [
  { value: 'en', label: 'English' },
  { value: 'ja', label: '日本語' },
  { value: 'zh-CN', label: '简体中文' },
];

function readLocale() {
  try {
    const value = globalThis.localStorage?.getItem(languageKey);
    return languages.some((item) => item.value === value) ? value : 'en';
  } catch {
    return 'en';
  }
}

export const locale = readLocale();

export function t(message, ...values) {
  const translations = messages[message];
  const template = (locale === 'ja' ? translations?.[0] : locale === 'zh-CN' ? translations?.[1] : null) ?? message;
  let index = 0;
  return template.replace(/\{\}/g, () => String(values[index++] ?? ''));
}

export function emojiLabel(key, fallback) {
  return emojiMessages[key]?.[locale === 'ja' ? 1 : locale === 'zh-CN' ? 2 : 0] ?? fallback;
}

export function localizedName(name, translations) {
  const translated = translations?.[locale];
  return typeof translated === 'string' && translated.trim() ? translated.slice(0, 64) : name;
}
