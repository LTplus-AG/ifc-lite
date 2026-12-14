/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Flavor switching for `ExtensionHostService` (`host.ts`): toggling the
 * target flavor's extensions, moving the active pointer, and restoring the
 * flavor's saved lenses, clash config and sidebar layout, plus the
 * first-run baseline seed. Like `host-installer.ts`, it takes the host's
 * primitives as a deps object; the public types are re-exported from
 * `host.ts`.
 */

import { DEFAULT_FLAVOR_ID, type ExtensionLoader, type ExtensionRuntime } from '@ifc-lite/extensions';
import type { FlavorService } from './flavor-service.js';
import type { IdbExtensionStorage } from './idb-storage.js';

/**
 * A piece of a flavor's saved state that `switchFlavor` could not put in
 * place. The switch itself succeeded — the extensions moved and the active
 * pointer moved — so this is not an error; it is the part of the user's
 * request that did not happen, and the caller owes them that. (#3002)
 */
export interface UnappliedFlavorPart {
  part: 'lenses' | 'clash' | 'layout';
  /** Stable storage-refusal kind; the UI translates known reasons. */
  reason?: 'quota' | 'unavailable' | 'serialize' | 'too_many' | 'unreadable' | 'rollback_failed';
  /** Verbatim diagnostic and fallback for unexpected failures. */
  message: string;
}

export interface FlavorSwitchOutcome {
  /** Empty when every part of the flavor landed. */
  unapplied: UnappliedFlavorPart[];
}

/** A thrown value's message, for an `unapplied` entry. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The host primitives `switchFlavor` drives. */
export interface FlavorSwitchDeps {
  flavors: FlavorService;
  storage: IdbExtensionStorage;
  runtime: ExtensionRuntime;
  loader: ExtensionLoader;
  /** The host's own `setEnabled`, so the toggle goes through the installer. */
  setEnabled: (id: string, enabled: boolean) => Promise<void>;
  /** The host's "anything changed" pulse. */
  emit: () => void;
}

/**
 * Switch to the named flavor, enabling its declared extensions and
 * disabling anything the previous flavor had that this one doesn't.
 *
 * A failed extension/pointer switch throws. The saved-state restores that
 * follow it do not: they are individually refusable (a store write the
 * browser will not accept) without the switch itself having failed, so each
 * refusal is returned in `unapplied` instead. The caller must say so — a
 * flavor whose clash config was refused is not the flavor the user asked
 * for, and before #3002 the only trace was a `console.warn`.
 */
export async function switchFlavor(deps: FlavorSwitchDeps, targetId: string): Promise<FlavorSwitchOutcome> {
  const unapplied: UnappliedFlavorPart[] = [];
  const flavors = await deps.flavors.list();
  const target = flavors.find((f) => f.id === targetId);
  if (!target) throw new Error(`Unknown flavor: ${targetId}`);
  const records = await deps.storage.listExtensions();
  const installed = records.map((r) => ({ id: r.id, enabled: r.enabled }));

  const result = await deps.flavors.switchTo(target, installed, {
    setEnabled: async (id, enabled) => {
      await deps.setEnabled(id, enabled);
    },
    deactivate: async (id) => {
      await deps.runtime.deactivate(id);
      await deps.loader.unload(id);
    },
    reload: async (id) => {
      const status = await deps.loader.load(id);
      return !!status?.ok;
    },
    setActiveFlavor: async (id) => {
      await deps.flavors.activate(id);
    },
    // Lets the switcher tell a refused pointer write that would have changed
    // nothing — re-applying the flavor that is already active — from one
    // that would have moved the pointer. Without it every refusal undoes the
    // extension toggles that landed and throws below, skipping the lens,
    // clash and sidebar restores.
    readActiveFlavor: () => deps.flavors.activeId(),
  });

  if (!result.ok) {
    throw new Error(
      `Flavor switch failed for: ${result.failures.join(', ')}`,
    );
  }
  // Roundtrip viewer-store state from the flavor snapshot. Without
  // this, activating a flavor only toggles extensions — saved lenses
  // stay whatever the previous flavor left behind, so switching feels
  // like a no-op. The lens definition was stored opaquely on capture;
  // we cast it back to the viewer's Lens shape since both ends agree
  // on the schema (FlavorDialog.handleCaptureCurrent put it in).
  try {
    const { decodeFlavorLenses } = await import('@/lib/lens/flavor-lens-codec');
    const lenses = decodeFlavorLenses(target.lenses.map(entry => entry.definition));
    // Late import keeps the host service free of UI store deps for
    // headless test environments — only the browser viewer wires it.
    const { useViewerStore } = await import('@/store');
    const saved = useViewerStore.getState().setSavedLenses(lenses);
    // setSavedLenses does not commit a snapshot it could not persist, so the
    // previous lens set is still in place — say so rather than implying the
    // flavor's lenses are live.
    if (!saved.ok) {
      console.warn('[ext-host] lens restore on switch not applied:', saved.message);
      unapplied.push({ part: 'lenses', reason: saved.reason, message: saved.message });
    }
  } catch (err) {
    console.warn('[ext-host] lens restore on switch failed:', err);
    unapplied.push({ part: 'lenses', message: errorMessage(err) });
  }
  // Restore the flavor's clash config (rule-set + detection settings) from the
  // opaque settings.clash blob, mirroring the lens roundtrip above. Missing /
  // malformed blobs deserialize to null and are skipped (no-op).
  try {
    const { deserializeClashConfig } = await import('@/lib/clash/persistence.flavor');
    const config = deserializeClashConfig((target.settings as Record<string, unknown> | undefined)?.clash);
    if (config) {
      const { useViewerStore } = await import('@/store');
      const applied = useViewerStore.getState().applyClashFlavorConfig(config);
      // The slice leaves the previous clash config in place when the write is
      // refused, so there is nothing to undo here — only a reason to report.
      // This service is deliberately free of UI deps (see the late imports
      // above), and throwing would abort the sidebar restore below and mark
      // the whole switch as failed, which it was not. So the reason is
      // returned rather than raised, and the console.warn is kept for the
      // developer view only. (#3002)
      //
      // `applied.ok` is the slice's own verdict and already applies the
      // no-op rule: a write refused over bytes identical to what is stored
      // changed nothing and answers `ok`. Reporting anything here would
      // claim a failure over a state that is exactly what the user asked
      // for, so this must gate on `ok` and never on "was a write refused".
      if (!applied.ok) {
        console.warn('[ext-host] clash config was not persisted on switch:', applied.message);
        unapplied.push({ part: 'clash', reason: applied.reason, message: applied.message });
      }
    }
  } catch (err) {
    console.warn('[ext-host] clash restore on switch failed:', err);
    unapplied.push({ part: 'clash', message: errorMessage(err) });
  }
  // Restore the captured workspace-sidebar layout (#1208) from the opaque
  // layout.state.sidebar blob. localStorage remains the per-browser default;
  // this lets a layout travel with a shared / imported flavor. Malformed
  // blobs are tolerated by applySidebarLayout (it clamps + normalizes).
  try {
    const sidebar = (target.layout?.state as Record<string, unknown> | undefined)?.sidebar;
    if (sidebar) {
      const { useViewerStore } = await import('@/store');
      useViewerStore.getState().applySidebarLayout(sidebar);
    } else if (target.id === DEFAULT_FLAVOR_ID) {
      const [{ useViewerStore }, { forgetLayoutPreset }] = await Promise.all([
        import('@/store'),
        import('@/store/layout-preset-reset'),
      ]);
      useViewerStore.getState().resetSidebarLayout();
      forgetLayoutPreset();
    }
  } catch (err) {
    console.warn('[ext-host] sidebar layout restore on switch failed:', err);
    unapplied.push({ part: 'layout', message: errorMessage(err) });
  }
  deps.emit();
  return { unapplied };
}

/**
 * Seed a baseline flavor on first run so the Flavors dialog never opens to
 * an empty state, or make sure an existing library has an active flavor.
 * Failures are logged and swallowed: startup continues without a seed.
 */
export async function seedBaselineFlavor(flavors: FlavorService): Promise<void> {
  try {
    const existing = await flavors.list();
    if (existing.length === 0) {
      await flavors.resetToDefaults();
    } else {
      // Make sure SOMETHING is active so Capture / activate UI has
      // a target. Falls back to the first flavor if no pointer.
      const active = await flavors.getActive();
      if (!active) await flavors.activate(existing[0].id);
    }
  } catch (err) {
    console.warn('[ext-host] baseline flavor seed failed:', err);
  }
}
