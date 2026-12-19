export const EDITOR_TRANSITION_MS = 200;

export function waitForEditorExit() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve();
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => window.setTimeout(resolve, EDITOR_TRANSITION_MS));
  });
}
