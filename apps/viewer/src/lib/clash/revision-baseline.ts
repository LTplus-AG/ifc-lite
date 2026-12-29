/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Persistence for the ONE clash-run "baseline" a coordinator can compare the
 * current result against (issue #3928 — `@ifc-lite/clash`'s `compareClashRevisions`
 * had no viewer consumer). Mirrors `./persistence.ts`'s localStorage pattern
 * (one JSON blob, `SaveResult` on write) but deliberately kept separate and
 * small: reviews/presets/settings are coordination decisions that must never
 * be silently lost, while a baseline is a disposable snapshot the user can
 * always re-save with one click, so it does not need that file's
 * preserve-on-unreadable machinery.
 */

import type {
  AABB,
  Clash,
  ClashDistanceKind,
  ClashElementRef,
  ClashMode,
  ClashResult,
  ClashRule,
  ClashRuleCoverage,
  ClashSeverity,
  ClashStatus,
  ClashSummary,
  Vec3,
} from '@ifc-lite/clash';
import { optionalLocalStorage } from '../storage/unreadable-entry.js';
import type { SaveResult } from './persistence.js';
import { saveFailureOf } from '../storage/save-result.js';

export const BASELINE_KEY = 'ifc-lite-clash-revision-baseline';
const SCHEMA_VERSION = 1;

/**
 * A saved baseline run plus the durable identity of every model it drew
 * clashes from — see `@ifc-lite/clash`'s `ClashRevisionSide` for why the raw
 * `ClashElementRef.model` id (an ephemeral per-load id) cannot be compared
 * across a reload on its own.
 */
export interface ClashRevisionBaseline {
  result: ClashResult;
  /** Ephemeral `ClashElementRef.model` id (as captured at save time) → durable
   *  display name (the model's filename in the viewer). */
  modelNames: Record<string, string>;
  /** Epoch-ms this baseline was captured, for the "saved 3 minutes ago" label. */
  takenAt: number;
}

/** Build the `modelId → name` map `ClashRevisionSide` needs, restricted to the
 *  models a result's own clashes actually reference (so a stale/renamed model
 *  elsewhere in the federation cannot leak in as a false "still there"). */
export function captureModelNames(
  result: ClashResult,
  models: ReadonlyMap<string, { name: string }>,
): Record<string, string> {
  const names: Record<string, string> = {};
  for (const clash of result.clashes) {
    for (const ref of [clash.a, clash.b]) {
      if (names[ref.model] !== undefined) continue;
      const name = models.get(ref.model)?.name;
      if (name !== undefined) names[ref.model] = name;
    }
  }
  return names;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function parseClashStatus(v: unknown): ClashStatus | null {
  return v === 'hard' || v === 'clearance' || v === 'touch' ? v : null;
}

function parseClashSeverity(v: unknown): ClashSeverity | null {
  return v === 'critical' || v === 'major' || v === 'minor' || v === 'info' ? v : null;
}

function parseClashMode(v: unknown): ClashMode | null {
  return v === 'hard' || v === 'clearance' ? v : null;
}

function parseDistanceKind(v: unknown): ClashDistanceKind | null {
  return v === 'mesh' || v === 'estimate' ? v : null;
}

function parseVec3(v: unknown): Vec3 | null {
  if (!Array.isArray(v) || v.length !== 3 || !isFiniteNum(v[0]) || !isFiniteNum(v[1]) || !isFiniteNum(v[2])) return null;
  return [v[0], v[1], v[2]];
}

function parseAabb(v: unknown): AABB | null {
  if (!isPlainObject(v)) return null;
  const min = parseVec3(v.min);
  const max = parseVec3(v.max);
  return min && max ? { min, max } : null;
}

function parseArray<T>(v: unknown, parseItem: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(v)) return null;
  const out: T[] = [];
  for (let i = 0; i < v.length; i++) {
    const parsed = parseItem(v[i]);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

function parseOptional<T>(v: unknown, parse: (value: unknown) => T | null): { ok: true; value: T | undefined } | { ok: false } {
  if (v === undefined) return { ok: true, value: undefined };
  const parsed = parse(v);
  return parsed === null ? { ok: false } : { ok: true, value: parsed };
}

const parseString = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const parseStringArray = (v: unknown): string[] | null => parseArray(v, parseString);

function parseStringRecord(v: unknown): Record<string, string> | null {
  if (!isPlainObject(v)) return null;
  const entries: Array<[string, string]> = [];
  for (const key of Object.keys(v)) {
    const entry = v[key];
    if (typeof entry !== 'string') return null;
    entries.push([key, entry]);
  }
  return Object.fromEntries(entries);
}

function parseNumberRecord(v: unknown): Record<string, number> | null {
  if (!isPlainObject(v)) return null;
  const entries: Array<[string, number]> = [];
  for (const key of Object.keys(v)) {
    const entry = v[key];
    if (!isFiniteNum(entry)) return null;
    entries.push([key, entry]);
  }
  return Object.fromEntries(entries);
}

function parseElementRef(v: unknown): ClashElementRef | null {
  if (!isPlainObject(v) || typeof v.key !== 'string' || !isFiniteNum(v.ref)
    || typeof v.model !== 'string' || typeof v.tag !== 'string') return null;
  if (v.keyAmbiguous !== undefined && v.keyAmbiguous !== true) return null;
  if (v.name !== undefined && typeof v.name !== 'string') return null;
  return {
    key: v.key, ref: v.ref, model: v.model, tag: v.tag,
    ...(v.keyAmbiguous === true ? { keyAmbiguous: true } : {}),
    ...(v.name !== undefined ? { name: v.name } : {}),
  };
}

function parseClash(v: unknown): Clash | null {
  if (!isPlainObject(v) || typeof v.id !== 'string' || typeof v.rule !== 'string' || !isFiniteNum(v.distance)) return null;
  const status = parseClashStatus(v.status);
  const severity = parseClashSeverity(v.severity);
  const a = parseElementRef(v.a);
  const b = parseElementRef(v.b);
  const point = parseVec3(v.point);
  const bounds = parseAabb(v.bounds);
  const distanceKind = parseOptional(v.distanceKind, parseDistanceKind);
  if (!status || !severity || !a || !b || !point || !bounds || !distanceKind.ok) return null;
  if (v.depthFloor !== undefined && !isFiniteNum(v.depthFloor)) return null;
  return {
    id: v.id, a, b, rule: v.rule, status, distance: v.distance,
    ...(distanceKind.value !== undefined ? { distanceKind: distanceKind.value } : {}),
    ...(v.depthFloor !== undefined ? { depthFloor: v.depthFloor } : {}),
    point, bounds, severity,
  };
}

function parseSummary(v: unknown): ClashSummary | null {
  if (!isPlainObject(v) || !isFiniteNum(v.total) || !isPlainObject(v.bySeverity)) return null;
  const byRule = parseNumberRecord(v.byRule);
  const byTypePair = parseNumberRecord(v.byTypePair);
  const byStorey = parseOptional(v.byStorey, parseNumberRecord);
  const s = v.bySeverity;
  if (!byRule || !byTypePair || !byStorey.ok
    || !isFiniteNum(s.critical) || !isFiniteNum(s.major) || !isFiniteNum(s.minor) || !isFiniteNum(s.info)) {
    return null;
  }
  return {
    total: v.total, byRule, byTypePair,
    bySeverity: { critical: s.critical, major: s.major, minor: s.minor, info: s.info },
    ...(byStorey.value !== undefined ? { byStorey: byStorey.value } : {}),
  };
}

function parseRule(v: unknown): ClashRule | null {
  if (!isPlainObject(v) || typeof v.id !== 'string' || typeof v.name !== 'string' || typeof v.a !== 'string') return null;
  const mode = parseClashMode(v.mode);
  const severity = parseOptional(v.severity, parseClashSeverity);
  const membersA = parseOptional(v.membersA, parseStringArray);
  const membersB = parseOptional(v.membersB, parseStringArray);
  if (!mode || !severity.ok || !membersA.ok || !membersB.ok) return null;
  if (v.b !== undefined && typeof v.b !== 'string') return null;
  if (v.tolerance !== undefined && !isFiniteNum(v.tolerance)) return null;
  if (v.clearance !== undefined && !isFiniteNum(v.clearance)) return null;
  if (v.reportTouch !== undefined && typeof v.reportTouch !== 'boolean') return null;
  return {
    id: v.id, name: v.name, a: v.a,
    ...(v.b !== undefined ? { b: v.b } : {}),
    ...(membersA.value !== undefined ? { membersA: membersA.value } : {}),
    ...(membersB.value !== undefined ? { membersB: membersB.value } : {}),
    mode,
    ...(v.tolerance !== undefined ? { tolerance: v.tolerance } : {}),
    ...(v.clearance !== undefined ? { clearance: v.clearance } : {}),
    ...(severity.value !== undefined ? { severity: severity.value } : {}),
    ...(v.reportTouch !== undefined ? { reportTouch: v.reportTouch } : {}),
  };
}

function parseMatchedElement(v: unknown): { model: string; key: string; ref: number } | null {
  if (!isPlainObject(v) || typeof v.model !== 'string' || typeof v.key !== 'string' || !isFiniteNum(v.ref)) return null;
  return { model: v.model, key: v.key, ref: v.ref };
}

function parseRuleCoverage(v: unknown): ClashRuleCoverage | null {
  if (!isPlainObject(v) || typeof v.rule !== 'string' || !isFiniteNum(v.matchedA)
    || !(v.matchedB === null || isFiniteNum(v.matchedB))) return null;
  if (v.fromMembersA !== undefined && typeof v.fromMembersA !== 'boolean') return null;
  if (v.fromMembersB !== undefined && typeof v.fromMembersB !== 'boolean') return null;
  if (v.candidatesExamined !== undefined && !isFiniteNum(v.candidatesExamined)) return null;
  const matchedKeysA = parseOptional(v.matchedKeysA, parseStringArray);
  const matchedElements = parseOptional(v.matchedElements, (arr) => parseArray(arr, parseMatchedElement));
  if (!matchedKeysA.ok || !matchedElements.ok) return null;
  let matchedKeysB: string[] | null | undefined;
  if (v.matchedKeysB !== undefined) {
    if (v.matchedKeysB === null) matchedKeysB = null;
    else {
      const parsed = parseStringArray(v.matchedKeysB);
      if (!parsed) return null;
      matchedKeysB = parsed;
    }
  }
  return {
    rule: v.rule, matchedA: v.matchedA, matchedB: v.matchedB,
    ...(v.fromMembersA !== undefined ? { fromMembersA: v.fromMembersA } : {}),
    ...(v.fromMembersB !== undefined ? { fromMembersB: v.fromMembersB } : {}),
    ...(matchedKeysA.value !== undefined ? { matchedKeysA: matchedKeysA.value } : {}),
    ...(matchedKeysB !== undefined ? { matchedKeysB } : {}),
    ...(matchedElements.value !== undefined ? { matchedElements: matchedElements.value } : {}),
    ...(v.candidatesExamined !== undefined ? { candidatesExamined: v.candidatesExamined } : {}),
  };
}

function parseClashResult(v: unknown): ClashResult | null {
  if (!isPlainObject(v) || !isPlainObject(v.settings)) return null;
  if (!isFiniteNum(v.settings.tolerance) || typeof v.settings.excludeVoidsAndHosts !== 'boolean') return null;
  const summary = parseSummary(v.summary);
  const clashes = parseArray(v.clashes, parseClash);
  const rulesRun = parseArray(v.rulesRun, parseRule);
  const ruleCoverage = parseOptional(v.ruleCoverage, (arr) => parseArray(arr, parseRuleCoverage));
  if (!summary || !clashes || !rulesRun || !ruleCoverage.ok) return null;
  let truncated: ClashResult['truncated'];
  if (v.truncated !== undefined) {
    if (!isPlainObject(v.truncated) || typeof v.truncated.reason !== 'string' || !isFiniteNum(v.truncated.droppedPairs)) return null;
    truncated = { reason: v.truncated.reason, droppedPairs: v.truncated.droppedPairs };
  }
  return {
    clashes, summary,
    ...(truncated !== undefined ? { truncated } : {}),
    rulesRun,
    ...(ruleCoverage.value !== undefined ? { ruleCoverage: ruleCoverage.value } : {}),
    settings: { tolerance: v.settings.tolerance, excludeVoidsAndHosts: v.settings.excludeVoidsAndHosts },
  };
}

/** The native baseline format also serves as the portable backup codec. */
export function decodeRevisionBaseline(text: string): ClashRevisionBaseline {
  const parsed: unknown = JSON.parse(text);
  if (!isPlainObject(parsed) || parsed.schemaVersion !== SCHEMA_VERSION || !isPlainObject(parsed.baseline)) {
    throw new Error('Invalid or unsupported saved clash baseline');
  }
  const { result: rawResult, modelNames: rawModelNames, takenAt } = parsed.baseline;
  const result = parseClashResult(rawResult);
  const modelNames = parseStringRecord(rawModelNames);
  if (!isFiniteNum(takenAt) || !result || !modelNames) {
    throw new Error('Invalid saved clash baseline result');
  }
  return { result, modelNames, takenAt };
}

/** Read the saved baseline, or `null` when none is stored / it fails to parse
 *  / its shape or schema version cannot be trusted. Every rejection is logged
 *  with a reason, never a silent swallow, so a corrupted or stale-schema
 *  value is diagnosable from the console rather than looking like "nothing
 *  was ever saved". */
export function loadRevisionBaseline(): ClashRevisionBaseline | null {
  const storage = optionalLocalStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(BASELINE_KEY);
    if (raw === null) return null;
    return decodeRevisionBaseline(raw);
  } catch (err) {
    console.warn('[clash] failed to read saved revision baseline; treating as absent.', err);
    return null;
  }
}

/**
 * Drop the per-element key arrays #3947 added to `ClashRuleCoverage`
 * (`matchedKeysA`/`matchedKeysB`) before a result is persisted as a baseline.
 *
 * They are unconditional and unbounded by rule breadth — a broad rule on a
 * large federated model can duplicate every matched element's durable key
 * into the stored baseline (#3953) — but `compareClashRevisions` (in
 * `@ifc-lite/clash`'s `revision.ts`) never reads a BASELINE's own
 * `matchedKeysA`/`matchedKeysB`: `ruleMatchedKeys` and `noMatchRuleIdSet` are
 * only ever called on the CURRENT run passed to `compareClashRevisions`, and
 * the viewer's only other consumer of a loaded baseline
 * (`ClashRevisionCompareDialog`) reads just `result.clashes.length`. Stripping
 * them here removes dead weight, not information the comparison needs —
 * every other `ClashRuleCoverage` field (the match counts, `fromMembersA/B`)
 * is small and kept.
 */
function stripUnusedCoverage(result: ClashResult): ClashResult {
  if (!result.ruleCoverage) return result;
  return {
    ...result,
    ruleCoverage: result.ruleCoverage.map(({ matchedKeysA: _a, matchedKeysB: _b, matchedElements: _objects, ...rest }) => rest),
  };
}

const baselineListeners = new Set<() => void>();
export function notifyBaselineChange(): void {
  for (const listener of baselineListeners) {
    try { listener(); } catch (error) { console.warn('[clash] baseline change listener failed', error); }
  }
}
/** Native saves, clears and writes from another tab invalidate baseline-derived evidence. */
export function subscribeRevisionBaseline(listener: () => void): () => void {
  baselineListeners.add(listener);
  const onStorage = (event: StorageEvent) => { if (event.key === BASELINE_KEY || event.key === null) listener(); };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => { baselineListeners.delete(listener); if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage); };
}

export function encodeRevisionBaseline(baseline: ClashRevisionBaseline): string {
  return JSON.stringify({ schemaVersion: SCHEMA_VERSION, baseline: { ...baseline, result: stripUnusedCoverage(baseline.result) } });
}

/** Save (or clear, with `null`) the baseline. */
export function saveRevisionBaseline(baseline: ClashRevisionBaseline | null): SaveResult {
  const storage = optionalLocalStorage();
  if (!storage) return saveFailureOf('unreadable', 'notices.save.unavailable', 'clashBaseline');
  try {
    if (baseline === null) {
      storage.removeItem(BASELINE_KEY);
      notifyBaselineChange();
      return { ok: true };
    }
    const payload = encodeRevisionBaseline(baseline);
    storage.setItem(BASELINE_KEY, payload);
    notifyBaselineChange();
    return { ok: true };
  } catch (error) {
    console.warn('[clash] failed to save revision baseline', error);
    return saveFailureOf('quota', 'notices.save.full', 'clashBaseline');
  }
}
