/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ViewerManager — owns the in-process WebGL viewer for a session.
 *
 * Responsibilities:
 *   • Start/stop the @ifc-lite/viewer HTTP server (no subprocess — same Node).
 *   • Forward bim.viewer.* / bim.visibility.* through the streaming adapters
 *     so any tool that touches the SDK paint surface "just works" once the
 *     viewer is open.
 *   • Subscribe to /events SSE on the viewer, parse `picked` actions, and
 *     keep an authoritative `selection` array. Selection changes broadcast
 *     to listeners → the MCP server relays them as
 *     `notifications/resources/updated` for `ifc-lite://viewer/selection`.
 *
 * Why in-process? The viewer server is a thin HTTP server + a static HTML
 * page. Spawning a subprocess just to add the viewer would mean the MCP
 * host process can't observe SSE without a second connection — easier to
 * keep it all in one event loop.
 */

import type { ViewerServer } from '@ifc-lite/viewer-core';
import {
  createStreamingViewerAdapter,
  createStreamingVisibilityAdapter,
  startViewerServer,
  viewerUrl,
} from '@ifc-lite/viewer-core';
import { EntityNode } from '@ifc-lite/query';
import type { LoadedModel } from './context.js';
import { viewerSource } from './loaded-source.js';

export interface SelectionEvent {
  expressId: number;
  ifcType?: string;
  globalId?: string;
}

export interface ViewerState {
  port: number;
  url: string;
  modelId: string | null;
  startedAt: number;
  clientCount: number;
  selection: SelectionEvent[];
}

const OMITTED_SURFACE_TEXTURES = Symbol.for('ifc-lite.viewer.omittedSurfaceTextures');

function copyOmittedSurfaceTextures(from: object, to: object): void {
  const summary = Reflect.get(from, OMITTED_SURFACE_TEXTURES);
  if (summary) {
    Object.defineProperty(to, OMITTED_SURFACE_TEXTURES, {
      value: summary,
      enumerable: false,
      configurable: true,
    });
  } else {
    Reflect.deleteProperty(to, OMITTED_SURFACE_TEXTURES);
  }
}

export type SelectionListener = (selection: SelectionEvent[], model: LoadedModel | null) => void;

export class ViewerManager {
  private server: ViewerServer | null = null;
  private port = 0;
  private startedAt = 0;
  private modelId: string | null = null;
  private currentSelection: SelectionEvent[] = [];
  private listeners = new Set<SelectionListener>();
  private listeningToEvents = false;
  private sseAbort: AbortController | null = null;
  private resolveModel: (id: string | null) => LoadedModel | null;
  /**
   * Once-per-session latches for the two high-frequency degradation paths
   * below (`handleSseFrame`, `handlePicked`). Both triggers are viewer/client
   * controlled and can repeat once per frame or once per pick — logging every
   * occurrence would let a misbehaving or hostile viewer client flood the
   * host console. Reset in `open()` so a fresh session reports again.
   */
  private sseParseWarned = false;
  private globalIdWarned = false;

  constructor(resolveModel: (id: string | null) => LoadedModel | null) {
    this.resolveModel = resolveModel;
  }

  isOpen(): boolean {
    return this.server !== null;
  }

  hasConnectedClient(): boolean {
    return this.listeningToEvents && (this.server?.clientCount() ?? 0) > 1;
  }

  state(): ViewerState | null {
    if (!this.server) return null;
    return {
      port: this.port,
      url: viewerUrl(this.port, '/'),
      modelId: this.modelId,
      startedAt: this.startedAt,
      clientCount: this.server.clientCount(),
      selection: [...this.currentSelection],
    };
  }

  /**
   * Start the viewer for `model`. If already running for the same model,
   * returns the existing state. If a different model is requested, the
   * caller must `close()` first — we don't auto-swap to avoid surprising
   * mid-session changes.
   */
  async open(model: LoadedModel, requestedPort = 0): Promise<ViewerState> {
    if (this.server) {
      if (this.modelId === model.id) {
        return this.state() as ViewerState;
      }
      throw new Error(
        `Viewer already open for model '${this.modelId}'. Call viewer_close before switching to '${model.id}'.`,
      );
    }
    if (!model.filePath) {
      throw new Error(
        `Cannot open viewer: model '${model.id}' has no on-disk file path. The viewer streams the .ifc directly from disk.`,
      );
    }

    let resolvedPort = requestedPort;
    this.server = await startViewerServer({
      filePath: null,
      modelSource: await viewerSource(model, model.filePath),
      fileName: model.name,
      port: requestedPort,
      onReady: (boundPort) => {
        resolvedPort = boundPort;
      },
    });
    this.port = resolvedPort;
    this.modelId = model.id;
    copyOmittedSurfaceTextures(this.server, this);
    this.startedAt = Date.now();
    this.currentSelection = [];
    this.sseParseWarned = false;
    this.globalIdWarned = false;
    this.subscribeToEvents();
    return this.state() as ViewerState;
  }

  close(): void {
    this.sseAbort?.abort();
    this.sseAbort = null;
    this.listeningToEvents = false;
    if (this.server) {
      try { this.server.close(); } catch (err) {
        // Server already disposed — surface for diagnostics, then move on.
        console.error('[viewer-manager] close error', err);
      }
    }
    this.server = null;
    this.port = 0;
    this.modelId = null;
    Reflect.deleteProperty(this, OMITTED_SURFACE_TEXTURES);
    this.currentSelection = [];
  }

  /** Subscribe to selection changes. Returns an unsubscribe handle. */
  onSelection(listener: SelectionListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Build viewer + visibility streaming adapters bound to the running port. */
  adapters(): { viewer: ReturnType<typeof createStreamingViewerAdapter>; visibility: ReturnType<typeof createStreamingVisibilityAdapter> } | null {
    if (!this.server) return null;
    return {
      viewer: createStreamingViewerAdapter(this.port),
      visibility: createStreamingVisibilityAdapter(this.port),
    };
  }

  /** Send a one-off command via the viewer's REST API. */
  async sendCommand(action: string, payload: Record<string, unknown> = {}): Promise<void> {
    if (!this.server) throw new Error('Viewer is not open. Call viewer_open first.');
    const res = await fetch(viewerUrl(this.port, '/api/command'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...payload }),
    });
    if (!res.ok) {
      throw new Error(`Viewer command '${action}' failed: HTTP ${res.status}`);
    }
  }

  async selectEntities(model: LoadedModel, selection: SelectionEvent[]): Promise<void> {
    await this.sendCommand('selectEntities', { ids: selection.map(({ expressId }) => expressId) });
    if (this.modelId === model.id) this.publishSelection(selection, model);
  }

  // ── internals ──────────────────────────────────────────────────────────

  private subscribeToEvents(): void {
    this.sseAbort = new AbortController();
    const signal = this.sseAbort.signal;
    void this.consumeSse(signal).catch((err: unknown) => {
      if ((err as { name?: string }).name === 'AbortError') return;
      console.error('[viewer-manager] SSE error', err);
    }).finally(() => {
      if (this.sseAbort?.signal === signal) this.listeningToEvents = false;
    });
  }

  private async consumeSse(signal: AbortSignal): Promise<void> {
    const url = viewerUrl(this.port, '/events');
    const res = await fetch(url, { signal, headers: { Accept: 'text/event-stream' } });
    if (!res.body || signal.aborted) return;
    this.listeningToEvents = true;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx = buf.indexOf('\n\n');
      while (idx !== -1) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        this.handleSseFrame(frame);
        idx = buf.indexOf('\n\n');
      }
    }
  }

  private handleSseFrame(frame: string): void {
    // Each frame is one or more `data: ...` lines.
    const dataLines = frame.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
    if (dataLines.length === 0) return;
    const payload = dataLines.join('\n');
    let parsed: { action?: string; expressId?: number; ifcType?: string };
    try {
      parsed = JSON.parse(payload) as typeof parsed;
    } catch (err) {
      // Legitimately silent as a *control-flow* matter: the viewer's SSE
      // stream carries frames this client does not model (and
      // comment/keepalive lines). A frame we can't parse is one we don't act
      // on — dropping it loses nothing, and the caller's contract (no throw)
      // is unchanged. But it should not be silent as a *diagnostic* matter:
      // warn once per session rather than once per frame, since this trigger
      // is server-controlled and can repeat at frame frequency.
      if (!this.sseParseWarned) {
        this.sseParseWarned = true;
        console.warn(
          '[viewer-manager] SSE frame failed to parse as JSON; dropping it (further occurrences this session are suppressed)',
          err,
        );
      }
      return;
    }
    if (parsed.action === 'picked' && typeof parsed.expressId === 'number') {
      this.handlePicked(parsed.expressId, parsed.ifcType);
    }
  }

  private handlePicked(expressId: number, ifcType?: string): void {
    const model = this.resolveModel(this.modelId);
    let globalId: string | undefined;
    // @raw-entity-enumeration-ok optional GlobalId enrichment for one source pick event, not a live entity enumeration
    if (model && model.store.entityIndex.byId.has(expressId)) {
      try {
        globalId = new EntityNode(model.store, expressId).globalId || undefined;
      } catch (err) {
        // Legitimately silent as a *control-flow* matter: GlobalId is an
        // optional enrichment of the selection event. Its absence is already
        // representable (`undefined`) and the selection is still reported
        // with expressId + ifcType — the caller's contract does not change.
        // But it should not be silent as a *diagnostic* matter: warn once
        // per session rather than once per pick, since picks are
        // viewer-client controlled and can repeat quickly.
        if (!this.globalIdWarned) {
          this.globalIdWarned = true;
          console.warn(
            '[viewer-manager] globalId enrichment failed; reporting selection without globalId (further occurrences this session are suppressed)',
            err,
          );
        }
        globalId = undefined;
      }
    }
    this.publishSelection([{ expressId, ifcType, globalId }], model);
  }

  private publishSelection(selection: SelectionEvent[], model: LoadedModel | null): void {
    this.currentSelection = selection;
    for (const listener of this.listeners) {
      try { listener(this.currentSelection, model); }
      catch (err) {
        console.error('[viewer-manager] listener error', err);
      }
    }
  }
}
