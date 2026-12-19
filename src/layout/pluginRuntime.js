const policy = (script, extra = '') =>
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${script}; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; ${extra}">`;

export const settingsPolicy = policy("'unsafe-inline'");

export function runtimeDocument(source, channel) {
  const code = `
    let context;
    let stopped = false;
    let nextRequest = 0;
    const requests = new Map();
    const handlers = new Map();
    const state = {};
    const send = self.postMessage.bind(self);
    const copy = structuredClone.bind(self);
    const snapshot = (key) => copy(context?.[key]);
    const emit = (name, payload) => {
      for (const handler of handlers.get(name) ?? []) {
        Promise.resolve().then(() => handler(copy(payload))).catch(report);
      }
    };
    function report(error) {
      send({ kind: 'error', value: String(error).slice(0, 200) });
    }
    const api = Object.freeze({
      on(name, handler) {
        if (typeof name !== 'string' || typeof handler !== 'function') throw new TypeError('Expected an event and a handler.');
        const listeners = handlers.get(name) ?? new Set();
        handlers.set(name, listeners);
        listeners.add(handler);
        return () => listeners.delete(handler);
      },
      get state() { return state; },
      get settings() { return snapshot('settings'); },
      get sharedSettings() { return snapshot('sharedSettings'); },
      get settingsVersion() { return context.settingsVersion; },
      get instanceId() { return context.instanceId; },
      get layout() { return snapshot('layout'); },
      get interaction() { return snapshot('interaction'); },
      get gameMode() { return snapshot('gameMode'); },
      get appearance() { return snapshot('appearance'); },
      get profileId() { return context.profileId; },
      get system() { return snapshot('system'); },
      get permissions() { return snapshot('permissions'); },
      get preview() { return context.preview; },
      get locale() { return context.locale; },
      setDisplay(value) { send({ kind: 'display', value }); },
      setMenu(items, { title } = {}) { send({ kind: 'menu', value: items, title }); },
      setValue(value) { send({ kind: 'value', value }); },
      setSharedSettings(value) {
        if (stopped || !context.interaction.enabled || context.preview) return;
        send({ kind: 'sharedSettings', value });
      },
      log(message) { send({ kind: 'log', value: String(message).slice(0, 400) }); },
      request(url, options = {}) {
        if (stopped || !context.interaction.enabled || context.preview) {
          return Promise.reject(new Error('Requests require an active action.'));
        }
        if (requests.size >= 4) return Promise.reject(new Error('Too many pending requests.'));
        return new Promise((resolve, reject) => {
          const id = ++nextRequest;
          send({ kind: 'request', id, url, options });
          requests.set(id, { resolve, reject });
        });
      }
    });
    let initialized = false;
    addEventListener('message', ({ data }) => {
      if (stopped) return;
      try {
        if (data.kind === 'initialize' && !initialized) {
          initialized = true;
          context = data.context;
          (function (touchBar) {
            "use strict";
            ${source}
          })(api);
          emit('visible', context);
        } else if (data.kind === 'update' || data.kind === 'suspend') {
          const previous = context;
          context = data.context;
          stopped = data.kind === 'suspend';
          if (!previous) return;
          const eventNames = {
            layout: 'layoutChanged', interaction: 'interactionChanged', gameMode: 'gameModeChanged',
            settings: 'settingsChanged', sharedSettings: 'sharedSettingsChanged',
            appearance: 'appearanceChanged', profileId: 'profileChanged',
            system: 'systemChanged', permissions: 'permissionsChanged'
          };
          for (const [key, name] of Object.entries(eventNames)) {
            if (JSON.stringify(previous[key]) !== JSON.stringify(context[key])) emit(name, context[key]);
          }
          if (stopped) {
            if (data.cancelled) emit('cancel', { reason: context.interaction.reason });
            emit('hidden', { reason: context.interaction.reason });
          }
        } else if (data.kind === 'event' && initialized) {
          emit(data.name, data.payload);
        } else if (data.kind === 'response') {
          const request = requests.get(data.id);
          requests.delete(data.id);
          if (data.error) request?.reject(new Error(data.error));
          else request?.resolve(data.value);
        }
      } catch (error) {
        report(error);
      } finally {
        if (stopped) queueMicrotask(() => send({ kind: 'stopped' }));
      }
    });
    send({ kind: 'ready' });
  `;
  const literal = JSON.stringify(code).replaceAll('<', '\\u003c');
  return `${policy("'unsafe-inline' blob:", "worker-src blob:;")}
<script>
  const objectUrl = URL.createObjectURL(new Blob([${literal}], { type: 'text/javascript' }));
  const worker = new Worker(objectUrl);
  URL.revokeObjectURL(objectUrl);
  worker.onmessage = ({ data }) => parent.postMessage({ ...data, channel: '${channel}' }, '*');
  worker.onerror = (event) => parent.postMessage({ kind: 'error', value: event.message, channel: '${channel}' }, '*');
  addEventListener('message', ({ source, data }) => {
    if (source === parent && data?.channel === '${channel}') worker.postMessage(data);
  });
</script>`;
}

export function normalizeDisplay(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const display = {};
  for (const [key, length] of [['title', 64], ['subtitle', 64], ['icon', 16], ['image', 80], ['color', 7]]) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== 'string' || value[key].length > length) return null;
    display[key] = value[key];
  }
  if (display.color && !/^#[0-9a-f]{6}$/i.test(display.color)) return null;
  if (value.progress !== undefined) {
    if (!Number.isFinite(value.progress) || value.progress < 0 || value.progress > 1) return null;
    display.progress = value.progress;
  }
  if (value.value !== undefined) {
    if (!Number.isFinite(value.value)) return null;
    display.value = value.value;
  }
  return display;
}
