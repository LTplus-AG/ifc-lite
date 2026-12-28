#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lint: everything that crosses a collab room's boundary must address the ROOM
 * model by id — never "whatever model is active" (#2705, and the edit paths).
 *
 * `setIfcDataStore` / `setGeometryResult` and the top-level `ifcDataStore`
 * track `activeModelId` (dataSlice.ts), and `upsertModel` keeps the existing
 * `activeModelId` rather than switching to the model it creates
 * (modelSlice.ts). So a user who joins a room and then loads and selects their
 * own file — two clicks — has a different model active, and every path that
 * said "active" meant the wrong model:
 *
 *   1. the recipient's `reconstruct` replaced the user's own store and meshes
 *      with the room's on the next peer edit (#2705; repaired by a reload);
 *   2. inbound peer edits were replayed into the user's own model's view under
 *      a room-id-space expressId, landing in that view's overlay and
 *      `mutationHistory` — the export path (survives a reload);
 *   3. outbound, the user's edits on their PRIVATE model were mirrored into the
 *      shared room and applied to whatever entity the id resolved to there.
 *
 * `applyRoomModelData` and room-model-target.ts are unit-tested. This guard
 * pins their call sites, which a typecheck or unit test does not cover: the
 * collab session needs jsdom, IndexedDB, module mocks and a websocket.
 *
 * The source guard belongs here; tests cannot assert on source text.
 *
 * Every check below fails closed: a region that cannot be located, or that no
 * longer routes through the by-id helper, is an error rather than a silent
 * pass. An absence guard that scans nothing passes forever.
 *
 * The outbound checks (3 and 4) are STRUCTURAL rather than a text scan for a
 * remembered pattern, because the earlier "somewhere in this file there is at
 * least one gate" shape was evadable in exactly the way it existed to prevent —
 * a gate could be deleted from most call sites, or aliased past
 * (`const st = get;`), and still pass. Instead:
 *
 *   - the set of actions to check is ENUMERATED from the source, keyed on
 *     "takes an entityId", so a newly added mirror is covered on the day it is
 *     written rather than the day someone updates this file;
 *   - each one must both TAKE a `modelId` and resolve through the single call
 *     that binds the store to it, so the gate cannot be half-performed;
 *   - every call site is checked, not just one, and the counts are floored per
 *     (module, action) so a deletion is a deliberate diff, and a call added in
 *     one module cannot stand in for one lost from another.
 *
 * Run via `node scripts/check-collab-room-model-target.mjs` (CI node-test job).
 */

import { readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as scan from './lib/collab-room-region-scan.mjs';

const rootArgIndex = process.argv.indexOf('--root');
const ROOT =
  rootArgIndex !== -1 && process.argv[rootArgIndex + 1]
    ? process.argv[rootArgIndex + 1]
    : join(dirname(fileURLToPath(import.meta.url)), '..');

const COLLAB_SLICE = 'apps/viewer/src/store/slices/collabSlice.ts';
const COLLAB_PLACEMENT = 'apps/viewer/src/store/slices/collabSlice.placement.ts'; // the placement reconciler, since #14949
const SLICES_DIR = 'apps/viewer/src/store/slices';
// The mutation slice is mutationSlice.ts plus every `mutationSlice.*.ts` split
// out of it (#13379), tests aside. The list is read from the directory rather
// than spelled here, so a module extracted later is scanned the day it lands,
// not the day someone remembers to add it.
const MUTATION_SLICE_FILES = readdirSync(join(ROOT, SLICES_DIR))
  .filter((name) => /^mutationSlice(\..+)?\.ts$/.test(name) && !/\.test\.ts$/.test(name))
  .sort()
  .map((name) => `${SLICES_DIR}/${name}`);
const MUTATION_WALL_RESIZE = 'apps/viewer/src/store/slices/mutation-wall-resize.ts';
const REMESH_SERVICE = 'apps/viewer/src/lib/remesh/remesh-service.ts'; // re-meshed geometry is mirrored here (#6232)
const MUTATION_ROTATE_ENTITY = 'apps/viewer/src/store/slices/mutation-rotate-entity.ts'; // the shared STEP rotate tail (#8446)
const ROOM_PUBLISH = 'apps/viewer/src/sdk/adapters/store-adapter-collab.ts'; // the records of a tool's new element (#14700)
const ROOM_RECONSTRUCT = 'apps/viewer/src/lib/collab/room-reconstruct.ts'; // the recipient's reconstruct, since #4444

const failures = [];

/** Record a failure; the run reports all of them before exiting once. */
function fail(lines) {
  failures.push(lines);
}

const load = (rel) => scan.load(ROOT, rel);
const region = (file, marker, label) => scan.region(file, marker, label, fail);
const assertRegion = (reg, spec) => scan.assertRegion(reg, spec, fail);

const collab = load(COLLAB_SLICE);
const collabPlacement = load(COLLAB_PLACEMENT);
const mutationSlice = MUTATION_SLICE_FILES.map(load);
const mutationWallResize = load(MUTATION_WALL_RESIZE);
const remeshService = load(REMESH_SERVICE);
const mutationRotateEntity = load(MUTATION_ROTATE_ENTITY);
const roomPublish = load(ROOM_PUBLISH);
const reconstruct = load(ROOM_RECONSTRUCT);

// ── 1. The recipient's re-derivation (#2705) ────────────────────────────────
//
// The two `get().set…(` needles ban the WRITE. They were the whole check, and
// that left the READ side open: this region could resolve its own store and
// model off the active one —
//
//   const st = get().ifcDataStore; const mid = get().activeModelId ?? '';
//
// — and both this guard and the collab-gate test stayed green. That is a scope
// gap rather than a regression (the region's own code never did this), but
// #2708 adds placement resolution INTO this region, where the model an id is
// resolved against is the whole question, so the read side is now load-bearing.
//
// Banned WITHOUT their receiver, for check 2's reason: banning the `get()`
// spelling only is evaded by `const s = get(); … s.ifcDataStore`, the same read
// under a different name. The region's legitimate reads are the slot's own
// `modelId` and the parse `payload`, so nothing here needs the active model.
// The region is the whole reconstructor factory (room-reconstruct.ts, #4444).
assertRegion(region(reconstruct, 'export function createRoomReconstructor(', 'collab recipient reconstruct'), {
  banned: [
    'get().setIfcDataStore(',
    'get().setGeometryResult(',
    '.activeModelId',
    '.ifcDataStore',
    '.mutationViews',
    // `payload` is this region's freshly-parsed model, not a store read — see
    // `bannedHitsFor` in lib/collab-room-region-scan.mjs. Every other receiver
    // is banned, `get()` included.
    { needle: '.geometryResult', exceptOn: ['payload'] },
  ],
  required: ['applyRoomModelData(', 'registerModelOffset('],
  consequence: `Those setters target \`activeModelId\`, but the reconstruct's target is a room
model: a recipient with their own file active loses that file's store and
meshes on the next peer edit. The reads are the same defect one step earlier.
Use the slot's own \`modelId\` / \`payload\`, and route writes through
\`applyRoomModelData(deps.get(), modelId, { … })\` (room-model-apply.ts).`,
});

// ── 2. Inbound: a peer's edit replayed into a local view ────────────────────
//
// The banned members are matched WITHOUT their receiver (`.activeModelId`, not
// `get().activeModelId`): banning the `get()` spelling only is evaded by
// `const st = get;` … `st().ifcDataStore`, which is the same read with a
// different name. These three fields have no legitimate reader in this region —
// the room's equivalents are `roomEntityTargetForPath` / `roomStoreFor` / `roomMutationViewFor`
// — while `.models` (used for `toGlobalIdFromModels`) is model-agnostic and
// stays allowed.
//
// KNOWN RESIDUAL, and the reason it is left open: because `.models` has a
// legitimate reader here, this region can still reach a model record by walking
// the map (`[...get().models.values()][0]`) rather than by id. That is a much
// weaker evasion than the ones closed above — with `.activeModelId` banned there
// is no way to ask which model the USER has selected, so a walk can only pick an
// arbitrary one, not the specific wrong one the bug produced. Banning `.models`
// outright would false-positive on `toGlobalIdFromModels`, and this guard does
// not force a ban through a legitimate reader. Recorded, demonstrated, not fixed.
// Since #4444 (one model per slot) the observer resolves the model BY PATH and
// every handler re-gates on the model it was handed.
assertRegion(region(collab, 'const detachRemoteApply = attachRemoteApply(', 'collab inbound apply'), {
  // `.geometryResult` was missing here even though check 2b bans it one layer
  // down: this handler could inline `get().geometryResult?.meshes` instead of
  // calling the reconciler and stay green. Demonstrated, so banned.
  banned: ['.activeModelId', '.ifcDataStore', '.mutationViews', '.geometryResult'],
  required: ['roomEntityTargetForPath(get(), path)', 'roomMutationViewFor(get(), modelId)', 'roomStoreFor(get(), modelId)'],
  consequence: `A peer's edit carries an expressId in ONE room model's id space. Replaying it
into the ACTIVE model writes it into the user's own file (view overlay and
mutationHistory, i.e. the export path). Resolve the model from the path through
\`roomEntityTargetForPath\` and gate every write on it (room-model-target.ts).`,
});

// ── 2b. The shared mesh reconciler the inbound region CALLS ────────────────
//
// `reconcilePlacement` is a module-level helper, so it sits OUTSIDE every
// region above even though the inbound apply's `onPlacement` and three of the
// slice's own actions all funnel through it. That is exactly how it kept
// `get().activeModelId` and `get().geometryResult` through the fix: check 2
// scans the handler, and the handler is one call long.
//
// The consequence is the defect this guard exists to prevent, one layer down.
// A room model is registered in its own federation range while a recipient's
// own file sits in another, so with their own file active a DELIVERED
// placement edit is turned into a globalId of the wrong model — it moves an
// unrelated mesh, or none. Same for the rotate pivot, which reads the bbox
// centre out of the active model's meshes.
//
// `reconcileFile` is its other half and writes the same placement into the file's
// edits, so a wrong model there reaches the saved file (#14949).
//
// A region that no longer exists fails closed via `region`, so extracting this
// helper into its own module means re-pointing the guard, not dropping it.
//
// Both banned members are matched WITHOUT their receiver, like check 2's:
// banning the `get().geometryResult` spelling only is evaded by
// `const s = get(); … roomMeshesFor(get(), modelId) ?? s.geometryResult?.meshes`, which is
// the same read under a different name and reinstates the fallback in full.
assertRegion(region(collabPlacement, 'export function reconcilePlacement(', 'collab placement reconciler'), {
  // `.ifcDataStore` / `.mutationViews` complete the set: a reconciler that
  // re-derives a placement from the ACTIVE model's store or view is the same
  // wrong-model defect as reading its meshes, and was demonstrably unguarded.
  banned: ['.activeModelId', '.geometryResult', '.ifcDataStore', '.mutationViews'],
  required: [
    'toGlobalIdFromModels(get().models, modelId, entityId)',
    'roomMeshesFor(get(), modelId)',
    'roomMutationViewFor(state, modelId)',
  ],
  consequence: `The mesh this moves is addressed by \`globalId\` = \`idOffset + expressId\` of a
NAMED model; resolving against the ACTIVE model moves the wrong mesh — or none —
for a peer edit that was delivered correctly. Address it by the \`modelId\` the
caller established; pivot from \`roomMeshesFor(get(), modelId)\` (room-model-target.ts).`,
});
assertRegion(region(collabPlacement, 'function reconcileFile(', 'collab placement into the file'), {
  banned: ['.activeModelId', '.geometryResult', '.ifcDataStore', '.mutationViews'],
  required: ['placementIntoFile(get, modelId, entityId,'],
  consequence: `This writes a peer's move into the edits of a NAMED model, and so into the file
its owner saves. Against the ACTIVE model it would change an unrelated element
of the user's own file. Use the \`modelId\` the caller established.`,
});

// ── 3. Outbound: every entity action gates itself, by construction ─────────
//
// The rule, and the reason this is discovered rather than listed: an expressId
// is meaningless without the model whose id space it belongs to, so a collab
// action that takes an `entityId` MUST take a `modelId` too, and MUST resolve
// its store through `roomStoreFor(get(), modelId)` — the single call that is
// both the room gate and the store lookup.
//
// Doing the lookup without the gate is strictly worse than the bug it replaces:
// the room's `idToPath` is dense over its own ids, so a PRIVATE model's
// expressId resolves to a REAL path of the SHARED model, `hasEntity` says yes,
// and the write lands on an unrelated peer's entity. Resolving against the
// user's own store merely fails closed.
//
// Actions are ENUMERATED from the source, not listed here, so a new one is
// covered the day it is written rather than the day someone remembers to add it
// to this file. Actions with no `entityId` (the annotation mirrors, which are
// room-level markup) are room-scoped already and are correctly exempt.
const ENTITY_ACTION_RE = /\n {2}((?:mirror|collab|readCollab)[A-Za-z]*): \(([^)]*)\) => \{/g;
/** Every collab action in the slice implementation, with its parameter list. */
const collabActions = [];
for (const m of collab.clean.matchAll(ENTITY_ACTION_RE)) {
  const params = m[2].split(',').map((p) => p.trim()).filter(Boolean);
  collabActions.push({ name: m[1], params, header: m[0].slice(1), offset: m.index + 1 });
}
const entityActions = collabActions.filter((a) => a.params.includes('entityId'));

// Fail closed: if the shape of the slice changed enough that the scan finds
// (almost) nothing, "every action is gated" would be vacuously true.
const ENTITY_ACTION_FLOOR = 10;
if (entityActions.length < ENTITY_ACTION_FLOOR) {
  fail([
    `collab entity actions: found ${entityActions.length} in ${COLLAB_SLICE}, expected at least ${ENTITY_ACTION_FLOOR}.`,
    '',
    'This guard enumerates the actions it checks. Finding fewer than exist means',
    'the scan no longer matches the slice, so nothing meaningful was checked.',
    'Re-point the pattern, and lower this floor only alongside a real deletion.',
  ]);
}

for (const action of entityActions) {
  if (action.params[0] !== 'modelId') {
    fail([
      `collab ${action.name} takes an entityId but no leading modelId (${COLLAB_SLICE}:${collab.lineOf(action.offset)}).`,
      '',
      `  (${action.params.join(', ')})`,
      '',
      `An expressId only means something against the model it came from. Without
the modelId this action cannot tell a room edit from an edit on the user's own
file, and resolving it against the room's store writes a real path of the
SHARED model. Take \`modelId\` first and gate on
\`roomStoreFor(get(), modelId)\` (apps/viewer/src/lib/collab/room-model-target.ts).`,
    ]);
    continue;
  }
  assertRegion(region(collab, action.header, `collab ${action.name}`), {
    // The gate and the store lookup are one call, so naming either half
    // separately is the split this guard exists to prevent.
    //
    // Two of these used to carry their `get()` receiver, which is the alias
    // evasion checks 2 and 2b were explicitly written to avoid — `const s =
    // get(); s.ifcDataStore` is the same read, and it passed. They are bare
    // now. `.models.get(modelId)` keeps its argument so `toGlobalIdFromModels(
    // get().models, …)`, which is model-agnostic, stays legal.
    //
    // `.activeModelId` / `.geometryResult` / `.mutationViews` are new here.
    // An action that TAKES a `modelId` has no business asking what is active:
    // `roomStoreFor(get(), get().activeModelId ?? '')` satisfied the required
    // call while gating on precisely the wrong model. These ten regions read
    // none of the five members today, so the ban is exact, not approximate.
    banned: [
      '.models.get(modelId)',
      '.ifcDataStore',
      '.activeModelId',
      '.geometryResult',
      '.mutationViews',
    ],
    required: ['roomStoreFor(get(), modelId)'],
    consequence: `\`${action.name}\` resolves its store without binding it to \`modelId\`. Use
\`roomStoreFor(get(), modelId)\`, which returns the room's store ONLY when
\`modelId\` is the room's model — see its doc comment for why the lookup alone
is the dangerous half.`,
  });
}

// ── 4. The call sites hand over the EDITED model ───────────────────────────
//
// With the gate in the callee, the call site has exactly one job left, and
// getting it wrong re-opens the corruption one level up: passing
// `activeModelId` would make the gate approve a private model's edit. Every
// call is checked (not "at least one"), and the counts are floored so deleting
// a call site is a deliberate, visible diff rather than a free pass. Floors are
// pinned per module, so a call added in one module cannot hide one lost from
// another.
//
// `mutationSlice.collab-gate.test.ts` also pins the three property/attribute mirrors.
const CALL_SITE_FLOOR = {
  'apps/viewer/src/store/slices/mutationSlice.placementActions.ts': {
    mirrorPlacementEdit: 4, // the four moves' `publishMove(state, modelId, …)`, which mirrors and records them (#10810)
    readCollabPlacement: 3,
    collabTranslateEntity: 2,
    collabRotateEntity: 1,
  },
  'apps/viewer/src/store/slices/mutationSlice.dataActions.ts': {
    mirrorPropertyEdit: 1,
    mirrorPropertyDelete: 1,
    mirrorPropertySet: 1, // a whole set made or removed (#14867)
    mirrorAttributeEdit: 1,
  },
  'apps/viewer/src/store/slices/mutationSlice.authoringActions.ts': {
    mirrorEntityRemove: 1,
  },
  // Every record an add* wrote, addColumn included, and the shells taken back when that fails (#14700).
  [ROOM_PUBLISH]: { mirrorEntityCreate: 1, mirrorAttributeEdit: 1, mirrorEntityRemove: 1 },
  [MUTATION_ROTATE_ENTITY]: { mirrorPlacementEdit: 1 }, // the rotate (#10810)
  [REMESH_SERVICE]: { mirrorEntityGeometry: 1 }, // requestRemesh: every re-mesh (add*, resize, their undo / redo), one call per re-meshed element (#6232)
};
{
  const entityActionNames = new Set(entityActions.map((a) => a.name));
  const seen = new Map(); // file → (action → count)
  const scanned = [...mutationSlice, mutationWallResize, remeshService, mutationRotateEntity, roomPublish];
  const CALL_RE = /(?:(?:get|\.getState)\(\)\.((?:mirror|collab|readCollab)[A-Za-z]*)\(|\bpublishMove\([^,]*,)\s*([A-Za-z0-9_.()!]*)/g;
  for (const file of scanned) {
    const counts = new Map();
    seen.set(file.rel, counts);
    for (const m of file.clean.matchAll(CALL_RE)) {
      const [, name = 'mirrorPlacementEdit', firstArg] = m;
      if (!entityActionNames.has(name)) continue;
      counts.set(name, (counts.get(name) ?? 0) + 1);
      if (firstArg !== 'modelId') {
        fail([
          `${file.rel}:${file.lineOf(m.index)}: \`${name}\` is handed \`${firstArg}\`, not \`modelId\`.`,
          '',
          `The room gate inside \`${name}\` trusts the modelId it is given. Handing it
anything but the model this edit was made ON — \`activeModelId\` above all —
approves mirroring a PRIVATE model's edit into the shared room, which is the
defect this guard exists to prevent.`,
        ]);
      }
    }
  }
  for (const [rel, floors] of Object.entries(CALL_SITE_FLOOR)) {
    const counts = seen.get(rel);
    if (!counts) {
      fail([
        `collab call sites: ${rel} has floors in this guard but is not a file it scans.`,
        '',
        'The module was renamed or removed. Move its floors to the module that now',
        'makes those calls, in the same commit.',
      ]);
      continue;
    }
    for (const [name, floor] of Object.entries(floors)) {
      const count = counts.get(name) ?? 0;
      if (count < floor) {
        fail([
          `collab call sites: \`${name}\` is called ${count}× in ${rel}, expected at least ${floor}.`,
          '',
          'A call site was removed, renamed or moved. If that is deliberate, move or',
          'lower its floor in this guard in the same commit; otherwise an edit path',
          'silently stopped syncing to the room.',
        ]);
      }
    }
  }
}

if (failures.length > 0) {
  for (const lines of failures) {
    console.error(`\n${lines.join('\n')}`);
  }
  console.error('');
  process.exit(1);
}

const callSiteTotal = Object.values(CALL_SITE_FLOOR)
  .flatMap((floors) => Object.values(floors))
  .reduce((a, b) => a + b, 0);
console.log(
  `check-collab-room-model-target: OK (4 regions across 3 files, call sites across ${4 + MUTATION_SLICE_FILES.length} files, ${entityActions.length} entity actions self-gated, ${callSiteTotal} call sites bound to modelId)`,
);
