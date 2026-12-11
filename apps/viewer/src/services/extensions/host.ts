/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ExtensionHostService` — viewer-side façade that composes the
 * `@ifc-lite/extensions` building blocks into a single coordinated
 * service.
 *
 *   storage       IDB-backed persistence
 *   slotRegistry  In-memory pub/sub for UI contributions
 *   dispatcher    Activation event dispatcher
 *   runtime       Per-extension sandbox lifecycle
 *   audit         Append-only audit log
 *   loader        Glue that reads storage + registers contributions
 *
 * The host service is the single object the React layer consumes via
 * `<ExtensionHostProvider>`. It exposes high-level operations
 * (install, uninstall, enable/disable, listExtensions, importBundle,
 * exportBundle, subscribeSlot) so UI code never reaches into the
 * underlying primitives directly.
 *
 * Lifecycle:
 *   1. Construct with a `BimContext`.
 *   2. Call `init()` once at app startup. It loads installed bundles,
 *      validates them, registers contributions, and fires `onStartup`.
 *   3. Call `installFromBytes(bytes, grants)` when the user imports a
 *      `.iflx` file. The capability review screen calls this after
 *      the user approves.
 *   4. Call `uninstall(id)` to remove.
 */

import {
  ActionLog,
  ActivationDispatcher,
  AuditLog,
  DEFAULT_FLAVOR_ID,
  ExtensionLoader,
  ExtensionRuntime,
  IdleMineScheduler,
  SlotRegistry,
  filterAgainstInstalled,
  parseCapabilities,
  planFromPattern,
  type ActionIntent,
  type ActionParams,
  type AuthoringPlan,
  type InstalledExtensionRecord,
  type LoadedExtensionStatus,
  type MinedPattern,
  type MineEvent,
  type RevalidationSummary,
  type RuntimeRunResult,
  type SlotContribution,
  type SlotListener,
  type TestRunSummary,
  type ValidationResult,
} from '@ifc-lite/extensions';
import type { BimContext } from '@ifc-lite/sdk';
import { IdbExtensionStorage } from './idb-storage.js';
import { IdbLogStorage } from './idb-log-storage.js';
import { createBimSandboxFactory } from './sandbox-factory.js';
import { HostRegexEvaluator } from './host-regex.js';
import { runInstalledExtensionTests, revalidateInstalledForSdk, type ExtensionTestingDeps } from './host-testing.js';
import { FlavorService } from './flavor-service.js';
import { runExtensionCommand } from './host-commands.js';
import { runExtensionExporter, type ExporterOutput } from './host-exporters.js';
import { forgetContributedFlowState, resolveFlowContributions, type ResolveFlowContributionsResult } from './host-flows.js';
import { flowRegistry } from '@/lib/flow/runner.js';
import {
  installFromBytes,
  previewBundleBytes,
  setEnabled,
  uninstall,
  type ExtensionInstallSummary,
} from './host-installer.js';

export { ExtensionInstallError } from './host-installer.js';
export type { ExtensionInstallSummary } from './host-installer.js';

export interface ExtensionHostServiceOptions {
  sdk: BimContext;
}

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

export class ExtensionHostService {
  readonly storage = new IdbExtensionStorage();
  readonly slotRegistry = new SlotRegistry();
  readonly dispatcher = new ActivationDispatcher();
  readonly audit = new AuditLog();
  readonly flavors = new FlavorService({
    // Mirror flavor lifecycle into the action log so the miner sees
    // activate/export/import patterns. Content-free — only the id.
    onLifecycle: (event, id) => {
      if (event === 'activate') this.emitAction('flavor.activate', { id: id ?? '' });
      else if (event === 'export') this.emitAction('flavor.export', {});
      else if (event === 'import') this.emitAction('flavor.import', {});
    },
  });
  readonly actionLog = new ActionLog();
  private readonly logStorage = new IdbLogStorage();
  readonly miner: IdleMineScheduler;
  readonly runtime: ExtensionRuntime;
  readonly loader: ExtensionLoader;
  /** Manifest-test `expect.regex` evaluation off the main thread (#4482) — see host-regex.ts. */
  private readonly regex = new HostRegexEvaluator();
  private suggestions: MineEvent | undefined;
  private suggestionListeners = new Set<(event: MineEvent) => void>();
  readonly sdk: BimContext;

  private initialized = false;
  private listeners = new Set<() => void>();

  constructor(opts: ExtensionHostServiceOptions) {
    this.sdk = opts.sdk;
    this.runtime = new ExtensionRuntime({
      factory: createBimSandboxFactory({ sdk: opts.sdk }),
      sdk: opts.sdk,
      // Spec defaults per RFC §02.5: 64 MiB heap, 5 s sync CPU, 1 MiB
      // stack. The sandbox enforces these via QuickJS setMemoryLimit /
      // setMaxStackSize / setInterruptHandler. Tighter dry-run budgets
      // come from `buildDryRunBudget` when the authoring loop spins up
      // a transient runtime.
      defaultLimits: {
        memoryBytes: 64 * 1024 * 1024,
        timeoutMs: 5_000,
        maxStackBytes: 1 * 1024 * 1024,
      },
    });
    this.loader = new ExtensionLoader({
      storage: this.storage,
      registry: this.slotRegistry,
      dispatcher: this.dispatcher,
    });

    this.miner = new IdleMineScheduler();
    // Pipe every logged action into the miner so the idle timer
    // re-arms as the user works. Also queue for IDB persistence so
    // the log survives reload.
    this.actionLog.subscribe((event) => {
      this.miner.push(event);
      this.logStorage.appendAction(event);
    });
    // Mirror audit events to IDB so the audit history survives a
    // reload too — otherwise "Audit log" misleads users.
    this.audit.subscribe((event) => {
      this.logStorage.appendAudit(event);
    });
    // When the miner fires, filter against currently-installed tools
    // and notify listeners. The filter call is async (it reads
    // storage); store the most recent event so late subscribers can
    // still see the latest suggestions.
    this.miner.subscribe((event) => {
      void this.handleMineEvent(event);
    });

    this.dispatcher.onActivate(async (id) => {
      const record = await this.storage.getExtension(id);
      if (!record) return;
      const grants = parseCapabilities(record.grantedCapabilities);
      if (!grants.ok) {
        console.warn(`[ext-host] Skipping activation of ${id}: invalid stored capabilities.`);
        return;
      }
      const bundle = this.loader.getBundle(id);
      try {
        await this.runtime.activate(id, grants.value, bundle);
        this.audit.append({
          kind: 'activate',
          extensionId: id,
          version: record.version,
        });
      } catch (err) {
        console.error(`[ext-host] Activation of ${id} failed:`, err);
        this.audit.append({
          kind: 'unhealthy',
          extensionId: id,
          version: record.version,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  async init(): Promise<LoadedExtensionStatus[]> {
    if (this.initialized) return [];
    // StrictMode re-invokes init() on this SAME instance after dispose() (#4505 finding C).
    this.regex.reset();
    // Only set initialized after startup succeeds — otherwise a failed
    // loadAll() / fire() leaves the service stuck and later init()
    // calls return [] without actually loading anything.
    try {
      // Hydrate logs from IDB before any new events fire so the
      // resumed seq counters start where we left off. Errors here are
      // non-fatal — we just continue with empty in-memory logs.
      try {
        const [priorActions, priorAudit] = await Promise.all([
          this.logStorage.loadActions(),
          this.logStorage.loadAudit(),
        ]);
        this.actionLog.hydrate(priorActions);
        this.miner.setEvents(priorActions);
        this.audit.hydrate(priorAudit);
      } catch (err) {
        console.warn('[ext-host] log hydration failed; starting empty:', err);
      }

      const statuses = await this.loader.loadAll();
      // Seed a baseline flavor on first run so the Flavors dialog
      // never opens to an empty state. Existing users keep whatever
      // they had — we only create the Default if the library is empty.
      try {
        const existing = await this.flavors.list();
        if (existing.length === 0) {
          await this.flavors.resetToDefaults();
        } else {
          // Make sure SOMETHING is active so Capture / activate UI has
          // a target. Falls back to the first flavor if no pointer.
          const active = await this.flavors.getActive();
          if (!active) await this.flavors.activate(existing[0].id);
        }
      } catch (err) {
        console.warn('[ext-host] baseline flavor seed failed:', err);
      }
      await this.dispatcher.fire('onStartup');
      this.initialized = true;
      this.emit();
      return statuses;
    } catch (err) {
      this.initialized = false;
      throw err;
    }
  }

  /** Inspect a `.iflx` byte string without installing it. */
  previewBundle(bytes: Uint8Array): Promise<ValidationResult<ExtensionInstallSummary>> {
    return previewBundleBytes(bytes);
  }

  /**
   * Install a previewed bundle. Delegates to the lifecycle helpers in
   * `host-installer.ts`. `grantedCapabilities` is the user-approved
   * subset of `bundle.manifest.capabilities` from the review screen.
   */
  installFromBytes(
    bytes: Uint8Array,
    grantedCapabilities: string[],
  ): Promise<LoadedExtensionStatus> {
    return installFromBytes(this.installerDeps(), bytes, grantedCapabilities);
  }

  /** Uninstall an extension and remove its bundle. */
  async uninstall(id: string): Promise<void> {
    await uninstall(this.installerDeps(), id);
    forgetContributedFlowState(id);
  }

  /** Enable/disable without uninstalling. */
  setEnabled(id: string, enabled: boolean): Promise<void> {
    return setEnabled(this.installerDeps(), id, enabled);
  }

  /** Bundle the host primitives the installer needs. */
  private installerDeps() {
    return {
      storage: this.storage,
      runtime: this.runtime,
      loader: this.loader,
      dispatcher: this.dispatcher,
      audit: this.audit,
      emitAction: <K extends ActionIntent>(intent: K, params: ActionParams[K]) => this.emitAction(intent, params),
      emit: () => this.emit(),
    };
  }

  /**
   * Dispatch an extension command. Resolves `extensionId`, activates it
   * if needed, loads the handler source from the bundle, wraps it,
   * injects `__ifclite_ctx__`, and runs.
   *
   * Implementation lives in `host-commands.ts` — this method is a
   * thin delegator that injects the host's primitives.
   *
   * `extensionId` is required, for the same reason as `runExporter`:
   * command ids are namespaced only by convention, so more than one
   * installed extension can declare the same id. Every UI slot that
   * surfaces a command renders one entry per `SlotContribution` and has
   * that contribution's `extensionId` in hand; without it this would fall
   * back to "first enabled extension that declares the id" and could run
   * the wrong handler.
   */
  runCommand(commandId: string, extensionId: string, args?: Record<string, unknown>, isCurrent?: () => boolean): Promise<RuntimeRunResult | undefined> {
    return runExtensionCommand(
      {
        storage: this.storage,
        loader: this.loader,
        runtime: this.runtime,
        dispatcher: this.dispatcher,
        sdk: this.sdk,
        isCurrent,
      },
      commandId,
      extensionId, args,
    );
  }

  /**
   * Run an extension-contributed exporter and hand back its bytes.
   *
   * The `exportMenu` counterpart of `runCommand`. Implementation lives in
   * `host-exporters.ts`; this method just injects the host's primitives.
   *
   * `extensionId` is required: the `exportMenu` slot can hold same-id
   * exporter contributions from more than one installed extension (one
   * button per `SlotContribution`), and without the owner id this would
   * fall back to "first enabled extension that declares the id", which can
   * run the wrong handler.
   */
  runExporter(exporterId: string, extensionId: string): Promise<ExporterOutput> {
    return runExtensionExporter(
      {
        storage: this.storage,
        loader: this.loader,
        runtime: this.runtime,
        dispatcher: this.dispatcher,
        sdk: this.sdk,
      },
      exporterId,
      extensionId,
    );
  }

  /** Read the current install state (storage snapshot). */
  async listInstalled(): Promise<InstalledExtensionRecord[]> {
    return this.storage.listExtensions();
  }

  /**
   * Resolve every extension-contributed flow graph (`contributes.flows`,
   * #5167). Implementation lives in `host-flows.ts`; this method injects
   * the loader and the standard flow node registry `validateFlowWiring`
   * needs.
   */
  async listContributedFlows(): Promise<ResolveFlowContributionsResult> {
    const records = await this.storage.listExtensions();
    return resolveFlowContributions({ loader: this.loader }, records, flowRegistry());
  }

  /** Subscribe to a slot. Forwards to the underlying registry. */
  subscribeSlot<T = unknown>(slot: string, listener: SlotListener<T>): () => void {
    return this.slotRegistry.subscribe(slot, listener);
  }

  getSlotContributions<T = unknown>(slot: string): SlotContribution<T>[] {
    return this.slotRegistry.getAll<T>(slot);
  }

  /** Subscribe to "anything changed" pulses for UI state. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Log a user-level action. Viewer slices call this from their
   * reducers / sagas so the action log mirrors the user's intents
   * for the pattern miner.
   *
   * Content-free metadata only — see `ActionParams` for the schema.
   */
  emitAction<K extends ActionIntent>(intent: K, params: ActionParams[K]): void {
    this.actionLog.append({ intent, params });
  }

  /** Subscribe to mine results (already filtered against installs). */
  onSuggestions(listener: (event: MineEvent) => void): () => void {
    this.suggestionListeners.add(listener);
    // Surface the most recent event immediately so late subscribers
    // (panels that mount after a mine fired) don't miss it.
    if (this.suggestions) {
      try {
        listener(this.suggestions);
      } catch (err) {
        console.error('[ext-host] Suggestion listener threw on replay:', err);
      }
    }
    return () => {
      this.suggestionListeners.delete(listener);
    };
  }

  /** Read the last mine result, if any. */
  getSuggestions(): MineEvent | undefined {
    return this.suggestions;
  }

  /** Wipe the IDB-persisted action log. Pairs with `actionLog.clear()`. */
  async clearPersistedActionLog(): Promise<void> {
    await this.logStorage.clearActions();
  }

  /** Wipe the IDB-persisted audit log. Pairs with `audit.clear()`. */
  async clearPersistedAuditLog(): Promise<void> {
    await this.logStorage.clearAudit();
  }

  /**
   * Build an `AuthoringPlan` stub from a mined pattern. The UI hands
   * the stub off to the chat panel as the seed for an authoring turn.
   */
  acceptSuggestion(pattern: MinedPattern): AuthoringPlan {
    return planFromPattern(pattern);
  }

  private testingDeps(): ExtensionTestingDeps {
    return { storage: this.storage, loader: this.loader, runtime: this.runtime, evaluateRegex: this.regex.evaluate };
  }

  /** Run an installed extension's declared tests against its bundle — see host-testing.ts. */
  runTests(id: string): Promise<TestRunSummary> {
    return runInstalledExtensionTests(this.testingDeps(), id);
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
  async switchFlavor(targetId: string): Promise<FlavorSwitchOutcome> {
    const unapplied: UnappliedFlavorPart[] = [];
    const flavors = await this.flavors.list();
    const target = flavors.find((f) => f.id === targetId);
    if (!target) throw new Error(`Unknown flavor: ${targetId}`);
    const records = await this.storage.listExtensions();
    const installed = records.map((r) => ({ id: r.id, enabled: r.enabled }));

    const result = await this.flavors.switchTo(target, installed, {
      setEnabled: async (id, enabled) => {
        await this.setEnabled(id, enabled);
      },
      deactivate: async (id) => {
        await this.runtime.deactivate(id);
        await this.loader.unload(id);
      },
      reload: async (id) => {
        const status = await this.loader.load(id);
        return !!status?.ok;
      },
      setActiveFlavor: async (id) => {
        await this.flavors.activate(id);
      },
      // Lets the switcher tell a refused pointer write that would have changed
      // nothing — re-applying the flavor that is already active — from one
      // that would have moved the pointer. Without it every refusal undoes the
      // extension toggles that landed and throws below, skipping the lens,
      // clash and sidebar restores.
      readActiveFlavor: () => this.flavors.activeId(),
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
    this.emit();
    return { unapplied };
  }

  /** Re-run every installed extension's tests against the supplied SDK version — see host-testing.ts. */
  revalidateForSdk(sdkVersion: string): Promise<RevalidationSummary> {
    return revalidateInstalledForSdk(this.testingDeps(), sdkVersion);
  }

  /** Tear down everything. Called on flavor switch / sign-out. */
  async dispose(): Promise<void> {
    this.miner.dispose();
    this.regex.dispose();
    this.suggestionListeners.clear();
    this.suggestions = undefined;
    // Flush debounced log writes before teardown so events from the
    // last ~250 ms aren't lost and the debounce timers don't leak.
    await this.logStorage.flush();
    await this.runtime.disposeAll();
    for (const id of this.dispatcher.listExtensions()) {
      this.dispatcher.unregister(id);
    }
    this.slotRegistry.clear();
    this.listeners.clear();
    this.initialized = false;
  }

  private async handleMineEvent(event: MineEvent): Promise<void> {
    let filtered = event.patterns;
    try {
      const installed = await this.storage.listExtensions();
      filtered = filterAgainstInstalled(
        event.patterns,
        installed.map((ext) => ({
          id: ext.id,
          grantedCapabilities: ext.grantedCapabilities,
        })),
      );
    } catch (err) {
      // If storage fails we still surface the unfiltered patterns —
      // worst case the user sees a "you already have this" duplicate.
      console.warn('[ext-host] filterAgainstInstalled failed; surfacing raw patterns:', err);
    }
    const next: MineEvent = { ...event, patterns: filtered };
    this.suggestions = next;
    for (const listener of this.suggestionListeners) {
      try {
        listener(next);
      } catch (err) {
        console.error('[ext-host] Suggestion listener threw:', err);
      }
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
