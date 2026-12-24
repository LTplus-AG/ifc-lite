/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Type-assigned materials on the sharded pre-pass, across the real wasm
 * boundary (#14048).
 *
 * One file is styled twice: by the serial pre-pass (`buildPrePassStreaming`),
 * the reference, and by the sharded one a browser load of 8 MB and up runs.
 * The sharded side is the shipped host and worker code from the geometry build
 * (`ShardedPrepass`, `WorkerPrepass`) with a wasm instance per worker; only the
 * `Worker` transport is replaced by a queue. Both style payloads then mesh the
 * same jobs, so the comparison is of the colours a user sees.
 */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

const DIST = new URL('../../packages/geometry/dist/', import.meta.url);
const MODULES = ['sharded-prepass.js', 'worker-prepass.js', 'geometry-parallel-ooc-dispatch.js'];
// The runner must start with only the wasm package built: the geometry build is imported when present.
const BUILT = MODULES.every((name) => existsSync(new URL(name, DIST)));
const [{ ShardedPrepass }, { WorkerPrepass }, { dispatchWorkerShardScans }] = BUILT
  ? await Promise.all(MODULES.map((name) => import(new URL(name, DIST).href)))
  : [{}, {}, {}];
const REBUILD = 'if the source is right, packages/geometry/dist is older than it: run `pnpm build`';

const TYPE_ONLY = 100, OVERRIDDEN = 200, UNTYPED = 300, TYPE_WITHOUT_MATERIAL = 400;
const TYPE_COLOUR = [204, 51, 102], OWN_COLOUR = [51, 102, 204];

const guid = (id) => String(id).padStart(22, '0');

/** A material `id` whose styled representation is `rgb`. */
const material = (id, rgb) => `#${id}=IFCMATERIAL('M${id}',$,$);
#${id + 1}=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#${id + 2}),#${id});
#${id + 2}=IFCSTYLEDREPRESENTATION(#6,'Style','Material',(#${id + 3}));
#${id + 3}=IFCSTYLEDITEM($,(#${id + 4}),$);
#${id + 4}=IFCSURFACESTYLE('S${id}',.BOTH.,(#${id + 5}));
#${id + 5}=IFCSURFACESTYLERENDERING(#${id + 6},0.,$,$,$,$,$,$,.NOTDEFINED.);
#${id + 6}=IFCCOLOURRGB($,${rgb.map((v) => v / 255).join(',')});`;

/** A wall with its own box, so no geometry item is shared between the cases. */
const wall = (id) => `#${id + 1}=IFCEXTRUDEDAREASOLID(#11,#4,#2,3.);
#${id + 2}=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#${id + 1}));
#${id + 3}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${id + 2}));
#${id}=IFCWALL('${guid(id)}',$,'Wall',$,$,#5,#${id + 3},$,$);`;

const typed = (id, occurrences, type) => `#${id}=IFCRELDEFINESBYTYPE('${guid(id)}',$,$,$,(${occurrences.map((o) => `#${o}`)}),#${type});`;
const assigned = (id, object, mat) => `#${id}=IFCRELASSOCIATESMATERIAL('${guid(id)}',$,$,$,(#${object}),#${mat});`;

const FILE = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('type-materials.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCLOCALPLACEMENT($,#4);
#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,0.00001,#4,$);
#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#8=IFCUNITASSIGNMENT((#7));
#9=IFCPROJECT('${guid(9)}',$,'Project',$,$,$,$,(#6),#8);
#11=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.3);
${typed(20, [TYPE_ONLY], 30)}
#30=IFCWALLTYPE('${guid(30)}',$,'With material',$,$,$,$,$,$,.STANDARD.);
#31=IFCWALLTYPE('${guid(31)}',$,'Without material',$,$,$,$,$,$,.STANDARD.);
${material(40, TYPE_COLOUR)}
${material(50, OWN_COLOUR)}
${assigned(60, 30, 40)}
${assigned(61, OVERRIDDEN, 50)}
${[TYPE_ONLY, OVERRIDDEN, UNTYPED, TYPE_WITHOUT_MATERIAL].map(wall).join('\n')}
${typed(500, [OVERRIDDEN], 30)}
${typed(501, [TYPE_WITHOUT_MATERIAL], 31)}
ENDSEC;
END-ISO-10303-21;
`);

/** The serial pre-pass events, by type. */
function serialPrepass(IfcAPI) {
  const api = new IfcAPI();
  try {
    const events = {};
    api.buildPrePassStreaming(FILE, (event) => { events[event.type] = event; }, 50_000, undefined, false);
    return events;
  } finally {
    api.clearPrePassCache();
    api.free();
  }
}

/**
 * The styles payload of the sharded pre-pass over two workers. With
 * `sourceSessionId` the workers reuse their installed source
 * (`*FromSource`); without it they pass the bytes on every call.
 */
function shardedStyles(IfcAPI, meta, sourceSessionId) {
  const shared = new SharedArrayBuffer(FILE.length);
  new Uint8Array(shared).set(FILE);
  const queue = [], posted = [];
  const pool = [0, 1].map((index) => ({ api: new IfcAPI(), prepass: new WorkerPrepass(), index }));
  // The worker takes the byte-passing call whenever it cannot reuse its source, with the same result.
  const finalizeCalls = { finalizePrepassStylesFromSource: 0, finalizePrepassStyles: 0 };
  for (const { api } of pool) {
    for (const name of Object.keys(finalizeCalls)) {
      const call = api[name];
      api[name] = (...args) => { finalizeCalls[name]++; return call.apply(api, args); };
    }
  }
  const workers = pool.map((worker) => ({ postMessage: (message) => queue.push([worker, message]) }));
  const unexpected = (reason) => { throw new Error(`the sharded pre-pass fell back: ${reason}`); };
  let payload, sharded;
  const host = {
    workers, sourceSessionId, fileSizeMB: 8, fromFile: false,
    trace: { enabled: false, begin: () => 0, end() {}, span: (_name, run) => run() },
    gateTracker: { markShardScanStarted() {}, markShardScanDone() {} },
    phaseBoundTimers: { arm() {}, clearAll() {} },
    poolSpan: () => 0, elapsed: () => 0, sharedBuffer: () => shared, meta: () => meta,
    replaceWorker: (_index, reason) => unexpected(reason), noteFailure: unexpected,
    startSerialPrepass: () => unexpected('serial pre-pass'), replayEmptyStyles: () => unexpected('empty styles'),
    onStitched(stitched) {
      for (const { api } of pool) api.setEntityIndex(stitched.ids, stitched.starts, stitched.lengths);
      sharded.fanOutStyleSlices(shared, stitched);
    },
  };
  const scope = Object.getOwnPropertyDescriptor(globalThis, 'self');
  const log = console.log;
  Object.defineProperty(globalThis, 'self', { configurable: true, value: { postMessage: (message) => posted.push(message) } });
  console.log = () => {};
  try {
    sharded = new ShardedPrepass(host);
    sharded.start(FILE.length, () => dispatchWorkerShardScans(workers, FILE.length, null, shared, false, sourceSessionId));
    while (queue.length > 0) {
      const [{ api, prepass, index }, message] = queue.shift();
      if (message.type === 'scan-shard') prepass.scan(api, message);
      else if (message.type === 'resolve-styles-shard') prepass.resolve(api, message);
      else if (message.type === 'finalize-styles') {
        assert.ok(message.definesByTypeSpans, `the host sends no IfcRelDefinesByType spans; ${REBUILD}`);
        prepass.finalize(api, message);
      } else throw new Error(`unexpected worker message ${message.type}`);
      for (const reply of posted.splice(0)) {
        assert.equal(reply.error, undefined, `${reply.type} failed`);
        if (reply.type === 'shard-result') sharded.onShardResult(reply, index);
        else if (reply.type === 'styles-shard-result') {
          sharded.onStyleSlice(reply, index);
          sharded.maybeDispatchFinalize();
        } else if (reply.type === 'styles-final') payload = reply.payload;
      }
    }
  } finally {
    console.log = log;
    if (scope) Object.defineProperty(globalThis, 'self', scope);
    else delete globalThis.self;
    for (const { api } of pool) { api.clearPrePassCache(); api.free(); }
  }
  assert.ok(payload, 'the sharded pre-pass must finalize its styles');
  assert.deepEqual(finalizeCalls, sourceSessionId
    ? { finalizePrepassStylesFromSource: 1, finalizePrepassStyles: 0 }
    : { finalizePrepassStylesFromSource: 0, finalizePrepassStyles: 1 }, 'one finalize call, on the route under test');
  return payload;
}

/** `{ expressId: [r, g, b] }` of the meshes the serial jobs produce under `styles`. */
function meshColours(IfcAPI, { meta, jobs }, styles) {
  const api = new IfcAPI();
  try {
    const collection = api.processGeometryBatch(
      FILE, jobs.jobs, meta.unitScale, ...meta.rtcOffset, meta.needsShift,
      styles.voidKeys, styles.voidCounts, styles.voidValues, styles.styleIds, styles.styleColors,
      meta.planeAngleToRadians, styles.materialElementIds, styles.materialColorCounts, styles.materialColors,
    );
    try {
      const colours = {};
      for (let i = 0; i < collection.length; i++) {
        const mesh = collection.get(i);
        try { colours[mesh.expressId] = Array.from(mesh.color.slice(0, 3), (v) => Math.round(v * 255)); } finally { mesh.free(); }
      }
      return colours;
    } finally {
      collection.free();
    }
  } finally {
    api.clearPrePassCache();
    api.free();
  }
}

/** Elements with a material colour list, sorted: the flat columns follow hash-map order. */
function materialLists({ materialElementIds, materialColorCounts, materialColors }) {
  let at = 0;
  return Array.from(materialElementIds, (id, i) => [id, Array.from(materialColors.slice(at, at += materialColorCounts[i] * 4))])
    .sort((a, b) => a[0] - b[0]);
}

export function runShardedTypeMaterialContracts(IfcAPI, test, skip) {
  const name = 'sharded pre-pass colours an element by its type\'s material, as the serial one does (#14048)';
  if (!BUILT) return skip(name, 'packages/geometry/dist missing, run `pnpm build`');
  for (const [route, session] of [['installed source', 'load'], ['passed bytes', undefined]]) {
    test(`${name}: ${route}`, () => {
      assert.ok(ShardedPrepass && WorkerPrepass && dispatchWorkerShardScans, `the geometry build lacks an export; ${REBUILD}`);
      const serial = serialPrepass(IfcAPI);
      const expected = meshColours(IfcAPI, serial, serial.styles);
      // The reference itself, so equality below cannot hold between two uncoloured results.
      assert.deepEqual(expected[TYPE_ONLY], TYPE_COLOUR, 'serial: the type\'s material colours its occurrence');
      assert.deepEqual(expected[OVERRIDDEN], OWN_COLOUR, 'serial: an occurrence\'s own material wins');
      assert.deepEqual(expected[UNTYPED], expected[TYPE_WITHOUT_MATERIAL], 'serial: both keep the default colour');
      assert.notDeepEqual(expected[UNTYPED], TYPE_COLOUR);

      const styles = shardedStyles(IfcAPI, serial.meta, session);
      assert.deepEqual(meshColours(IfcAPI, serial, styles), expected, 'sharded mesh colours');
      assert.deepEqual(materialLists(styles), materialLists(serial.styles), 'sharded material colour lists');
    });
  }
}
