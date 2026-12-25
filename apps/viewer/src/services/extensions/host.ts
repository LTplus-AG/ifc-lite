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
  ExtensionLoader,
  IdleMineScheduler,
  SlotRegistry,
  planFromPattern,
  type ExtensionRuntime,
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
import { activateStoredExtension, createHostRuntime } from './host-runtime.js';
import { hydrateHostLogs, persistHostLogs, type HostLogDeps } from './host-logs.js';
import { seedBaselineFlavor, switchFlavor, type FlavorSwitchOutcome } from './host-flavor-switch.js';
import { HostSuggestionFeed } from './host-suggestions.js';

export { ExtensionInstallError } from './host-installer.js';
export type { ExtensionInstallSummary } from './host-installer.js';

export interface ExtensionHostServiceOptions {
  sdk: BimContext;
}

export type { FlavorSwitchOutcome, UnappliedFlavorPart } from './host-flavor-switch.js';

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
  private readonly suggestionFeed = new HostSuggestionFeed(() => this.storage.listExtensions());
  readonly sdk: BimContext;

  private initialized = false;
  private initializing: Promise<LoadedExtensionStatus[]> | null = null;
  private disposing: Promise<void> | null = null;
  private generation = 0;
  private stopLogPersistence: (() => void) | null = null;
  private listeners = new Set<() => void>();
  private readonly onMine = (event: MineEvent): void => { void this.suggestionFeed.handle(event); };

  constructor(opts: ExtensionHostServiceOptions) {
    this.sdk = opts.sdk;
    this.runtime = createHostRuntime(opts.sdk);
    this.loader = new ExtensionLoader({ storage: this.storage, registry: this.slotRegistry, dispatcher: this.dispatcher });
    this.miner = new IdleMineScheduler();
    this.stopLogPersistence = persistHostLogs(this.logDeps());
    this.miner.subscribe(this.onMine);
    this.dispatcher.onActivate((id) => activateStoredExtension({ storage: this.storage, loader: this.loader, runtime: this.runtime, audit: this.audit }, id));
  }

  async init(): Promise<LoadedExtensionStatus[]> {
    const gen = this.generation;
    // Wait for any in-flight teardown before checking `initialized` (#15240).
    while (this.disposing) await this.disposing.catch(() => { /* swallow-ok: dispose() surfaced its error to its caller */ });
    if (this.generation !== gen) return [];
    if (this.initialized) return [];
    if (this.initializing) return this.initializing;
    // StrictMode re-invokes init() on this SAME instance after dispose() (#4505 finding C).
    this.regex.reset();
    this.stopLogPersistence ??= persistHostLogs(this.logDeps());
    this.miner.subscribe(this.onMine);
    const run = (async (): Promise<LoadedExtensionStatus[]> => {
      try {
        await hydrateHostLogs(this.logDeps());
        if (this.generation !== gen) return [];
        const statuses = await this.loader.loadAll();
        if (this.generation !== gen) return [];
        await seedBaselineFlavor(this.flavors);
        if (this.generation !== gen) return [];
        await this.dispatcher.fire('onStartup');
        if (this.generation !== gen) return [];
        this.initialized = true;
        this.emit();
        return statuses;
      } catch (err) { this.initialized = false; throw err; }
    })();
    const tracked: Promise<LoadedExtensionStatus[]> = run.finally(() => { if (this.initializing === tracked) this.initializing = null; });
    this.initializing = tracked;
    return tracked;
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

  /** The logs and their IDB mirror, for host-logs.ts. */
  private logDeps(): HostLogDeps {
    return { actionLog: this.actionLog, audit: this.audit, miner: this.miner, logStorage: this.logStorage };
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
    return this.suggestionFeed.subscribe(listener);
  }

  /** Read the last mine result, if any. */
  getSuggestions(): MineEvent | undefined {
    return this.suggestionFeed.get();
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
   * Switch to the named flavor — see `switchFlavor` in host-flavor-switch.ts.
   * A failed extension/pointer switch throws; refused saved-state restores
   * come back in `unapplied` (#3002).
   */
  switchFlavor(targetId: string): Promise<FlavorSwitchOutcome> {
    return switchFlavor({
      flavors: this.flavors,
      storage: this.storage,
      runtime: this.runtime,
      loader: this.loader,
      setEnabled: (id, enabled) => this.setEnabled(id, enabled),
      emit: () => this.emit(),
    }, targetId);
  }

  /** Re-run every installed extension's tests against the supplied SDK version — see host-testing.ts. */
  revalidateForSdk(sdkVersion: string): Promise<RevalidationSummary> {
    return revalidateInstalledForSdk(this.testingDeps(), sdkVersion);
  }

  /** Tear down everything. Called on flavor switch / sign-out. */
  dispose(): Promise<void> {
    this.generation += 1;
    // Clear listeners and detach log subscribers synchronously so remount listeners survive and late events cannot re-arm timers (#15240).
    this.listeners.clear();
    this.stopLogPersistence?.();
    this.stopLogPersistence = null;
    this.miner.dispose();
    this.regex.dispose();
    this.suggestionFeed.clear();
    if (this.disposing) return this.disposing;
    const activeInit = this.initializing;
    const pending = (async () => {
      try {
        if (activeInit) await activeInit.catch(() => { /* swallow-ok: init() surfaced its error to its caller */ });
        // Flush debounced log writes (~250 ms window) before teardown so entries aren't lost.
        await this.logStorage.flush();
        await this.runtime.disposeAll();
      } finally {
        for (const id of this.dispatcher.listExtensions()) this.dispatcher.unregister(id);
        this.slotRegistry.clear();
      }
    })();
    const tracked: Promise<void> = pending.finally(() => {
      this.initialized = false;
      if (this.disposing === tracked) this.disposing = null;
    });
    this.disposing = tracked;
    return tracked;
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
