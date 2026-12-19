import { useClock } from '../SystemStatusContext';
import { defaultClockSettings } from '../layout/clockSettings.js';
import { PluginTile } from '../layout/PluginTile';

const timeFormats = {
  system: new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }),
  twelve: new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', hour12: true }),
  twentyFour: new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
};
const dateFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' });
const weekdayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short' });

const ClockWidget = ({ gridColumn, className = '', settings = defaultClockSettings }) => {
  const { time, display } = useClock();
  const { hourFormat, showDate, showWeekday } = settings;
  const timeText = display?.[hourFormat] ?? timeFormats[hourFormat].format(time);
  const date = display?.date ?? dateFormat.format(time);
  const weekday = display?.weekday ?? weekdayFormat.format(time);
  const dateText = showDate
    ? showWeekday ? display?.dateWithWeekday ?? `${date} (${weekday})` : date
    : showWeekday ? weekday : '';

  return <PluginTile kind="indicator" context={{ className, gridColumn }}
    title={dateText ? `${timeText} ${dateText}` : timeText}
    display={{ title: timeText, subtitle: dateText }} tileProps={{ 'data-variant': 'clock' }} />;
};

export default ClockWidget;
