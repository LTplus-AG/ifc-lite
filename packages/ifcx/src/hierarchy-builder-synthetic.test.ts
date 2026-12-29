/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Synthetic (non-fixture) coverage for hierarchy-builder.ts.
 *
 * hierarchy-builder.test.ts only runs against
 * tests/models/ifc5/Hello_Wall_hello-wall.ifcx, which is fetched by
 * `pnpm fixtures` and is absent from a fresh checkout. When absent, that
 * suite reports 0 tests run wrapped in a `SKIP`-annotated `ok` — a green
 * result that is not evidence anything executed. These tests build
 * ComposedNode trees directly so they run everywhere, always, with no
 * fixture dependency.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { buildHierarchy } from './hierarchy-builder.js';
import { ATTR } from './types.js';
import type { ComposedNode } from './types.js';

function node(path: string, classCode?: string, attrs?: Record<string, unknown>): ComposedNode {
  const attributes = new Map<string, unknown>();
  if (classCode) {
    attributes.set(ATTR.CLASS, { code: classCode, uri: `urn:${classCode}` });
  }
  for (const [k, v] of Object.entries(attrs ?? {})) {
    attributes.set(k, v);
  }
  return { path, attributes, children: new Map() };
}

function link(parent: ComposedNode, ...children: ComposedNode[]): void {
  for (const child of children) {
    parent.children.set(child.path, child);
  }
}

/**
 * Build a small building: Project -> Site -> Building -> Storey -> Space,
 * with:
 *  - wall1: a plain element directly inside the space (normal collectElementIds path)
 *  - wall2: a plain element directly inside the storey, outside the space
 *  - rel1: an IfcRelSpaceBoundary2ndLevel child of the space, carrying the
 *    space-boundary attribute pointing at door1 (the PRIMARY boundary path)
 *  - fallback1: a child of the space with NO bsi::ifc::class attribute at
 *    all, but carrying the space-boundary attribute pointing at window1
 *    (the candidate FALLBACK path under scrutiny)
 *
 * door1/window1 are never composed-tree children of anything reachable by
 * normal traversal — they only exist as pathToId entries, so the only way
 * either can appear in the output is via collectSpaceBoundaryElementIds.
 */
function buildFixture() {
  const project = node('project', 'IfcProject');
  const site = node('site', 'IfcSite');
  const building = node('building', 'IfcBuilding');
  const storey = node('storey', 'IfcBuildingStorey', { 'bsi::ifc::prop::Elevation': 3 });
  const space = node('space', 'IfcSpace');

  const wall1 = node('wall1', 'IfcWall');
  const wall2 = node('wall2', 'IfcWall');
  const rel1 = node('rel1', 'IfcRelSpaceBoundary2ndLevel', {
    [ATTR.SPACE_BOUNDARY]: { relatedelement: { ref: 'door1' } },
  });
  const fallback1 = node('fallback1', undefined, {
    [ATTR.SPACE_BOUNDARY]: { relatedelement: { ref: 'window1' } },
  });

  link(project, site);
  link(site, building);
  link(building, storey);
  link(storey, space, wall2);
  link(space, wall1, rel1, fallback1);

  const composed = new Map<string, ComposedNode>();
  for (const n of [project, site, building, storey, space, wall1, wall2, rel1, fallback1]) {
    composed.set(n.path, n);
  }

  const pathToId = new Map<string, number>([
    ['project', 1],
    ['site', 2],
    ['building', 3],
    ['storey', 4],
    ['space', 5],
    ['wall1', 10],
    ['wall2', 11],
    ['door1', 12],
    ['window1', 13],
  ]);

  return { composed, pathToId };
}

describe('buildHierarchy — synthetic (no fixture required)', () => {
  it('returns an empty hierarchy when no IfcProject node exists', () => {
    const composed = new Map<string, ComposedNode>();
    const pathToId = new Map<string, number>();
    const hierarchy = buildHierarchy(composed, pathToId);

    assert.strictEqual(hierarchy.project.name, 'Unknown Project');
    assert.strictEqual(hierarchy.byStorey.size, 0);
    assert.deepStrictEqual(hierarchy.getPath(1), []);
    assert.strictEqual(hierarchy.getStoreyByElevation(0), null);
  });

  it('collects the direct element, the primary space-boundary element, and the fallback space-boundary element into the space', () => {
    const { composed, pathToId } = buildFixture();
    const hierarchy = buildHierarchy(composed, pathToId);

    const spaceElements = hierarchy.bySpace.get(5) ?? [];
    assert.deepStrictEqual(
      [...spaceElements].sort((a, b) => a - b),
      [10, 12, 13],
      'wall1 (direct), door1 (primary boundary rel), window1 (fallback) all present'
    );
    assert.strictEqual(hierarchy.getContainingSpace(10), 5);
    assert.strictEqual(hierarchy.getContainingSpace(12), 5);
    assert.strictEqual(hierarchy.getContainingSpace(13), 5);
  });

  it('propagates space elements up through storey/building/site containment', () => {
    const { composed, pathToId } = buildFixture();
    const hierarchy = buildHierarchy(composed, pathToId);

    const storeyElements = hierarchy.byStorey.get(4) ?? [];
    assert.deepStrictEqual(
      [...storeyElements].sort((a, b) => a - b),
      [10, 11, 12, 13],
      'wall2 (direct storey element) plus everything the space contains'
    );
    assert.strictEqual(hierarchy.elementToStorey.get(10), 4);
    assert.strictEqual(hierarchy.elementToStorey.get(13), 4);

    const buildingElements = hierarchy.byBuilding.get(3) ?? [];
    assert.deepStrictEqual([...buildingElements].sort((a, b) => a - b), [10, 11, 12, 13]);

    const siteElements = hierarchy.bySite.get(2) ?? [];
    assert.deepStrictEqual([...siteElements].sort((a, b) => a - b), [10, 11, 12, 13]);
  });

  it('puts a space nested in other spaces on the storey around them (#14643)', () => {
    const { composed, pathToId } = buildFixture();
    const zone = node('zone', 'IfcSpatialZone');
    const inner = node('inner', 'IfcSpace');
    link(composed.get('space')!, zone);
    link(zone, inner);
    composed.set('zone', zone).set('inner', inner);
    pathToId.set('zone', 20).set('inner', 21);

    const { elementToStorey, byStorey } = buildHierarchy(composed, pathToId);
    assert.deepStrictEqual([5, 20, 21].map((id) => elementToStorey.get(id)), [4, 4, 4]);
    assert.ok(!byStorey.get(4)?.includes(21), 'a space is a tree node, not a storey member');
  });

  it('records storey elevation and resolves it by z-coordinate', () => {
    const { composed, pathToId } = buildFixture();
    const hierarchy = buildHierarchy(composed, pathToId);

    assert.strictEqual(hierarchy.storeyElevations.get(4), 3);
    assert.strictEqual(hierarchy.getStoreyByElevation(3), 4);
  });

  it('getPath returns the root-to-node chain in root-first order for a nested element', () => {
    const { composed, pathToId } = buildFixture();
    const hierarchy = buildHierarchy(composed, pathToId);

    const path = hierarchy.getPath(10); // wall1, inside space
    assert.deepStrictEqual(
      path.map((n) => n.expressId),
      [1, 2, 3, 4, 5],
      'project -> site -> building -> storey -> space, root first'
    );
  });

  it('getPath returns the chain up to (and including) the storey for an element that only reaches the storey directly', () => {
    const { composed, pathToId } = buildFixture();
    const hierarchy = buildHierarchy(composed, pathToId);

    const path = hierarchy.getPath(11); // wall2, direct storey child
    assert.deepStrictEqual(path.map((n) => n.expressId), [1, 2, 3, 4]);
  });

  it('getPath returns an empty array for an element id that is not in the hierarchy', () => {
    const { composed, pathToId } = buildFixture();
    const hierarchy = buildHierarchy(composed, pathToId);

    assert.deepStrictEqual(hierarchy.getPath(999), []);
  });

  it('indexes a wide space without rescanning earlier elements (#15259)', () => {
    const project = node('project', 'IfcProject');
    const site = node('site', 'IfcSite');
    const building = node('building', 'IfcBuilding');
    const storey = node('storey', 'IfcBuildingStorey');
    const space = node('room', 'IfcSpace');
    link(project, site);
    link(site, building);
    link(building, storey);
    link(storey, space);

    const parents = [project, site, building, storey, space];
    const composed = new Map<string, ComposedNode>(parents.map(parent => [parent.path, parent]));
    const pathToId = new Map<string, number>(parents.map((parent, i) => [parent.path, i + 1]));
    const first = 1_000_000;
    const ids = Array.from({ length: 512 }, (_, i) => first + i).reverse();
    for (const id of ids) {
      const wall = node(`wall-${id}`, 'IfcWall');
      link(space, wall);
      composed.set(wall.path, wall);
      pathToId.set(wall.path, id);
    }

    // All wall IDs are distinct, so each includes miss examines the entire
    // prefix. Count only wall membership work during the synchronous build.
    const isWall = (v: unknown) => typeof v === 'number' && v >= first && v < first + ids.length;
    const includes = Array.prototype.includes;
    const add = Set.prototype.add;
    let probes = 0;
    let hierarchy: ReturnType<typeof buildHierarchy>;
    try {
      Array.prototype.includes = function (this: unknown[], value: unknown, from?: number) {
        if (isWall(value)) probes += this.length;
        return includes.call(this, value, from);
      };
      Set.prototype.add = function (this: Set<unknown>, value: unknown) {
        if (isWall(value)) probes++;
        return add.call(this, value);
      };
      hierarchy = buildHierarchy(composed, pathToId);
    } finally {
      Array.prototype.includes = includes;
      Set.prototype.add = add;
    }

    assert.deepStrictEqual(hierarchy.bySpace.get(5), ids);
    const room = hierarchy.project.children[0].children[0].children[0].children[0];
    assert.notStrictEqual(hierarchy.bySpace.get(5), room.elements);
    assert.deepStrictEqual(hierarchy.getStoreyElements(4), ids);
    assert.deepStrictEqual(hierarchy.byBuilding.get(3), ids);
    assert.deepStrictEqual(hierarchy.bySite.get(2), ids);
    assert.ok(probes <= 8 * ids.length, `${probes} membership probes for ${ids.length} walls`);
  });

  it('counts a door shared by two spaces once in the storey', () => {
    // A door shared between two adjoining rooms shows up as a space-boundary
    // element of BOTH spaces. Each space's own `elements` Set only dedupes
    // within that one space, so the door legitimately appears once in each
    // of bySpace(space1) and bySpace(space2), and once at each ancestor.
    const project = node('project', 'IfcProject');
    const site = node('site', 'IfcSite');
    const building = node('building', 'IfcBuilding');
    const storey = node('storey', 'IfcBuildingStorey');
    const space1 = node('space1', 'IfcSpace');
    const space2 = node('space2', 'IfcSpace');
    const rel1 = node('rel1', 'IfcRelSpaceBoundary', {
      [ATTR.SPACE_BOUNDARY]: { relatedelement: { ref: 'door' } },
    });
    const rel2 = node('rel2', 'IfcRelSpaceBoundary', {
      [ATTR.SPACE_BOUNDARY]: { relatedelement: { ref: 'door' } },
    });

    link(project, site);
    link(site, building);
    link(building, storey);
    link(storey, space1, space2);
    link(space1, rel1);
    link(space2, rel2);

    const composed = new Map<string, ComposedNode>([
      ['project', project],
      ['site', site],
      ['building', building],
      ['storey', storey],
      ['space1', space1],
      ['space2', space2],
      ['rel1', rel1],
      ['rel2', rel2],
    ]);
    const pathToId = new Map<string, number>([
      ['project', 1],
      ['storey', 2],
      ['space1', 3],
      ['space2', 4],
      ['door', 5],
      ['building', 6],
      ['site', 7],
    ]);

    const hierarchy = buildHierarchy(composed, pathToId);
    assert.deepStrictEqual(hierarchy.bySpace.get(3), [5], 'door counted for space1');
    assert.deepStrictEqual(hierarchy.bySpace.get(4), [5], 'door counted for space2');
    assert.deepStrictEqual(hierarchy.byBuilding.get(6), [5]);
    assert.deepStrictEqual(hierarchy.bySite.get(7), [5]);
    assert.deepStrictEqual(
      hierarchy.byStorey.get(2),
      [5],
      'door counted exactly once at the storey level despite being contributed by two spaces'
    );
  });

  describe('spatial-node construction (name/longName extraction)', () => {
    it('prefers bsi::ifc::name over Name/TypeName/LongName', () => {
      const project = node('project', 'IfcProject', {
        'bsi::ifc::name': 'Direct Name',
        'bsi::ifc::prop::Name': 'Prop Name',
        'bsi::ifc::prop::TypeName': 'Type Name',
        'bsi::ifc::prop::LongName': 'Long Name',
      });
      const composed = new Map([['project', project]]);
      const pathToId = new Map([['project', 1]]);
      const hierarchy = buildHierarchy(composed, pathToId);
      assert.strictEqual(hierarchy.project.name, 'Direct Name');
    });

    it('falls back to prop::Name, then TypeName, then LongName in priority order', () => {
      const withoutDirect = node('p2', 'IfcProject', {
        'bsi::ifc::prop::Name': 'Prop Name',
        'bsi::ifc::prop::TypeName': 'Type Name',
      });
      let hierarchy = buildHierarchy(new Map([['p2', withoutDirect]]), new Map([['p2', 1]]));
      assert.strictEqual(hierarchy.project.name, 'Prop Name');

      const typeOnly = node('p3', 'IfcProject', {
        'bsi::ifc::prop::TypeName': 'Type Name',
        'bsi::ifc::prop::LongName': 'Long Name',
      });
      hierarchy = buildHierarchy(new Map([['p3', typeOnly]]), new Map([['p3', 1]]));
      assert.strictEqual(hierarchy.project.name, 'Type Name');
    });

    it('does not fabricate a name from the node path when the source has none', () => {
      // `extractName` returning null used to fall back to
      // `node.path.slice(0, 8)` — an 8-char slice of the IFCX path that
      // reads as a plausible short name/code no source attribute backs,
      // indistinguishable from an authored one in the hierarchy panel.
      // Worse: it pre-empts treeDataBuilder.ts's own "Name absent"
      // convention (`(spatialNode.name && ... !== 'unknown') ? ... :
      // nodeType`), which never fires because name is never falsy here.
      // Name must stay '' so that convention decides what the user sees.
      const project = node('4f9c1a3e-unnamed-project-node-path', 'IfcProject');
      const composed = new Map([[project.path, project]]);
      const pathToId = new Map([[project.path, 1]]);
      const hierarchy = buildHierarchy(composed, pathToId);
      assert.strictEqual(hierarchy.project.name, '');
    });

    it('keeps LongName as a distinct descriptor when it differs from the resolved name', () => {
      const project = node('project', 'IfcProject', {
        'bsi::ifc::prop::Name': '01',
        'bsi::ifc::prop::LongName': 'Main Residence',
      });
      const hierarchy = buildHierarchy(new Map([['project', project]]), new Map([['project', 1]]));
      assert.strictEqual(hierarchy.project.name, '01');
      assert.strictEqual(hierarchy.project.longName, 'Main Residence');
    });

    it('drops LongName when it duplicates the resolved name', () => {
      const project = node('project', 'IfcProject', {
        'bsi::ifc::prop::Name': 'Main Residence',
        'bsi::ifc::prop::LongName': 'Main Residence',
      });
      const hierarchy = buildHierarchy(new Map([['project', project]]), new Map([['project', 1]]));
      assert.strictEqual(hierarchy.project.longName, undefined);
    });
  });
});
