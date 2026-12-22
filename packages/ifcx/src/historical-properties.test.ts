/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import test from 'node:test';
import { StringTable } from '@ifc-lite/data';
import {
  ATTR,
  bakeLayers,
  composeFederated,
  composeIfcx,
  createLayerStack,
  createProvenanceManifest,
  extractEntities,
  extractProperties,
  IFCX_VERSION,
  PathIndex,
  validateProvenance,
  type IfcxFile,
  type IfcxNode,
} from './index.js';

const DEFAULT_CASES = process.env.IFC_PROPERTIES_DEEP === '1' ? 1024 : 48;
const BASE_SEED = 0x1fc10303;

function createRng(seed: number) {
  let state = seed >>> 0;
  return {
    nextU32(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (t ^ (t >>> 14)) >>> 0;
    },
    int(min: number, maxInclusive: number): number {
      return min + (this.nextU32() % (maxInclusive - min + 1));
    },
    pick<T>(items: readonly T[]): T {
      return items[this.nextU32() % items.length]!;
    },
    bool(): boolean {
      return (this.nextU32() & 1) === 1;
    },
  };
}

function minimalFile(data: IfcxNode[], overrides?: Partial<IfcxFile>): IfcxFile {
  return {
    header: {
      id: 'prop-test',
      ifcxVersion: IFCX_VERSION,
      dataVersion: '1.0.0',
      author: 'tester',
      timestamp: '2026-01-01T00:00:00Z',
    },
    imports: [],
    schemas: {},
    data,
    ...overrides,
  };
}

const IFC_CLASSES = ['IfcWall', 'IfcSlab', 'IfcBeam', 'IfcColumn', 'IfcDoor', 'IfcWindow'];
const MATERIALS = ['Concrete', 'Steel', 'Timber', 'Brick', 'Glass', 'Gypsum'];

// #3529, #3524: bsi::ifc::material is unpacked into the Material property set
// without being dropped, and ObjectType is never fabricated from the class code.
test('IFCX entity and property extraction keeps bsi::ifc::material and never fabricates ObjectType', () => {
  const rng = createRng(BASE_SEED ^ 0x3529);
  for (let i = 0; i < DEFAULT_CASES; i++) {
    const classCode = rng.pick(IFC_CLASSES);
    const matCode = `${rng.pick(MATERIALS)}-${rng.int(1, 999)}`;
    const matUri = `https://identifier.buildingsmart.org/uri/test/mat/${rng.int(1, 9999)}`;
    const hasObjectType = rng.bool();
    const authoredObjectType = `CustomType-${rng.int(1, 500)}`;

    const attrs: Record<string, unknown> = {
      [ATTR.CLASS]: {
        code: classCode,
        uri: `https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/${classCode}`,
      },
      [ATTR.MATERIAL]: { code: matCode, uri: matUri },
      'bsi::ifc::prop::Name': `Element-${i}`,
    };
    if (hasObjectType) {
      attrs['bsi::ifc::prop::ObjectType'] = authoredObjectType;
    }

    const file = minimalFile([{ path: `elem-${i}`, attributes: attrs }]);
    const composed = composeIfcx(file);
    const strings = new StringTable();
    const extracted = extractEntities(composed, strings);
    assert.equal(extracted.entities.count, 1);

    const expressId = extracted.pathToId.get(`elem-${i}`);
    assert.ok(expressId !== undefined);
    const gotObjectType = extracted.entities.getObjectType(expressId);
    if (hasObjectType) {
      assert.equal(gotObjectType, authoredObjectType);
    } else {
      assert.equal(gotObjectType, '', `fabricated ObjectType "${gotObjectType}" for ${classCode}`);
    }

    const props = extractProperties(composed, extracted.pathToId, strings);
    const psets = props.getForEntity(expressId);
    const matPset = psets.find((p) => p.name === 'Material');
    assert.ok(matPset, 'bsi::ifc::material was dropped from extracted property sets');
    const codeProp = matPset.properties.find((p) => p.name === 'Material');
    const uriProp = matPset.properties.find((p) => p.name === 'Uri');
    assert.equal(codeProp?.value, matCode);
    assert.equal(uriProp?.value, matUri);
  }
});

// #2890, #2336: federated composition matches single-file composition on
// multi-inherit last-listed-wins precedence and null child removal masks.
test('composeFederated agrees with composeIfcx on inherits precedence and null child masks', () => {
  const rng = createRng(BASE_SEED ^ 0x2890);
  for (let i = 0; i < DEFAULT_CASES; i++) {
    const baseCount = rng.int(2, 4);
    const data: IfcxNode[] = [];
    const inherits: Record<string, string> = {};
    const expectedConflictAttr = `val-${baseCount - 1}-${rng.int(10, 99)}`;

    for (let b = 0; b < baseCount; b++) {
      const basePath = `base-${b}`;
      inherits[`inh${b}`] = basePath;
      const val = b === baseCount - 1 ? expectedConflictAttr : `val-${b}-${rng.int(10, 99)}`;
      data.push({
        path: basePath,
        attributes: {
          'custom::shared': val,
          [`custom::only${b}`]: `only-${b}`,
        },
        children: {
          keptChild: `child-kept-${b}`,
          maskedChild: `child-masked-${b}`,
        },
      });
      data.push({ path: `child-kept-${b}`, attributes: { 'custom::tag': b } });
      data.push({ path: `child-masked-${b}`, attributes: { 'custom::tag': b } });
    }

    const ownOverride = rng.bool();
    const ownVal = `own-${rng.int(100, 999)}`;
    const childMask: Record<string, string | null> = { maskedChild: null };
    const ownAttrs: Record<string, unknown> = ownOverride ? { 'custom::shared': ownVal } : {};
    data.push({
      path: 'target',
      inherits,
      children: childMask,
      attributes: ownAttrs,
    });

    const file = minimalFile(data);
    const single = composeIfcx(file).get('target');
    const stack = createLayerStack();
    stack.addLayer(file, new ArrayBuffer(0), 'layer-0');
    const fed = composeFederated(stack).composed.get('target');

    assert.ok(single && fed);
    const expectedVal = ownOverride ? ownVal : expectedConflictAttr;
    assert.equal(single.attributes.get('custom::shared'), expectedVal);
    assert.equal(fed.attributes.get('custom::shared'), expectedVal);
    assert.equal(single.children.has('maskedChild'), false, 'single-file composition leaked null-masked inherited child');
    assert.equal(fed.children.has('maskedChild'), false, 'federated composition leaked null-masked inherited child');
    assert.equal(single.children.get('keptChild')?.path, `child-kept-${baseCount - 1}`);
    assert.equal(fed.children.get('keptChild')?.path, `child-kept-${baseCount - 1}`);
  }
});

// #2891: bakeLayers dedupeImports lets stronger (later) layers override
// weaker layers' import metadata (e.g. integrity hash) for the same URI.
test('bakeLayers dedupeImports uses strongest-layer-wins precedence', () => {
  const rng = createRng(BASE_SEED ^ 0x2891);
  for (let i = 0; i < DEFAULT_CASES; i++) {
    const layerCount = rng.int(2, 4);
    const uri = `https://example.org/schema/test-${rng.int(1, 50)}.ifcx`;
    const layers: IfcxFile[] = [];
    let lastIntegrity = '';
    for (let l = 0; l < layerCount; l++) {
      const integrity = `sha256-${l}-${rng.int(1000, 9999)}`;
      lastIntegrity = integrity;
      layers.push(minimalFile(
        [{ path: `node-${l}`, attributes: { 'custom::layer': l } }],
        {
          header: {
            id: `layer-${l}`,
            ifcxVersion: IFCX_VERSION,
            dataVersion: '1.0.0',
            author: 'tester',
            timestamp: '2026-01-01T00:00:00Z',
          },
          imports: [{ uri, integrity }],
        },
      ));
    }
    const baked = bakeLayers(layers);
    const matching = baked.imports.filter((imp) => imp.uri === uri);
    assert.equal(matching.length, 1);
    assert.equal(matching[0]!.integrity, lastIntegrity);
  }
});

// #2893: validateProvenance accepts valid manifests (merge: null or valid
// MergeRecord) and rejects manifests that omit or malform the required merge key.
test('validateProvenance validates required merge field across null, structured, omitted, and malformed shapes', () => {
  const rng = createRng(BASE_SEED ^ 0x2893);
  for (let i = 0; i < DEFAULT_CASES; i++) {
    const mergeValue = rng.bool()
      ? null
      : {
          candidate: `layer-${rng.int(1, 99)}`,
          into: `main-${rng.int(1, 9)}`,
          resolutions: [],
          waived_checks: [],
          resolver: `reviewer-${i}`,
        };
    const manifest = createProvenanceManifest({
      author: { kind: rng.bool() ? 'human' : 'agent', principal: `author-${i}` },
      intent: `property-test-${rng.int(1, 999)}`,
      created: `2026-06-${String(rng.int(1, 28)).padStart(2, '0')}T12:00:00Z`,
      base: null,
      merge: mergeValue,
    });
    assert.deepEqual(validateProvenance(manifest), []);

    const omittedMerge: Record<string, unknown> = { ...manifest };
    delete omittedMerge.merge;
    const missingErrors = validateProvenance(omittedMerge);
    assert.ok(missingErrors.length > 0, 'validateProvenance accepted a manifest with omitted merge key');

    const badMerge: Record<string, unknown> = { ...manifest, merge: rng.pick(['bad', 42, { strategy: 123 }]) };
    const badErrors = validateProvenance(badMerge);
    assert.ok(badErrors.length > 0, 'validateProvenance accepted a manifest with malformed merge field');
  }
});

// #1506: PathIndex terminates cleanly on cyclic child graphs while still
// indexing non-cyclic hierarchical paths and multi-hop paths into the cycle.
test('PathIndex guards cyclic child graphs without stack overflow', () => {
  const rng = createRng(BASE_SEED ^ 0x1506);
  for (let i = 0; i < DEFAULT_CASES; i++) {
    const cycleLen = rng.int(1, 4);
    const nodes: IfcxNode[] = [];
    for (let k = 0; k < cycleLen; k++) {
      const next = (k + 1) % cycleLen;
      nodes.push({
        path: `n${k}`,
        children: {
          next: `n${next}`,
          ...(k === cycleLen - 1 ? { leaf: 'leaf-node' } : {}),
        },
      });
    }
    nodes.push({ path: 'leaf-node', attributes: { 'custom::ok': true } });

    const stack = createLayerStack();
    stack.addLayer(minimalFile(nodes), new ArrayBuffer(0), `cyc-${i}`);
    const index = new PathIndex();
    index.buildIndex([...stack.getLayers()]);
    assert.ok(!index.getStats().hierarchicalTruncated, 'A small cycle must not exhaust the path index budget');
    assert.equal(index.resolvePath('n0'), 'n0');
    const hops = Array.from({ length: cycleLen - 1 }, () => 'next');
    const leafPath = ['n0', ...hops, 'leaf'].join('/');
    assert.equal(index.resolvePath(leafPath), 'leaf-node');
  }
});
