/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The publish-time half of the host hook (`ViewerHandle.onClashRunComplete`),
 * deliberately tiny because the clash detection that calls it is eager.
 *
 * Nothing happens unless a listener is registered. When one is, only what
 * must be read AT publish is done here: each registration's slots (the host's
 * `resolveSlot` may read an active round that moves on) and a copy of its
 * `ruleRevisions`. Building and delivering the document happen in lazily
 * loaded chunks (`host-run-document.ts`, `host-run-build.ts`) after this tick.
 *
 * Only types are imported from `@ifc-lite/clash` here.
 */

import type { ClashResult, ClashReview, ClashRule, ClashRunSlotBinding, ExclusionSet } from '@ifc-lite/clash';
import { gatheredModelIds } from './federation-identity';
import type { ClashExclusionRule } from './exclusions';
import type { ClashModelTagInputs } from './model-tag-inputs';
import type { ClashSetFilters } from './set-filter';
import { clashRunRegistrations, deliverClashRunEvent, type ClashRunCompleteEvent, type ClashRunListenerOptions } from './host-run-listeners';
import type { ClashRunPinnedInputs } from './host-run-build';
import { runDelivered, runPublished, runStarted } from './host-run-state';

/** A rule's membership as a run document records it. */
export type ClashRunPreset = ClashSetFilters & { id: string };

export interface ModelLike { id: string; name: string }

/** What the run was given, beyond the result itself, captured when it published. */
export interface ClashRunHostContext {
  models: ReadonlyMap<string, ModelLike>;
  /**
   * The saved rules (presets) as the run started; explicit-member rules take their revision from these.
   * Every field outside `NON_MEMBERSHIP_FIELDS` (host-run-build.ts) describes membership, so a host
   * rule passes its slots and selectors here (`hostRuleMemberships`).
   */
  presets: ReadonlyArray<ClashRunPreset>;
  /** The engine's exclusion set (voids/hosts, aggregates). */
  exclusions: ExclusionSet;
  /** The user's exclusion rules; enabled ones are recorded and their findings left out. */
  exclusionRules: readonly ClashExclusionRule[];
  tagInputs: ClashModelTagInputs | null;
  /** The rules exactly as handed to the engine (its `rulesRun` drops explicit membership). */
  rules: readonly ClashRule[];
  /** The elements the run was given, so a document can record the types its type exclusions judge. */
  elementTypes: ReadonlyArray<{ model: string; key: string; tag: string }>;
  /** The viewer's review decisions by `clashReviewKey` (legacy key); the document records them on their findings. */
  reviews?: ReadonlyMap<string, ClashReview>;
}

/**
 * Slot bindings for every model the run took elements from or a finding names.
 * Resolved when the run PUBLISHES, not when the builder chunk has loaded: a
 * host's resolver may read its active round, which can move on meanwhile.
 */
export function slotBindings(result: ClashResult, models: ReadonlyMap<string, ModelLike>, options: ClashRunListenerOptions): ClashRunSlotBinding[] {
  // The gathered models, not just the ones that produced a finding: a clean run must
  // still say which slots it examined, or the next comparison sees them as missing.
  const ids = new Set<string>(gatheredModelIds(result) ?? []);
  for (const clash of result.clashes) { ids.add(clash.a.model); ids.add(clash.b.model); }
  for (const coverage of result.ruleCoverage ?? []) for (const element of coverage.matchedElements ?? []) ids.add(element.model);
  return [...ids].sort().map((id) => {
    const name = models.get(id)?.name ?? id;
    const pinned = options.resolveSlot?.({ id, name }) ?? null;
    return pinned
      ? { model: id, slot: pinned.slot, sha256: pinned.sha256, name, ...(pinned.label !== undefined ? { label: pinned.label } : {}) }
      : { model: id, slot: id, sha256: null, name };
  });
}

/** Per distinct options object: the run token it took when delivery started. */
export type RunDocumentTokens = Map<ClashRunListenerOptions, number>;

/** Per distinct options object: what it resolved to at publish, or why it could not. */
export type ClashRunPinned = Map<ClashRunListenerOptions, ClashRunPinnedInputs | { error: Error }>;

const asError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

/**
 * Schedule delivery of a published result. Returns at once (nothing is built
 * on the caller's tick); the promise settles once every listener was called,
 * which tests await and the viewer ignores.
 */
export function notifyClashRunComplete(result: ClashResult, context: ClashRunHostContext): Promise<void> {
  // Kept for "Submit to host" even before a host listens: one registering later can still be handed the
  // run on screen. One run at most; the next publish replaces it.
  lastPublished = { result, context: captureContext(context) };
  // A new run is on screen: for every listener, in every mode, it starts now (lib/clash/host-run-state.ts),
  // which clears the document decisions refer to. On-submit listeners stay pending until the user submits.
  runPublished();
  const tokens: RunDocumentTokens = new Map();
  for (const delivery of ['every-run', 'on-submit'] as const) {
    for (const { options } of clashRunRegistrations(delivery)) if (!tokens.has(options)) tokens.set(options, runStarted(options));
  }
  return deliverPublished(result, context, clashRunRegistrations(), tokens).then(() => undefined);
}

/** The latest published run, for "Submit to host". */
let lastPublished: { result: ClashResult; context: ClashRunHostContext } | null = null;
export const lastPublishedClashRun = () => lastPublished;
/** Release retained host-publish references on Clear / model unload (Finding #11). */
export function clearLastPublishedClashRun(): void { lastPublished = null; }

const captureContext = (context: ClashRunHostContext): ClashRunHostContext => {
  // Capture ONLY `{ id, name }` per model (never full FederatedModel records with geometry & stores!).
  const lightModels = new Map<string, ModelLike>();
  for (const [id, m] of context.models) lightModels.set(id, { id: m.id, name: m.name });
  // Preserve lazy `exclusions` and `elementTypes` getters if supplied by the worker runner.
  const exclDesc = Object.getOwnPropertyDescriptor(context, 'exclusions');
  const typesDesc = Object.getOwnPropertyDescriptor(context, 'elementTypes');
  const captured: ClashRunHostContext = {
    models: lightModels,
    presets: [...context.presets],
    exclusions: exclDesc?.get ? new Set<string>() : context.exclusions,
    exclusionRules: [...context.exclusionRules],
    tagInputs: context.tagInputs,
    rules: context.rules,
    // The main-thread runs pass the gathered elements themselves: keep their types, not their geometry (#14575).
    elementTypes: typesDesc?.get ? [] : context.elementTypes.map(({ model, key, tag }) => ({ model, key, tag })),
    ...(context.reviews ? { reviews: new Map(context.reviews) } : {}),
  };
  if (exclDesc?.get) {
    Object.defineProperty(captured, 'exclusions', { enumerable: true, configurable: true, get: exclDesc.get });
  }
  if (typesDesc?.get) {
    Object.defineProperty(captured, 'elementTypes', { enumerable: true, configurable: true, get: typesDesc.get });
  }
  return captured;
};

/** Deliver one published run to the given registrations (every-run at publish, on-submit when the user submits). */
export function deliverPublished(
  result: ClashResult,
  context: ClashRunHostContext,
  registrations: ReturnType<typeof clashRunRegistrations>,
  /** The run tokens the publish already started; a submit starts its own. */
  started?: RunDocumentTokens,
): Promise<ClashRunCompleteEvent[]> {
  if (registrations.length === 0) return Promise.resolve([]);
  const captured = captureContext(context);
  const pinned: ClashRunPinned = new Map();
  // Taken now, before the builder chunk loads: a newer run that starts meanwhile makes this one stale.
  const tokens: RunDocumentTokens = new Map();
  for (const { options } of registrations) if (!tokens.has(options)) tokens.set(options, started?.get(options) ?? runStarted(options));
  for (const { options } of registrations) {
    if (pinned.has(options)) continue;
    try {
      // Copied now: a host that edits the record behind `ruleRevisions` meanwhile must not relabel this run.
      const ruleRevisions = options.ruleRevisions ? Object.fromEntries(Object.entries(options.ruleRevisions)) : undefined;
      pinned.set(options, { slots: slotBindings(result, captured.models, options), ruleRevisions });
    } catch (err) {
      console.error('[clash] host slot resolver failed', err);
      pinned.set(options, { error: asError(err) });
    }
  }
  return loadDocumentBuilder().then(
    ({ deliverClashRun }) => deliverClashRun(result, captured, registrations, pinned, tokens),
    (err: unknown) => {
      console.error('[clash] host run document builder failed to load', err);
      const event: ClashRunCompleteEvent = Object.freeze({ ok: false, error: asError(err) });
      for (const { listener, options } of registrations) {
        // As for a document that failed to build: decisions from now on must not name the previous run.
        const token = tokens.get(options);
        if (token !== undefined) runDelivered(options, token, null);
        deliverClashRunEvent(listener, event);
      }
      return [event];
    },
  );
}

let loadDocumentBuilder = () => import('./host-run-document');
/** Tests stand in a builder chunk that fails to load. */
export function setRunDocumentLoaderForTests(loader: typeof loadDocumentBuilder | null): void {
  loadDocumentBuilder = loader ?? (() => import('./host-run-document'));
}
