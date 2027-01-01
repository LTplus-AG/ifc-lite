/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createElement } from 'react';
import { BinaryCacheWriter, toCacheDataStore } from '@ifc-lite/cache';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import type { GeometryResult } from '@ifc-lite/geometry';
import { getToasts, dismiss } from '@/components/ui/toast-store.js';
import { LoadReportPanel } from '@/components/viewer/LoadReportPanel.js';
import { decodeCachedMetadata } from '@/hooks/ifcCacheDecode.js';
import { createModelFinalizer, type ModelFinalizerContext } from '@/hooks/ingest/modelFinalize.js';
import { requiredModule } from '@/i18n/__tests__/required-module.js';
import { resolve } from '@/i18n/registry.js';
import { EntityBlockIndex } from '@/lib/unbounded/entity-block-index.js';
import { detectUnitsFromHeadTail } from '@/lib/unbounded/step-unit-decode.js';
import { UnboundedDataStore, type UnboundedFileReader } from '@/lib/unbounded/unbounded-data-store.js';
import { useViewerStore } from '@/store/index.js';
import { instancedShardSupplyToken } from '@/store/instancedShardQueue.js';
import { cleanup, render } from '@/test/render.js';
import type { MixedProjectUnits } from './mixed-project-units.js';

// Loaded inside the tests: both modules are new with #14566, so without them each test fails instead of the whole file.
const comparison = () => requiredModule(() => import('./mixed-project-units.js'), 'the viewer compares the units of all projects');
const streamedComparison = () => requiredModule(
  () => import('@/lib/unbounded/unbounded-project-units.js'), 'read-only streaming compares the units of all projects');
const mixedProjectUnitsOf = async (store: IfcDataStore | null) => (await comparison()).mixedProjectUnitsOf(store);
/** As the load does: the drawn units come from the scout, which reads the `head` and the `tail` of the file. */
const readMixedProjectUnits = async (text: string, projectIds: number[], head = text, tail = '') => {
  const enc = new TextEncoder();
  const drawn = detectUnitsFromHeadTail(enc.encode(head), enc.encode(tail));
  return (await streamedComparison()).readMixedProjectUnits(streamed(text), projectIds, drawn);
};
const messages = async (mixed: MixedProjectUnits[]) => (await comparison()).mixedProjectUnitMessages(resolve, 'merged.ifc', mixed);

afterEach(() => {
  cleanup();
  for (const { id } of getToasts()) dismiss(id);
  useViewerStore.getState().clearAllModels();
});

const M = 'IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)';
const MM = 'IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)';
const RAD = 'IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)';
/** A unit over an SI unit: `{at}` is this unit's id, `{at}1` its measure, `{at}2` the measure's unit. */
const conversion = (type: string, name: string, factor: string, si: string) =>
  `IFCCONVERSIONBASEDUNIT($,.${type}.,'${name}',#{at}1);\n#{at}1=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(${factor}),#{at}2);\n#{at}2=${si}`;
const degree = (factor = '0.0174532925199433') => conversion('PLANEANGLEUNIT', 'DEGREE', factor, RAD);
const foot = (name: string, factor: string) => conversion('LENGTHUNIT', name, factor, M);
/** A length unit defined through another one that is no SI unit. */
const over = (name: string, factor: string, unit: string) => conversion('LENGTHUNIT', name, factor, unit.replaceAll('{at}', '{at}2'));
const ROD = over('ROD', '16.5', foot('FOOT', '0.3048'));
const FURLONG = over('FURLONG', '10.', over('CHAIN', '4.', ROD));
const CONTEXT_UNIT = "IFCCONTEXTDEPENDENTUNIT(#9,.LENGTHUNIT.,'PACES')";

/** One project per entry, in file order. `null` = a project without a unit assignment. */
function step(projects: readonly (readonly string[] | null)[], ids = projects.map((_, i) => i + 1)): string {
  return ['ISO-10303-21;', 'HEADER;', "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;', ...projects.flatMap((units, i) => {
    const p = ids[i]!;
    const project = `#${p}=IFCPROJECT('p${p}',$,'Project ${p}',$,$,$,$,(),${units ? `#${p}00` : '$'});`;
    if (!units) return [project];
    const unitIds = units.map((_, u) => `${p}0${u + 1}`);
    return [project, `#${p}00=IFCUNITASSIGNMENT((${unitIds.map((id) => `#${id}`).join(',')}));`,
      ...units.map((unit, u) => `#${unitIds[u]}=${unit.replaceAll('{at}', unitIds[u]!)};`)];
  }), 'ENDSEC;', 'END-ISO-10303-21;'].join('\n');
}

const bytesOf = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
const parse = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(bytesOf(text), { disableWorkerScan: true });

/** The same file as a read-only streaming session holds it: an index over the file, in blocks that end at `cuts`, records read on demand. */
function streamed(text: string, cuts: readonly number[] = [], file: UnboundedFileReader = new File([text], 'streamed.ifc')): UnboundedDataStore {
  const blocks = new EntityBlockIndex(4);
  const starts = [0, ...cuts];
  starts.forEach((start, i) => blocks.appendBatch(
    Uint32Array.of(1), Uint32Array.of(0xffffff), Uint32Array.of(start), Uint32Array.of(0), Uint32Array.of((starts[i + 1] ?? file.size) - start)));
  const lookup = { lookupGuid: async () => [], lookupEntityRels: async () => ({ psetIds: [], typeIds: [] }) };
  return new UnboundedDataStore(file, EntityBlockIndex.fromSerialized(blocks.finalize()), lookup, 'IFC4', 1);
}

/** The units of the projects, everything drawn in the first one. */
const length = (...units: (string | null)[]): MixedProjectUnits => ({ kind: 'length', units, drawn: units[0]! });
const angle = (...units: (string | null)[]): MixedProjectUnits => ({ kind: 'angle', units, drawn: units[0]! });

const cases: [string, (readonly string[] | null)[], MixedProjectUnits[]][] = [
  ['metres and millimetres', [[M, RAD], [MM, RAD]], [length('m', 'mm')]],
  ['degrees and radians', [[M, degree()], [M, RAD]], [angle('°', 'rad')]],
  ['a length and an angle', [[MM, RAD], [M, degree()]], [length('mm', 'm'), angle('rad', '°')]],
  ['only the third project differs', [[M, RAD], [M, RAD], [MM, RAD]], [length('m', 'mm')]],
  ['a unit is listed once', [[M], [MM], [MM], [M]], [length('m', 'mm')]],
  ['a later unit that cannot be read', [[M], [CONTEXT_UNIT]], [length('m', null)]],
  ['equal units', [[MM, degree()], [MM, degree()]], []],
  ['a rounded degree', [[M, degree()], [M, degree('1.745E-2')]], []],
  ['one project', [[MM, degree()]], []],
  ['a later project without an angle unit', [[M, degree()], [M]], []],
  ['a later project without units', [[MM, degree()], null], []],
];

describe('projects in different units (#14566)', () => {
  for (const [name, projects, expected] of cases) {
    it(`parsed: ${name}`, async () => {
      assert.deepEqual(await mixedProjectUnitsOf(await parse(step(projects))), expected);
    });
    it(`streamed: ${name}`, async () => {
      const ids = projects.map((_, i) => i + 1);
      assert.deepEqual(await readMixedProjectUnits(step(projects), ids), expected);
    });
  }

  it('tells a foot from a US survey foot, by the factor where the reader gives both one symbol', async () => {
    const text = step([[foot('FOOT', '0.3048')], [foot('US SURVEY FOOT', '0.304800609601219')]]);
    assert.deepEqual(await mixedProjectUnitsOf(await parse(text)), [length('ft', 'US SURVEY FOOT')]);
    assert.deepEqual(await readMixedProjectUnits(text, [1, 2]), [length('ft (0.3048 m)', 'ft (0.3048006 m)')]);
  });

  it('streamed: reads units that are defined through other conversion units', async () => {
    const { readMixedProjectUnits: read } = await streamedComparison();
    const drawn = { lengthScale: 201.168, planeAngleToRadians: Math.PI / 180 };
    assert.deepEqual(await read(streamed(step([[FURLONG], [ROD]])), [1, 2], drawn), [length('FURLONG', 'ROD')]);
    assert.deepEqual(await read(streamed(step([[FURLONG], [FURLONG]])), [1, 2], drawn), []);
  });

  it('streamed: reads a unit by the rules of the geometry (#14664)', async () => {
    const { readMixedProjectUnits: read } = await streamedComparison();
    const foreign = foot('FOOT', '304.8'), own = foot('FOOT', '0.3048');
    // The name of a foot decides, not a factor that was written for millimetres.
    assert.deepEqual(await read(streamed(step([[own], [foreign], [own]])), [1, 2, 3], { lengthScale: 0.3048, planeAngleToRadians: 1 }), []);
    assert.deepEqual(await read(streamed(step([[M], [foreign]])), [1, 2], { lengthScale: 1, planeAngleToRadians: 1 }), [length('m', 'ft')]);
    // Eight units below the project's own one, all of a factor of 2.
    const link = (i: number) => `IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'U${i}',#${5001 + 2 * i});\n#${5001 + 2 * i}=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(2.),#${5002 + 2 * i});\n#${5002 + 2 * i}=`;
    const deep = Array.from({ length: 9 }, (_, i) => link(i)).join('') + M;
    assert.deepEqual(await read(streamed(step([[deep], [over('SAME', '512.', M)]])), [1, 2], { lengthScale: 512, planeAngleToRadians: 1 }), []);
    // An angle unit without a usable factor is passed over.
    assert.deepEqual(await read(streamed(step([[M, RAD], [M, degree('0.'), RAD]])), [1, 2], { lengthScale: 1, planeAngleToRadians: 1 }), []);
  });

  for (const factor of ['$', '0.']) {
    it(`streamed: a unit keeps the size its name tells when its factor is ${factor} and the first project has no units (#14664)`, async () => {
      const sizes = { FOOT: ['ft', 0.3048], INCH: ['in', 0.0254], YARD: ['yd', 0.9144], 'US SURVEY FOOT': ['ft', 1200 / 3937] } as const;
      const { readMixedProjectUnits: read } = await streamedComparison();
      for (const [name, [symbol, lengthScale]] of Object.entries(sizes)) {
        const file = streamed(step([null, [conversion('LENGTHUNIT', name, factor, M)]]));
        assert.deepEqual(await read(file, [1, 2], { lengthScale, planeAngleToRadians: 1 }), [], name);
        assert.deepEqual(await read(file, [1, 2], { lengthScale: 1, planeAngleToRadians: 1 }), [length('m', symbol)], name);
      }
      const angles = streamed(step([null, [M, degree(factor)]]));
      assert.deepEqual(await read(angles, [1, 2], { lengthScale: 1, planeAngleToRadians: Math.PI / 180 }), []);
      assert.deepEqual(await read(angles, [1, 2], { lengthScale: 1, planeAngleToRadians: 1 }), [angle('rad', '°')]);
    });
  }

  it('parsed: reads units that are defined through other conversion units', async () => {
    // Both have the factor 3: only the unit it is given in tells them apart.
    const yard = over('YARD', '3.', foot('FOOT', '0.3048'));
    assert.deepEqual(await mixedProjectUnitsOf(await parse(step([[yard], [foot('TRIPLE', '3.')]]))), [length('yd', 'TRIPLE')]);
    assert.deepEqual(await mixedProjectUnitsOf(await parse(step([[yard], [foot('YARD', '0.9144')]]))), []);
  });

  it('reads an undeclared first unit as it is drawn, streamed or not', async () => {
    const text = step([[M], [M, degree()], [M, RAD]]);
    assert.deepEqual(await mixedProjectUnitsOf(await parse(text)), [angle('rad', '°')]);
    assert.deepEqual(await readMixedProjectUnits(text, [1, 2, 3]), [angle('rad', '°')]);
  });

  it('compares a later project with what is drawn when the first one has no unit assignment', async () => {
    const text = step([null, [MM, RAD]]);
    assert.deepEqual(await mixedProjectUnitsOf(await parse(text)), [length('m', 'mm')]);
    // The scout finds the first project and knows that it has no units, whether it reaches the second one or not.
    assert.deepEqual(await readMixedProjectUnits(text, [1, 2]), [length('m', 'mm')]);
    assert.deepEqual(await readMixedProjectUnits(text, [1, 2], text.slice(0, text.indexOf('#2=IFCPROJECT'))), [length('m', 'mm')]);
  });

  it('names the unit each reader draws in when the first one cannot be read', async () => {
    const text = step([[CONTEXT_UNIT], [M]]);
    assert.deepEqual(await mixedProjectUnitsOf(await parse(text)), [length(null, 'm')]);
    assert.deepEqual(await readMixedProjectUnits(text, [1, 2]), [{ ...length(null, 'm'), drawn: 'm' }]);
  });

  it('names the unit of a later project when the scout does not reach the first one', async () => {
    const text = step([[MM, degree()], [M, RAD]]);
    const [first, second] = [text.indexOf('#1=IFCPROJECT'), text.indexOf('#2=IFCPROJECT')];
    assert.deepEqual(await readMixedProjectUnits(text, [1, 2], text.slice(0, first), text.slice(second)),
      [{ kind: 'length', units: ['mm', 'm'], drawn: 'm' }, { kind: 'angle', units: ['°', 'rad'], drawn: 'rad' }]);
  });

  it('names metres and degrees when the scout finds the first project but not its units', async () => {
    const text = step([[MM, RAD], [foot('FOOT', '0.3048'), degree()]]);
    const head = text.slice(0, text.indexOf('#100=IFCUNITASSIGNMENT'));
    assert.match(head, /#1=IFCPROJECT/);
    assert.deepEqual(await readMixedProjectUnits(text, [1, 2], head, 'ENDSEC;END-ISO-10303-21;'),
      [{ kind: 'length', units: ['mm', 'ft'], drawn: 'm' }, { kind: 'angle', units: ['rad', '°'], drawn: '°' }]);
  });

  it('takes the first project in the file, not the lowest id', async () => {
    const text = step([[MM], [M]], [7, 2]);
    assert.deepEqual(await mixedProjectUnitsOf(await parse(text)), [length('mm', 'm')]);
    assert.deepEqual(await readMixedProjectUnits(text, [2, 7]), [length('mm', 'm')]);
  });

  it('reads thousands of projects in a few reads, in file order', async () => {
    // The first project in the file has the highest id and is the only one in millimetres.
    const ids = Array.from({ length: 2000 }, (_, i) => 102_000 - i);
    const text = step(ids.map((_, i) => [i === 0 ? MM : M]), ids);
    const file = new File([text], 'streamed.ifc');
    let reads = 0;
    const store = streamed(text, [text.indexOf('#101000=IFCPROJECT')], {
      size: file.size, slice: (start, end) => { reads++; return file.slice(start, end); },
    });
    const { readMixedProjectUnits: read } = await streamedComparison();
    assert.deepEqual(await read(store, [...ids].reverse(), { lengthScale: 0.001, planeAngleToRadians: 1 }), [length('mm', 'm')]);
    assert.ok(reads <= 10, `${reads} reads`);
  });

  it('reads on when the projects do not fit into one batch', async () => {
    const text = ['1', '2', '3'].reduce(
      (whole, p) => whole.replace(`'Project ${p}'`, `'${'x'.repeat(1_500_000)}'`), step([[M], [M], [MM]]));
    const store = streamed(text, [text.indexOf('#2=IFCPROJECT'), text.indexOf('#3=IFCPROJECT')]);
    assert.equal((await store.fetchStepRecordsBatchBudgeted([1, 2, 3])).truncated, true, 'premise: more than one batch');
    const { readMixedProjectUnits: read } = await streamedComparison();
    assert.deepEqual(await read(store, [1, 2, 3], { lengthScale: 1, planeAngleToRadians: 1 }), [length('m', 'mm')]);
  });

  it('finds them in a store restored from the cache', async () => {
    const text = step([[MM], [M]], [7, 2]);
    const sourceBuffer = bytesOf(text);
    const buffer = await new BinaryCacheWriter().write(toCacheDataStore(await parse(text)), undefined, sourceBuffer, { includeGeometry: false });
    const { dataStore } = await decodeCachedMetadata({ buffer, sourceBuffer }, undefined, NOOP_LOAD_TRACE);
    assert.deepEqual(await mixedProjectUnitsOf(dataStore), [length('mm', 'm')]);
  });

  it('says nothing for a store without a source', async () => {
    const store = await parse(step([[MM], [M]]));
    assert.deepEqual(await mixedProjectUnitsOf({ ...store, source: { ...store.source, length: 0 } as IfcDataStore['source'] }), []);
    assert.deepEqual(await mixedProjectUnitsOf(null), []);
  });

  it('streamed: names only units that cannot be read when each project is drawn in its own (#14634)', async () => {
    const { readMixedProjectUnits: read } = await streamedComparison();
    const first = { lengthScale: 0.001, planeAngleToRadians: 1 };
    const projectUnits = { scales: [first, { lengthScale: 1, planeAngleToRadians: 1 }], starts: Uint32Array.of(2), classes: Uint16Array.of(1) };
    const of = (...projects: string[][]) => read(streamed(step(projects)), projects.map((_, i) => i + 1), { ...first, projectUnits });
    assert.deepEqual(await of([MM, RAD], [M, degree()]), []);
    const mixed = await of([MM, RAD], [M, RAD], [CONTEXT_UNIT, RAD]);
    assert.deepEqual(await messages(mixed), [
      '"merged.ifc" holds projects in different units, and the length unit of at least one of them cannot be read. The 3D view draws that project in mm, so its objects can have the wrong size and position. All other projects are drawn in their own unit.',
    ]);
    const PACED_ANGLE = "IFCCONTEXTDEPENDENTUNIT(#9,.PLANEANGLEUNIT.,'PACES')";
    assert.match((await messages(await of([MM, RAD], [M, PACED_ANGLE]))).join(), /the angle unit of at least one of them cannot be read.* in rad,/);
    // As the normal loader: it knows a foot by its name, but refuses these two whatever their names say.
    const unread = async (...units: string[]) => (await of([MM, RAD], units)).map(({ kind }) => kind);
    for (const factor of ['$', '0.', '-1.']) {
      assert.deepEqual(await unread(foot('FOOT', factor), RAD), [], factor);
      assert.deepEqual(await unread(foot('US SURVEY FOOT', factor), RAD), ['length'], factor);
      assert.deepEqual(await unread(M, degree(factor)), ['angle'], factor);
    }
    // It leaves out a prefix that IFC does not define, and says so on the console only.
    assert.deepEqual(await unread('IFCSIUNIT(*,.LENGTHUNIT.,.BANANA.,.METRE.)', RAD), []);
    // A unit, or all units, that the file does not hold.
    const without = async (record: RegExp) => {
      const text = step([[MM, RAD], [M, RAD]]);
      assert.match(text, record);
      return (await read(streamed(text.replace(record, '')), [1, 2], { ...first, projectUnits })).map(({ kind }) => kind);
    };
    assert.deepEqual(await without(/#201=.*\n/), ['length']);
    assert.deepEqual(await without(/#200=.*\n/), ['length']);
  });

  it('names every unit and the one that is drawn', async () => {
    assert.deepEqual(await messages([length('mm', 'm', null), angle('°', 'rad')]), [
      '"merged.ifc" holds projects in different length units (mm, m, unreadable unit). The 3D view draws everything in one unit (mm), so objects of projects in another unit can have the wrong size and position. To see them correctly, open the source files instead.',
      '"merged.ifc" holds projects in different angle units (°, rad). The 3D view draws everything in one unit (°), so arcs and slopes of projects in another unit can be wrong. To see them correctly, open the source files instead.',
    ]);
  });

  it('names a drawn unit that no project has', async () => {
    const [message] = await messages([{ kind: 'length', units: ['mm', 'ft'], drawn: 'm' }]);
    assert.match(message!, /\(mm, ft\)\. The 3D view draws everything in one unit \(m\)/);
  });

  it('names no drawn unit when the first one cannot be read', async () => {
    assert.deepEqual(await messages([length(null, 'm')]), [
      '"merged.ifc" holds projects in different units (unreadable unit, m), and the first project’s unit cannot be read. The 3D view uses one unit for the whole file, so objects can have the wrong size, position or shape.',
    ]);
  });
});

const EMPTY_GEOMETRY: GeometryResult = {
  meshes: [], totalVertices: 0, totalTriangles: 0,
  coordinateInfo: {
    originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false,
    originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
    shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
  },
};

/** The finalizer a load of `kind` publishes through, with nothing else in progress. */
function finalizer(kind: 'primary' | 'federated') {
  const state = useViewerStore.getState();
  const modelId = `mixed-${kind}`;
  if (kind === 'primary') {
    state.upsertModel({
      id: modelId, name: 'merged.ifc', ifcDataStore: null, geometryResult: null, visible: true, collapsed: false,
      schemaVersion: 'IFC4', loadedAt: 0, fileSize: 1, idOffset: 0, maxExpressId: 0,
    });
  }
  const ctx = {
    modelId, fileName: 'merged.ifc', target: { kind, modelId }, file: undefined, processedModel: undefined, options: undefined,
    trace: NOOP_LOAD_TRACE, activity: {}, isStale: () => false, isCurrent: () => true, refusedBesideStreamed: () => false, setProgress: () => {},
    registerModelOffset: state.registerModelOffset, updateModel: state.updateModel,
    live: { placementIdentity: Promise.resolve(undefined), modelSourceIdentity: 'merged.ifc:1', loadedBufferByteLength: 1, loadDiagnostics: null, format: 'ifc', shardGeneration: instancedShardSupplyToken(modelId) },
  } as unknown as ModelFinalizerContext;
  return { modelId, finalize: createModelFinalizer(ctx) };
}

describe('parsed loads no longer warn once each project draws in its own units (#14634)', () => {
  for (const kind of ['primary', 'federated'] as const) {
    for (const loadPath of ['wasm', 'cache'] as const) {
      it(`${kind} ${loadPath} load: stays quiet and leaves load report clean`, async () => {
        const { modelId, finalize } = finalizer(kind);
        await finalize(await parse(step([[M], [MM]])), { ...EMPTY_GEOMETRY }, 'IFC4', { loadPath });
        assert.deepEqual(getToasts(), []);
        assert.deepEqual(useViewerStore.getState().models.get(modelId)?.mixedProjectUnits, []);
        const panel = render(createElement(LoadReportPanel, {}));
        assert.doesNotMatch(panel.textContent ?? '', /projects in different length units/);
      });
    }
  }

  it('stays quiet for projects in equal units', async () => {
    const { modelId, finalize } = finalizer('primary');
    await finalize(await parse(step([[MM, RAD], [MM, RAD]])), { ...EMPTY_GEOMETRY }, 'IFC4', { loadPath: 'wasm' });
    assert.deepEqual(getToasts(), []);
    assert.deepEqual(useViewerStore.getState().models.get(modelId)?.mixedProjectUnits, []);
  });
});
