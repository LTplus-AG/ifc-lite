/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Minimal raw CDP JSON-RPC client over Node's native WebSocket plus target
 * classification and origin matching helpers used by `cdp-target-sampler.mjs`.
 */

export const WORKER_TYPES = new Set(['worker', 'dedicated_worker', 'shared_worker', 'service_worker']);

/** Classify a target URL into a short human-readable role. */
export function classifyTargetRole(type, url) {
  if (type === 'page') return 'page';
  const u = String(url ?? '');
  if (/geometry\.worker/i.test(u)) return 'geometry-worker';
  if (/parser\.worker/i.test(u)) return 'parser-worker';
  if (/source-compression\.worker/i.test(u)) return 'compression-worker';
  if (/backing|opfs/i.test(u)) return 'backing-worker';
  if (/cache/i.test(u)) return 'cache-worker';
  return `${type || 'worker'}`;
}

/** Exact origin check for CDP targets (handles `blob:<origin>/...` and rejects port-prefix collisions). */
export function matchesTargetOrigin(info, expectedOrigin, isChildOfPage = false) {
  const type = info?.type;
  const isPage = type === 'page';
  const isWorker = WORKER_TYPES.has(type);
  if (!isPage && !isWorker) return false;
  if (!expectedOrigin) return true;
  const raw = String(info?.url ?? '');
  if (!raw) return isWorker && isChildOfPage;
  const stripped = raw.startsWith('blob:') ? raw.slice(5) : raw;
  try {
    return new URL(stripped).origin === expectedOrigin;
  } catch {
    // swallow-ok: non-URL target (e.g. about:blank/chrome-extension) does not belong to viewer origin
    return false;
  }
}

/** Minimal raw CDP JSON-RPC client over Node's native WebSocket. */
export class RawCdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closeListeners = [];
    this.opened = false;
    this.closedByCaller = false;
  }

  isOpen() {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  onClose(fn) {
    this.closeListeners.push(fn);
  }

  async connect(timeoutMs = 10_000) {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(arg);
      };
      const timer = setTimeout(() => {
        done(reject, new Error(`CDP WebSocket connect timed out after ${timeoutMs}ms`));
        try { ws.close(); } catch { /* swallow-ok: socket may already be closing on timeout */ }
      }, timeoutMs);
      ws.addEventListener('open', () => { this.opened = true; done(resolve); }, { once: true });
      ws.addEventListener('error', (err) => {
        const detail = err?.message || err?.error?.message || err?.type || 'connection failed';
        done(reject, new Error(`CDP WebSocket error: ${detail}`));
      }, { once: true });
      ws.addEventListener('message', (ev) => this.#onMessage(ev.data));
      ws.addEventListener('close', () => {
        done(reject, new Error('CDP WebSocket closed before open'));
        this.#rejectAllPending(new Error('CDP WebSocket closed'));
        if (this.opened && !this.closedByCaller) {
          for (const fn of this.closeListeners) fn();
        }
      });
    });
  }

  #rejectAllPending(err) {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  #onMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : String(raw));
    } catch {
      // swallow-ok: ignore malformed non-JSON CDP frame
      return;
    }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(`CDP ${p.method}: ${msg.error.message ?? JSON.stringify(msg.error)}`));
      else p.resolve(msg.result ?? {});
      return;
    }
    if (msg.method) {
      const list = this.listeners.get(msg.method);
      if (list) for (const fn of list) fn(msg.params ?? {}, msg.sessionId ?? null);
    }
  }

  on(method, fn) {
    let list = this.listeners.get(method);
    if (!list) { list = []; this.listeners.set(method, list); }
    list.push(fn);
  }

  send(method, params = {}, { sessionId = null, timeoutMs = 2000 } = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP WebSocket not open'));
    }
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout (${timeoutMs}ms): ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      try { this.ws.send(JSON.stringify(payload)); } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  close() {
    this.closedByCaller = true;
    this.#rejectAllPending(new Error('CDP client closed'));
    try { this.ws?.close(); } catch { /* swallow-ok: WebSocket may already be closed */ }
  }
}

/** Fetch `/json/version` metadata from an HTTP CDP endpoint. */
export async function fetchBrowserVersion(httpUrl, timeoutMs = 10_000) {
  const base = httpUrl.replace(/\/$/, '');
  const res = await fetch(`${base}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`CDP /json/version failed: HTTP ${res.status}`);
  return res.json();
}

/** Resolve browser `webSocketDebuggerUrl` from an HTTP CDP URL like `http://127.0.0.1:9222`. */
export async function resolveBrowserWsUrl(httpUrl, timeoutMs = 10_000) {
  const info = await fetchBrowserVersion(httpUrl, timeoutMs);
  if (!info.webSocketDebuggerUrl) throw new Error('CDP /json/version missing webSocketDebuggerUrl');
  return info.webSocketDebuggerUrl;
}
