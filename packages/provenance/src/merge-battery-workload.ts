/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Seeded workload for the merge battery (`merge-battery.ts`): the mulberry32
 * PRNG, the randomized base model, and each simulated client's op set.
 */

import { aabbFromMesh, unionAabb, type Aabb } from './footprint.js';
import type { GeometryMeshPayload, PropertySetPayload, PropertyValue } from './node-hash.js';
import {
  applyOp,
  DEFAULT_MERGE_SEMANTICS,
  OpApplicationError,
  stripVoidMarkers,
  type EntityInit,
  type EntityState,
  type MergeOp,
  type MergeSemantics,
  type ModelState,
} from './merge-model.js';

/* ------------------------------------------------------------------ */
/* Seeded PRNG (mulberry32) -- same generator as dag-engine.test.ts      */
/* ------------------------------------------------------------------ */

export type Rng = () => number;

export function mulberry32(seed: number): Rng {
  let a = seed;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: Rng, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)];
}

/* ------------------------------------------------------------------ */
/* Base-model generator                                                  */
/* ------------------------------------------------------------------ */

const STOREY_IDS = ['S0', 'S1'] as const;
const ELEMENTS_PER_STOREY = 12;
const GRID_COLS = 4;
/** Metres between grid slots; unit-sized elements 3 m apart leave 2 m gaps,
 *  far beyond 2 * epsilon (0.1 m at the default 50 mm), so grid neighbours
 *  never spatially conflict unless an op actually relocates geometry. */
const GRID_SPACING = 3;
const STOREY_HEIGHT = 3;
const IFC_TYPES = ['IfcWall', 'IfcDoor', 'IfcColumn', 'IfcSlab', 'IfcBeam'] as const;
const OPENING_TYPE = 'IfcOpeningElement';
const FIRE_RATINGS = ['EI30', 'EI60', 'EI90'] as const;
const STATUS_VALUES = ['New', 'Existing', 'Demolish'] as const;
const ATTR_NAMES = ['IsExternal', 'FireRating', 'LoadBearing', 'NetVolume', 'Height', 'Status'] as const;
/** Every other grid element hosts one opening (B4.2): enough coupling for the
 *  spatial rule to have something true to say, few enough that most of the
 *  model is still plain node-disjoint editing. */
const HOST_EVERY = 2;
/** Edge length of a hosted opening, metres. Small enough to leave real slack
 *  inside a unit host, so an opening can be moved both legally and illegally. */
const OPENING_SIZE = 0.2;

/** Right triangle in the XY plane with legs `size`, placed via origin -- AABB
 *  is origin + [0..size, 0..size, 0]. */
function triangleMesh(
  expressId: number,
  origin: readonly [number, number, number],
  size = 1,
): GeometryMeshPayload {
  return {
    expressId,
    geometryClass: 0,
    positions: [0, 0, 0, size, 0, 0, 0, size, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
    origin,
  };
}

/** Same geometry, new placement -- what a client proposes when it moves an
 *  element. Any void markers a previous re-cut appended are stripped by the
 *  caller, so a client always proposes UNCUT geometry. */
function movedMesh(mesh: GeometryMeshPayload, origin: readonly [number, number, number]): GeometryMeshPayload {
  return {
    expressId: mesh.expressId,
    geometryClass: mesh.geometryClass,
    positions: Array.from(mesh.positions),
    normals: Array.from(mesh.normals),
    indices: Array.from(mesh.indices),
    origin: [origin[0], origin[1], origin[2]],
  };
}

/** World-space bounds of an entity's UNCUT geometry. */
function entityBaseAabb(entity: EntityState): Aabb | undefined {
  const boxes: Aabb[] = [];
  for (const mesh of entity.meshes.values()) boxes.push(aabbFromMesh(stripVoidMarkers(mesh)));
  return boxes.length > 0 ? unionAabb(boxes) : undefined;
}

function gridOrigin(storeyIndex: number, elementIndex: number): [number, number, number] {
  return [
    (elementIndex % GRID_COLS) * GRID_SPACING,
    Math.floor(elementIndex / GRID_COLS) * GRID_SPACING,
    storeyIndex * STOREY_HEIGHT,
  ];
}

function commonPsets(rng: Rng, tag: string): Map<string, PropertySetPayload> {
  return new Map<string, PropertySetPayload>([
    [
      `pset:${tag}:common`,
      {
        name: 'Pset_Common',
        properties: [
          { name: 'IsExternal', value: rng() < 0.5 },
          { name: 'FireRating', value: pick(rng, FIRE_RATINGS) },
          { name: 'LoadBearing', value: rng() < 0.5 },
        ],
      },
    ],
    [
      `pset:${tag}:quantities`,
      {
        name: 'Pset_Quantities',
        properties: [
          { name: 'NetVolume', value: Math.round(rng() * 1000) / 100 },
          { name: 'Height', value: Math.round(rng() * 400) / 100 },
        ],
      },
    ],
  ]);
}

/**
 * Randomized but seeded base model: 2 storeys x 12 unit elements on a 3 m
 * grid, each with one mesh leaf and two pset leaves -- and, on every
 * {@link HOST_EVERY}-th element, one hosted `IfcOpeningElement` placed
 * strictly inside it (B4.2). The opening is an ordinary entity in the same
 * storey with its own leaves; what makes it special is `hostId`, which the op
 * model reads to enforce containment and to re-cut the host.
 */
export function buildBaseModel(rng: Rng): ModelState {
  const entities = new Map<string, EntityState>();
  let expressId = 100;
  for (let s = 0; s < STOREY_IDS.length; s++) {
    for (let e = 0; e < ELEMENTS_PER_STOREY; e++) {
      const tag = `${s}-${e}`;
      const entityNodeId = `element:${tag}`;
      const origin = gridOrigin(s, e);
      entities.set(entityNodeId, {
        key: `GUID-${tag}`,
        ifcType: pick(rng, IFC_TYPES),
        storeyId: STOREY_IDS[s],
        psets: commonPsets(rng, tag),
        meshes: new Map<string, GeometryMeshPayload>([[`mesh:${tag}:0`, triangleMesh(expressId++, origin)]]),
      });

      if (e % HOST_EVERY !== 0) continue;
      // One opening, inset far enough from both host faces that it can be
      // moved legally in either direction -- and illegally if pushed hard.
      const voidTag = `${tag}-void`;
      const inset = 0.1 + rng() * (1 - OPENING_SIZE - 0.2);
      const insetY = 0.1 + rng() * (1 - OPENING_SIZE - 0.2);
      entities.set(`element:${voidTag}`, {
        key: `GUID-${voidTag}`,
        ifcType: OPENING_TYPE,
        storeyId: STOREY_IDS[s],
        hostId: entityNodeId,
        psets: new Map<string, PropertySetPayload>([
          [
            `pset:${voidTag}:common`,
            { name: 'Pset_Common', properties: [{ name: 'Status', value: pick(rng, STATUS_VALUES) }] },
          ],
        ]),
        meshes: new Map<string, GeometryMeshPayload>([
          [
            `mesh:${voidTag}:0`,
            triangleMesh(expressId++, [origin[0] + inset, origin[1] + insetY, origin[2]], OPENING_SIZE),
          ],
        ]),
      });
    }
  }
  return { storeyIds: [...STOREY_IDS], entities };
}

/* ------------------------------------------------------------------ */
/* Client op-set generator                                               */
/* ------------------------------------------------------------------ */

function randomAttrValue(rng: Rng, property: string): PropertyValue {
  if (property === 'IsExternal' || property === 'LoadBearing') return rng() < 0.5;
  if (property === 'NetVolume' || property === 'Height') return Math.round(rng() * 1000) / 100;
  if (property === 'FireRating') return pick(rng, FIRE_RATINGS);
  return pick(rng, STATUS_VALUES);
}

/** Grid extents in metres, for relocation targets. */
const EXTENT_X = GRID_COLS * GRID_SPACING;
const EXTENT_Y = (ELEMENTS_PER_STOREY / GRID_COLS) * GRID_SPACING;

interface ClientContext {
  client: string;
  scheduleIndex: number;
  rng: Rng;
}

interface CandidateContext extends ClientContext {
  opId: string;
  addedTags: Set<string>;
  nextAddCounter: () => number;
}

/**
 * One candidate op against the client's CURRENT local state. Targets are
 * always drawn from ids that exist in the BASE state (footprints are computed
 * against the base DAG, so an op naming a node only the client knows about
 * could not be footprinted) and that are still live locally.
 *
 * Op mix: attr-set 40%, geometry-replace 40% (target drawn uniformly over
 * live meshes, so roughly a third land on hosts and a third on hosted
 * openings), entity-add 12%, entity-remove 8%.
 */
function buildCandidateOp(base: ModelState, local: ModelState, ctx: CandidateContext): MergeOp | null {
  const { rng, client, scheduleIndex, opId, addedTags } = ctx;
  const live = [...base.entities.keys()].filter((id) => local.entities.has(id));
  if (live.length === 0) return null;
  const roll = rng();

  if (roll < 0.4) {
    const entityId = pick(rng, live);
    const entity = local.entities.get(entityId) as EntityState;
    const psetIds = [...(base.entities.get(entityId) as EntityState).psets.keys()].filter((id) => entity.psets.has(id));
    if (psetIds.length === 0) return null;
    const psetNodeId = pick(rng, psetIds);
    const property = pick(rng, ATTR_NAMES);
    return { opId, type: 'attr-set', psetNodeId, property, value: randomAttrValue(rng, property) };
  }

  if (roll < 0.8) {
    const entityId = pick(rng, live);
    const entity = local.entities.get(entityId) as EntityState;
    const meshIds = [...(base.entities.get(entityId) as EntityState).meshes.keys()].filter((id) => entity.meshes.has(id));
    if (meshIds.length === 0) return null;
    const meshNodeId = pick(rng, meshIds);
    // Clients propose UNCUT geometry: whatever void record the kernel
    // appended on the last re-cut is not the client's to author.
    const old = stripVoidMarkers(entity.meshes.get(meshNodeId) as GeometryMeshPayload);
    // A hosted opening is never teleported across the model -- a client that
    // wanted that would be deleting and re-adding it.
    const relocate = entity.hostId === undefined && rng() < 0.15;
    const origin: [number, number, number] = relocate
      ? [rng() * EXTENT_X, rng() * EXTENT_Y, old.origin[2]]
      : [old.origin[0] + (rng() - 0.5) * 0.8, old.origin[1] + (rng() - 0.5) * 0.8, old.origin[2]];
    return { opId, type: 'geometry-replace', meshNodeId, payload: movedMesh(old, origin) };
  }

  if (roll < 0.92) {
    const shared = rng() < 0.2;
    const counter = ctx.nextAddCounter;
    let tag = shared ? `shared-add-${Math.floor(rng() * 2)}` : `add-${client}-${scheduleIndex}-${counter()}`;
    if (addedTags.has(tag)) {
      // A client never adds the same id twice (its own sequence would be
      // self-invalid); cross-CLIENT shared-tag collisions are the point.
      tag = `add-${client}-${scheduleIndex}-${counter()}`;
    }
    addedTags.add(tag);

    // 35% of adds cut a NEW opening into an existing host -- the add side of
    // the host coupling.
    const hostCandidates = live.filter((id) => {
      const entity = local.entities.get(id) as EntityState;
      return entity.hostId === undefined && entity.meshes.size > 0;
    });
    const asOpening = hostCandidates.length > 0 && rng() < 0.35;
    if (asOpening) {
      const hostId = pick(rng, hostCandidates);
      const host = local.entities.get(hostId) as EntityState;
      const hostBox = entityBaseAabb(host);
      if (!hostBox) return null;
      const slackX = Math.max(0, hostBox.max[0] - hostBox.min[0] - OPENING_SIZE);
      const slackY = Math.max(0, hostBox.max[1] - hostBox.min[1] - OPENING_SIZE);
      const entity: EntityInit = {
        entityNodeId: `element:${tag}`,
        key: `GUID-${tag}`,
        ifcType: OPENING_TYPE,
        storeyId: host.storeyId,
        hostId,
        psets: [
          {
            psetNodeId: `pset:${tag}:common`,
            payload: { name: 'Pset_Common', properties: [{ name: 'Status', value: pick(rng, STATUS_VALUES) }] },
          },
        ],
        meshes: [
          {
            meshNodeId: `mesh:${tag}:0`,
            payload: triangleMesh(
              9000 + scheduleIndex * 10 + counter(),
              [hostBox.min[0] + rng() * slackX, hostBox.min[1] + rng() * slackY, hostBox.min[2]],
              OPENING_SIZE,
            ),
          },
        ],
      };
      return { opId, type: 'entity-add', entity };
    }

    const storeyId = pick(rng, base.storeyIds);
    const entity: EntityInit = {
      entityNodeId: `element:${tag}`,
      key: `GUID-${tag}`,
      ifcType: pick(rng, IFC_TYPES),
      storeyId,
      psets: [
        {
          psetNodeId: `pset:${tag}:common`,
          payload: { name: 'Pset_Common', properties: [{ name: 'Status', value: pick(rng, STATUS_VALUES) }] },
        },
      ],
      meshes: [
        {
          meshNodeId: `mesh:${tag}:0`,
          payload: triangleMesh(
            9000 + scheduleIndex * 10 + counter(),
            [rng() * EXTENT_X, rng() * EXTENT_Y, (storeyId === STOREY_IDS[0] ? 0 : 1) * STOREY_HEIGHT],
          ),
        },
      ],
    };
    return { opId, type: 'entity-add', entity };
  }

  return { opId, type: 'entity-remove', entityNodeId: pick(rng, live) };
}

/**
 * Generate one client's op set (up to 3 ops) against its own replica. Ops are
 * generated AND APPLIED sequentially against the client's local state, so a
 * client never produces a self-invalid sequence -- including under the B4.2
 * coupled semantics, where an op can be rejected on spatial grounds (a host
 * move that would evict its own opening, an opening move that would leave its
 * host). A candidate the client's own replica rejects is dropped, so every
 * apply-failure the battery later sees in a MERGED order is caused by the
 * other client's edits, never by a self-invalid schedule.
 *
 * Added entities are not targeted by the client's later ops (their node ids
 * are unknown to the base DAG the footprints are computed against).
 * `entity-add` ids are fresh per client/schedule 80% of the time; 20% they
 * come from a tiny shared pool so genuine add/add id collisions occur across
 * clients and exercise the structural predicate.
 */
export function generateClientOps(
  base: ModelState,
  ctx: ClientContext,
  semantics: MergeSemantics = DEFAULT_MERGE_SEMANTICS,
): MergeOp[] {
  const { rng, client, scheduleIndex } = ctx;
  const ops: MergeOp[] = [];
  const addedTags = new Set<string>();
  const opCount = 1 + Math.floor(rng() * 3);
  let addCounter = 0;
  let local = base;

  // A few spare attempts so a client that draws a rejected candidate still
  // ends up with an op set (the battery needs both clients to actually edit).
  const maxAttempts = opCount + 6;
  for (let attempt = 0; attempt < maxAttempts && ops.length < opCount; attempt++) {
    const candidate = buildCandidateOp(base, local, {
      rng,
      client,
      scheduleIndex,
      opId: `s${scheduleIndex}-${client}-${ops.length}`,
      addedTags,
      nextAddCounter: () => addCounter++,
    });
    if (!candidate) continue;
    try {
      local = applyOp(local, candidate, semantics);
    } catch (err) {
      // Rejected against the client's own replica (spatial or structural):
      // a real client would never have sent it.
      if (err instanceof OpApplicationError) continue;
      throw err;
    }
    ops.push(candidate);
  }
  return ops;
}
