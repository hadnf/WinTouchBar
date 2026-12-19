export const NO_TEXT_FOCUS = { focused: false, selected: false };
const UNREADABLE_TIMEOUT_MS = 1800;

const matches = (left, right) => left?.focused === right.focused && left?.selected === right.selected;

export function createTextFocusTracker() {
  let windowId;
  let state = NO_TEXT_FOCUS;
  let pending = null;
  let lastReadableAt;
  let lastSelectionAt;

  return (sample, now) => {
    if (!sample) {
      pending = null;
      if (now - lastReadableAt >= UNREADABLE_TIMEOUT_MS) {
        state = NO_TEXT_FOCUS;
        windowId = undefined;
      }
      return { state, confirming: false };
    }

    const changedWindow = sample.window !== windowId;
    lastReadableAt = now;
    if (changedWindow || !sample.focused || sample.selected != null) lastSelectionAt = now;
    const selected = sample.focused && (sample.selected ??
      (!changedWindow && state.selected && now - lastSelectionAt < UNREADABLE_TIMEOUT_MS));
    const next = { focused: sample.focused, selected };

    if (matches(state, next)) {
      pending = null;
    } else if (changedWindow || matches(pending, next)) {
      state = next;
      pending = null;
    } else {
      pending = next;
    }
    windowId = sample.window;
    return { state, confirming: pending !== null };
  };
}
