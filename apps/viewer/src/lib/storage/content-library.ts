/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { contentFailure, readContentRows, readDocumentRevisions, writeContent, type ContentFailure, type ContentRow } from './content-database.js';
import { sameReportEvidence } from '../flow/report-provenance.js';
import { migrateContent, LegacyMigrationFailure, type ContentDefinition } from './content-migration.js';
import type { ContentKind } from './content-kinds.js';

type ContentSaveState = 'saving' | 'saved' | ContentFailure;
export interface ContentStatus {
  phase: 'loading' | 'ready' | 'unavailable';
  recovered: boolean;
  items: Record<string, ContentSaveState>;
}
/** A transient own-import receipt; stagedPayload is never written to IndexedDB. */
export interface ContentCommitReceipt extends ContentRow { stagedPayload?: unknown }
// IDs come from imported files; own properties must also handle __proto__ safely.
const copyItemStatus = (items?: ContentStatus['items']): ContentStatus['items'] => Object.assign(Object.create(null), items);
export const initialContentStatus = (): ContentStatus => ({ phase: 'loading', recovered: false, items: copyItemStatus() });

export interface ContentLibraryOptions {
  /** Whether `activateContentLibraries()` (and post-boot creation) should initialize automatically. Default true. */
  autoActivate?: boolean;
  /** Optional custom activation hook (e.g. BCF outbox recovery or lazy validator load). */
  onActivate?: () => Promise<unknown>;
  /** Optional custom refresh hook (e.g. ensure lazy validator is loaded before refresh). */
  onRefresh?: () => Promise<unknown>;
  /** Optional custom restore hook (e.g. ensure lazy validator is loaded before restore). */
  onRestore?: () => Promise<boolean>;
}

interface RegisteredContentController {
  kind: ContentKind;
  autoActivate: boolean;
  activate: () => Promise<unknown>;
  refresh: () => Promise<unknown>;
  restore: () => Promise<boolean>;
}

const controllers = new Set<RegisteredContentController>();
let contentLibrariesActivated = false;

function registerContentController(controller: RegisteredContentController): void {
  controllers.add(controller);
  if (contentLibrariesActivated && controller.autoActivate) {
    queueMicrotask(() => {
      void controller.activate().catch((error: unknown) =>
        console.warn(`[User content] Lazy library activation failed for ${controller.kind}:`, error));
    });
  }
}

/** Reread every library controller created so far from IndexedDB, without naming each kind (#7370). */
export function restoreContentLibraries(): Promise<boolean[]> {
  return Promise.all([...controllers].map(controller => controller.restore()));
}

/**
 * Mark user-content boot active: initialize every auto-activating controller
 * already registered and ensure any lazy feature library created later
 * initializes as soon as its module loads.
 */
export function activateContentLibraries(): Promise<unknown[]> {
  contentLibrariesActivated = true;
  return Promise.all([...controllers].filter(c => c.autoActivate).map(c =>
    c.activate().catch((error: unknown) => {
      console.warn(`[User content] Library activation failed for ${c.kind}:`, error);
      return false;
    }),
  ));
}

/** Refresh loaded library controllers (all kinds, or one specific kind). */
export function refreshLoadedContentLibraries(kind?: ContentKind): Promise<unknown[]> {
  const targets = kind ? [...controllers].filter(c => c.kind === kind) : [...controllers];
  return Promise.all(targets.map(c =>
    c.refresh().catch((error: unknown) => {
      console.warn(`[User content] Library refresh failed for ${c.kind}:`, error);
      return false;
    }),
  ));
}

/** One controller per store slice: edits stay visible before hydration and on refusal.
 * Per-item queues prevent old commits clearing newer drafts; transactions check other tabs. */
export function createContentLibrary<T extends { id: string }>(definition: ContentDefinition<T>,
  read: () => T[], publish: (entries: T[], status: ContentStatus) => void, options?: ContentLibraryOptions) {
  let status = initialContentStatus();
  let opening: Promise<boolean> | null = null;
  const revisions = new Map<string, number>();
  const dirty = new Map<string, T | null>();
  const queues = new Map<string, Promise<boolean>>();
  const generations = new Map<string, number>();
  // Optional native deletion authority stays with refused tombstones for explicit Retry.
  const deletionGuards = new Map<string, { check: () => boolean | Promise<boolean>; original: T | undefined; replacement?: T }>();
  // Revoked deletions retain recovery evidence, never writable tombstones or approval.
  const cancelledDeletions = new Map<string, { generation: number; original: T | undefined }>();
  let editGeneration = 0;
  const emit = () => publish(read(), { ...status, items: copyItemStatus(status.items) });
  const change = (id: string, entry: T | null) => {
    const current = read();
    const entries = entry ? current.map(value => value.id === id ? entry : value) : current.filter(value => value.id !== id);
    if (entry && !current.some(value => value.id === id)) entries.push(entry);
    publish(entries, { ...status, items: copyItemStatus(status.items) });
  };
  const load = async (): Promise<boolean> => {
    try {
      const recovered = await migrateContent(definition);
      const rows = await readContentRows(definition.kind);
      const entries = new Map<string, T>();
      for (const row of rows) {
        if (row.revision < (revisions.get(row.id) ?? 0)) {
          const current = read().find(entry => entry.id === row.id);
          if (current) entries.set(current.id, current);
          continue;
        }
        if (dirty.has(row.id) && revisions.has(row.id)) {
          if (row.revision !== revisions.get(row.id)) status.items[row.id] = 'conflict';
          continue;
        }
        revisions.set(row.id, row.revision);
        if (status.items[row.id] && !dirty.has(row.id)) status.items[row.id] = 'saved';
        if (row.deleted) continue;
        const entry = definition.decode(row.payload);
        if (!entry) throw new Error('Stored user content failed validation; original preserved');
        entries.set(entry.id, entry);
      }
      for (const entry of read()) if (dirty.has(entry.id)) entries.set(entry.id, entry);
      for (const [id, entry] of dirty) { if (entry) entries.set(id, entry); else entries.delete(id); }
      status = { ...status, phase: 'ready', recovered };
      publish([...entries.values()], { ...status, items: copyItemStatus(status.items) });
      return true;
    } catch (error) {
      const reason = contentFailure(error);
      status = { ...status, phase: 'unavailable' };
      if (error instanceof LegacyMigrationFailure) {
        const entries = new Map(read().map(entry => [entry.id, entry]));
        for (const raw of error.entries) {
          const entry = definition.decode(raw);
          if (entry && !dirty.has(entry.id)) { entries.set(entry.id, entry); status.items[entry.id] = reason; }
        }
        publish([...entries.values()], { ...status, items: copyItemStatus(status.items) });
      } else emit();
      return false;
    }
  };
  const initialize = (): Promise<boolean> => {
    if (status.phase === 'ready') return Promise.resolve(true);
    if (opening) return opening;
    status = { ...status, phase: 'loading' }; emit();
    opening = load().finally(() => { opening = null; });
    return opening;
  };
  const stage = (id: string, entry: T | null, reason: ContentFailure = 'unavailable'): void => {
    editGeneration++;
    cancelledDeletions.delete(id);
    deletionGuards.delete(id);
    if (!revisions.has(id)) revisions.set(id, 0);
    generations.set(id, (generations.get(id) ?? 0) + 1);
    dirty.set(id, entry === null ? null : structuredClone(entry));
    status.items[id] = reason; change(id, entry);
  };
  const portableEntry = (value: T | null): T | null => {
    try {
      // Capture the portable JSON contract once per item, not the entire library.
      // Undefined optional fields remain omitted exactly as in existing exports.
      return value === null ? null : definition.decode(JSON.parse(JSON.stringify(value)));
    } catch (error) {
      console.warn('[User content] Invalid draft remains in memory', error);
      return null;
    }
  };
  const put = (id: string, value: T | null, beforeWrite?: () => boolean | Promise<boolean>): Promise<boolean> => {
    const entry = portableEntry(value);
    if (value !== null && !entry) { stage(id, value, 'invalid'); return Promise.resolve(false); }
    editGeneration++;
    cancelledDeletions.delete(id);
    if (!revisions.has(id)) revisions.set(id, 0);
    const generation = (generations.get(id) ?? 0) + 1;
    generations.set(id, generation);
    if (beforeWrite && value === null) {
      const prior = deletionGuards.get(id);
      const original = prior?.replacement ?? prior?.original ?? read().find(entry => entry.id === id);
      deletionGuards.set(id, { check: beforeWrite, original, replacement: prior?.replacement });
      status.items[id] = 'saving'; emit();
    } else {
      deletionGuards.delete(id);
      dirty.set(id, value); status.items[id] = 'saving'; change(id, value);
    }
    const previous = queues.get(id) ?? Promise.resolve(true);
    const restoreRefusedDeletion = () => {
      if (generations.get(id) !== generation) return;
      const authority = deletionGuards.get(id);
      const original = authority?.replacement ?? authority?.original;
      deletionGuards.delete(id);
      if (dirty.get(id) === null) dirty.delete(id);
      status.items[id] = 'conflict';
      if (original && !read().some(entry => entry.id === id)) change(id, original);
      else emit();
    };
    let reviewedDocuments: Awaited<ReturnType<typeof readDocumentRevisions>> | undefined;
    const deletionAllowed = async (): Promise<boolean> => {
      const authority = deletionGuards.get(id);
      if (beforeWrite && (!authority || authority.check !== beforeWrite || generations.get(id) !== generation)) return false;
      // Restore the actual own-import replacement before checking source identity.
      if (authority?.replacement && generations.get(id) === generation) change(id, authority.replacement);
      // Capture the durable library before the callback rechecks its reviewed dependencies.
      // The write transaction compares these revisions before it can commit the tombstone.
      if (beforeWrite && definition.kind === 'clashReports') {
        try { reviewedDocuments = await readDocumentRevisions(); }
        catch (error) {
          console.warn('[User content] Could not check Documents before report deletion:', error);
          restoreRefusedDeletion();
          return false;
        }
      }
      const permitted = !beforeWrite || await beforeWrite();
      // The callback can synchronously revoke itself or stage a newer draft.
      if (permitted && !authority?.replacement && (!beforeWrite
        || (deletionGuards.get(id) === authority && generations.get(id) === generation))) return true;
      // A newer native draft owns its own generation; never restore over it.
      restoreRefusedDeletion();
      return false;
    };
    const pending = previous.then(async (succeeded) => {
      if (!(await initialize()) || (!succeeded && queues.has(id))) {
        if (generations.get(id) === generation) {
          if (beforeWrite && dirty.get(id) !== null) deletionGuards.delete(id);
          status.items[id] = status.items[id] === 'saving' ? 'unavailable' : status.items[id]; emit();
        }
        return false;
      }
      if (beforeWrite && value === null) {
        if (!(await deletionAllowed())) return false;
        dirty.set(id, value); change(id, value);
      }
      const expected = revisions.get(id) ?? 0;
      let result = await writeContent(definition.kind, id, entry, expected, reviewedDocuments);
      if (!result.ok && result.documentsChanged) { restoreRefusedDeletion(); return false; }
      // Only an own commit receipt can advance a dirty row's expected revision.
      // Retry once with its latest reference-merged draft, never the stale snapshot.
      const acknowledged = revisions.get(id) ?? 0;
      if (!result.ok && result.reason === 'conflict' && acknowledged > expected && generations.get(id) === generation) {
        if (!dirty.has(id)) result = { ok: true, revision: acknowledged };
        else {
          const draft = dirty.get(id);
          if (draft === undefined) return false;
          // #7245: an own receipt advances CAS, never deletion approval.
          if (draft === null && !(await deletionAllowed())) return false;
          const latest = portableEntry(draft);
          if (draft !== null && !latest) { stage(id, draft, 'invalid'); return false; }
          result = await writeContent(definition.kind, id, latest, acknowledged, reviewedDocuments);
          if (!result.ok && result.documentsChanged) { restoreRefusedDeletion(); return false; }
        }
      }
      if (result.ok) revisions.set(id, result.revision);
      if (generations.get(id) === generation) {
        status.items[id] = result.ok ? 'saved' : result.reason;
        if (result.ok) { dirty.delete(id); deletionGuards.delete(id); }
        emit();
      }
      return result.ok;
    });
    queues.set(id, pending);
    void pending.finally(() => { if (queues.get(id) === pending) queues.delete(id); });
    return pending;
  };
  const recoverCancelledDeletion = async (id: string, generation: number): Promise<boolean> => {
    const recovery = cancelledDeletions.get(id);
    if (!recovery || recovery.generation !== generation) return false;
    try {
      await queues.get(id);
      const rows = await readContentRows(definition.kind);
      // A newer local draft or owner always wins over this asynchronous read.
      if (cancelledDeletions.get(id) !== recovery || generations.get(id) !== generation
        || dirty.has(id) || deletionGuards.has(id)) return false;
      const row = rows.find(entry => entry.id === id);
      if (row && row.revision < (revisions.get(id) ?? 0)) return false;
      const entry = row && !row.deleted ? definition.decode(row.payload) : null;
      if (row && !row.deleted && !entry) throw new Error('Cancelled deletion source is unreadable');
      if (row) revisions.set(id, row.revision);
      cancelledDeletions.delete(id);
      status.items[id] = 'saved'; change(id, entry);
      return true;
    } catch (error) {
      const reason = contentFailure(error);
      if (cancelledDeletions.get(id) === recovery && generations.get(id) === generation) {
        status.items[id] = reason; emit();
      }
      return false;
    }
  };
  // Revoke only this mounted review's tombstone; never flush unrelated drafts.
  const cancelDeletion = (id: string, check: () => boolean | Promise<boolean>): Promise<boolean> => {
    const authority = deletionGuards.get(id);
    if (!authority || authority.check !== check || dirty.get(id) !== null) return Promise.resolve(false);
    const generation = (generations.get(id) ?? 0) + 1;
    generations.set(id, generation); editGeneration++;
    cancelledDeletions.set(id, { generation, original: authority.replacement ?? authority.original });
    deletionGuards.delete(id); dirty.delete(id);
    return recoverCancelledDeletion(id, generation);
  };
  const retry = async (): Promise<boolean> => {
    await Promise.all(queues.values());
    if (!(await initialize())) return false;
    const results = await Promise.all([
      ...[...cancelledDeletions].map(([id, recovery]) => recoverCancelledDeletion(id, recovery.generation)),
      ...[...dirty].map(([id, entry]) => put(id, entry, deletionGuards.get(id)?.check)),
    ]);
    return results.every(Boolean);
  };
  const refresh = async (committed: readonly ContentCommitReceipt[] = []): Promise<boolean> => {
    // Only receipts from this tab's completed import may acknowledge its drafts.
    // Newer edits stay dirty, but can save against this tab's acknowledged commit.
    for (const row of committed) {
      if (row.kind !== definition.kind || !dirty.has(row.id) || row.revision < (revisions.get(row.id) ?? 0)) continue;
      revisions.set(row.id, row.revision);
      const current = dirty.get(row.id), committedEntry = definition.decode(row.payload);
      const authority = deletionGuards.get(row.id);
      if (current === null && authority && !row.deleted && committedEntry
        && (authority.replacement || !sameReportEvidence(authority.original, committedEntry))) {
        // #7245: an import can replace a source hidden by a pending tombstone.
        authority.replacement = committedEntry;
      }
      if (current && row.stagedPayload !== undefined && committedEntry && definition.mergeCommitted) {
        const merged = definition.mergeCommitted(current, row.stagedPayload, committedEntry);
        dirty.set(row.id, merged); change(row.id, merged);
      }
      if (!sameReportEvidence(dirty.get(row.id), row.deleted ? null : row.payload)) continue;
      dirty.delete(row.id); deletionGuards.delete(row.id); status.items[row.id] = 'saved';
    }
    if (committed.length) emit();
    // Never let another tab replace dirty drafts or their expected revisions.
    return status.phase === 'ready' ? load() : false;
  };
  const restore = async (): Promise<boolean> => {
    const requestedAt = editGeneration;
    await Promise.all(queues.values());
    // Keep drafts until a complete read succeeds; a failed recovery is not a wipe.
    try {
      await migrateContent(definition);
      const rows = await readContentRows(definition.kind);
      const entries: T[] = [];
      for (const row of rows) {
        if (row.deleted) continue;
        const entry = definition.decode(row.payload);
        if (!entry) throw new Error('Saved content cannot be restored');
        entries.push(entry);
      }
      // The confirmation covers existing drafts, never edits made while reading.
      if (editGeneration !== requestedAt) return false;
      dirty.clear(); revisions.clear(); deletionGuards.clear(); cancelledDeletions.clear();
      for (const row of rows) revisions.set(row.id, row.revision);
      status = { ...status, phase: 'ready', items: copyItemStatus() }; publish(entries, status);
      return true;
    } catch (error) { contentFailure(error); return false; }
  };
  const controller = { initialize, put, retry, refresh, stage, restore, cancelDeletion };
  const autoActivate = options?.autoActivate !== false;
  const activate = () => (options?.onActivate ? options.onActivate() : initialize());
  const runRefresh = () => (options?.onRefresh ? options.onRefresh() : refresh());
  const runRestore = () => (options?.onRestore ? options.onRestore() : restore());
  registerContentController({ kind: definition.kind, autoActivate, activate, refresh: runRefresh, restore: runRestore });
  return controller;
}
