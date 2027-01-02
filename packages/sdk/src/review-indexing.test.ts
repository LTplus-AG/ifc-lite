/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import type { Clash, ClashResult } from '@ifc-lite/clash';
import type { ValidationReport } from '@ifc-lite/ids';
import { contiguousSourceBytes } from '@ifc-lite/parser';
import {
  buildCards,
  clashFindings,
  resolveElement,
  totalsForCards,
  validationFindings,
  type FindingRun,
  type NativeReviewModel,
  type ReviewFinding,
  type ReviewModel,
  type SavedAnalysisRun,
  type SavedValidationReport,
} from './review.js';
import { projectPortableAnalysis, projectPortableValidation } from './review/portable-projection.js';
import type { PortableOwner } from './review/portable-native-owners.js';

function countedArray<T>(items: T[]): { array: T[]; reads: () => number } {
  let count = 0;
  const array = new Proxy(items, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) count++;
      return Reflect.get(target, key, receiver);
    },
  });
  return { array, reads: () => count };
}

function sha256Hex(index: number): string {
  return index.toString(16).padStart(64, 'a');
}

function makeModel(
  id: string,
  name: string,
  guids: ReadonlyMap<string, number>,
  options: { sourceIdentity?: string; storeyPrefix?: string } = {},
): ReviewModel {
  const byExpress = new Map<number, string>();
  for (const [guid, expressId] of guids) byExpress.set(expressId, guid);
  return {
    id,
    name,
    ...(options.sourceIdentity ? { sourceIdentity: options.sourceIdentity } : {}),
    expressIdOf: globalId => guids.get(globalId) ?? 0,
    globalIdOf: expressId => byExpress.get(expressId) ?? '',
    ...(options.storeyPrefix ? { storeyOf: expressId => `${options.storeyPrefix}-${expressId}` } : {}),
  };
}

function makeRun(id: string, temporal: 'current' | 'historical' = 'current'): FindingRun {
  return {
    id,
    source: 'validation',
    temporal,
    label: 'Check',
    capturedAt: '2026-01-01T00:00:00.000Z',
    complete: temporal === 'current',
    incomplete: [],
    models: [],
  };
}

describe('review linear indexing and shared-element card assembly', () => {
  it('buildCards indexes models once instead of scanning models per finding element', () => {
    const modelCount = 24;
    const rawModels: ReviewModel[] = [];
    const findings: ReviewFinding[] = [];
    const run = makeRun('validation:current');

    for (let m = 0; m < modelCount; m++) {
      const guids = new Map<string, number>();
      for (let e = 0; e < 5; e++) guids.set(`GUID_${m}_${e}`, (m + 1) * 100 + e);
      // Include duplicate display names disambiguated by unique sourceIdentity hashes.
      const sharedName = m < 4 ? 'shared.ifc' : `model-${m}.ifc`;
      rawModels.push(makeModel(`m-${m}`, sharedName, guids, {
        ...(m < 4 ? { sourceIdentity: sha256Hex(m + 1) } : {}),
      }));
    }

    for (let i = 0; i < 120; i++) {
      const m = i % modelCount;
      const e = Math.floor(i / modelCount);
      const byNameOnly = i % 3 === 0 && m >= 4;
      findings.push({
        id: `f-${i}`,
        lineage: `lin-${i}`,
        source: 'validation',
        run,
        elements: [{
          globalId: `GUID_${m}_${e}`,
          modelId: byNameOnly ? null : `m-${m}`,
          modelName: m < 4 ? 'shared.ifc' : `model-${m}.ifc`,
          ifcType: 'IfcWall',
        }],
        nativeStatus: 'failed',
        title: 'Spec',
        detail: ['Missing property'],
        lifecycle: 'observed',
        disciplines: ['architecture'],
        storeys: ['Level 1'],
        evidence: { kind: 'validation', specificationId: 's1', modelId: `m-${m}`, expressId: (m + 1) * 100 + e },
      });
    }

    const tracked = countedArray(rawModels);
    const { cards, totals } = buildCards(findings, tracked.array);

    expect(cards).toHaveLength(120);
    expect(totals.uniqueElements).toBe(120);
    expect(totals.currentFindings).toBe(120);
    expect(cards.every(card => card.identity === 'validated')).toBe(true);
    expect(tracked.reads()).toBeLessThanOrEqual(modelCount * 2);
  });

  it('buildCards avoids quadratic byElement copies and repeated related-list sorts for a busy element', () => {
    const clashCount = 80;
    const guids = new Map<string, number>([['SLAB_MAIN', 1]]);
    for (let i = 0; i < clashCount; i++) guids.set(`PIPE_${i}`, i + 2);
    const models: ReviewModel[] = [makeModel('m-0', 'fed.ifc', guids)];
    const run: FindingRun = {
      id: 'clash:current',
      source: 'clash',
      temporal: 'current',
      label: 'MEP vs Slab',
      capturedAt: null,
      complete: true,
      incomplete: [],
      models: ['fed.ifc'],
    };

    const findings: ReviewFinding[] = [];
    for (let i = 0; i < clashCount; i++) {
      findings.push({
        id: `clash:current#c-${i}`,
        lineage: `clash|c-${i}`,
        source: 'clash',
        run,
        elements: [
          { globalId: 'SLAB_MAIN', modelId: 'm-0', modelName: 'fed.ifc', ifcType: 'IfcSlab' },
          { globalId: `PIPE_${i}`, modelId: 'm-0', modelName: 'fed.ifc', ifcType: 'IfcPipeSegment' },
        ],
        nativeStatus: 'hard',
        title: 'IfcSlab × IfcPipeSegment',
        detail: ['rule r1'],
        lifecycle: 'observed',
        disciplines: ['structural'],
        storeys: ['Level 1'],
        evidence: { kind: 'clash', clashId: `c-${i}`, occurrenceKey: `occ-${i}`, reviewKey: `rk-${i}` },
      });
    }

    const slabKey = 'fed.ifc\u001fSLAB_MAIN';
    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    let sortCalls = 0;
    let slabArraySets = 0;
    let built: ReturnType<typeof buildCards>;
    try {
      built = buildCards(findings, models);
      sortCalls = sortSpy.mock.calls.length;
      for (const call of mapSetSpy.mock.calls) {
        if (call[0] === slabKey && Array.isArray(call[1])) slabArraySets++;
      }
    } finally {
      mapSetSpy.mockRestore();
      sortSpy.mockRestore();
    }

    expect(built.cards).toHaveLength(clashCount);
    expect(slabArraySets).toBe(1);
    expect(sortCalls).toBeLessThanOrEqual(4);

    const allKeys = built.cards.map(card => card.key).slice().sort();
    for (const card of built.cards) {
      expect(card.identity).toBe('validated');
      expect(card.related).toEqual(allKeys.filter(other => other !== card.key));
    }
  });

  it('validationFindings indexes models once across all failed entities', () => {
    const modelCount = 20;
    const rawModels: ReviewModel[] = [];
    for (let m = 0; m < modelCount; m++) {
      const guids = new Map<string, number>();
      if (m === modelCount - 1) {
        for (let e = 1; e <= 100; e++) guids.set(`VAL_${e}`, e);
      }
      rawModels.push(makeModel(`m-${m}`, `model-${m}.ifc`, guids, { storeyPrefix: `S${m}` }));
    }
    const targetId = `m-${modelCount - 1}`;
    const entityResults = Array.from({ length: 100 }, (_, i) => ({
      expressId: i + 1,
      modelId: targetId,
      entityType: 'IfcWall',
      entityName: `Wall ${i + 1}`,
      passed: false,
      requirementResults: [{
        requirement: { id: 'req-1', label: 'FireRating', optionality: 'required' as const },
        status: 'fail' as const,
        facetType: 'property' as const,
        checkedDescription: 'Pset_WallCommon.FireRating',
        failureReason: 'Missing',
      }],
    }));
    const report: ValidationReport = {
      source: { kind: 'rules', ruleSet: { name: 'QA Rules' } },
      modelInfo: [{ modelId: targetId, schemaVersion: 'IFC4', entityCount: 100 }],
      timestamp: new Date('2026-01-01T00:00:00.000Z'),
      summary: {
        totalSpecifications: 1,
        passedSpecifications: 0,
        failedSpecifications: 1,
        totalEntitiesChecked: 100,
        totalEntitiesPassed: 0,
        totalEntitiesFailed: 100,
        overallPassRate: 0,
      },
      specificationResults: [{
        specification: { id: 'spec-1', name: 'Wall FireRating' },
        status: 'fail',
        applicableCount: 100,
        passedCount: 0,
        failedCount: 100,
        passRate: 0,
        entityResults,
      }],
    };

    const tracked = countedArray(rawModels);
    const result = validationFindings({ report, stale: false }, tracked.array);

    expect(result.findings).toHaveLength(100);
    expect(result.findings[0]?.elements[0]?.globalId).toBe('VAL_1');
    expect(result.findings[0]?.storeys).toEqual([`S${modelCount - 1}-1`]);
    expect(result.findings[99]?.elements[0]?.modelName).toBe(`model-${modelCount - 1}.ifc`);
    expect(tracked.reads()).toBeLessThanOrEqual(modelCount * 2);
  });

  it('clashFindings indexes models once across current and historical baseline clashes', () => {
    const modelCount = 20;
    const rawModels: ReviewModel[] = [];
    for (let m = 0; m < modelCount; m++) {
      const guids = new Map<string, number>();
      if (m >= modelCount - 2) {
        for (let c = 0; c < 60; c++) guids.set(`CL_${m}_${c}`, c + 1);
      }
      rawModels.push(makeModel(`m-${m}`, `model-${m}.ifc`, guids, { storeyPrefix: `L${m}` }));
    }
    const idA = `m-${modelCount - 2}`;
    const idB = `m-${modelCount - 1}`;
    const clashes: Clash[] = Array.from({ length: 60 }, (_, c) => ({
      id: `c-${c}`,
      a: { key: `CL_${modelCount - 2}_${c}`, ref: c + 1, model: idA, tag: 'IfcWall' },
      b: { key: `CL_${modelCount - 1}_${c}`, ref: c + 1, model: idB, tag: 'IfcPipeSegment' },
      rule: 'r1',
      status: 'hard',
      distance: -0.05,
      point: [0, 0, 0],
      bounds: { min: [0, 0, 0], max: [1, 1, 1] },
      severity: 'major',
    }));
    const clashResult: ClashResult = {
      clashes,
      summary: { total: 60, byRule: { r1: 60 }, byTypePair: {}, bySeverity: { critical: 0, major: 60, minor: 0, info: 0 } },
      rulesRun: [{ id: 'r1', name: 'Wall vs Pipe', a: 'IfcWall', b: 'IfcPipeSegment', mode: 'hard' }],
      settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
    };

    const tracked = countedArray(rawModels);
    const result = clashFindings({
      current: { result: clashResult, stale: false },
      baseline: {
        result: clashResult,
        modelNames: { [idA]: `model-${modelCount - 2}.ifc`, [idB]: `model-${modelCount - 1}.ifc` },
        takenAt: Date.parse('2026-01-01T00:00:00.000Z'),
      },
    }, tracked.array);

    expect(result.runs).toHaveLength(2);
    expect(result.findings).toHaveLength(120);
    expect(result.findings[0]?.storeys).toEqual([`L${modelCount - 2}-1`, `L${modelCount - 1}-1`]);
    expect(result.findings[60]?.storeys).toEqual([]);
    expect(tracked.reads()).toBeLessThanOrEqual(modelCount * 2);
  });

  it('projectPortableAnalysis and projectPortableValidation index owners and saved models once', () => {
    const ownerCount = 20;
    const rowCount = 80;
    const targetIdx = ownerCount - 1;
    const rawOwners: PortableOwner[] = [];
    const rawSavedModels: SavedAnalysisRun['models'] = [];

    for (let i = 0; i < ownerCount; i++) {
      const hash = sha256Hex(i + 1);
      const identities = new Map<string, number>();
      const GlobalIds = new Map<number, string>();
      if (i === targetIdx) {
        for (let r = 1; r <= rowCount; r++) {
          identities.set(`PGUID_${r}`, r);
          GlobalIds.set(r, `PGUID_${r}`);
        }
      }
      const nativeModel: NativeReviewModel = {
        id: `live-${i}`,
        name: `live-${i}.ifc`,
        owner: {},
        store: {},
        source: contiguousSourceBytes(new Uint8Array([i + 1])),
        mutationView: () => null,
        expressIdOf: guid => identities.get(guid) ?? 0,
        globalIdOf: id => GlobalIds.get(id) ?? '',
      };
      rawOwners.push({ model: nativeModel, sourceSHA256: hash, identities, GlobalIds });
      rawSavedModels.push({ key: `saved-${i}`, name: `saved-${i}.ifc`, sourceContentHash: hash });
    }

    const trackedSavedModels = countedArray(rawSavedModels);
    const trackedOwnersAnalysis = countedArray(rawOwners);
    const targetKey = `saved-${targetIdx}`;
    const targetHash = sha256Hex(targetIdx + 1);

    const savedAnalysis: SavedAnalysisRun = {
      version: 1,
      kind: 'clash',
      id: 'saved-clash-run',
      capturedAt: '2026-01-01T00:00:00.000Z',
      savedAt: '2026-01-01T00:00:00.000Z',
      models: trackedSavedModels.array,
      examined: [targetKey],
      freshness: 'current',
      edited: false,
      placementRecorded: false,
      frame: null,
      result: {
        clashes: Array.from({ length: rowCount }, (_, i) => ({
          id: `sc-${i}`,
          a: { key: `PGUID_${i + 1}`, expressId: i + 1, model: targetKey, tag: 'IfcWall' },
          b: { key: `PGUID_${((i + 1) % rowCount) + 1}`, expressId: ((i + 1) % rowCount) + 1, model: targetKey, tag: 'IfcSlab' },
          rule: 'r1',
          status: 'hard',
          distance: -0.02,
          point: [0, 0, 0],
          bounds: { min: [0, 0, 0], max: [1, 1, 1] },
          severity: 'major',
        })),
        summary: { total: rowCount, byRule: { r1: rowCount }, byTypePair: {}, bySeverity: { critical: 0, major: rowCount, minor: 0, info: 0 } },
        rulesRun: [{ id: 'r1', name: 'Rule 1', a: 'IfcWall', b: 'IfcSlab', mode: 'hard' }],
        settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
      },
    };

    const projectedAnalysis = projectPortableAnalysis(savedAnalysis, trackedOwnersAnalysis.array);
    expect(projectedAnalysis.findings).toHaveLength(rowCount);
    expect(projectedAnalysis.findings[0]?.elements[0]?.modelId).toBe(`live-${targetIdx}`);
    expect(projectedAnalysis.findings[0]?.elements[0]?.nativeUnresolved).toBeUndefined();
    expect(trackedOwnersAnalysis.reads()).toBeLessThanOrEqual(ownerCount * 2);
    expect(trackedSavedModels.reads()).toBeLessThanOrEqual(ownerCount * 2);

    const trackedOwnersValidation = countedArray(rawOwners);
    const savedValidation: SavedValidationReport = {
      id: 'saved-val-report',
      name: 'Saved IDS',
      snapshot: {
        kind: 'ids-report',
        id: 'block-1',
        generatedAt: '2026-01-01T00:00:00.000Z',
        sourceName: 'IDS Check',
        summary: { checked: rowCount, passed: 0, failed: rowCount, passRate: 0 },
        checks: [],
        elementEvidence: {
          version: 1,
          observed: rowCount,
          omitted: 0,
          gaps: [],
          rows: Array.from({ length: rowCount }, (_, i) => ({
            id: `row-${i}`,
            specificationId: 's1',
            GlobalId: `PGUID_${i + 1}`,
            modelName: null,
            modelContentHash: targetHash,
            ifcType: 'IfcWall',
            title: 'Spec 1',
            nativeStatus: 'failed',
            detail: ['Missing FireRating'],
          })),
        },
      },
    };

    const projectedValidation = projectPortableValidation(savedValidation, trackedOwnersValidation.array);
    expect(projectedValidation.findings).toHaveLength(rowCount);
    expect(projectedValidation.findings[0]?.elements[0]?.modelId).toBe(`live-${targetIdx}`);
    expect(projectedValidation.findings[0]?.elements[0]?.modelName).toBe(`live-${targetIdx}.ifc`);
    expect(projectedValidation.findings[0]?.elements[0]?.nativeUnresolved).toBeUndefined();
    expect(trackedOwnersValidation.reads()).toBeLessThanOrEqual(ownerCount * 2);
  });

  it('preserves multi-element related union, duplicate-name ambiguity, and empty-findings controls', () => {
    const guidsA = new Map<string, number>([['G1', 1], ['G2', 2], ['G3', 3]]);
    const guidsB = new Map<string, number>([['G1', 10]]);
    const dupModels: ReviewModel[] = [
      makeModel('m-1', 'dup.ifc', guidsA),
      makeModel('m-2', 'dup.ifc', guidsB),
    ];
    expect(resolveElement({ globalId: 'G1', modelId: 'm-1', modelName: 'dup.ifc' }, dupModels))
      .toEqual({ state: 'ambiguous', modelNames: ['dup.ifc', 'dup.ifc'] });

    const scopedModels: ReviewModel[] = [
      makeModel('m-1', 'dup.ifc', guidsA, { sourceIdentity: sha256Hex(1) }),
      makeModel('m-2', 'dup.ifc', guidsB, { sourceIdentity: sha256Hex(2) }),
    ];
    const trackedEmpty = countedArray(scopedModels);
    const empty = buildCards([], trackedEmpty.array);
    expect(empty.cards).toEqual([]);
    expect(empty.totals).toEqual({
      uniqueElements: 0,
      unverifiedElements: 0,
      currentFindings: 0,
      historicalFindings: 0,
      cards: 0,
      topics: 0,
    });
    expect(trackedEmpty.reads()).toBe(0);

    const run = makeRun('validation:current');
    const histRun = makeRun('validation:hist', 'historical');
    const mk = (id: string, gids: string[], r: FindingRun = run, lifecycle: ReviewFinding['lifecycle'] = 'observed'): ReviewFinding => ({
      id,
      lineage: id,
      source: 'validation',
      run: r,
      elements: gids.map(globalId => ({ globalId, modelId: 'm-1', modelName: 'dup.ifc', ifcType: 'IfcWall' })),
      nativeStatus: 'failed',
      title: id,
      detail: [],
      lifecycle,
      disciplines: ['architecture'],
      storeys: [],
      evidence: { kind: 'validation', specificationId: 's', modelId: 'm-1', expressId: 1 },
    });
    // Card {G1, G2} shares G1 with {G1, G3} and shares G2 with {G2, G3} -> exercises multi-list union + dedup.
    const { cards, totals } = buildCards([
      mk('f-ab', ['G2', 'G1']),
      mk('f-ac', ['G1', 'G3']),
      mk('f-bc', ['G2', 'G3'], histRun, 'no-longer-observed'),
      mk('f-miss', ['NOPE']),
    ], scopedModels);

    expect(cards).toHaveLength(4);
    const k1 = `sha256:${sha256Hex(1)}\u001fG1`;
    const k2 = `sha256:${sha256Hex(1)}\u001fG2`;
    const k3 = `sha256:${sha256Hex(1)}\u001fG3`;
    const cardAB = cards.find(c => c.key === `${k1}\n${k2}`);
    const cardAC = cards.find(c => c.key === `${k1}\n${k3}`);
    const cardBC = cards.find(c => c.key === `${k2}\n${k3}`);
    expect(cardAB?.related).toEqual([`${k1}\n${k3}`, `${k2}\n${k3}`]);
    expect(cardAC?.related).toEqual([`${k1}\n${k2}`, `${k2}\n${k3}`]);
    expect(cardBC?.state).toBe('resolution-candidate');
    expect(totals).toEqual(totalsForCards(cards));
    expect(totals).toEqual({
      uniqueElements: 3,
      unverifiedElements: 1,
      currentFindings: 3,
      historicalFindings: 1,
      cards: 4,
      topics: 0,
    });
  });

  it('clashFindings and projectPortableAnalysis preserve string model names for "__proto__" model ids', () => {
    const protoModel = makeModel('__proto__', 'proto.ifc', new Map([['PROTO_A', 1]]), { storeyPrefix: 'P' });
    const peerModel = makeModel('peer', 'peer.ifc', new Map([['PEER_B', 2]]), { storeyPrefix: 'Q' });
    const protoModels: ReviewModel[] = [protoModel, peerModel];
    const rulesRun: ClashResult['rulesRun'] = [
      { id: 'r1', name: 'Wall vs Slab', a: 'IfcWall', b: 'IfcSlab', mode: 'hard' },
    ];
    const protoClash: Clash = {
      id: 'c-proto',
      a: { key: 'PROTO_A', ref: 1, model: '__proto__', tag: 'IfcWall' },
      b: { key: 'PEER_B', ref: 2, model: 'peer', tag: 'IfcSlab' },
      rule: 'r1',
      status: 'hard',
      distance: -0.05,
      point: [0, 0, 0],
      bounds: { min: [0, 0, 0], max: [1, 1, 1] },
      severity: 'major',
    };
    const activeResult: ClashResult = {
      clashes: [protoClash],
      summary: { total: 1, byRule: { r1: 1 }, byTypePair: {}, bySeverity: { critical: 0, major: 1, minor: 0, info: 0 } },
      rulesRun,
      settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
    };

    const currentOnly = clashFindings({ current: { result: activeResult, stale: false }, baseline: null }, protoModels);
    expect(currentOnly.runs[0]?.models).toEqual(['proto.ifc', 'peer.ifc']);
    expect(currentOnly.findings).toHaveLength(1);
    expect(currentOnly.findings[0]?.elements[0]?.modelId).toBe('__proto__');
    expect(currentOnly.findings[0]?.elements[0]?.modelName).toBe('proto.ifc');
    expect(currentOnly.findings[0]?.elements[1]?.modelName).toBe('peer.ifc');
    expect(currentOnly.findings[0]?.storeys).toEqual(['P-1', 'Q-2']);

    const cleanCurrent: ClashResult = {
      clashes: [],
      summary: { total: 0, byRule: {}, byTypePair: {}, bySeverity: { critical: 0, major: 0, minor: 0, info: 0 } },
      rulesRun,
      ruleCoverage: [{
        rule: 'r1',
        matchedA: 1,
        matchedB: 1,
        matchedKeysA: ['PROTO_A'],
        matchedKeysB: ['PEER_B'],
      }],
      settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
    };
    const compared = clashFindings({
      current: { result: cleanCurrent, stale: false },
      baseline: {
        result: activeResult,
        modelNames: Object.fromEntries([['__proto__', 'proto.ifc'], ['peer', 'peer.ifc']]),
        takenAt: Date.parse('2026-01-01T00:00:00.000Z'),
      },
    }, protoModels);
    expect(compared.findings).toHaveLength(1);
    expect(compared.findings[0]?.elements[0]?.modelName).toBe('proto.ifc');
    expect(compared.findings[0]?.lifecycle).toBe('no-longer-observed');

    const protoHash = sha256Hex(99);
    const identities = new Map<string, number>([['SP_A', 1], ['SP_B', 2]]);
    const GlobalIds = new Map<number, string>([[1, 'SP_A'], [2, 'SP_B']]);
    const owner: PortableOwner = {
      model: {
        id: 'live-proto',
        name: 'live-proto.ifc',
        owner: {},
        store: {},
        source: contiguousSourceBytes(new Uint8Array([99])),
        mutationView: () => null,
        expressIdOf: guid => identities.get(guid) ?? 0,
        globalIdOf: id => GlobalIds.get(id) ?? '',
      },
      sourceSHA256: protoHash,
      identities,
      GlobalIds,
    };
    const savedProto: SavedAnalysisRun = {
      version: 1,
      kind: 'clash',
      id: 'saved-proto-clash',
      capturedAt: '2026-01-01T00:00:00.000Z',
      savedAt: '2026-01-01T00:00:00.000Z',
      models: [{ key: '__proto__', name: 'saved-proto.ifc', sourceContentHash: protoHash }],
      examined: ['__proto__'],
      freshness: 'current',
      edited: false,
      placementRecorded: false,
      frame: null,
      result: {
        clashes: [{
          id: 'sc-proto',
          a: { key: 'SP_A', expressId: 1, model: '__proto__', tag: 'IfcWall' },
          b: { key: 'SP_B', expressId: 2, model: '__proto__', tag: 'IfcSlab' },
          rule: 'r1',
          status: 'hard',
          distance: -0.02,
          point: [0, 0, 0],
          bounds: { min: [0, 0, 0], max: [1, 1, 1] },
          severity: 'major',
        }],
        summary: { total: 1, byRule: { r1: 1 }, byTypePair: {}, bySeverity: { critical: 0, major: 1, minor: 0, info: 0 } },
        rulesRun,
        settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
      },
    };

    const projected = projectPortableAnalysis(savedProto, [owner]);
    expect(projected.runs[0]?.models).toEqual(['saved-proto.ifc']);
    expect(projected.findings).toHaveLength(1);
    expect(projected.findings[0]?.elements[0]?.modelName).toBe('saved-proto.ifc');
    expect(projected.findings[0]?.elements[1]?.modelName).toBe('saved-proto.ifc');
    expect(projected.findings[0]?.elements[0]?.modelId).toBe('live-proto');
    expect(projected.findings[0]?.elements[0]?.nativeUnresolved).toBeUndefined();
  });

  it('resolveElement and buildCards both treat NaN and non-positive expressIds as missing', () => {
    const idMap = new Map<string, number>([
      ['GUID_NAN', Number.NaN],
      ['GUID_ZERO', 0],
      ['GUID_NEG', -3],
      ['GUID_OK', 42],
    ]);
    const nanModel: ReviewModel = {
      id: 'm-nan',
      name: 'nan.ifc',
      expressIdOf: globalId => idMap.get(globalId) ?? 0,
      globalIdOf: expressId => (expressId === 42 ? 'GUID_OK' : ''),
    };
    const models: ReviewModel[] = [nanModel];
    const run = makeRun('validation:current');
    const cases = ['GUID_NAN', 'GUID_ZERO', 'GUID_NEG', 'GUID_OK'] as const;

    expect(resolveElement({ globalId: 'GUID_NAN', modelId: 'm-nan', modelName: 'nan.ifc' }, models))
      .toEqual({ state: 'missing' });
    expect(resolveElement({ globalId: 'GUID_NAN', modelId: null, modelName: 'nan.ifc' }, models))
      .toEqual({ state: 'missing' });
    expect(resolveElement({ globalId: 'GUID_ZERO', modelId: 'm-nan', modelName: 'nan.ifc' }, models))
      .toEqual({ state: 'missing' });
    expect(resolveElement({ globalId: 'GUID_NEG', modelId: 'm-nan', modelName: 'nan.ifc' }, models))
      .toEqual({ state: 'missing' });
    expect(resolveElement({ globalId: 'GUID_OK', modelId: 'm-nan', modelName: 'nan.ifc' }, models))
      .toEqual({ state: 'resolved', modelId: 'm-nan', modelName: 'nan.ifc', expressId: 42 });

    const findings: ReviewFinding[] = cases.map((globalId, idx) => ({
      id: `f-nan-${idx}`,
      lineage: `lin-nan-${idx}`,
      source: 'validation',
      run,
      elements: [{ globalId, modelId: 'm-nan', modelName: 'nan.ifc', ifcType: 'IfcWall' }],
      nativeStatus: 'failed',
      title: 'Check',
      detail: [],
      lifecycle: 'observed',
      disciplines: ['architecture'],
      storeys: [],
      evidence: { kind: 'validation', specificationId: 's1', modelId: 'm-nan', expressId: idx + 1 },
    }));

    const { cards, totals } = buildCards(findings, models);
    expect(cards).toHaveLength(4);
    for (const finding of findings) {
      const element = finding.elements[0];
      expect(element).toBeDefined();
      if (!element) continue;
      const direct = resolveElement(element, models);
      const card = cards.find(c => c.findings.some(f => f.id === finding.id));
      expect(card).toBeDefined();
      const cardElement = card?.elements[0];
      expect(cardElement?.resolution).toBe(direct.state);
      if (direct.state === 'resolved') {
        expect(card?.identity).toBe('validated');
        expect(cardElement?.expressId).toBe(direct.expressId);
        expect(cardElement?.resolvedModelId).toBe(direct.modelId);
      } else {
        expect(card?.identity).toBe('unvalidated');
        expect(cardElement?.expressId).toBeNull();
        expect(cardElement?.resolvedModelId).toBeNull();
      }
    }
    expect(totals.uniqueElements).toBe(1);
    expect(totals.unverifiedElements).toBe(3);
  });
});
