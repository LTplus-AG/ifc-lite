/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ReadSourceBytes } from './duplicate-records.js';
import { EntityBlockIndex, type EntityBlock, type SerializedEntityBlocks } from './entity-block-index.js';
import { scoutUnitScales } from './scout-unit-scales.js';
import { scanStepRecordsBytes, type DecodedStepRecord } from './step-record-decode.js';
import { MAX_BLOCK_READ_BYTES } from './step-record-fetch.js';
import { projectUnitReferences, UNIT_RECORD_TYPES } from './step-unit-decode.js';
import {
  blockMayHaveUncachedId, buildBlockPresence, collectIdsCoveredByBlocks, compactSortedIds, createPresenceBudget,
  decodeReplayUnitSpan, hasAnyLiveIdInRange, lowerBoundU32, type BlockPresence,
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
  /** Cap on exact per-block negative-evidence storage in bytes (defaults to 2 MiB). */
  maxPresenceBytes?: number;
}

/**
 * Resolve the earliest surviving project's units through the same reader as the scout.
 * Scout units are a fallback for files without a project.
 *
 * Candidate blocks are looked up in batches (`findBlocksForSortedIds`) charging the shared probe budget for every
 * index visit (hits and misses). Scans check membership directly against shared unresolved sets (no per-block Set
 * rebuild). Each phase probes near the head / project using a separate allowance (`nearReadBytes`, at least one
 * readable block when non-zero) before falling back to descending file order with the full `maxReadBytes` budget.
 * Every scanned block keeps exact sorted-ID negative evidence (`BlockPresence`, up to 2 MiB = 524,288 IDs, plus
 * proven misses if the cap is reached) for records not stored in `cachedUnits`: absent IDs skip the block even after
 * cache overflow, while present/uncertain IDs re-read and re-charge the block honestly in its natural pass order.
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
  // Every scanned block mapped to exact negative evidence for IDs in that block not stored in `cachedUnits`.
  const scannedBlocks = new Map<number, BlockPresence>();
  const presenceBudget = createPresenceBudget(options.maxPresenceBytes);
  // Proven absences for blocks whose presence fell back to `null` after `presenceBudget` ran out.
  const provenMisses = new Map<number, Set<number>>();
  let provenMissCount = 0;
  const cachedUnits = new Map<number, DecodedStepRecord>();
  // Records reached directly by `projectUnitReferences` within an already-scanned block (immune to cache overflow,
  // and keeps non-unit replacements such as `#21=IFCPERSON`).
  const resolvedByRef = new Map<number, DecodedStepRecord>();

  function noteProvenMiss(start: number, id: number): void {
    if (provenMissCount >= maxUnitIds) return;
    let set = provenMisses.get(start);
    if (!set) provenMisses.set(start, set = new Set());
    if (!set.has(id)) { set.add(id); provenMissCount++; }
  }

  function blocksForBatch(sortedIds: Uint32Array): EntityBlock[] {
    if (sortedIds.length === 0) return [];
    const found: EntityBlock[] = [];
    try {
      for (const block of blocks.findBlocksForSortedIds(sortedIds, probes)) found.push(block);
    } catch (error) {
      if (error instanceof RangeError) throw new ReplayUnitBudgetError(error.message);
      throw error;
    }
    return found.sort((a, b) => a.start - b.start);
  }

  async function scanBlock(
    start: number, byteLength: number, wantedIds: ReadonlySet<number>, budget: 'main' | 'near',
    skipCache = false, recordWantedMisses = false,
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
    const uncachedIds: number[] = [];
    scanStepRecordsBytes(bytes, {
      onSpan(idVal, spanStart, spanEnd) {
        spanIds.push(idVal); spanStarts.push(spanStart); spanEnds.push(spanEnd);
        const wanted = wantedIds.has(idVal) && !found.has(idVal);
        const rec = wanted
          ? decodeReplayUnitSpan(bytes, idVal, spanStart, spanEnd, false)
          : (skipCache ? null : decodeReplayUnitSpan(bytes, idVal, spanStart, spanEnd, true));
        if (wanted && rec) found.set(idVal, rec);
        if (!skipCache) {
          if (rec && UNIT_RECORD_TYPES.has(rec.upperType) && (cachedUnits.has(idVal) || cachedUnits.size < maxCachedUnits)) {
            cachedUnits.set(idVal, rec);
          } else {
            uncachedIds.push(idVal);
          }
        }
        return false;
      },
    });
    const presence = skipCache ? (scannedBlocks.get(start) ?? null) : buildBlockPresence(uncachedIds, presenceBudget);
    if (!skipCache) scannedBlocks.set(start, presence);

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
          if (idx === undefined) {
            if (presence === null) noteProvenMiss(start, refId);
            continue;
          }
          const rec = decodeReplayUnitSpan(bytes, refId, spanStarts[idx]!, spanEnds[idx]!, false);
          if (!rec) continue;
          resolvedByRef.set(refId, rec);
          pushRefs(rec);
        }
      }
    }
    if (presence === null && recordWantedMisses && provenMissCount < maxUnitIds) {
      for (const id of wantedIds) {
        if (provenMissCount >= maxUnitIds) break;
        if (!found.has(id)) noteProvenMiss(start, id);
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
  let liveProjectSorted: Uint32Array = Uint32Array.from(uniqueProjectIds).sort();
  const orderedProjectBlocks = blocksForBatch(liveProjectSorted);

  let project: { id: number; rec: DecodedStepRecord; offset: number } | undefined;
  const unresolvedProjects = new Set<number>(uniqueProjectIds);
  const oversizedProjectBlocks: EntityBlock[] = [];
  let blockedBeforeProject = new Set<number>();
  let blockedBeforeSorted: Uint32Array = new Uint32Array(0);
  const phase1Scanned = new Set<number>();

  const refreshBlockedBeforeProject = () => {
    if (!project || oversizedProjectBlocks.length === 0) {
      blockedBeforeProject = new Set();
      blockedBeforeSorted = new Uint32Array(0);
      return;
    }
    const covered = collectIdsCoveredByBlocks(oversizedProjectBlocks, project.offset, liveProjectSorted, unresolvedProjects);
    blockedBeforeProject = covered.set;
    blockedBeforeSorted = covered.sorted;
  };
  const applyProjectFound = (start: number, found: ReadonlyMap<number, DecodedStepRecord>) => {
    let projectMoved = false;
    for (const [id, rec] of found) {
      unresolvedProjects.delete(id);
      blockedBeforeProject.delete(id);
      if (rec.upperType !== 'IFCPROJECT') continue;
      const offset = start + rec.localOffset;
      if (!project || offset < project.offset) { project = { id, rec, offset }; projectMoved = true; }
    }
    if (found.size > 0) {
      liveProjectSorted = compactSortedIds(liveProjectSorted, unresolvedProjects);
      if (blockedBeforeSorted.length > 0) blockedBeforeSorted = compactSortedIds(blockedBeforeSorted, blockedBeforeProject);
    }
    if (projectMoved) refreshBlockedBeforeProject();
  };
  const projectWantedSetFor = (block: EntityBlock): ReadonlySet<number> | null => {
    if (project && block.start >= project.offset) {
      if (blockedBeforeProject.size === 0) return null;
      return hasAnyLiveIdInRange(blockedBeforeSorted, block.minId, block.maxId, blockedBeforeProject)
        ? blockedBeforeProject
        : null;
    }
    return hasAnyLiveIdInRange(liveProjectSorted, block.minId, block.maxId, unresolvedProjects) ? unresolvedProjects : null;
  };

  // Pass 1A: head-first scan within the separate near allowance (at least one readable block when allowance > 0).
  let usedNearPhase1 = false, phase1ExhaustedAscending = true;
  for (const block of orderedProjectBlocks) {
    const wanted = projectWantedSetFor(block);
    if (!wanted) {
      if (project && block.start >= project.offset && blockedBeforeProject.size === 0) break;
      continue;
    }
    if (block.byteLength > maxBlockBytes) { phase1Scanned.add(block.start); oversizedProjectBlocks.push(block); continue; }
    if (nearReadBytes <= 0 || (usedNearPhase1 && block.byteLength > nearRemaining)) { phase1ExhaustedAscending = false; break; }
    usedNearPhase1 = true;
    phase1Scanned.add(block.start);
    applyProjectFound(block.start, await scanBlock(block.start, block.byteLength, wanted, 'near'));
    if (unresolvedProjects.size === 0) break;
  }

  // Pass 1B: descending fallback with the full main budget when Pass 1A did not finish.
  if (!phase1ExhaustedAscending && unresolvedProjects.size > 0) {
    for (let i = orderedProjectBlocks.length - 1; i >= 0; i--) {
      const block = orderedProjectBlocks[i]!;
      if (phase1Scanned.has(block.start)) continue;
      const wanted = projectWantedSetFor(block);
      if (!wanted) continue;
      if (block.byteLength > maxBlockBytes) { phase1Scanned.add(block.start); oversizedProjectBlocks.push(block); continue; }
      phase1Scanned.add(block.start);
      applyProjectFound(block.start, await scanBlock(block.start, block.byteLength, wanted, 'main'));
      if (unresolvedProjects.size === 0) break;
    }
  }

  if (unresolvedProjects.size > 0) {
    for (const block of oversizedProjectBlocks) {
      if (project && block.start >= project.offset) continue;
      if (hasAnyLiveIdInRange(liveProjectSorted, block.minId, block.maxId, unresolvedProjects)) {
        throw new ReplayUnitBudgetError('IFC replay unit block exceeds read budget');
      }
    }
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
      let liveWaveSorted: Uint32Array = Uint32Array.from(wave).sort();
      const candidateBlocks = blocksForBatch(liveWaveSorted);
      const waveRemaining = new Set(wave), oversizedWaveBlocks: EntityBlock[] = [], nearTried = new Set<number>();

      const waveBlockRelevant = (block: EntityBlock): boolean => {
        if (!scannedBlocks.has(block.start)) {
          return hasAnyLiveIdInRange(liveWaveSorted, block.minId, block.maxId, waveRemaining);
        }
        const presence = scannedBlocks.get(block.start)!;
        if (presence?.kind === 'empty') return false;
        const misses = provenMisses.get(block.start);
        for (let i = lowerBoundU32(liveWaveSorted, block.minId); i < liveWaveSorted.length; i++) {
          const id = liveWaveSorted[i]!;
          if (id > block.maxId) break;
          if (!waveRemaining.has(id) || misses?.has(id)) continue;
          if (blockMayHaveUncachedId(presence, id)) return true;
        }
        return false;
      };
      const applyWaveFound = (found: ReadonlyMap<number, DecodedStepRecord>) => {
        for (const [id, rec] of found) { waveRemaining.delete(id); waveFound.set(id, rec); }
        for (const id of [...waveRemaining]) {
          const rec = resolvedByRef.get(id) ?? cachedUnits.get(id);
          if (!rec) continue;
          waveRemaining.delete(id); waveFound.set(id, rec);
        }
        liveWaveSorted = compactSortedIds(liveWaveSorted, waveRemaining);
      };

      // Pass 2A: nearest-to-project probe using the separate near allowance (at least one readable block when > 0).
      const anchor = project?.offset ?? 0;
      const nearest = [...candidateBlocks].sort((a, b) => Math.abs(a.start - anchor) - Math.abs(b.start - anchor) || a.start - b.start);
      for (const block of nearest) {
        if (!waveBlockRelevant(block)) continue;
        if (block.byteLength > maxBlockBytes) { nearTried.add(block.start); oversizedWaveBlocks.push(block); continue; }
        if (nearReadBytes <= 0 || (usedNearPhase2 && block.byteLength > nearRemaining)) break;
        usedNearPhase2 = true;
        nearTried.add(block.start);
        applyWaveFound(await scanBlock(block.start, block.byteLength, waveRemaining, 'near', scannedBlocks.has(block.start), true));
        if (waveRemaining.size === 0) break;
      }

      // Pass 2B: descending fallback with the full main budget (matching pre-rewrite descending reach).
      // Includes any already-scanned block whose negative evidence allows a remaining uncached ID, charging
      // `mainRemaining` honestly and throwing ReplayUnitBudgetError if the budget runs out (never guessing).
      if (waveRemaining.size > 0) {
        for (let i = candidateBlocks.length - 1; i >= 0; i--) {
          const block = candidateBlocks[i]!;
          if (nearTried.has(block.start) || !waveBlockRelevant(block)) continue;
          if (block.byteLength > maxBlockBytes) { nearTried.add(block.start); oversizedWaveBlocks.push(block); continue; }
          applyWaveFound(await scanBlock(block.start, block.byteLength, waveRemaining, 'main', scannedBlocks.has(block.start), true));
          if (waveRemaining.size === 0) break;
        }
      }

      if (waveRemaining.size > 0) {
        for (const block of oversizedWaveBlocks) {
          if (hasAnyLiveIdInRange(liveWaveSorted, block.minId, block.maxId, waveRemaining)) {
            throw new ReplayUnitBudgetError('IFC replay unit block exceeds read budget');
          }
        }
      }
    }

    // Commit in deterministic `pending` order so `scoutUnitScales` sees identical insertion order regardless of scan order.
    for (const id of waveOrder) {
      const rec = waveFound.get(id);
      if (rec) acceptUnit(id, rec);
    }
  }
  return scoutUnitScales(units, hasProject);
}
