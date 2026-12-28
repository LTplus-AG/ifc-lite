/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Central perf-flag registry (#6962, perf charter #6954).
 *
 * Every runtime perf toggle the viewer ships is declared here, with an owner,
 * the condition under which it is deleted, and every way it can be set: a
 * `globalThis.__IFC_LITE_*` global (console / benchmark), a URL param, a
 * sticky localStorage key, the benchmark env var that injects it, and for a
 * ramp an optional PostHog feature-flag key.
 *
 * The existing global names, URL params and sticky keys are the bindings, so
 * every old spelling keeps working. `__IFC_LITE_*` globals are read only via
 * `readPerfFlagRaw` (`@ifc-lite/data`); geometry reads its own locally with
 * the bindings it exports (`GEOMETRY_PERF_FLAG_BINDINGS`), spread below.
 *
 * `scripts/check-perf-flags.mjs` (CI, node-tests) parses `PERF_FLAGS` and
 * fails on a ramp older than four weeks, a flag with no owner or removal
 * condition, or a `__IFC_LITE_*` read outside the registry and the reader.
 * Keep every metadata field a plain string literal so that lint can read it.
 *
 * Ramp steps (1% -> 25% -> 100%) are proposed in a thread and applied in
 * PostHog only after maintainer sign-off; the code only reads the result.
 */

import { readPerfFlagRaw, readPerfFlagUrlParam, type PerfFlagGlobalName } from '@ifc-lite/data';
import { GEOMETRY_PERF_FLAG_BINDINGS } from '@ifc-lite/geometry';
import { readAnalyticsFeatureFlag } from '../analytics.js';

/** A kill switch guards a default-on path; a ramp rolls a new path out. */
export type PerfFlagKind = 'kill-switch' | 'ramp';

/** JSON-compatible value a flag resolves to when nothing overrides it. */
export type PerfFlagDefault = number | boolean | string | null;

export interface PerfFlagBindings {
  /** `globalThis` property; read via `readPerfFlagRaw`. */
  readonly global?: PerfFlagGlobalName;
  /** URL query param. For a global-backed flag it applies when the global is unset. */
  readonly urlParam?: string;
  /** localStorage key a sticky URL override persists to. */
  readonly stickyKey?: string;
  /** `tests/benchmark/viewer-benchmark-page.ts` env var that injects the global. */
  readonly benchmarkEnv?: string;
  /** PostHog feature flag consulted for a ramp when nothing else is set. */
  readonly posthogKey?: string;
}

export interface PerfFlagDefinition {
  readonly id: string;
  readonly kind: PerfFlagKind;
  /** GitHub handle accountable for removing the flag. */
  readonly owner: string;
  /** Observable condition under which the flag and its old path are deleted. */
  readonly removalCondition: string;
  /** ISO date the flag entered the code (or this registry, if older history is squashed). */
  readonly introducedAt: string;
  readonly default: PerfFlagDefault;
  readonly bindings: PerfFlagBindings;
}

export const PERF_FLAGS = [
  {
    id: 'benchmarkUploads',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Keep while structural benchmark cohorts require schedule-independent streaming fragments; delete with those cohorts (#6993).',
    introducedAt: '2026-10-12',
    default: false,
    bindings: { global: '__IFC_LITE_BENCHMARK_UPLOADS', urlParam: 'perf.benchmarkUploads', benchmarkEnv: 'VIEWER_BENCHMARK_GPU_UPLOADS' },
  },
  {
    id: 'batchSizing',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete once adaptive batch sizing has run a release with no watchdog-stall report needing a field override (#1097).',
    introducedAt: '2026-06-13',
    default: null,
    bindings: { ...GEOMETRY_PERF_FLAG_BINDINGS.batchSizing, benchmarkEnv: 'VIEWER_BENCHMARK_BATCH_SIZING' },
  },
  {
    id: 'visibilityFilter',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete when load-time type filtering is driven by the viewer type-visibility state instead of a global (#1097).',
    introducedAt: '2026-06-13',
    default: null,
    bindings: { ...GEOMETRY_PERF_FLAG_BINDINGS.visibilityFilter, benchmarkEnv: 'VIEWER_BENCHMARK_VISIBILITY_FILTER' },
  },
  {
    id: 'shardScan',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete the serial pre-pass path once the sharded scan has shipped two releases with no field regression.',
    introducedAt: '2026-10-05',
    default: true,
    bindings: { ...GEOMETRY_PERF_FLAG_BINDINGS.shardScan, benchmarkEnv: 'VIEWER_BENCHMARK_SHARD_SCAN' },
  },
  {
    id: 'globalInstancing',
    kind: 'ramp',
    owner: '@louistrue',
    removalCondition: 'Huge-geometry phase 2: ramping perf-global-instancing via PostHog now that the plan job cap (#13138) removed the 1M first-frame cost; promote to the default and delete the flag, or delete the plan with evidence.',
    // Re-armed as a ramp on 2026-12-09 (was a dated kill-switch since #13103); the 28-day ramp clock starts here.
    introducedAt: '2026-12-09',
    default: false,
    // The geometry host reads the global and URL param itself; the viewer opts its load processor in via `configureGlobalInstancing`.
    bindings: { ...GEOMETRY_PERF_FLAG_BINDINGS.globalInstancing, posthogKey: 'perf-global-instancing' },
  },
  {
    id: 'unbounded',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete the < 2 GiB full-edit kill switch once 500 MiB+ local STEP streaming has shipped two releases with no field parity or authoring-workflow regression (#13165).',
    introducedAt: '2026-12-13',
    default: '500mib',
    bindings: { urlParam: 'perf.unbounded', posthogKey: 'perf-unbounded' },
  },
  {
    id: 'outOfCore',
    // Was a ramp until 2026-12-23: its 28 days ran out with no `perf-ooc` rollout active in PostHog. Ramp it again only with a current A/B.
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete with the full-copy geometry worker path once a current A/B (identical geometry, no fixture more than 3% slower to interactive) has made out-of-core ingest the default above its size threshold and two releases have shipped with no load or parity report. If that A/B fails, delete the out-of-core path instead.',
    introducedAt: '2026-11-24',
    default: false,
    // The geometry host reads the global and URL param itself; the viewer also hands an explicit "on" to its load processor (`configureOutOfCore`).
    bindings: GEOMETRY_PERF_FLAG_BINDINGS.outOfCore,
  },
  {
    id: 'outOfCoreBudgetMb',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete with outOfCore: the arena budget becomes a constant, or goes with the path, once its A/B decides the default.',
    introducedAt: '2026-11-24',
    default: 192,
    bindings: GEOMETRY_PERF_FLAG_BINDINGS.outOfCoreBudgetMb,
  },
  {
    id: 'contribCull',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete the override once contribution culling thresholds have been stable for two releases (#1682).',
    introducedAt: '2026-07-11',
    default: 0.5,
    bindings: { global: '__IFC_LITE_CONTRIB_CULL', urlParam: 'perf.contribCull', benchmarkEnv: 'VIEWER_BENCHMARK_CONTRIB_CULL' },
  },
  {
    id: 'chunks',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete the unchunked scene path once spatial chunking has shipped two releases with no field regression (#1682).',
    introducedAt: '2026-07-11',
    default: 32,
    bindings: { global: '__IFC_LITE_CHUNKS', urlParam: 'perf.chunks', benchmarkEnv: 'VIEWER_BENCHMARK_CHUNKS' },
  },
  {
    id: 'gpuBudgetMb',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete the 0 kill switch once GPU residency eviction has shipped two releases with no field regression (#1682).',
    introducedAt: '2026-07-11',
    default: 2048,
    bindings: { global: '__IFC_LITE_GPU_BUDGET_MB', urlParam: 'perf.gpuBudgetMb', benchmarkEnv: 'VIEWER_BENCHMARK_GPU_BUDGET' },
  },
  {
    id: 'hostBudgetMb',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete the 0 kill switch once host residency eviction has shipped two releases with no field regression (#1682).',
    introducedAt: '2026-07-11',
    default: 3072,
    bindings: { global: '__IFC_LITE_HOST_BUDGET_MB', urlParam: 'perf.hostBudgetMb', benchmarkEnv: 'VIEWER_BENCHMARK_HOST_BUDGET' },
  },
  {
    id: 'lodPx',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete the 0 kill switch once LOD1 has shipped two releases with no visual-regression report (#1682).',
    introducedAt: '2026-07-11',
    default: 48,
    bindings: { global: '__IFC_LITE_LOD_PX', urlParam: 'perf.lodPx', benchmarkEnv: 'VIEWER_BENCHMARK_LOD_PX' },
  },
  {
    id: 'quantized',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete the f32-only path toggle once quantized vertices have shipped two releases with no precision report (#1682).',
    introducedAt: '2026-07-11',
    default: true,
    bindings: { global: '__IFC_LITE_QUANTIZED', urlParam: 'perf.quantized', benchmarkEnv: 'VIEWER_BENCHMARK_QUANTIZED' },
  },
  {
    id: 'fastPath',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete once the idle spare workers and the small-file fast path have shipped two releases with no boot, memory or load report.',
    introducedAt: '2026-11-12',
    default: true,
    bindings: { urlParam: 'perf.fastPath' },
  },
  {
    id: 'sceneSnapshot',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete the flag and the streaming fallback for snapshot hits once finished-scene snapshots have served warm opens for two releases with no rendering report.',
    introducedAt: '2026-11-01',
    default: true,
    bindings: { global: '__IFC_LITE_SCENE_SNAPSHOT', urlParam: 'perf.sceneSnapshot' },
  },
  {
    id: 'opfsCache',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete the flag and legacy IndexedDB reopen fallback once OPFS zero-copy snapshots have served warm opens for two releases with no storage or rendering report.',
    introducedAt: '2026-12-06',
    default: true,
    bindings: { urlParam: 'perf.opfsCache' },
  },
  {
    id: 'geomTier',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete when the automatic tessellation tier needs no manual override in field reports for two releases.',
    introducedAt: '2026-10-05',
    default: 'auto',
    bindings: { urlParam: 'geomTier', stickyKey: 'ifc-lite-geom-tier' },
  },
  {
    id: 'geomWorkers',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete when the worker-count heuristic needs no manual override in field reports for two releases.',
    introducedAt: '2026-10-05',
    default: 'auto',
    bindings: { urlParam: 'geomWorkers', stickyKey: 'ifc-lite-geom-workers' },
  },
  {
    id: 'meshCache',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete the kill switch once the mesh-only cache tier has shipped two releases with no stale-cache report.',
    introducedAt: '2026-10-05',
    default: '1',
    bindings: { urlParam: 'meshCache', stickyKey: 'ifc-lite-mesh-cache' },
  },
  {
    id: 'perfMem',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete when memory phase records reach field telemetry and the console log is no longer needed.',
    introducedAt: '2026-10-05',
    default: '0',
    bindings: { urlParam: 'perfMem' },
  },
  {
    id: 'gpuFrameTiming',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Keep while physical-display GPU nightlies require opt-in timestamp queries; delete with that measurement lane (#6975).',
    introducedAt: '2026-10-08',
    default: false,
    bindings: { global: '__IFC_LITE_GPU_FRAME_TIMING', urlParam: 'perf.gpuFrameTiming' },
  },
  {
    id: 'sceneIdentity',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Keep while the load scoreboard verifies reopen output with an untimed identity pass; delete with that pass.',
    introducedAt: '2026-11-12',
    default: false,
    bindings: { urlParam: 'perf.sceneIdentity' },
  },
  {
    id: 'gpuInstancing',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Delete the kill switch once adaptive GPU-driven instancing (>= 16,384 occurrences) has shipped two releases with no field regression.',
    introducedAt: '2026-11-23',
    default: true,
    bindings: { global: '__IFC_LITE_GPU_INSTANCING', urlParam: 'perf.gpuInstancing', posthogKey: 'perf-gpu-instancing' },
  },
  {
    id: 'hugeGeometry',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Umbrella for the huge-geometry render paths; delete once its members are default or deleted (huge-geometry phase 2, target 2026-02-15).',
    introducedAt: '2026-11-23',
    default: false,
    bindings: { global: '__IFC_LITE_HUGE', urlParam: 'perf.huge' },
  },
  {
    id: 'gpuOnly',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Huge-geometry phase 2 (CPU-geometry release, #10264): promote auto (>= 64 MiB) to default with release on, then delete, by 2026-02-15.',
    introducedAt: '2026-11-25',
    default: 'off',
    bindings: { global: '__IFC_LITE_GPU_ONLY', urlParam: 'perf.gpuOnly' },
  },
  {
    id: 'gpuTessellation',
    kind: 'ramp',
    owner: '@louistrue',
    removalCondition: 'Promote GPU compute tessellation (extrusions and sweeps) to default-on with kill-switch, then delete once two releases run with no visual or parity report.',
    introducedAt: '2026-12-10',
    default: false,
    bindings: { global: '__IFC_LITE_GPU_TESSELLATION', urlParam: 'perf.gpuTessellation', benchmarkEnv: 'VIEWER_BENCHMARK_GPU_TESSELLATION' },
  },
  {
    id: 'perfTrace',
    kind: 'kill-switch',
    owner: '@louistrue',
    removalCondition: 'Keep while the load-trace span API (#6956) is the benchmark and DevTools timing source; delete with it.',
    introducedAt: '2026-10-06',
    default: false,
    bindings: { global: '__IFC_LITE_PERF_TRACE', urlParam: 'perfTrace' },
  },
] as const satisfies readonly PerfFlagDefinition[];

export type PerfFlagId = (typeof PERF_FLAGS)[number]['id'];

const BY_ID: ReadonlyMap<string, PerfFlagDefinition> = new Map(PERF_FLAGS.map((flag) => [flag.id, flag]));

export function getPerfFlagDefinition(id: PerfFlagId): PerfFlagDefinition {
  const flag = BY_ID.get(id);
  if (!flag) throw new Error(`unknown perf flag: ${id}`);
  return flag;
}

function readSticky(key: string): string | null {
  try {
    const storage = (globalThis as { localStorage?: Pick<Storage, 'getItem'> }).localStorage;
    return typeof storage?.getItem === 'function' ? storage.getItem(key) : null;
  } catch (error) {
    console.warn(`[perf-flags] could not read sticky override ${key}`, error);
    return null;
  }
}

/**
 * Raw override of a flag, or `undefined` when nothing sets it (the flag's own
 * config module then applies its default). Precedence: global, URL param,
 * sticky key, then for a ramp the PostHog feature flag. Never blocks: a ramp
 * whose PostHog flags have not loaded yet reads as its default.
 */
export function readPerfFlag(id: PerfFlagId): unknown {
  return resolvePerfFlag(getPerfFlagDefinition(id));
}

/** `readPerfFlag` for any definition; the feature-flag source is injectable for tests. */
export function resolvePerfFlag(
  flag: PerfFlagDefinition,
  readFeatureFlag: (key: string) => unknown = readAnalyticsFeatureFlag,
): unknown {
  const { global, urlParam, stickyKey, posthogKey } = flag.bindings;
  if (global) {
    const value = readPerfFlagRaw({ global, urlParam });
    if (value !== undefined) return value;
  } else if (urlParam) {
    const raw = readPerfFlagUrlParam(urlParam);
    if (raw !== null) return raw;
  }
  if (stickyKey) {
    const raw = readSticky(stickyKey);
    if (raw !== null) return raw;
  }
  if (flag.kind === 'ramp' && posthogKey) return readFeatureFlag(posthogKey) ?? undefined;
  return undefined;
}
