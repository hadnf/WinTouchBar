import { invoke } from '@tauri-apps/api/core';

const MAX_BODY_BYTES = 64 * 1024;

export async function requestPluginUrl({ url, options }, grants, signal) {
  if (typeof url !== 'string' || url.length > 4096 || !URL.canParse(url)) throw new Error('Invalid URL.');
  const target = new URL(url);
  if (target.username || target.password || !grants.includes(`network:${target.origin}`)) {
    throw new Error('Permission denied for this origin.');
  }
  const { method = 'GET', body, headers = {} } = options ?? {};
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ||
      (body !== undefined && (method === 'GET' || typeof body !== 'string' ||
        new TextEncoder().encode(body).length > MAX_BODY_BYTES))) throw new Error('Invalid HTTP request.');
  const allowedHeaders = new Headers();
  for (const [key, value] of Object.entries(headers)) {
    if (!['accept', 'authorization', 'content-type'].includes(key.toLowerCase()) ||
        typeof value !== 'string' || value.length > 4096) throw new Error('Invalid HTTP header.');
    allowedHeaders.set(key, value);
  }
  if ((await invoke('get_game_mode')) !== false) throw new Error('Game mode is active or unresolved.');
  signal.throwIfAborted();
  const response = await fetch(target, {
    method, body, headers: allowedHeaders, credentials: 'omit', redirect: 'error',
    referrerPolicy: 'no-referrer', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  const decoder = new TextDecoder();
  const reader = response.body?.getReader();
  let text = '';
  if (reader) {
    try {
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BODY_BYTES) throw new Error('Response exceeds 64 KiB.');
        text += decoder.decode(value, { stream: true });
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  return { status: response.status, ok: response.ok, body: text + decoder.decode() };
}
