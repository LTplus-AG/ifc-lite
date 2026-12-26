#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression harness for scripts/check-collab-room-model-target.mjs.
 *
 * That guard is the designated catcher for the room-model corruption its unit
 * tests deliberately do not cover, so a hole in the guard is a hole in the
 * only thing watching those paths. This file's job is one specific hole a
 * CodeRabbit CLI run found and this guard's own review missed:
 * `blankNoise` left template-literal contents unblanked, so a backtick string
 * spelling the required call (e.g. inside a debug log) satisfied the
 * required-call half of a check with no real call anywhere in the region.
 *
 * Method matches scripts/check-clash-degenerate-reason-parity.test.mjs:
 * mutate a copy of the REAL source in a temp tree outside the repo and run
 * the UNMODIFIED checker against it via `--root`. Every mutation anchor is
 * asserted to exist in the real input first, so a drifted anchor fails the
 * suite instead of quietly testing nothing.
 *
 * Run: node --test scripts/check-collab-room-model-target.test.mjs
 * (wired as a step of the CI node-test job in .github/workflows/test.yml).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const ROOT = join(SCRIPTS, '..');
const CHECKER = join(SCRIPTS, 'check-collab-room-model-target.mjs');

const COLLAB_REL = 'apps/viewer/src/store/slices/collabSlice.ts';
const COLLAB_PLACEMENT_REL = 'apps/viewer/src/store/slices/collabSlice.placement.ts';
const SLICES_REL = 'apps/viewer/src/store/slices';
// Every module of the mutation slice (#13379): mutationSlice.ts and each
// `mutationSlice.*.ts` split out of it, tests aside. Found by name, the same
// way the guard finds them, and copied as-is unless a test overrides one.
const SLICE_MODULES = readdirSync(join(ROOT, SLICES_REL)).filter(
  (name) => /^mutationSlice(\..+)?\.ts$/.test(name) && !/\.test\.ts$/.test(name),
);
const MUTATION = 'mutationSlice.ts';
const AUTHORING = 'mutationSlice.authoringActions.ts';
const DATA = 'mutationSlice.dataActions.ts';
const PLACEMENT = 'mutationSlice.placementActions.ts';
const WALL_RESIZE_REL = 'apps/viewer/src/store/slices/mutation-wall-resize.ts';
const REMESH_REL = 'apps/viewer/src/lib/remesh/remesh-service.ts';
const ROTATE_REL = 'apps/viewer/src/store/slices/mutation-rotate-entity.ts';
const PUBLISH_REL = 'apps/viewer/src/sdk/adapters/store-adapter-collab.ts';
// The recipient's reconstruct region moved here with #4444 (one model per slot).
const RECONSTRUCT_REL = 'apps/viewer/src/lib/collab/room-reconstruct.ts';
const ROOM_STORE_LOOKUP = '    const store = roomStoreFor(get(), modelId);';

const realCollab = readFileSync(join(ROOT, COLLAB_REL), 'utf8');
const realCollabPlacement = readFileSync(join(ROOT, COLLAB_PLACEMENT_REL), 'utf8');
const realSlice = Object.fromEntries(
  SLICE_MODULES.map((name) => [name, readFileSync(join(ROOT, SLICES_REL, name), 'utf8')]),
);
const realAuthoring = realSlice[AUTHORING];
const realData = realSlice[DATA];
const realPlacement = realSlice[PLACEMENT];
const realWallResize = readFileSync(join(ROOT, WALL_RESIZE_REL), 'utf8');
const realRemesh = readFileSync(join(ROOT, REMESH_REL), 'utf8');
const realRotate = readFileSync(join(ROOT, ROTATE_REL), 'utf8');
const realPublish = readFileSync(join(ROOT, PUBLISH_REL), 'utf8');
const realReconstruct = readFileSync(join(ROOT, RECONSTRUCT_REL), 'utf8');

/**
 * Writes the guard's (possibly mutated) inputs to a temp dir and runs the
 * checker on it via `--root`. The checker reads these files by their fixed
 * relative path, and the slice's modules by name from their directory, so
 * nothing else needs to exist in the tree. `slice` overrides or adds slice
 * modules by file name; `null` leaves one out.
 */
function runOn({ collab = realCollab, collabPlacement = realCollabPlacement, slice = {}, wallResize = realWallResize, remesh = realRemesh, rotate = realRotate, publish = realPublish, reconstruct = realReconstruct }) {
  const dir = mkdtempSync(join(tmpdir(), 'collab-room-model-target-'));
  const sliceFiles = Object.entries({ ...realSlice, ...slice })
    .filter(([, content]) => content !== null)
    .map(([name, content]) => [`${SLICES_REL}/${name}`, content]);
  try {
    for (const [rel, content] of [[COLLAB_REL, collab], [COLLAB_PLACEMENT_REL, collabPlacement], ...sliceFiles, [WALL_RESIZE_REL, wallResize], [REMESH_REL, remesh], [ROTATE_REL, rotate], [PUBLISH_REL, publish], [RECONSTRUCT_REL, reconstruct]]) {
      const abs = join(dir, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }
    const r = spawnSync(process.execPath, [CHECKER, '--root', dir], { encoding: 'utf8' });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Asserts an anchor really exists before a mutation is built on it. */
function replaceOnce(source, anchor, replacement) {
  assert.ok(source.includes(anchor), `mutation anchor drifted, not found in source: ${anchor}`);
  return source.replace(anchor, replacement);
}

function mutateMirrorEntityRemove(replacement) {
  const handler = realCollab.match(/^  mirrorEntityRemove: \(modelId, entityId\) => \{\n[\s\S]*?^  \},$/m)?.[0];
  assert.ok(handler, 'mirrorEntityRemove handler not found in collabSlice');
  return realCollab.replace(handler, replaceOnce(handler, ROOM_STORE_LOOKUP, replacement));
}

test('the unmutated repo passes', () => {
  const { status, out } = runOn({});
  assert.equal(status, 0, out);
  assert.match(out, /check-collab-room-model-target: OK/);
});

test('a placement by someone else must reach the named model, in the picture and in the file (#14949)', () => {
  for (const [anchor, replacement] of [
    ['roomMeshesFor(get(), modelId)', 'get().geometryResult.meshes'],
    ['placementIntoFile(get, modelId, entityId,', 'placementIntoFile(get, get().activeModelId, entityId,'],
  ]) {
    const { status, out } = runOn({ collabPlacement: replaceOnce(realCollabPlacement, anchor, replacement) });
    assert.equal(status, 1, out);
    assert.match(out, /collab placement (reconciler|into the file)/);
  }
});

test('resolving carried placements through the active model view fails the room-model guard (#14992)', () => {
  const collabPlacement = replaceOnce(
    realCollabPlacement,
    'const c = getEntityCenter(roomMeshesFor(get(), modelId), globalId);',
    'const c = getEntityCenter(roomMeshesFor(get(), modelId), globalId);\n'
      + '    get().mutationViews.get(get().activeModelId ?? modelId);',
  );
  const { status, out } = runOn({ collabPlacement });
  assert.equal(status, 1, out);
  assert.match(out, /collab placement reconciler resolves the room's model as the ACTIVE model/);
});

test('the re-mesh geometry mirror must target the edited model (#6233, #6232)', () => {
  const remesh = replaceOnce(
    realRemesh,
    'get().mirrorEntityGeometry(modelId, id, meshes',
    'get().mirrorEntityGeometry(get().activeModelId, id, meshes',
  );
  const { status, out } = runOn({ remesh });
  assert.equal(status, 1, out);
  assert.match(out, /remesh-service\.ts:\d+: `mirrorEntityGeometry` is handed/);
});

test('removing the re-mesh geometry mirror call fails the call-site floor (#6233, #6232)', () => {
  const remesh = replaceOnce(
    realRemesh,
    'get().mirrorEntityGeometry(',
    'void (',
  );
  const { status, out } = runOn({ remesh });
  assert.equal(status, 1, out);
  assert.match(out, /`mirrorEntityGeometry` is called 0× in \S*\/remesh-service\.ts, expected at least 1/);
});

test('the records of a new element must be published to the edited model (#14700)', () => {
  const publish = replaceOnce(realPublish, 'getState().mirrorEntityCreate(modelId, entry.expressId,', 'getState().mirrorEntityCreate(activeModelId, entry.expressId,');
  const { status, out } = runOn({ publish });
  assert.equal(status, 1, out);
  assert.match(out, /store-adapter-collab\.ts:\d+: `mirrorEntityCreate` is handed `activeModelId`/);
});

test('no longer publishing the records of a new element fails its floor (#14700)', () => {
  const publish = replaceOnce(realPublish, 'store.getState().mirrorEntityCreate(', 'void (');
  const { status, out } = runOn({ publish });
  assert.equal(status, 1, out);
  assert.match(out, /`mirrorEntityCreate` is called 0× in \S*\/store-adapter-collab\.ts, expected at least 1/);
});

test('a property edit mirrored from the split-out data actions must target the edited model (#13379)', () => {
  const data = replaceOnce(realData, 'get().mirrorPropertyEdit(modelId, entityId,', 'get().mirrorPropertyEdit(get().activeModelId, entityId,');
  const { status, out } = runOn({ slice: { [DATA]: data } });
  assert.equal(status, 1, out);
  assert.match(out, /mutationSlice\.dataActions\.ts:\d+: `mirrorPropertyEdit` is handed `get\(\)\.activeModelId`/);
});

test('removing the entity-remove mirror from the authoring actions fails its floor (#13379)', () => {
  const authoring = replaceOnce(realAuthoring, 'get().mirrorEntityRemove(modelId, expressId)', 'void expressId');
  const { status, out } = runOn({ slice: { [AUTHORING]: authoring } });
  assert.equal(status, 1, out);
  assert.match(out, /`mirrorEntityRemove` is called 0× in \S*\/mutationSlice\.authoringActions\.ts, expected at least 1/);
});

test('a call added in another module does not stand in for one removed from its own (#13379)', () => {
  // Floors are pinned per module: an aggregate count would let this pass.
  const authoring = replaceOnce(realAuthoring, 'get().mirrorEntityRemove(modelId, expressId)', 'void expressId');
  const mutation = `${realSlice[MUTATION]}\nexport function movedCall(get, modelId) {\n  get().mirrorEntityRemove(modelId, 0);\n}\n`;
  const { status, out } = runOn({ slice: { [AUTHORING]: authoring, [MUTATION]: mutation } });
  assert.equal(status, 1, out);
  assert.match(out, /`mirrorEntityRemove` is called 0× in \S*\/mutationSlice\.authoringActions\.ts, expected at least 1/);
  assert.doesNotMatch(out, /is handed/);
});

test('a module that carries floors cannot be renamed away from them (#13379)', () => {
  const { status, out } = runOn({ slice: { [AUTHORING]: null, 'mutationSlice.authoring.ts': realAuthoring } });
  assert.equal(status, 1, out);
  assert.match(out, /\S*\/mutationSlice\.authoringActions\.ts has floors in this guard but is not a file it scans/);
});

test('a wrong-model call is caught in every mutation-slice module, call-free ones included (#13379)', () => {
  // The guard used to scan a hand-kept list, which missed modules split out
  // with no call site in them yet. These hold none today; each must still be
  // scanned, like every other module of the slice.
  for (const name of ['mutationSlice.types.ts', 'mutationSlice.geometryTypes.ts', 'mutationSlice.editor.ts', 'mutationSlice.splitActions.ts', 'mutationSlice.duplicate.ts', 'mutationSlice.historyActions.ts']) {
    assert.ok(SLICE_MODULES.includes(name), `${name} is missing from ${SLICES_REL}`);
  }
  const probe = '\nexport function wrongModel(get) {\n  get().mirrorEntityRemove(get().activeModelId, 0);\n}\n';
  for (const name of SLICE_MODULES) {
    const { status, out } = runOn({ slice: { [name]: realSlice[name] + probe } });
    assert.equal(status, 1, `${name}: ${out}`);
    assert.ok(
      out.includes(`${SLICES_REL}/${name}:`) && out.includes('`mirrorEntityRemove` is handed `get().activeModelId`'),
      `${name}: ${out}`,
    );
  }
});

test('a module split out of the slice later is scanned without editing the guard (#13379)', () => {
  const future = 'export function wrongModel(get) {\n  get().mirrorEntityCreate(get().activeModelId, 0, null);\n}\n';
  const { status, out } = runOn({ slice: { 'mutationSlice.futureActions.ts': future } });
  assert.equal(status, 1, out);
  assert.match(out, /mutationSlice\.futureActions\.ts:2: `mirrorEntityCreate` is handed `get\(\)\.activeModelId`/);
});

test('a move published to the room must target the edited model (#10810)', () => {
  const placement = replaceOnce(realPlacement, 'publishMove(get(), modelId, mutation, expressId, roomDelta, 0, mutationIds)', 'publishMove(get(), get().activeModelId, mutation, expressId, roomDelta, 0, mutationIds)');
  const { status, out } = runOn({ slice: { [PLACEMENT]: placement } });
  assert.equal(status, 1, out);
  assert.match(out, /mutationSlice\.placementActions\.ts:\d+: `mirrorPlacementEdit` is handed `get\(\)\.activeModelId`/);
});

test('a move published from a state other than get() must target the edited model too (#10810)', () => {
  const placement = replaceOnce(realPlacement, 'publishMove(get(), modelId, mutation, expressId, roomDelta, 0, mutationIds)', 'publishMove(s, s.activeModelId, mutation, expressId, roomDelta, 0, mutationIds)');
  const { status, out } = runOn({ slice: { [PLACEMENT]: placement } });
  assert.equal(status, 1, out);
  assert.match(out, /`mirrorPlacementEdit` is handed `s\.activeModelId`/);
});

test('removing one published move fails the mirrorPlacementEdit floor (#10810)', () => {
  const placement = replaceOnce(realPlacement, 'publishMove(get(), modelId, mutation, expressId, roomDelta, 0, mutationIds)', 'void roomDelta');
  const { status, out } = runOn({ slice: { [PLACEMENT]: placement } });
  assert.equal(status, 1, out);
  assert.match(out, /`mirrorPlacementEdit` is called 3× in \S*\/mutationSlice\.placementActions\.ts, expected at least 4/);
});

test('removing the published moves fails the mirrorPlacementEdit floor (#10810)', () => {
  const placement = realPlacement.replaceAll('publishMove(get(), modelId,', 'void (modelId,');
  assert.notEqual(placement, realPlacement);
  const { status, out } = runOn({ slice: { [PLACEMENT]: placement } });
  assert.equal(status, 1, out);
  assert.match(out, /`mirrorPlacementEdit` is called 0× in \S*\/mutationSlice\.placementActions\.ts, expected at least 4/);
});

test('RED: a template literal spelling the required call, with the real call deleted, must not satisfy the guard', () => {
  // This is exactly the CodeRabbit-found hole: `blankNoise` used to leave
  // template-literal contents unblanked, so a backtick string containing
  // `roomStoreFor(get(), modelId)` satisfied the required-call half of the
  // `mirrorEntityRemove` check with no real call anywhere in the region.
  // Confirmed against the PRE-FIX checker (git history) that this exact
  // mutation was accepted (exit 0) before `blankNoise` blanked quasi text.
  const collab = mutateMirrorEntityRemove(
    '    const debugMsg = `would call roomStoreFor(get(), modelId) here`;\n' +
      '    const store = null;',
  );
  const { status, out } = runOn({ collab });
  assert.equal(status, 1, out);
  assert.match(out, /no `roomStoreFor\(get\(\), modelId\)` in .*collabSlice\.ts/);
});

// eslint-disable-next-line no-template-curly-in-string -- documentation text, not a real interpolation
test('a `${...}` interpolation inside a template literal is scanned as real code, not blanked away', () => {
  // The other half of the same fix: quasi TEXT is prose and gets blanked, but
  // an interpolation is a live expression, so a banned shape hidden inside
  // `${...}` must still be caught. Reproduces this in `mirrorEntityRemove`,
  // whose ban list includes bare `.activeModelId`.
  const collab = mutateMirrorEntityRemove(
    // eslint-disable-next-line no-template-curly-in-string -- mutation payload: a real template literal in the SOURCE UNDER TEST
    '    const debugMsg = `active is ${get().activeModelId}`;\n' + ROOM_STORE_LOOKUP,
  );
  const { status, out } = runOn({ collab });
  assert.equal(status, 1, out);
  assert.match(out, /collab mirrorEntityRemove resolves the room's model as the ACTIVE model/);
  assert.match(out, /\.activeModelId/);
});

test('a real string that merely CONTAINS a backtick character is still blanked as a string, not left as code', () => {
  // Sanity check on the state machine: an ordinary single-quoted string
  // holding a literal backtick character must not be misread as opening a
  // template literal (which would desync quote/backtick tracking for the
  // rest of the file and could hide or fabricate a hit).
  const collab = mutateMirrorEntityRemove(
    "    const backtickInAString = 'a lone ` character';\n" + ROOM_STORE_LOOKUP,
  );
  const { status, out } = runOn({ collab });
  assert.equal(status, 0, out);
  assert.match(out, /check-collab-room-model-target: OK/);
});
