import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import { isPaletteList } from '../src/layout/paletteItems.js';
import { requestPluginUrl } from '../src/layout/pluginRequests.js';
import { normalizeDisplay, runtimeDocument } from '../src/layout/pluginRuntime.js';

function launchWorker(source) {
  const document = runtimeDocument(source, 'test-channel');
  const messages = [];
  let code;
  let deliver;
  vm.runInNewContext(document.split('<script>')[1].split('</script>')[0], {
    Blob: class {
      constructor([source]) { code = source; }
    },
    Worker: class {},
    URL: { createObjectURL() {}, revokeObjectURL() {} },
    addEventListener() {},
  });
  vm.runInNewContext(code, {
    self: { postMessage: (message) => messages.push(structuredClone(message)) },
    addEventListener: (name, handler) => { if (name === 'message') deliver = handler; },
    structuredClone, queueMicrotask,
  });
  return {
    messages,
    async send(data) {
      deliver({ data: structuredClone(data) });
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

const context = {
  gameMode: { active: false },
  interaction: { enabled: true, visible: true, reason: null },
  layout: { span: 2 },
  settings: { label: 'Count', increment: 3 },
  sharedSettings: {},
  permissions: [],
  preview: false,
};

test('the example counter keeps its state through resize and resets on long press', async () => {
  const source = await readFile(new URL('../examples/plugins/counter/counter.js', import.meta.url), 'utf8');
  const worker = launchWorker(source);
  assert.equal(worker.messages.at(-1).kind, 'ready');
  await worker.send({ kind: 'initialize', context });
  assert.equal(worker.messages.at(-1).value.title, 'Count 0');
  await worker.send({ kind: 'event', name: 'tap' });
  assert.equal(worker.messages.at(-1).value.title, 'Count 3');
  await worker.send({ kind: 'update', context: { ...context, layout: { span: 1 } } });
  assert.equal(worker.messages.at(-1).value.title, '3');
  await worker.send({ kind: 'event', name: 'longPress' });
  assert.equal(worker.messages.at(-1).value.title, '0');
});

test('the example prime quiz changes on each open and shows the result in a child menu', async () => {
  const source = await readFile(new URL('../examples/plugins/counter/menu.js', import.meta.url), 'utf8');
  const worker = launchWorker(source);
  await worker.send({ kind: 'initialize', context: { ...context, locale: 'ja', settings: { upperLimit: 8 } } });
  const primes = new Set(['2', '3', '5', '7']);

  const open = async () => {
    await worker.send({ kind: 'event', name: 'menuOpen' });
    const { kind, title, value: items } = worker.messages.at(-1);
    assert.equal(kind, 'menu');
    assert.equal(title, '素数はどれ？');
    assert.ok(isPaletteList(items));
    assert.equal(items.length, 4);
    assert.equal(new Set(items.map(({ label }) => label)).size, 4);
    assert.ok(items.every(({ label }) => Number(label) >= 2 && Number(label) <= 8));
    const correct = items.filter(({ label }) => primes.has(label));
    assert.equal(correct.length, 1);
    assert.equal(correct[0].items[0].label, '正解！');
    assert.ok(items.filter(({ label }) => !primes.has(label)).every(({ items }) => items[0].label === '不正解'));
    return correct[0].label;
  };

  assert.notEqual(await open(), await open());
});

test('game mode publishes its final state and rejects external operations during shutdown', async () => {
  const worker = launchWorker(`
    touchBar.on('gameModeChanged', async ({ active }) => {
      touchBar.log(String(active && touchBar.gameMode.active && !touchBar.interaction.enabled));
      touchBar.setSharedSettings({ blocked: true });
      try { await touchBar.request('https://example.com'); }
      catch { touchBar.log('request blocked'); }
    });
    touchBar.on('cancel', ({ reason }) => touchBar.log(reason));
    touchBar.on('tap', () => touchBar.log('tap'));
  `);
  await worker.send({ kind: 'initialize', context });
  await worker.send({
    kind: 'suspend', cancelled: true,
    context: { ...context, gameMode: { active: true }, interaction: { enabled: false, visible: true, reason: 'gameMode' } },
  });
  await worker.send({ kind: 'event', name: 'tap' });
  assert.deepEqual(worker.messages.filter(({ kind }) => kind === 'log').map(({ value }) => value),
    ['true', 'gameMode', 'request blocked']);
  assert.deepEqual(worker.messages.filter(({ kind }) => kind === 'request' || kind === 'sharedSettings'), []);
  assert.ok(worker.messages.some(({ kind }) => kind === 'stopped'));
});

test('preview allows controls without requests or shared writes', async () => {
  const worker = launchWorker(`
    touchBar.on('tap', async () => {
      touchBar.setDisplay({ title: 'Preview' });
      touchBar.setSharedSettings({ preview: true });
      try { await touchBar.request('https://example.com'); } catch {}
    });
  `);
  await worker.send({ kind: 'initialize', context: { ...context, preview: true } });
  await worker.send({ kind: 'event', name: 'tap' });
  assert.deepEqual(worker.messages.map(({ kind }) => kind), ['ready', 'display']);
});

test('menu IDs are unique and display updates are type checked', () => {
  const item = { id: 'dim', label: 'Dim' };
  assert.ok(isPaletteList([{ label: 'Room', items: [item] }, { insertText: 'Hello' }]));
  assert.equal(isPaletteList([item, { label: 'Room', items: [item] }]), false);
  assert.equal(isPaletteList([{ ...item, insertText: 'Unexpected' }]), false);
  assert.equal(normalizeDisplay({ color: 'url(https://example.com)' }), null);
  assert.equal(normalizeDisplay({ progress: 2 }), null);
  assert.deepEqual(normalizeDisplay({ title: 'Ready', progress: 0.5 }), { title: 'Ready', progress: 0.5 });
});

test('requests enforce the exact permitted origin, block during game mode, and omit browser credentials', async () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const grants = ['network:https://example.test'];
  const controller = new AbortController();
  let gameMode = true;
  let calls = 0;
  globalThis.window = { __TAURI_INTERNALS__: { invoke: () => gameMode } };
  globalThis.fetch = async (url, options) => {
    calls += 1;
    assert.equal(url.origin, 'https://example.test');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    return new Response('ok');
  };
  try {
    await assert.rejects(requestPluginUrl({ url: 'https://example.test.evil.test' }, grants, controller.signal), /Permission denied/);
    await assert.rejects(requestPluginUrl({ url: 'https://example.test' }, grants, controller.signal), /Game mode/);
    assert.equal(calls, 0);
    gameMode = false;
    assert.deepEqual(await requestPluginUrl({ url: 'https://example.test' }, grants, controller.signal),
      { status: 200, ok: true, body: 'ok' });
    assert.equal(calls, 1);
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
  }
});
