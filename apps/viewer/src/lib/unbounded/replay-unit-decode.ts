/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ReadSourceBytes } from './duplicate-records.js';
import { EntityBlockIndex, type EntityBlockSpan, type SerializedEntityBlocks } from './entity-block-index.js';
import { scoutUnitScales } from './scout-unit-scales.js';
import { scanStepRecordsBytes, type DecodedStepRecord } from './step-record-decode.js';
import { MAX_BLOCK_READ_BYTES } from './step-record-fetch.js';
import { projectUnitReferences, UNIT_RECORD_TYPES } from './step-unit-decode.js';
import {
  bloomHas, bloomMark, decodeReplayUnitSpan, NON_UNIT_BLOOM_MAX_IDS, NON_UNIT_BLOOM_WORDS, type NonUnitBloom,
} from './replay-unit-scan.js';

export const MAX_REPLAY_UNIT_IDS = 4096;
const MAX_UNIT_READ_BYTES = 64 * 1024 * 1024;
/** Separate allowance for head/nearest-to-project probes so descending passes keep the full main budget. */
const NEAR_READ_ALLOWANCE_BYTES = 8 * 1024 * 1024;

/** Thrown when replay unit lookup exceeds its block, byte, reference, or probe budget. */
export class ReplayUnitBudgetError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = 'ReplayUnitBudgetError';
  }
}

export interface ReplayUnitOptions {
  /** Called with `byteLength` each time a block is scanned (for tests). */
  onScan?: (bytes: number) => void;
  /** Maximum single block size in bytes (defaults to `MAX_BLOCK_READ_BYTES`). */
  maxBlockBytes?: number;
  /** Main descending read budget in bytes (defaults to 64 MiB). */
  maxReadBytes?: number;
  /** Separate allowance for head / nearest-to-project probes (defaults to 8 MiB). */
  nearReadBytes?: number;
  /** Cap on speculatively cached unit-graph records across blocks (defaults to `MAX_REPLAY_UNIT_IDS`). */
  maxCachedUnits?: number;
  /** Cap on unit/project IDs visited or enqueued (defaults to `MAX_REPLAY_UNIT_IDS`). */
  maxUnitIds?: number;
}

interface BlockBucket { start: number; byteLength: number; ids: Set<number> }

function addBucket(map: Map<number, BlockBucket>, span: EntityBlockSpan, id: number): void {
  let bucket = map.get(span.start);
  if (!bucket) map.set(span.start, bucket = { start: span.start, byteLength: span.byteLength, ids: new Set() });
  bucket.ids.add(id);
}

/**
 * Resolve the earliest surviving project's units through the same reader as the scout.
 * Scout units are a fallback for files without a project.
 *
 * Each phase probes near the head / project using a separate allowance (`nearReadBytes`, at least one readable block
 * when non-zero) before falling back to descending file order with the full `maxReadBytes` budget. Blocks whose
 * speculative unit cache (`cachedUnits`) fills up are not marked complete and may be re-read and re-charged if a
 * later block references an uncached ID in them; directly referenced chains inside the same block are followed in
 * one scan via `resolvedByRef`.
 */
export async function resolveReplayUnits(
  projectIds: Iterable<number>, scoutSeeds: () => AsyncIterable<number>,
  serialized: SerializedEntityBlocks, read: ReadSourceBytes,
  options: ReplayUnitOptions = {},
) {
  const maxBlockBytes = options.maxBlockBytes ?? MAX_BLOCK_READ_BYTES;
  const maxReadBytes = options.maxReadBytes ?? MAX_UNIT_READ_BYTES;
  const nearReadBytes = options.nearReadBytes ?? NEAR_READ_ALLOWANCE_BYTES;
  const maxCachedUnits = options.maxCachedUnits ?? MAX_REPLAY_UNIT_IDS;
  const maxUnitIds = options.maxUnitIds ?? MAX_REPLAY_UNIT_IDS;

  const blocks = EntityBlockIndex.fromSerialized(serialized);
  const units = new Map<number, DecodedStepRecord>();
  const probes = { remaining: maxUnitIds * 16 };
  let visits = 0;
  let mainRemaining = maxReadBytes;
  let nearRemaining = nearReadBytes;
  // Blocks whose unit-graph records fit completely in `cachedUnits`, mapped to a non-unit ID Bloom filter.
  const scannedBlocks = new Map<number, NonUnitBloom>();
  const cachedUnits = new Map<number, DecodedStepRecord>();
  // Records reached directly by `projectUnitReferences` within an already-scanned block (immune to cache overflow,
  // and keeps non-unit replacements such as `#21=IFCPERSON`).
  const resolvedByRef = new Map<number, DecodedStepRecord>();

  function spansFor(id: number): EntityBlockSpan[] {
    try { return blocks.findSpansForId(id, probes); }
    catch (error) {
      if (error instanceof RangeError) throw new ReplayUnitBudgetError(error.message);
      throw error;
    }
  }

  async function scanBlock(
    start: number, byteLength: number, wantedIds: ReadonlySet<number>, budget: 'main' | 'near', skipCache = false,
  ): Promise<Map<number, DecodedStepRecord>> {
    if (byteLength > maxBlockBytes) throw new ReplayUnitBudgetError('IFC replay unit block exceeds read budget');
    if (budget === 'main') {
      mainRemaining -= byteLength;
      if (mainRemaining < 0) throw new ReplayUnitBudgetError('IFC replay unit read budget exceeded');
    } else {
      nearRemaining = Math.max(0, nearRemaining - byteLength);
    }
    const bytes = await read(start, start + byteLength);
    options.onScan?.(bytes.byteLength);
    const found = new Map<number, DecodedStepRecord>();
    const spanIds: number[] = [], spanStarts: number[] = [], spanEnds: number[] = [];
    let unitsComplete = !skipCache;
    let nonUnitCount = 0;
    let bloom: NonUnitBloom = skipCache ? null : new Uint32Array(NON_UNIT_BLOOM_WORDS);
    scanStepRecordsBytes(bytes, {
      onSpan(idVal, spanStart, spanEnd) {
        spanIds.push(idVal); spanStarts.push(spanStart); spanEnds.push(spanEnd);
        const wanted = wantedIds.has(idVal) && !found.has(idVal);
        const rec = wanted
          ? decodeReplayUnitSpan(bytes, idVal, spanStart, spanEnd, false)
          : (skipCache ? null : decodeReplayUnitSpan(bytes, idVal, spanStart, spanEnd, true));
        if (wanted && rec) found.set(idVal, rec);
        if (!skipCache) {
          if (rec && UNIT_RECORD_TYPES.has(rec.upperType)) {
            if (cachedUnits.has(idVal) || cachedUnits.size < maxCachedUnits) cachedUnits.set(idVal, rec);
            else unitsComplete = false;
          } else if (bloom) {
            if (++nonUnitCount > NON_UNIT_BLOOM_MAX_IDS) bloom = null;
            else bloomMark(bloom, idVal);
          }
        }
        return false;
      },
    });
    if (unitsComplete) scannedBlocks.set(start, bloom);

    // Transitively follow unit references inside this same block so cache overflow on unrelated IFCSIUNITs
    // never forces a re-read, and same-block non-unit replacements (e.g. `#21=IFCPERSON`) are captured immediately.
    if (found.size > 0 && resolvedByRef.size < maxUnitIds) {
      const follow: number[] = [], queued = new Set<number>();
      const pushRefs = (rec: DecodedStepRecord) => {
        for (const ref of projectUnitReferences(rec)) {
          if (queued.has(ref) || resolvedByRef.has(ref) || units.has(ref) || queued.size >= maxUnitIds) continue;
          queued.add(ref);
          follow.push(ref);
        }
      };
      for (const rec of found.values()) pushRefs(rec);
      if (follow.length > 0) {
        const byId = new Map<number, number>();
        for (let i = 0; i < spanIds.length; i++) byId.set(spanIds[i]!, i);
        for (let i = 0; i < follow.length && resolvedByRef.size < maxUnitIds; i++) {
          const refId = follow[i]!, idx = byId.get(refId);
          if (idx === undefined) continue;
          const rec = decodeReplayUnitSpan(bytes, refId, spanStarts[idx]!, spanEnds[idx]!, false);
          if (!rec) continue;
          resolvedByRef.set(refId, rec);
          pushRefs(rec);
        }
      }
    }
    return found;
  }

  // Phase 1: find the earliest surviving IFCPROJECT by byte offset.
  const uniqueProjectIds: number[] = [], seenProjectIds = new Set<number>();
  for (const id of projectIds) {
    if (seenProjectIds.has(id)) continue;
    seenProjectIds.add(id);
    if (++visits > maxUnitIds) throw new ReplayUnitBudgetError('IFC replay unit reference budget exceeded');
    uniqueProjectIds.push(id);
  }
  const projectBlocks = new Map<number, BlockBucket>();
  for (const id of uniqueProjectIds) for (const span of spansFor(id)) addBucket(projectBlocks, span, id);
  const orderedProjectBlocks = [...projectBlocks.values()].sort((a, b) => a.start - b.start);

  let project: { id: number; rec: DecodedStepRecord; offset: number } | undefined;
  const resolved = new Set<number>();
  const blockedById = new Map<number, { minStart: number; error: ReplayUnitBudgetError }>();
  const phase1Scanned = new Set<number>();

  const noteOversizedProject = (start: number, openIds: ReadonlySet<number>) => {
    const error = new ReplayUnitBudgetError('IFC replay unit block exceeds read budget');
    for (const id of openIds) {
      const prev = blockedById.get(id);
      if (!prev || start < prev.minStart) blockedById.set(id, { minStart: start, error });
    }
  };
  const applyProjectFound = (start: number, found: ReadonlyMap<number, DecodedStepRecord>) => {
    for (const [id, rec] of found) {
      resolved.add(id);
      blockedById.delete(id);
      if (rec.upperType !== 'IFCPROJECT') continue;
      const offset = start + rec.localOffset;
      if (!project || offset < project.offset) project = { id, rec, offset };
    }
  };
  const openProjectIdsFor = (start: number, ids: ReadonlySet<number>): Set<number> => {
    const open = new Set<number>();
    for (const id of ids) {
      if (resolved.has(id)) continue;
      const earlier = blockedById.get(id);
      if (project && start >= project.offset && (!earlier || earlier.minStart >= project.offset)) continue;
      open.add(id);
    }
    return open;
  };

  // Pass 1A: head-first scan within the separate near allowance (at least one readable block when allowance > 0).
  let usedNearPhase1 = false, phase1ExhaustedAscending = true;
  for (const { start, byteLength, ids } of orderedProjectBlocks) {
    const openIds = openProjectIdsFor(start, ids);
    if (openIds.size === 0) {
      if (project && start >= project.offset && blockedById.size === 0) break;
      continue;
    }
    if (byteLength > maxBlockBytes) { noteOversizedProject(start, openIds); continue; }
    if (nearReadBytes <= 0 || (usedNearPhase1 && byteLength > nearRemaining)) { phase1ExhaustedAscending = false; break; }
    usedNearPhase1 = true;
    phase1Scanned.add(start);
    applyProjectFound(start, await scanBlock(start, byteLength, openIds, 'near'));
    if (resolved.size === uniqueProjectIds.length) break;
  }

  // Pass 1B: descending fallback with the full main budget when Pass 1A did not finish.
  if (!phase1ExhaustedAscending && resolved.size < uniqueProjectIds.length) {
    for (let i = orderedProjectBlocks.length - 1; i >= 0; i--) {
      const { start, byteLength, ids } = orderedProjectBlocks[i]!;
      if (phase1Scanned.has(start)) continue;
      const openIds = openProjectIdsFor(start, ids);
      if (openIds.size === 0) continue;
      if (byteLength > maxBlockBytes) { noteOversizedProject(start, openIds); continue; }
      phase1Scanned.add(start);
      applyProjectFound(start, await scanBlock(start, byteLength, openIds, 'main'));
      if (resolved.size === uniqueProjectIds.length) break;
    }
  }

  for (const { minStart, error } of blockedById.values()) {
    if (!project || minStart < project.offset) throw error;
  }

  // Phase 2: resolve the unit graph in waves.
  const hasProject = project !== undefined;
  let projectAssignment: number | undefined;
  if (project) {
    [projectAssignment] = projectUnitReferences(project.rec);
    units.set(project.id, project.rec);
  }
  const pending = new Set<number>();
  function enqueue(id: number): void {
    pending.add(id);
    if (pending.size > maxUnitIds) throw new ReplayUnitBudgetError('IFC replay unit reference budget exceeded');
  }
  if (projectAssignment !== undefined) enqueue(projectAssignment);
  else if (!hasProject) for await (const seed of scoutSeeds()) enqueue(seed);

  const visitedUnitIds = new Set<number>();
  const acceptUnit = (id: number, rec: DecodedStepRecord): void => {
    if (id === projectAssignment && rec.upperType !== 'IFCUNITASSIGNMENT') return;
    units.set(id, rec);
    for (const ref of projectUnitReferences(rec)) enqueue(ref);
  };

  let usedNearPhase2 = false;
  for (;;) {
    const waveOrder: number[] = [];
    const waveFound = new Map<number, DecodedStepRecord>();
    const wave: number[] = [];
    for (const id of pending) {
      if (units.has(id) || visitedUnitIds.has(id)) continue;
      visitedUnitIds.add(id);
      if (++visits > maxUnitIds) throw new ReplayUnitBudgetError('IFC replay unit reference budget exceeded');
      waveOrder.push(id);
      const cached = resolvedByRef.get(id) ?? cachedUnits.get(id);
      if (cached) { waveFound.set(id, cached); continue; }
      wave.push(id);
    }
    if (waveOrder.length === 0) break;

    if (wave.length > 0) {
      const waveBlocks = new Map<number, BlockBucket>(), waveScannedBlocks = new Map<number, BlockBucket>();
      for (const id of wave) {
        for (const span of spansFor(id)) {
          if (!scannedBlocks.has(span.start)) { addBucket(waveBlocks, span, id); continue; }
          const bloom = scannedBlocks.get(span.start)!;
          // Non-saturated filter proving presence checks the block in natural Pass 2A/2B order; saturated blocks wait for Pass 2C.
          if (bloom === null) addBucket(waveScannedBlocks, span, id);
          else if (bloomHas(bloom, id)) addBucket(waveBlocks, span, id);
        }
      }
      const waveRemaining = new Set(wave), waveBlocked = new Map<number, ReplayUnitBudgetError>(), nearTried = new Set<number>();
      const applyWaveFound = (found: ReadonlyMap<number, DecodedStepRecord>) => {
        for (const [id, rec] of found) { waveRemaining.delete(id); waveBlocked.delete(id); waveFound.set(id, rec); }
        for (const id of [...waveRemaining]) {
          const rec = resolvedByRef.get(id) ?? cachedUnits.get(id);
          if (!rec) continue;
          waveRemaining.delete(id); waveBlocked.delete(id); waveFound.set(id, rec);
        }
      };
      const noteOversizedWave = (wanted: ReadonlySet<number>) => {
        const error = new ReplayUnitBudgetError('IFC replay unit block exceeds read budget');
        for (const id of wanted) if (!waveBlocked.has(id)) waveBlocked.set(id, error);
      };

      // Pass 2A: nearest-to-project probe using the separate near allowance (at least one readable block when > 0).
      const anchor = project?.offset ?? 0;
      const nearest = [...waveBlocks.values()].sort((a, b) => Math.abs(a.start - anchor) - Math.abs(b.start - anchor) || a.start - b.start);
      for (const { start, byteLength, ids } of nearest) {
        const wanted = new Set<number>();
        for (const id of ids) if (waveRemaining.has(id)) wanted.add(id);
        if (wanted.size === 0) continue;
        if (byteLength > maxBlockBytes) { noteOversizedWave(wanted); continue; }
        if (nearReadBytes <= 0 || (usedNearPhase2 && byteLength > nearRemaining)) break;
        usedNearPhase2 = true;
        nearTried.add(start);
        applyWaveFound(await scanBlock(start, byteLength, wanted, 'near', scannedBlocks.has(start)));
        if (waveRemaining.size === 0) break;
      }

      // Pass 2B: descending fallback with the full main budget (matching pre-rewrite descending reach).
      if (waveRemaining.size > 0) {
        const descending = [...waveBlocks.values()].filter(b => !nearTried.has(b.start)).sort((a, b) => b.start - a.start);
        for (const { start, byteLength, ids } of descending) {
          const wanted = new Set<number>();
          for (const id of ids) if (waveRemaining.has(id)) wanted.add(id);
          if (wanted.size === 0) continue;
          if (byteLength > maxBlockBytes) { noteOversizedWave(wanted); continue; }
          applyWaveFound(await scanBlock(start, byteLength, wanted, 'main', scannedBlocks.has(start)));
          if (waveRemaining.size === 0) break;
        }
      }

      // Pass 2C: cross-block non-unit fallback. Runs when an oversized block would otherwise cause a refusal
      // (or when `hasProject` is false and an unresolved ref could change `GapBelowNamedUnit`), checking
      // already-scanned bracketing blocks for non-unit replacements (e.g. `#21=IFCPERSON`). Charges the main
      // budget honestly and throws ReplayUnitBudgetError if the budget runs out (never returns a guessed scale).
      const needScannedFallback = waveBlocked.size > 0 || (!hasProject && waveRemaining.size > 0);
      if (needScannedFallback && waveScannedBlocks.size > 0) {
        for (const { start, byteLength, ids } of [...waveScannedBlocks.values()].sort((a, b) => b.start - a.start)) {
          if (byteLength > maxBlockBytes) continue;
          const wanted = new Set<number>();
          for (const id of ids) if (waveBlocked.has(id) || (!hasProject && waveRemaining.has(id))) wanted.add(id);
          if (wanted.size === 0) continue;
          applyWaveFound(await scanBlock(start, byteLength, wanted, 'main', true));
          if (waveBlocked.size === 0 && (hasProject || waveRemaining.size === 0)) break;
        }
      }

      const firstBlocked = waveBlocked.values().next().value;
      if (firstBlocked) throw firstBlocked;
    }

    // Commit in deterministic `pending` order so `scoutUnitScales` sees identical insertion order regardless of scan order.
    for (const id of waveOrder) {
      const rec = waveFound.get(id);
      if (rec) acceptUnit(id, rec);
    }
  }
  return scoutUnitScales(units, hasProject);
}
