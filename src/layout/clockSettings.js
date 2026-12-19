export const defaultClockSettings = {
  hourFormat: 'system',
  showDate: true,
  showWeekday: true,
};

export function normalizeClockSettings(settings) {
  return {
    hourFormat: ['twelve', 'twentyFour'].includes(settings?.hourFormat) ? settings.hourFormat : 'system',
    showDate: settings?.showDate !== false,
    showWeekday: settings?.showWeekday !== false,
  };
}
