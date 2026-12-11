/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `FlavorService` — viewer-side façade for the flavor library.
 *
 * Defaults to the IDB-backed storage adapter so flavors persist across
 * reloads. Tests can pass `InMemoryFlavorStorage` via options. The
 * service owns the active-flavor pointer, list/CRUD, switch logic,
 * and snapshot management.
 *
 * Spec: docs/architecture/ai-customization/05-flavors-and-sharing.md.
 */

import {
  activeFlavorPointer,
  activeFlavorPointerAlreadyStored,
  DEFAULT_FLAVOR_ID,
  flavorImportedId,
  packFlavor,
  switchFlavor,
  unpackFlavor,
  validateFlavor,
  type Flavor,
  type FlavorExtensionState,
  type FlavorStorage,
  type FlavorSwitcherCallbacks,
  type FlavorSwitchResult,
  type UnpackedFlavor,
} from '@ifc-lite/extensions';
import { IdbFlavorStorage, isAtomicFlavorStorage, serializeByKey } from './idb-flavor-storage.js';
import {
  DEFAULT_FLAVOR_DESCRIPTION,
  DEFAULT_FLAVOR_NAME,
} from './default-flavor-metadata.js';

export interface FlavorServiceOptions {
  storage?: FlavorStorage;
  /**
   * Optional callback the service fires on every lifecycle event
   * (activate, export, import) so the host can mirror them into the
   * action log for the pattern miner. Content-free: the callback
   * only sees the flavor id, never any flavor data.
   */
  onLifecycle?: (event: 'activate' | 'export' | 'import', id?: string) => void;
}

export class FlavorService {
  private readonly storage: FlavorStorage;
  private readonly onLifecycle?: FlavorServiceOptions['onLifecycle'];
  private listeners = new Set<() => void>();

  constructor(opts: FlavorServiceOptions = {}) {
    this.storage = opts.storage ?? new IdbFlavorStorage();
    this.onLifecycle = opts.onLifecycle;
  }

  async list(): Promise<Flavor[]> {
    return this.storage.listFlavors();
  }

  async getActive(): Promise<Flavor | undefined> {
    const id = await this.storage.getActiveId();
    return id ? this.storage.getFlavor(id) : undefined;
  }

  /**
   * The persisted active-flavor pointer, without loading the flavor behind it.
   * `getActive` answers `undefined` both for "no pointer" and for "the pointer
   * names a flavor that is gone"; a caller comparing against the value a
   * pointer write would store needs the pointer itself.
   */
  async activeId(): Promise<string | undefined> {
    return this.storage.getActiveId();
  }

  private async writeGuarded(flavor: Flavor, reason: string | undefined, guard?: (current: Flavor | undefined) => void): Promise<void> {
    if (isAtomicFlavorStorage(this.storage)) {
      await this.storage.mutateFlavor(flavor.id, (cur) => { guard?.(cur); return flavor; }, reason);
      return;
    }
    await serializeByKey(this.storage, flavor.id, async () => { if (guard) guard(await this.storage.getFlavor(flavor.id)); await this.storage.putFlavor(flavor, reason); });
  }

  async put(flavor: Flavor, reason?: string, guard?: (current: Flavor | undefined) => void): Promise<void> {
    await this.writeGuarded(flavor, reason, guard);
    this.emit();
  }

  /** Atomically read, transform, and persist under the storage lock/transaction so concurrent writers never clobber updates; return `null` from `transform` for no-op updates. */
  async update(id: string, transform: (current: Flavor) => Flavor | null, reason?: string): Promise<Flavor | undefined> {
    if (isAtomicFlavorStorage(this.storage)) {
      const { flavor, changed } = await this.storage.mutateFlavor(id, (cur) => (cur ? transform(cur) : undefined), reason);
      if (changed) this.emit();
      return flavor;
    }
    let changed = false;
    const result = await serializeByKey(this.storage, id, async () => {
      const current = await this.storage.getFlavor(id);
      if (!current) return undefined;
      const next = transform(current);
      if (!next) return current;
      await this.storage.putFlavor(next, reason);
      changed = true;
      return next;
    });
    if (changed) this.emit();
    return result;
  }

  async delete(id: string, guard?: (current: Flavor | undefined) => void): Promise<void> {
    if (isAtomicFlavorStorage(this.storage)) await this.storage.deleteFlavorIf(id, guard);
    else await serializeByKey(this.storage, id, async () => { if (guard) guard(await this.storage.getFlavor(id)); await this.storage.deleteFlavor(id); });
    this.emit();
  }

  async activate(id: string | undefined): Promise<void> {
    await this.storage.setActiveId(id);
    if (id) this.onLifecycle?.('activate', id);
    this.emit();
  }

  /**
   * Switch to a target flavor, enabling its extension list and
   * disabling anything the prior flavor had that this one doesn't.
   * Callers wire the `callbacks` to their extension loader/runtime.
   */
  async switchTo(
    target: Flavor,
    installed: readonly FlavorExtensionState[],
    callbacks: FlavorSwitcherCallbacks,
  ): Promise<FlavorSwitchResult> {
    const current = await this.getActive();
    const result = await switchFlavor({
      target,
      installed,
      current,
      callbacks,
    });
    // Always emit — even on failure the rollback ran and the in-memory
    // extension state likely moved. The UI needs to refresh either way.
    this.emit();
    return result;
  }

  /** Serialise the active (or named) flavor to a `.iflv` byte array. */
  async exportFlavor(id?: string, summary?: string): Promise<Uint8Array> {
    const flavorId = id ?? (await this.storage.getActiveId());
    if (!flavorId) throw new Error('No active flavor to export.');
    const flavor = await this.storage.getFlavor(flavorId);
    if (!flavor) throw new Error(`Unknown flavor: ${flavorId}`);
    const bytes = packFlavor(flavor, { summary });
    this.onLifecycle?.('export', flavorId);
    return bytes;
  }

  /** Parse + validate a `.iflv` byte array. Does NOT install. */
  async preview(bytes: Uint8Array): Promise<UnpackedFlavor> {
    const result = unpackFlavor(bytes);
    if (!result.ok) {
      throw new Error(
        `Flavor did not unpack: ${result.errors[0]?.message ?? 'unknown error'}`,
      );
    }
    return result.value;
  }

  /** Save a previewed flavor, optionally as a new id. */
  async importFlavor(
    unpacked: UnpackedFlavor,
    opts: { strategy?: 'replace' | 'save-as-new'; newId?: string; guard?: (current: Flavor | undefined) => void } = {},
  ): Promise<Flavor> {
    let candidate: unknown = unpacked.flavor;
    if (opts.strategy === 'save-as-new') {
      const base = candidate && typeof candidate === 'object' ? (candidate as Record<string, unknown>) : {};
      const existingId = typeof base.id === 'string' ? base.id : '';
      candidate = {
        ...base,
        id: opts.newId ?? flavorImportedId(existingId),
        updatedAt: new Date().toISOString(),
      };
    }
    const validated = validateFlavor(candidate);
    if (!validated.ok) {
      throw new Error(
        `Imported flavor did not validate: ${validated.errors[0]?.message ?? 'unknown'}`,
      );
    }
    const flavor = validated.value;
    await this.writeGuarded(flavor, 'imported', opts.guard);
    this.onLifecycle?.('import', flavor.id);
    this.emit();
    return flavor;
  }

  /** Reset to a clean baseline flavor. */
  async resetToDefaults(): Promise<Flavor> {
    const id = DEFAULT_FLAVOR_ID;
    const now = new Date().toISOString();
    const flavor: Flavor = {
      schemaVersion: 1,
      id,
      name: DEFAULT_FLAVOR_NAME,
      description: DEFAULT_FLAVOR_DESCRIPTION,
      createdAt: now,
      updatedAt: now,
      extensions: [],
      lenses: [],
      savedQueries: [],
      keybindings: [],
      layout: { state: {} },
      settings: {},
    };
    await this.writeGuarded(flavor, 'reset to defaults');
    // A refused pointer write that would have stored exactly what is stored
    // already changed nothing, so it must not fail the reset. Resetting when
    // the default flavor is already active — the common case, since the reset
    // button is the way back from anything — writes the pointer it already
    // holds: the baseline flavor above landed and the pointer names it, so
    // storage is exactly what a successful reset leaves behind.
    //
    // `activeFlavorPointer` builds the value handed to `setActiveId`, and
    // `activeFlavorPointerAlreadyStored` — the one comparison, shared with the
    // switcher — compares through that same value, so what is compared is what
    // would have been written.
    const activeId = activeFlavorPointer(flavor);
    try {
      await this.storage.setActiveId(activeId);
    } catch (err) {
      const stored = await activeFlavorPointerAlreadyStored(
        () => this.storage.getActiveId(),
        activeId,
      );
      if (!stored) throw err;
    }
    this.emit();
    return flavor;
  }

  /** Subscribe to flavor changes. Returns unsubscribe. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}
