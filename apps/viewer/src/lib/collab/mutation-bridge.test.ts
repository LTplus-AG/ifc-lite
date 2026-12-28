/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import {
  createCollabDoc,
  createEntity,
  hasEntity,
  setAttribute,
  deleteAttribute,
  getAttribute,
  setEntityPlacement,
  getEntityPlacement,
  deleteEntity,
  setPropertyValue,
  getPropertyValue,
  deletePropertyValue,
  matrixToPlacement,
  USD_XFORMOP,
  PROPERTY_TYPE_NAMES,
} from '@ifc-lite/collab';
import type { CollabSession } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import {
  mirrorPlacement,
  mirrorProperty,
  mirrorPropertyDelete,
  mirrorAttribute,
  mirrorEntityDelete,
  attachRemoteApply,
  type CollabDocApi,
  type RemoteApplyHandlers,
} from './mutation-bridge.js';
// Namespace import, not a named one: `applyRemoteAttribute` is new
// production code (#4931 collab follow-up). A named `import {
// applyRemoteAttribute }` fails to LOAD the whole test file the moment the
// revert oracle reverts `mutation-bridge.ts` back to a version without it
// ("does not provide an export named", a load-failure, not a RED assertion,
// per the oracle's own REVERT-BROKE-BUILD guard). Reading it off the module
// namespace instead turns "the export is gone" into `undefined`, so a revert
// fails the assertions below for the right reason.
import * as mutationBridge from './mutation-bridge.js';
const { applyRemoteAttribute } = mutationBridge;
import {
  entityForPath,
  pathForEntity,
  pathForGuid,
  registerEntityMaps,
  registerEntityPath,
  registerStoreSlot,
  unregisterEntityPath,
} from './entity-paths.js';

/**
 * `yjs` is a transitive dependency (via `@ifc-lite/collab`), not a direct
 * dependency of the viewer package, so a bare `import 'yjs'` here fails
 * module resolution. Resolve it through collab's own `node_modules` instead
 * — only `attachRemoteApply`'s inbound tests need raw `Y.applyUpdate` to
 * simulate a genuine remote (`txn.local === false`) transaction, which Yjs
 * only produces via update decode, never via `doc.transact()`.
 *
 * Must load the exact same ESM build (`dist/yjs.mjs`) that `@ifc-lite/collab`
 * itself imports, NOT the CJS build `require('yjs')` would give us — yjs's
 * internal type checks are `instanceof`-based, and the CJS and ESM bundles
 * are distinct module instances with distinct classes, so mixing them throws
 * ("Unexpected content type") the moment a doc synced via the ESM build is
 * mutated through CJS `Y.Map`/`Y.Doc`.
 */
const collabCjsResolve = createRequire(import.meta.resolve('@ifc-lite/collab'));
const yjsEsmPath = collabCjsResolve.resolve('yjs').replace(/dist[\\/]yjs\.cjs$/, 'dist/yjs.mjs');
const Y: {
  applyUpdate(doc: YDoc, update: Uint8Array): void;
  encodeStateAsUpdate(doc: YDoc, encodedTargetStateVector?: Uint8Array): Uint8Array;
  encodeStateVector(doc: YDoc): Uint8Array;
  Doc: new () => YDoc;
} = await import(pathToFileURL(yjsEsmPath).href);
type YDoc = ReturnType<typeof createCollabDoc>;

// Minimal CollabDocApi backed by the real collab doc helpers (the viewer wires
// the same shape from the lazy-loaded runtime in `collabSlice`).
const api: CollabDocApi = {
  hasEntity: (doc, path) => hasEntity(doc, path),
  setPropertyValue: (doc, path, pset, prop, value) =>
    setPropertyValue(doc, path, pset, prop, { type: value.type, value: value.value, source: value.source }),
  deletePropertyValue: (doc, path, pset, prop) => deletePropertyValue(doc, path, pset, prop),
  setAttribute: (doc, path, name, value) => setAttribute(doc, path, name, value),
  deleteAttribute: (doc, path, name) => deleteAttribute(doc, path, name),
  setEntityPlacement: (doc, path, placement) => setEntityPlacement(doc, path, placement),
  deleteEntity: (doc, path) => deleteEntity(doc, path),
  createEntity: (doc, path, options) => { createEntity(doc, path, options); },
  XFORMOP_KEY: USD_XFORMOP,
  placementFromXformOp: (value) => {
    const xform = value as { transform?: number[][] } | undefined;
    if (!xform || !Array.isArray(xform.transform)) return null;
    return matrixToPlacement(xform.transform);
  },
  PROPERTY_TYPE_NAMES,
};

/** The one room model these inbound tests resolve every path to. */
const MODEL = 'room:r1:m0';

/** A fake session — only `.doc` and `.transact` are exercised by the bridge. */
function fakeSession(doc: ReturnType<typeof createCollabDoc>): CollabSession {
  return { doc, transact: (fn: () => void) => doc.transact(fn) } as unknown as CollabSession;
}

/** A store with no STEP index — placement paths come from the injected maps. */
function fakeStore(idToPath: Map<number, string>): IfcDataStore {
  const store = {
    schemaVersion: 'IFC4',
    entities: { getTypeName: () => 'Unknown' },
  } as unknown as IfcDataStore;
  const pathToId = new Map<string, number>();
  for (const [id, path] of idToPath) pathToId.set(path, id);
  registerEntityMaps(store, idToPath, pathToId);
  return store;
}

describe('mutation-bridge entity-map registration', () => {
  it('registerEntityPath adds a runtime-created entity to both directions of the cache', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/newWall', { ifcClass: 'IfcWall' });
    // A store with an EMPTY pre-registered map (as if it had no STEP index at
    // all) — registerEntityPath must be able to add to it after the fact,
    // and the new mapping must work in both directions (id→path AND
    // path→id), since outbound mirroring uses one and inbound apply the other.
    const store = fakeStore(new Map());

    registerEntityPath(store, 42, '/newWall');

    mirrorPlacement(api, fakeSession(doc), store, 42, { location: [7, 8, 9] });
    const placed = getEntityPlacement(doc, '/newWall');
    assert.ok(placed, 'registerEntityPath must make the id resolvable outbound (pathForEntity)');
    assert.deepEqual(placed!.location, [7, 8, 9]);

    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);
    applyAsRemoteEdit(doc, (remote) => {
      setAttribute(remote, '/newWall', 'bsi::ifc::prop::Name', 'New Wall');
    });
    teardown();
    assert.strictEqual(handlers.calls.length, 1, 'registerEntityPath must make the path resolvable inbound (entityForPath)');
    assert.deepEqual(handlers.calls[0], { fn: 'onAttribute', args: [MODEL, 42, 'bsi::ifc::prop::Name', 'New Wall'] });
  });

  it('does not remove a reverse path that was rebound to a live entity', () => {
    const store = fakeStore(new Map());
    registerEntityPath(store, 41, '/shared');
    registerEntityPath(store, 42, '/shared');

    unregisterEntityPath(store, 41);

    assert.strictEqual(entityForPath(store, '/shared'), 42);
    assert.strictEqual(pathForEntity(store, 42), '/shared');
  });
});

describe('mutation-bridge placement (outbound)', () => {
  it('mirrorPlacement writes the entity placement as usd::xformop', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    const store = fakeStore(new Map([[1, '/wallA']]));

    mirrorPlacement(api, fakeSession(doc), store, 1, { location: [2, 3, 4] });

    const placed = getEntityPlacement(doc, '/wallA');
    assert.ok(placed, 'placement should be written');
    assert.deepEqual(placed!.location, [2, 3, 4]);
  });

  it('mirrorPlacement no-ops when the entity is not in the doc', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    // Map points expressId 2 at a path the doc does not have.
    const store = fakeStore(new Map([[2, '/ghost']]));

    mirrorPlacement(api, fakeSession(doc), store, 2, { location: [9, 9, 9] });

    assert.equal(getEntityPlacement(doc, '/ghost'), null);
  });

  it('mirrorPlacement no-ops when the store has no path for the entity', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    const store = fakeStore(new Map()); // no maps at all

    // Should not throw and should not write a placement.
    mirrorPlacement(api, fakeSession(doc), store, 1, { location: [1, 1, 1] });
    assert.equal(getEntityPlacement(doc, '/wallA'), null);
  });
});

describe('mutation-bridge property/attribute/delete (outbound)', () => {
  it('mirrorProperty writes a pset property with the mapped IFCX type name', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    const store = fakeStore(new Map([[1, '/wallA']]));

    mirrorProperty(api, fakeSession(doc), store, 1, 'Pset_WallCommon', 'IsExternal', true, PropertyValueType.Boolean);

    const pv = getPropertyValue(doc, '/wallA', 'Pset_WallCommon', 'IsExternal');
    assert.ok(pv, 'property should be written');
    assert.strictEqual(pv!.value, true);
    // Pinned against the literal wire type name, not just "truthy" — this is
    // the exact shape `propertyValueTypeFor` must decode back on the inbound
    // side, so a swapped type constant would silently corrupt round-tripping.
    assert.strictEqual(pv!.type, 'IfcBoolean');
    assert.strictEqual(pv!.source, 'manual');
  });

  it('mirrorProperty no-ops when the entity is not in the doc', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    const store = fakeStore(new Map([[2, '/ghost']]));

    mirrorProperty(api, fakeSession(doc), store, 2, 'Pset_WallCommon', 'IsExternal', true, PropertyValueType.Boolean);

    assert.strictEqual(getPropertyValue(doc, '/ghost', 'Pset_WallCommon', 'IsExternal'), undefined);
  });

  it('mirrorPropertyDelete removes an existing pset property', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    setPropertyValue(doc, '/wallA', 'Pset_WallCommon', 'IsExternal', { type: 'IfcBoolean', value: true });
    const store = fakeStore(new Map([[1, '/wallA']]));

    mirrorPropertyDelete(api, fakeSession(doc), store, 1, 'Pset_WallCommon', 'IsExternal');

    assert.strictEqual(getPropertyValue(doc, '/wallA', 'Pset_WallCommon', 'IsExternal'), undefined);
  });

  it('mirrorPropertyDelete no-ops when the entity is not in the doc', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    setPropertyValue(doc, '/wallA', 'Pset_WallCommon', 'IsExternal', { type: 'IfcBoolean', value: true });
    const store = fakeStore(new Map([[2, '/ghost']]));

    mirrorPropertyDelete(api, fakeSession(doc), store, 2, 'Pset_WallCommon', 'IsExternal');

    // The real entity's property must survive untouched.
    assert.deepEqual(getPropertyValue(doc, '/wallA', 'Pset_WallCommon', 'IsExternal'), {
      type: 'IfcBoolean',
      value: true,
    });
  });

  it('mirrorAttribute writes a flat attribute, converting the value with toScalar', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    const store = fakeStore(new Map([[1, '/wallA']]));

    mirrorAttribute(api, fakeSession(doc), store, 1, 'bsi::ifc::prop::Name', 'Wall-A');

    assert.strictEqual(getAttribute(doc, '/wallA', 'bsi::ifc::prop::Name'), 'Wall-A');
  });

  it('mirrorAttribute preserves a structured list/ref value', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    const store = fakeStore(new Map([[1, '/wallA']]));

    mirrorAttribute(api, fakeSession(doc), store, 1, 'bsi::ifc::prop::Layers', ['a', 'b', 3]);

    assert.deepEqual(getAttribute(doc, '/wallA', 'bsi::ifc::prop::Layers'), ['a', 'b', 3]);
  });

  it('mirrorAttribute writes schema reference slots as recipient-stable room paths (#5008)', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/relationship', { ifcClass: 'IfcApprovalRelationship' });
    createEntity(doc, '/target', { ifcClass: 'IfcApproval' });
    const store = fakeStore(new Map([[1, '/relationship'], [4, '/target']]));
    store.schemaVersion = 'IFC2X3';
    store.entities.getTypeName = id => id === 1 ? 'IfcApprovalRelationship' : 'IfcApproval';

    mirrorAttribute(api, fakeSession(doc), store, 1, 'bsi::ifc::prop::RelatedApproval', '#4');

    assert.deepEqual(getAttribute(doc, '/relationship', 'bsi::ifc::prop::RelatedApproval'), {
      'ifc-lite::entityPath': '/target',
    });
  });

  it('mirrorAttribute no-ops when the entity is not in the doc', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    const store = fakeStore(new Map([[2, '/ghost']]));

    mirrorAttribute(api, fakeSession(doc), store, 2, 'bsi::ifc::prop::Name', 'Ghost');

    assert.strictEqual(getAttribute(doc, '/ghost', 'bsi::ifc::prop::Name'), undefined);
  });

  it('mirrorEntityDelete tombstones the entity', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    const store = fakeStore(new Map([[1, '/wallA']]));
    assert.ok(hasEntity(doc, '/wallA'));

    mirrorEntityDelete(api, fakeSession(doc), store, 1);

    assert.strictEqual(hasEntity(doc, '/wallA'), false);
  });

  it('mirrorEntityDelete no-ops when the entity is not in the doc', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    const store = fakeStore(new Map([[2, '/ghost']]));

    mirrorEntityDelete(api, fakeSession(doc), store, 2);

    // The real entity must survive untouched.
    assert.ok(hasEntity(doc, '/wallA'));
  });
});

// ── inbound: remote CRDT change → local model ────────────────────────────────

/**
 * Simulate a peer's edit landing on `doc`: fork a second Y.Doc from `doc`'s
 * current state, mutate the fork, then apply the diff back onto `doc`. Yjs
 * marks transactions built from `applyUpdate` as non-local (`txn.local ===
 * false`), exactly like a real y-websocket sync — unlike calling
 * `doc.transact()` directly, which is what the bridge's own outbound mirror
 * does and must be ignored by `attachRemoteApply`'s echo guard.
 */
function applyAsRemoteEdit(doc: YDoc, mutate: (remote: YDoc) => void): void {
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
  mutate(remote);
  const diff = Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc));
  Y.applyUpdate(doc, diff);
}

function recordingHandlers(): RemoteApplyHandlers & {
  calls: { fn: string; args: unknown[] }[];
} {
  const calls: { fn: string; args: unknown[] }[] = [];
  return {
    calls,
    isLocallyDeleted: () => false,
    onRejectedWrite: (...args) => calls.push({ fn: 'onRejectedWrite', args }),
    onProperty: (...args) => calls.push({ fn: 'onProperty', args }),
    onPropertyDelete: (...args) => calls.push({ fn: 'onPropertyDelete', args }),
    onAttribute: (...args) => calls.push({ fn: 'onAttribute', args }),
    onPlacement: (...args) => calls.push({ fn: 'onPlacement', args }),
    onEntityDelete: (...args) => calls.push({ fn: 'onEntityDelete', args }),
    onEntityCreate: (target, path, ifcClass, attributes, sourceExpressId) => {
      calls.push({
        fn: 'onEntityCreate',
        args: [target.modelId, path, ifcClass, attributes, ...(sourceExpressId === undefined ? [] : [sourceExpressId])],
      });
      return null;
    },
    onPsetDelete: (...args) => calls.push({ fn: 'onPsetDelete', args }),
  };
}

describe('mutation-bridge attachRemoteApply (inbound)', () => {
  it('dispatches a remote entity add with its structured initial attributes', () => {
    const doc = createCollabDoc();
    const store = fakeStore(new Map());
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);
    applyAsRemoteEdit(doc, (remote) => createEntity(remote, '/point', {
      ifcClass: 'IfcCartesianPoint',
      attributes: { 'bsi::ifc::prop::Coordinates': [1, 2, 3] },
    }));
    teardown();
    assert.deepEqual(handlers.calls, [{
      fn: 'onEntityCreate',
      args: [MODEL, '/point', 'IfcCartesianPoint', { 'bsi::ifc::prop::Coordinates': [1, 2, 3] }],
    }]);
  });

  it('dispatches explicit source identity metadata independently of the room path', () => {
    const doc = createCollabDoc();
    const store = fakeStore(new Map());
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);
    applyAsRemoteEdit(doc, (remote) => createEntity(remote, '/user-chosen-path', {
      ifcClass: 'IfcCartesianPoint',
      attributes: { 'bsi::ifc::prop::Coordinates': [1, 2, 3] },
      meta: { 'ifc-lite::sourceExpressId': 42 },
    }));
    teardown();
    assert.deepEqual(handlers.calls, [{
      fn: 'onEntityCreate',
      args: [MODEL, '/user-chosen-path', 'IfcCartesianPoint', {
        'bsi::ifc::prop::Coordinates': [1, 2, 3],
      }, 42],
    }]);
  });
  it('dispatches a remote pset property write to onProperty (pset already exists)', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    // Seed the pset with an unrelated property first — Yjs's deep-observe
    // only fires a `[entityPath, 'psets', psetName]` event (what the bridge
    // listens for) when the pset's Y.Map already existed before the remote
    // transaction. See the sibling "brand-new pset" test below for the case
    // where it doesn't.
    setPropertyValue(doc, '/wallA', 'Pset_WallCommon', 'Reference', { type: 'IfcIdentifier', value: 'seed' });
    const store = fakeStore(new Map([[1, '/wallA']]));
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);

    applyAsRemoteEdit(doc, (remote) => {
      setPropertyValue(remote, '/wallA', 'Pset_WallCommon', 'IsExternal', { type: 'IfcBoolean', value: true });
    });

    teardown();
    assert.strictEqual(handlers.calls.length, 1);
    assert.deepEqual(handlers.calls[0], {
      fn: 'onProperty',
      args: [MODEL, 1, 'Pset_WallCommon', 'IsExternal', true, PropertyValueType.Boolean, 'IfcBoolean'],
    });
  });

  it('maps every remote IFCX property type string to its PropertyValueType (propertyValueTypeFor)', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    // Seed distinct pset names up front (each pre-existing) so every remote
    // write below lands on an already-existing pset map and reliably fires
    // the `[entityPath, 'psets', psetName]` event (see the "pset already
    // exists" test above for why that matters).
    const cases: { ifcType: string; value: string | number | boolean; expected: PropertyValueType }[] = [
      { ifcType: 'IfcInteger', value: 1, expected: PropertyValueType.Integer },
      { ifcType: 'IfcReal', value: 1, expected: PropertyValueType.Real },
      { ifcType: 'IfcIdentifier', value: 'identifier', expected: PropertyValueType.Identifier },
      { ifcType: 'IfcText', value: 'text', expected: PropertyValueType.Text },
      { ifcType: 'IfcLogical', value: true, expected: PropertyValueType.Logical },
    ];
    for (const { ifcType } of cases) {
      setPropertyValue(doc, '/wallA', `Pset_${ifcType}`, 'seed', { type: 'IfcLabel', value: 'x' });
    }
    const store = fakeStore(new Map([[1, '/wallA']]));
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);

    applyAsRemoteEdit(doc, (remote) => {
      for (const { ifcType, value } of cases) {
        setPropertyValue(remote, '/wallA', `Pset_${ifcType}`, 'Value', { type: ifcType, value });
      }
    });

    teardown();
    assert.strictEqual(handlers.calls.length, cases.length);
    for (const { ifcType, expected } of cases) {
      const call = handlers.calls.find(
        (c) => c.fn === 'onProperty' && c.args[2] === `Pset_${ifcType}`,
      );
      assert.ok(call, `expected an onProperty call for ${ifcType}`);
      assert.strictEqual(call!.args[5], expected, `${ifcType} should map to PropertyValueType ${expected}`);
    }
  });

  /**
   * REGRESSION for a live defect found in audit round 20 and fixed in the same
   * change. When a remote peer writes the FIRST property of a brand-new Pset,
   * Yjs reports it as a single `add` on the `psets` map itself
   * (`path === [entityPath, 'psets']`) — the nested pset map does not exist yet
   * when the transaction is observed, so no `path.length === 3` event is ever
   * emitted. `attachRemoteApply` matched only `path.length === 3`, so that
   * first property never reached `MutablePropertyView`: it was correctly
   * persisted in the Y.Doc, but a collaborator's new Pset stayed invisible
   * until a reload forced a full reconstruct.
   *
   * Verified against real Yjs event shapes, not inferred: a remote add emits
   * exactly one event, `path ["/wallA","psets"] len 2, action add`.
   */
  it('delivers a remote pset property write when the pset is brand new', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' }); // psets map starts empty
    const store = fakeStore(new Map([[1, '/wallA']]));
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);

    applyAsRemoteEdit(doc, (remote) => {
      setPropertyValue(remote, '/wallA', 'Pset_WallCommon', 'IsExternal', { type: 'IfcBoolean', value: true });
    });

    teardown();
    // The write is in the CRDT...
    assert.deepEqual(getPropertyValue(doc, '/wallA', 'Pset_WallCommon', 'IsExternal'), {
      type: 'IfcBoolean',
      value: true,
    });
    // ...and the live-sync handler now receives it.
    assert.strictEqual(handlers.calls.length, 1);
    assert.deepEqual(handlers.calls[0], {
      fn: 'onProperty',
      args: [MODEL, 1, 'Pset_WallCommon', 'IsExternal', true, PropertyValueType.Boolean, 'IfcBoolean'],
    });
  });

  it('dispatches a remote pset property delete to onPropertyDelete, not onProperty (pset survives)', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    setPropertyValue(doc, '/wallA', 'Pset_WallCommon', 'IsExternal', { type: 'IfcBoolean', value: true });
    // A second property in the same pset so the pset map is NOT emptied
    // (and therefore not itself removed) by the delete below.
    setPropertyValue(doc, '/wallA', 'Pset_WallCommon', 'Reference', { type: 'IfcIdentifier', value: 'seed' });
    const store = fakeStore(new Map([[1, '/wallA']]));
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);

    applyAsRemoteEdit(doc, (remote) => {
      deletePropertyValue(remote, '/wallA', 'Pset_WallCommon', 'IsExternal');
    });

    teardown();
    assert.strictEqual(handlers.calls.length, 1);
    assert.deepEqual(handlers.calls[0], {
      fn: 'onPropertyDelete',
      args: [MODEL, 1, 'Pset_WallCommon', 'IsExternal'],
    });
  });

  /**
   * Mirror image of the "brand new pset" case above, fixed via `onPsetDelete`
   * (audit round 20 follow-up, maintainer-approved API addition on PR #2189).
   * `deletePropertyValue` (packages/collab/src/doc/entity.ts) deletes the
   * whole Pset map when its last property is removed
   * (`if (pset.size === 0) psets!.delete(psetName)`), so deleting the LAST
   * property of a Pset collapses to a single `'delete'` event on the `psets`
   * map itself (`path.length === 2`), never on the (now-removed) pset map at
   * `path.length === 3`.
   *
   * By the time that event is observed, Yjs has already detached the removed
   * map: `oldValue.forEach` yields 0 entries, `.size` is 0, `.toJSON()` is
   * `{}`. The deleted property's name is therefore unavailable by design —
   * `onPropertyDelete(entityId, pset, prop)` cannot be called for it. Instead
   * `attachRemoteApply` emits `onPsetDelete(entityId, pset)`, and the consumer
   * drops the entire set for that (entityId, pset) rather than trying to
   * replay a per-property delete it has no name for.
   */
  it('dispatches a remote pset property delete that empties (and removes) the pset to onPsetDelete', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    setPropertyValue(doc, '/wallA', 'Pset_WallCommon', 'IsExternal', { type: 'IfcBoolean', value: true });
    const store = fakeStore(new Map([[1, '/wallA']]));
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);

    applyAsRemoteEdit(doc, (remote) => {
      deletePropertyValue(remote, '/wallA', 'Pset_WallCommon', 'IsExternal');
    });

    teardown();
    // The CRDT correctly reflects the delete (and cascades the now-empty pset)...
    assert.strictEqual(getPropertyValue(doc, '/wallA', 'Pset_WallCommon', 'IsExternal'), undefined);
    // ...and the live-sync handler is told to drop the whole set, since the
    // property name that was deleted is unrecoverable at this point.
    assert.strictEqual(handlers.calls.length, 1);
    assert.deepEqual(handlers.calls[0], {
      fn: 'onPsetDelete',
      args: [MODEL, 1, 'Pset_WallCommon'],
    });
  });

  it('dispatches a remote flat attribute write to onAttribute', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    const store = fakeStore(new Map([[1, '/wallA']]));
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);

    applyAsRemoteEdit(doc, (remote) => {
      setAttribute(remote, '/wallA', 'bsi::ifc::prop::Name', 'Wall-A');
    });

    teardown();
    assert.strictEqual(handlers.calls.length, 1);
    assert.deepEqual(handlers.calls[0], {
      fn: 'onAttribute',
      args: [MODEL, 1, 'bsi::ifc::prop::Name', 'Wall-A'],
    });
  });

  it('preserves a structured remote positional value for schema-aware application (#5008)', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/pointA', { ifcClass: 'IfcCartesianPoint' });
    const store = fakeStore(new Map([[7, '/pointA']]));
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);
    const coordinates = [1, 2, 3];

    applyAsRemoteEdit(doc, (remote) => {
      setAttribute(remote, '/pointA', 'bsi::ifc::prop::Coordinates', coordinates);
    });

    teardown();
    assert.deepEqual(handlers.calls, [{
      fn: 'onAttribute',
      args: [MODEL, 7, 'bsi::ifc::prop::Coordinates', coordinates],
    }]);
  });

  it('drops a remote flat attribute DELETE — no onAttribute call, and no delete handler exists to call instead', () => {
    // There is no `onAttributeDelete` in RemoteApplyHandlers: attribute deletes
    // are intentionally dropped until a full reconstruct picks them up. Without
    // the `change.action === 'delete'` guard, the deleted key's value reads
    // back as `undefined` from Yjs, which `collabSlice`'s onAttribute handler
    // could then WRITE as the attribute's new local value, corrupting it
    // instead of leaving it alone.
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    setAttribute(doc, '/wallA', 'bsi::ifc::prop::Name', 'Wall-A');
    const store = fakeStore(new Map([[1, '/wallA']]));
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);

    applyAsRemoteEdit(doc, (remote) => {
      deleteAttribute(remote, '/wallA', 'bsi::ifc::prop::Name');
    });

    teardown();
    assert.strictEqual(handlers.calls.length, 0, 'an attribute delete must not dispatch onAttribute at all');
  });

  it('routes a remote usd::xformop write to onPlacement, not onAttribute', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    const store = fakeStore(new Map([[1, '/wallA']]));
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);

    applyAsRemoteEdit(doc, (remote) => {
      setEntityPlacement(remote, '/wallA', { location: [5, 6, 7] });
    });

    teardown();
    assert.strictEqual(handlers.calls.length, 1, 'exactly one handler call, not also onAttribute');
    assert.strictEqual(handlers.calls[0].fn, 'onPlacement');
    assert.strictEqual(handlers.calls[0].args[0], MODEL);
    assert.strictEqual(handlers.calls[0].args[1], 1);
    assert.deepEqual((handlers.calls[0].args[2] as { location: number[] }).location, [5, 6, 7]);
  });

  it('dispatches a remote entity delete to onEntityDelete', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    const store = fakeStore(new Map([[1, '/wallA']]));
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);

    applyAsRemoteEdit(doc, (remote) => {
      deleteEntity(remote, '/wallA');
    });

    teardown();
    assert.strictEqual(handlers.calls.length, 1);
    assert.deepEqual(handlers.calls[0], { fn: 'onEntityDelete', args: [MODEL, 1] });
  });

  it('ignores local writes (own outbound mirror) — no echo back into handlers', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    const store = fakeStore(new Map([[1, '/wallA']]));
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);

    // A direct local transact — this is exactly what `mirrorAttribute` does.
    doc.transact(() => {
      setAttribute(doc, '/wallA', 'bsi::ifc::prop::Name', 'Wall-A');
    });

    teardown();
    assert.strictEqual(handlers.calls.length, 0, 'local echo must not re-dispatch into the handlers');
  });

  it('skips a remote edit for a path the store cannot resolve to an expressId', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    // Store has no maps at all — entityForPath resolves null for every path.
    const store = fakeStore(new Map());
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);

    applyAsRemoteEdit(doc, (remote) => {
      setAttribute(remote, '/wallA', 'bsi::ifc::prop::Name', 'Wall-A');
    });

    teardown();
    assert.strictEqual(handlers.calls.length, 0, 'unresolvable path must not reach any handler');
  });
});

/**
 * #4444 — one room, several models. Two loaded copies of one file share every
 * GlobalId, so the path a store resolves to has to carry the store's room
 * slot, and an inbound edit has to be routed to the model its path names.
 */
describe('mutation-bridge model slots (#4444)', () => {
  const GUID = '0aBcDeFgHiJkLmNoPqRsT1';

  /** A STEP-shaped store: paths derive from the entity table's GlobalIds. */
  function stepStore(): IfcDataStore {
    return {
      entityIndex: { byId: new Map([[7, { type: 'IFCWALL', byteOffset: 0, byteLength: 0 }]]), byType: new Map() },
      entities: { getGlobalId: (id: number) => (id === 7 ? GUID : '') },
    } as unknown as IfcDataStore;
  }

  it('two stores with the same GlobalId resolve to two paths once each is bound to its slot', () => {
    const a = stepStore();
    const b = stepStore();
    // Unbound: the legacy single-model scheme, as every pre-slot room used.
    assert.equal(pathForEntity(a, 7), `/${GUID}`);
    registerStoreSlot(a, { slotId: 'm0', pathPrefix: '/m0' });
    registerStoreSlot(b, { slotId: 'm1', pathPrefix: '/m1' });
    assert.equal(pathForEntity(a, 7), `/m0/${GUID}`);
    assert.equal(pathForEntity(b, 7), `/m1/${GUID}`);
    assert.equal(pathForGuid(b, GUID), `/m1/${GUID}`);
    assert.notEqual(pathForEntity(a, 7), pathForEntity(b, 7));
  });

  it('routes an inbound edit to the model whose slot the path names, never to the other copy', () => {
    const doc = createCollabDoc();
    createEntity(doc, `/m0/${GUID}`, { ifcClass: 'IfcWall' });
    createEntity(doc, `/m1/${GUID}`, { ifcClass: 'IfcWall' });
    // Same local expressId in both reconstructed stores — exactly what two
    // copies of one file produce.
    const storeA = fakeStore(new Map([[5, `/m0/${GUID}`]]));
    const storeB = fakeStore(new Map([[5, `/m1/${GUID}`]]));
    const resolve = (path: string) =>
      path.startsWith('/m1/') ? { modelId: 'B', store: storeB } : path.startsWith('/m0/') ? { modelId: 'A', store: storeA } : null;
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), resolve, handlers);
    applyAsRemoteEdit(doc, (remote) => {
      setAttribute(remote, `/m1/${GUID}`, 'bsi::ifc::prop::Name', 'Copy B wall');
    });
    teardown();
    assert.deepEqual(handlers.calls, [{ fn: 'onAttribute', args: ['B', 5, 'bsi::ifc::prop::Name', 'Copy B wall'] }]);
  });

  it('drops an inbound edit whose path resolves to no room model', () => {
    const doc = createCollabDoc();
    createEntity(doc, `/m3/${GUID}`, { ifcClass: 'IfcWall' });
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => null, handlers);
    applyAsRemoteEdit(doc, (remote) => {
      setAttribute(remote, `/m3/${GUID}`, 'bsi::ifc::prop::Name', 'nobody');
    });
    teardown();
    assert.deepEqual(handlers.calls, []);
  });
});

/**
 * #4931 (collab follow-up, flagged in review): a remote peer's CRDT `null`,
 * IFCX's "this attribute has no value" removal opinion, must clear the
 * attribute in the export rather than being silently dropped or exporting as
 * present-and-empty. A first fix wrote the literal `'$'` for every attribute,
 * which is only correct for STRING-typed slots (`serializeStringSlot`'s own
 * sentinel) and silently drops the edit for a REAL-typed one, because the
 * named pipeline feeds a REAL slot through `Number(value.trim())` and
 * `Number('$')` is `NaN`. `applyRemoteAttribute` is type-agnostic instead: it
 * routes `null` through `setPositionalAttribute(entityId, index, null)`, the
 * same clearing mechanism `room-step-export.ts` already uses.
 */
describe('applyRemoteAttribute (#4931 collab null handling, type-aware)', () => {
  /** A minimal real IfcDataStore from one STEP entity line (mirrors packages/export's own tests). */
  function buildDataStore(id: number, type: string, text: string, schemaVersion: 'IFC2X3' | 'IFC4' = 'IFC4'): IfcDataStore {
    const encoded = new TextEncoder().encode(text);
    return {
      fileSize: encoded.byteLength,
      schemaVersion,
      entityCount: 1,
      parseTime: 0,
      source: encoded,
      entityIndex: {
        byId: new Map([[id, { expressId: id, type: type.toUpperCase(), byteOffset: 0, byteLength: encoded.byteLength, lineNumber: 0 }]]),
        byType: new Map([[type.toUpperCase(), [id]]]),
      },
      entities: { getTypeName: (checkId: number) => (checkId === id ? type : 'Unknown') },
    } as unknown as IfcDataStore;
  }

  function exportedLine(dataStore: IfcDataStore, apply: (view: MutablePropertyView) => void): string {
    const view = new MutablePropertyView(null, 'room-model');
    apply(view);
    const result = new StepExporter(dataStore, view).export({ schema: dataStore.schemaVersion as 'IFC2X3' | 'IFC4', applyMutations: true });
    const text = new TextDecoder().decode(result.content);
    const line = text.split('\n').find((l) => l.startsWith('#1='));
    if (!line) throw new Error('exported #1 entity line not found');
    return line;
  }

  it('a non-null scalar still writes through the named string pipeline, unaffected', () => {
    const dataStore = buildDataStore(1, 'IfcWall', "#1=IFCWALL('gid',$,'Old Name','Old Description',$,$,$,$,$);");
    const line = exportedLine(dataStore, (view) => applyRemoteAttribute(view, dataStore, 1, 'Description', 'New Description'));
    assert.strictEqual(line, "#1=IFCWALL('gid',$,'Old Name','New Description',$,$,$,$,$);");
  });

  it('a remote peer explicitly clearing a STRING-typed attribute (CRDT null) exports as $, not present-and-empty', () => {
    const dataStore = buildDataStore(1, 'IfcWall', "#1=IFCWALL('gid',$,'Old Name','Old Description',$,$,$,$,$);");
    const line = exportedLine(dataStore, (view) => applyRemoteAttribute(view, dataStore, 1, 'Description', null));
    assert.strictEqual(line, "#1=IFCWALL('gid',$,'Old Name',$,$,$,$,$,$);");
  });

  it('a remote peer editing a STRING-typed attribute to a real empty string exports as \'\', distinct from the null case above', () => {
    const dataStore = buildDataStore(1, 'IfcWall', "#1=IFCWALL('gid',$,'Old Name','Old Description',$,$,$,$,$);");
    const line = exportedLine(dataStore, (view) => applyRemoteAttribute(view, dataStore, 1, 'Description', ''));
    assert.strictEqual(line, "#1=IFCWALL('gid',$,'Old Name','',$,$,$,$,$);");
  });

  /**
   * Macroscope finding on the first fix: `IfcMapConversion.Scale` is a
   * REAL-typed root attribute (slot 7: SourceCRS, TargetCRS, Eastings,
   * Northings, OrthogonalHeight, XAxisAbscissa, XAxisOrdinate, Scale). The
   * old literal-`'$'` fix made `serializeNamedAttribute`'s REAL branch treat
   * `Number('$'.trim())` as `NaN`, so the exporter REJECTED the edit and the
   * source's `1.5` survived untouched, dropping a remote peer's explicit
   * clear entirely. `applyRemoteAttribute` must actually clear it to `$`.
   */
  it('a remote peer explicitly clearing a REAL-typed attribute (CRDT null) exports as $, not the stale source value', () => {
    const dataStore = buildDataStore(1, 'IfcMapConversion', '#1=IFCMAPCONVERSION(#2,#3,10.,20.,30.,1.,0.,1.5);');
    const line = exportedLine(dataStore, (view) => applyRemoteAttribute(view, dataStore, 1, 'Scale', null));
    assert.strictEqual(line, '#1=IFCMAPCONVERSION(#2,#3,10.,20.,30.,1.,0.,$);');
  });

  it('a remote peer editing a REAL-typed attribute to a real number still writes it', () => {
    const dataStore = buildDataStore(1, 'IfcMapConversion', '#1=IFCMAPCONVERSION(#2,#3,10.,20.,30.,1.,0.,1.5);');
    const line = exportedLine(dataStore, (view) => applyRemoteAttribute(view, dataStore, 1, 'Scale', 2.25));
    assert.strictEqual(line, '#1=IFCMAPCONVERSION(#2,#3,10.,20.,30.,1.,0.,2.25);');
  });

  it('a prefixed root attribute name resolves and a remote null clears it', () => {
    const dataStore = buildDataStore(1, 'IfcWall', "#1=IFCWALL('gid',$,'Old Name','Old Description',$,$,$,$,$);");
    const line = exportedLine(dataStore, (view) => applyRemoteAttribute(view, dataStore, 1, 'bsi::ifc::prop::Description', null));
    assert.strictEqual(line, "#1=IFCWALL('gid',$,'Old Name',$,$,$,$,$,$);");
  });

  it('resolves inbound positional slots from the room schema (#5008)', () => {
    const dataStore = buildDataStore(
      1, 'IfcApprovalRelationship', '#1=IFCAPPROVALRELATIONSHIP(#2,#3);', 'IFC2X3',
    );
    const line = exportedLine(dataStore, (view) => applyRemoteAttribute(
      view, dataStore, 1, 'bsi::ifc::prop::RelatedApproval', '#9',
    ));
    assert.strictEqual(line, '#1=IFCAPPROVALRELATIONSHIP(#9,#3);');
  });

  // #15337. A refusal reports text, it cannot smuggle a writable reference
  // past path resolution or turn a malformed slot into a named edit.
  it('keeps valid RelatedObjects when a peer sends raw damage or a forged refusal', () => {
    const store = buildDataStore(24, 'IfcRelAggregates', "#24=IFCRELAGGREGATES('0Relation0000000000024',$,$,$,#1,(#5));", 'IFC4');
    const view = new MutablePropertyView(null, MODEL);
    const key = 'bsi::ifc::prop::RelatedObjects';
    assert.equal(applyRemoteAttribute(view, store, 24, key, ['#6']), null);
    const before = view.getMutations().length;
    for (const damage of [
      'x', '()', '(#5)', { 'ifc-lite::refusedReferenceList': '#5' },
      { 'ifc-lite::refusedReferenceList': ' (#5, #6) ' }, { 'ifc-lite::refusedReferenceList': '*' },
      { 'ifc-lite::refusedReferenceList': ['x'] }, { 'ifc-lite::refusedReferenceList': 'x', extra: true },
    ]) {
      assert.ok(applyRemoteAttribute(view, store, 24, key, damage), JSON.stringify(damage));
    }
    assert.equal(view.getMutations().length, before);
    assert.deepStrictEqual(view.getAttributeMutationsForEntity(24), []);
    assert.deepStrictEqual(view.getPositionalMutationsForEntity(24)?.get(5), ['#6']);
  });

  it('reports a rejected inbound room reference instead of silently accepting it', () => {
    const dataStore = buildDataStore(
      1, 'IfcApprovalRelationship', '#1=IFCAPPROVALRELATIONSHIP(#2,#3);', 'IFC2X3',
    );
    const view = new MutablePropertyView(null, 'room-model');

    const reason = applyRemoteAttribute(
      view, dataStore, 1, 'RelatedApproval', { 'ifc-lite::entityPath': '/missing' },
    );

    assert.strictEqual(reason, 'unresolved room reference: /missing');
    assert.strictEqual(view.getMutations().length, 0);
  });

  it('attachRemoteApply delivers the peer\'s CRDT null through onAttribute unchanged, ready for applyRemoteAttribute', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    const store = fakeStore(new Map([[1, '/wallA']]));
    const handlers = recordingHandlers();
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);

    applyAsRemoteEdit(doc, (remote) => {
      setAttribute(remote, '/wallA', 'Description', null);
    });

    teardown();
    assert.deepEqual(handlers.calls, [{ fn: 'onAttribute', args: [MODEL, 1, 'Description', null] }]);
  });
});

describe('typed property declarations (#6643)', () => {
  it('preserves a measure declaration from mirror through a real peer update into an effective property view', (context) => {
    const doc = createCollabDoc(); createEntity(doc, '/wallA', { ifcClass: 'IfcWall' });
    const store = fakeStore(new Map([[1, '/wallA']]));
    mirrorProperty(api, fakeSession(doc), store, 1, 'Pset_WallCommon', 'ThermalTransmittance', 0.25, PropertyValueType.Real, 'IfcThermalTransmittanceMeasure');
    assert.strictEqual(getPropertyValue(doc, '/wallA', 'Pset_WallCommon', 'ThermalTransmittance')?.type, 'IfcThermalTransmittanceMeasure');
    const view = new MutablePropertyView(null, MODEL);
    const handlers = recordingHandlers();
    handlers.onProperty = (_modelId, entityId, pset, prop, value, type, dataType) => { view.setProperty(entityId, pset, prop, value, type, undefined, false, dataType); };
    const teardown = attachRemoteApply(api, fakeSession(doc), () => ({ modelId: MODEL, store }), handlers);
    try {
      applyAsRemoteEdit(doc, remote => setPropertyValue(remote, '/wallA', 'Pset_WallCommon', 'ThermalTransmittance', { type: 'IfcThermalTransmittanceMeasure', value: 1 }));
      const property = view.getForEntity(1).find(pset => pset.name === 'Pset_WallCommon')?.properties.find(prop => prop.name === 'ThermalTransmittance');
      assert.strictEqual(property?.value, 1); assert.strictEqual(property?.type, PropertyValueType.Real);
      assert.strictEqual(property?.dataType, 'IfcThermalTransmittanceMeasure');
      const warning = context.mock.method(console, 'warn', () => {});
      applyAsRemoteEdit(doc, remote => setPropertyValue(remote, '/wallA', 'Pset_WallCommon', 'ThermalTransmittance', { type: 'IfcThermalTransmittanceMeasure', value: 'invalid' }));
      assert.strictEqual(view.getPropertyValue(1, 'Pset_WallCommon', 'ThermalTransmittance'), 1, 'invalid peer declarations cannot overwrite a valid local value');
      assert.strictEqual(warning.mock.callCount(), 1, 'a rejected peer declaration must be reported');
      assert.match(String(warning.mock.calls[0]?.arguments[0]), /Rejected remote property/);
    } finally { teardown(); }
  });
});

// #15337. Two real STEP stores and two CRDTs. The same building has different
// express ids in the two files. Only the session transport is replaced.
for (const { inputs, coalesced } of [
  { inputs: ['#6'] }, { inputs: ['(#6)'] }, { inputs: ['x'] }, { inputs: ['#6', 'x'] },
  { inputs: ['(#6)', 'x', 'y'] }, { inputs: ['(#6)', 'x'], coalesced: true },
  { inputs: ['#6', ''] }, { inputs: ['#6', ' ( ) '] },
  { inputs: ['( #005, #006 )'] }, { inputs: ['#6', '()'] }, { inputs: ['#6', '$'] },
]) {
  it(`keeps the same RelatedObjects and warning for both room editors after ${inputs.join(' then ')}${coalesced ? ' in one update' : ''} (#15337)`, async () => {
    const { IfcParser } = await import('@ifc-lite/parser');
    const { StoreEditor } = await import('@ifc-lite/mutations');
    const participant = async (building: number) => {
      const file = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project0000000000000a',$,'Project',$,$,$,$,$,$);
#5=IFCBUILDING('0Building0000000000005',$,'Old',$,$,$,$,$,.ELEMENT.,$,$,$);
#${building}=IFCBUILDING('0Building0000000000006',$,'New',$,$,$,$,$,.ELEMENT.,$,$,$);
#24=IFCRELAGGREGATES('0Relation0000000000024',$,$,$,#1,(#5));
ENDSEC;
END-ISO-10303-21;`;
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer, { disableWorkerScan: true });
      const view = new MutablePropertyView(null, MODEL);
      new StoreEditor(store, view);
      const paths = new Map([[24, '/relation'], [5, '/old'], [building, '/new']]);
      registerEntityMaps(store, paths, new Map([...paths].map(([id, path]) => [path, id])));
      const doc = createCollabDoc();
      const save = () => {
        const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
        return { row: new TextDecoder().decode(content).split('\n').find(s => s.startsWith('#24=')),
          warnings: stats.warnings.filter(w => w.includes('RelatedObjects')) };
      };
      return { doc, store, view, save };
    };
    const owner = await participant(6), peer = await participant(16);
    createEntity(owner.doc, '/relation', { ifcClass: 'IfcRelAggregates' });
    for (const path of ['/old', '/new']) createEntity(owner.doc, path, { ifcClass: 'IfcBuilding' });
    const sync = () => Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(owner.doc, Y.encodeStateVector(peer.doc)));
    sync();
    const stop = attachRemoteApply(api, fakeSession(peer.doc), () => ({ modelId: MODEL, store: peer.store }), {
      ...recordingHandlers(),
      onAttribute: (_, id, key, value) => assert.strictEqual(applyRemoteAttribute(peer.view, peer.store, id, key, value), null),
    });
    try {
      for (const input of inputs) {
        owner.view.setAttribute(24, 'RelatedObjects', input);
        assert.ok(mirrorAttribute(api, fakeSession(owner.doc), owner.store, 24, 'RelatedObjects', input));
        if (!coalesced) sync();
      }
      if (coalesced) sync();
      const left = owner.save(), right = peer.save();
      const multi = inputs[0].includes(',');
      const changed = inputs[0].includes('#6') || multi;
      const refused = !changed || inputs.length > 1;
      assert.ok(left.row?.endsWith(`,#1,(${multi ? '#5,#6' : changed ? '#6' : '#5'}));`), JSON.stringify(left));
      const local = coalesced || !changed ? '#5' : multi ? '#5,#16' : '#16';
      assert.ok(right.row?.endsWith(`,#1,(${local}));`), JSON.stringify(right));
      assert.strictEqual(left.warnings.length, Number(refused));
      assert.deepStrictEqual(right.warnings, left.warnings);
      if (coalesced) assert.match(right.warnings[0], /earlier (list )?value may be missing/i);
      if (refused) {
        const last = inputs[inputs.length - 1];
        const key = 'bsi::ifc::prop::RelatedObjects';
        assert.deepStrictEqual(getAttribute(owner.doc, '/relation', key), { 'ifc-lite::refusedReferenceList': last });
        for (const { view } of [owner, peer]) {
          const row = view.getAttributeMutationsForEntity(24).find(item => item.name === 'RelatedObjects');
          assert.strictEqual(row?.value, last);
        }
        assert.ok(left.warnings[0].includes(JSON.stringify(last)), left.warnings[0]);
      }
    } finally {
      stop();
      owner.doc.destroy();
      peer.doc.destroy();
    }
  });
}
