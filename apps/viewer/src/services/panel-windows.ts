/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pop-out workspace-panel windows (#1208).
 *
 * Tears a panel off into a separate OS window the user can drag onto another
 * screen or keep as a detached tab. Prefers the **Document Picture-in-Picture**
 * API (Chrome / Edge — borderless, always-on-top, ideal for a second monitor)
 * and falls back to **`window.open`** everywhere else, and for every further
 * panel while one such window is open: a tab can have only one (#14730).
 *
 * The panel is NOT re-implemented in the child window: {@link PanelWindowHost}
 * `createPortal`s the same component into the child document, so it keeps
 * running in *this* tab's React tree and reads/writes the *same* Zustand store
 * — state stays live across windows with zero sync code. We only have to copy
 * the stylesheets + theme class into the child document.
 *
 * This module is a framework-agnostic singleton (mirrors `analysis-extensions`)
 * so the pop-out action can run synchronously inside the click handler — which
 * the PiP / `window.open` user-activation requirement demands — while the host
 * subscribes via `useSyncExternalStore` and owns the portals.
 */

import { observeWindowInput } from '@/store/settled-store';
import { getViewerStoreApi } from '@/store';
import { getPanelDef, type WorkspacePanelId } from '@/lib/panels/registry';
import { isPanelAvailable } from '@/lib/panels/availability';
import { resolve } from '@/i18n/registry';
import { toast } from '@/components/ui/toast-store';

interface DocumentPictureInPictureApi {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
  readonly window: Window | null;
}
declare global {
  interface Window {
    documentPictureInPicture?: DocumentPictureInPictureApi;
  }
}

export type PanelWindowKind = 'pip' | 'popup';

export interface PanelWindowEntry {
  id: WorkspacePanelId;
  win: Window;
  kind: PanelWindowKind;
}

const open = new Map<WorkspacePanelId, PanelWindowEntry>();
const listeners = new Set<() => void>();
let snapshot: PanelWindowEntry[] = [];

function rebuildSnapshot(): void {
  snapshot = [...open.values()];
}
function emit(): void {
  rebuildSnapshot();
  for (const l of listeners) l();
}

export function subscribePanelWindows(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function getPanelWindowsSnapshot(): PanelWindowEntry[] {
  return snapshot;
}

/** Copy the app's stylesheets + theme into a popped-out document so the
 *  portalled panel looks identical (Tailwind v4 emits one stylesheet; theme
 *  vars live on `:root` / `.dark` and the brand tokens on `[data-theme]`). */
function bridgeStyles(target: Document): void {
  const head = target.head ?? target.documentElement.appendChild(target.createElement('head'));
  // Clone every author stylesheet (dev: <style>, prod: <link>); cover the whole
  // document, not just <head>, in case a lib injected styles into the body.
  document.querySelectorAll('style, link[rel="stylesheet"]').forEach((node) => {
    head.appendChild(node.cloneNode(true));
  });
  // Mirror the theme (class and data-theme) + language onto the child root.
  mirrorRootTheme(target.documentElement);
  mirrorOverlayTokens(target);
  target.documentElement.lang = document.documentElement.lang || 'en';
  // Make the body fill the window with the app background.
  target.documentElement.style.height = '100%';
  target.body.style.margin = '0';
  target.body.style.height = '100%';
  target.body.style.background = 'var(--color-background)';
}

function defaultSize(id: WorkspacePanelId): { width: number; height: number } {
  return getPanelDef(id)?.prefersWide ? { width: 780, height: 680 } : { width: 440, height: 640 };
}

/**
 * `poppedOutIds` in the store is the source of truth for which panels are torn
 * off. Anyone can re-dock a panel by removing its id (showWorkspacePanel,
 * toggleWorkspacePanel, the toolbar) — when that happens we close the matching
 * OS window so the two never disagree. Set up lazily on the first pop-out so
 * tests / headless envs that never pop out don't touch the store.
 */
let storeUnsub: (() => void) | null = null;
function withViewerStore(fn: (api: ReturnType<typeof getViewerStoreApi>) => void): void {
  try {
    fn(getViewerStoreApi());
  } catch (error) {
    console.warn('[panel-windows] Could not synchronize the viewer store:', error);
  }
}

function ensureStoreReconcile(): void {
  if (storeUnsub) return;
  withViewerStore((api) => {
    storeUnsub = api.subscribe((state) => {
      if (open.size === 0) return;
      const popped = new Set(state.poppedOutIds);
      for (const id of Array.from(open.keys())) {
        if (!popped.has(id)) detach(id, true);
      }
    });
  });
}

function detach(id: WorkspacePanelId, closeWindow: boolean): void {
  const entry = open.get(id);
  if (!entry) return;
  open.delete(id);
  try {
    if (closeWindow && !entry.win.closed) entry.win.close();
  } catch {
    // swallow-ok: cross-window close can throw if the child window is already gone
  }
  withViewerStore((api) => api.getState().setPanelPoppedOut(id, false));
  emit();
}

/**
 * Tear `id` off into a PiP / popup window. Returns the window kind, or null if
 * the browser blocked it (which it reports) or the host switched the panel off (`lib/features`).
 * Safe to call from a click handler (consumes the user activation
 * synchronously before the first await).
 */
export async function openPanelWindow(id: WorkspacePanelId): Promise<PanelWindowKind | null> {
  if (typeof window === 'undefined' || !isPanelAvailable(id)) return null;
  ensureStoreReconcile();
  const existing = open.get(id);
  if (existing) {
    try { existing.win.focus(); } catch { /* swallow-ok: focusing a closed or cross-origin child window can throw */ }
    return existing.kind;
  }

  const { width, height } = defaultSize(id);
  const def = getPanelDef(id);
  let win: Window | null = null;
  let kind: PanelWindowKind = 'popup';

  // Asking for a second one would make the browser close the first, without a
  // `pagehide` or `unload` on it, so its panel would never return (#14730).
  const pip = window.documentPictureInPicture;
  const pipPromise = pip && !pip.window ? pip.requestWindow({ width, height }) : null;
  if (pipPromise) {
    try {
      win = await pipPromise;
      kind = 'pip';
    } catch {
      win = null; // user dismissed or PiP unavailable — fall through to popup
    }
  }
  if (!win) {
    const features = `popup,width=${width},height=${height},left=${Math.max(0, (window.screen?.availWidth ?? width) - width - 40)},top=120`;
    win = window.open('', `ifc-lite-panel-${id}`, features);
    kind = 'popup';
  }
  if (!win) { // blocked by a popup blocker; the panel stays where it was
    toast.error(resolve('shellChrome.activityBar.popOutBlocked'));
    return null;
  }
  observeWindowInput(win); // its input publishes a held edit too (#10535)

  try {
    win.document.title = `${def ? resolve(def.titleKey) : id} — ifc-lite`;
    bridgeStyles(win.document);
  } catch {
    // swallow-ok: about:blank document may not be ready in some engines; portal still mounts into body
  }

  // A panel lives in exactly one place: leave the docked slot / float behind.
  withViewerStore((api) => {
    const s = api.getState();
    s.closeFloatingPanel(id);
    s.setPanelPoppedOut(id, true);
  });

  const entry: PanelWindowEntry = { id, win, kind };
  open.set(id, entry);

  // Closing the child (its own X, or the user closing the window) re-docks.
  const onClosed = () => detach(id, false);
  win.addEventListener('pagehide', onClosed, { once: true });
  win.addEventListener('unload', onClosed, { once: true });

  emit();
  return kind;
}

/** Close a popped-out panel (re-dockable from the activity bar afterwards). */
export function closePanelWindow(id: WorkspacePanelId): void {
  detach(id, true);
}

/** Close every popped-out window — call on the parent tab unloading. */
export function closeAllPanelWindows(): void {
  for (const id of Array.from(open.keys())) detach(id, true);
}

/**
 * Copy the overlay tokens onto a child root. `registerOverlayThemeSync` writes them
 * inline on `<html>` as `--overlay-*` (#5483), which the stylesheet clone above
 * does not carry, so without this a popped-out panel's token utilities
 * (`bg-clash-a`, `text-clash-overlap`, #5490) would resolve to nothing.
 */
function mirrorOverlayTokens(target: Document): void {
  const source = document.documentElement.style;
  for (let i = 0; i < source.length; i++) {
    const name = source.item(i);
    if (name.startsWith('--overlay-')) target.documentElement.style.setProperty(name, source.getPropertyValue(name));
  }
}

/** Push the current theme class and overlay tokens onto every open window (parent theme changed). */
/** The main document's theme, copied onto another document root. */
function mirrorRootTheme(target: HTMLElement): void {
  target.className = document.documentElement.className;
  const theme = document.documentElement.dataset.theme;
  if (theme) target.dataset.theme = theme;
  else delete target.dataset.theme;
}

export function syncPanelWindowsTheme(): void {
  for (const { win } of open.values()) {
    try {
      if (win.closed) continue;
      mirrorRootTheme(win.document.documentElement);
      mirrorOverlayTokens(win.document);
    } catch (error) {
      // A window torn down between the `closed` check and the write; the next
      // theme change (or re-opening it) themes it again.
      console.warn('[panel-windows] could not sync theme to a popped-out window', error);
    }
  }
}
