/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression tests for #16209:
 * `QueryReader.containedIn()` and `decomposedBy()` must prefer non-cyclic
 * candidates reachable from the model's first `IfcProject`, reject aggregation
 * back-edges that close cycles through the child, stay accurate across live
 * overlay mutations, and fall back when no candidate reaches the first project.
 */

import { describe, expect, it } from 'vitest';
import { parseModel } from '@ifc-lite/parser';
import { createBimContext } from '../context.js';
import { HeadlessBackend } from './backend.js';
import { overlayFromView } from './overlay.js';
import { openModel } from './session.js';

const guid = (n: number): string => `CONT${String(n).padStart(18, '0')}`;

const DISCONNECTED_FIRST_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('disconnected-storey.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#20=IFCBUILDING('${guid(20)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#31=IFCBUILDINGSTOREY('${guid(31)}',$,'Storey A',$,$,$,$,$,.ELEMENT.,0.);
#32=IFCBUILDINGSTOREY('${guid(32)}',$,'Storey B',$,$,$,$,$,.ELEMENT.,3.);
#40=IFCWALL('${guid(40)}',$,'Wall 1',$,$,$,$,'W1',$);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#20));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#20,(#32));
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(50)}',$,$,$,(#40),#31);
#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(51)}',$,$,$,(#40),#32);
ENDSEC;
END-ISO-10303-21;
`;

const BOTH_DISCONNECTED_MODEL = DISCONNECTED_FIRST_MODEL.replace(
  `#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#20,(#32));\n`,
  '',
);

const SINGLE_DISCONNECTED_MODEL = DISCONNECTED_FIRST_MODEL.replace(
  `#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(51)}',$,$,$,(#40),#32);\n`,
  '',
);

const CYCLIC_BACKEDGE_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('cyclic-backedge.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#20=IFCBUILDING('${guid(20)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#31=IFCBUILDINGSTOREY('${guid(31)}',$,'Storey A',$,$,$,$,$,.ELEMENT.,0.);
#32=IFCBUILDINGSTOREY('${guid(32)}',$,'Storey B',$,$,$,$,$,.ELEMENT.,3.);
#40=IFCWALL('${guid(40)}',$,'Wall 1',$,$,$,$,'W1',$);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#20));
#14=IFCRELAGGREGATES('${guid(14)}',$,$,$,#32,(#31));
#15=IFCRELAGGREGATES('${guid(15)}',$,$,$,#20,(#31));
#16=IFCRELAGGREGATES('${guid(16)}',$,$,$,#31,(#32));
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(50)}',$,$,$,(#40),#31);
ENDSEC;
END-ISO-10303-21;
`;

const MULTI_PROJECT_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('multi-project.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project 1',$,$,$,$,$,$);
#2=IFCPROJECT('${guid(2)}',$,'Project 2',$,$,$,$,$,$);
#20=IFCBUILDING('${guid(20)}',$,'Building 1',$,$,$,$,$,.ELEMENT.,$,$,$);
#21=IFCBUILDING('${guid(21)}',$,'Building 2',$,$,$,$,$,.ELEMENT.,$,$,$);
#31=IFCBUILDINGSTOREY('${guid(31)}',$,'Storey P2',$,$,$,$,$,.ELEMENT.,0.);
#32=IFCBUILDINGSTOREY('${guid(32)}',$,'Storey P1',$,$,$,$,$,.ELEMENT.,3.);
#40=IFCWALL('${guid(40)}',$,'Wall 1',$,$,$,$,'W1',$);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#20));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#20,(#32));
#14=IFCRELAGGREGATES('${guid(14)}',$,$,$,#2,(#21));
#15=IFCRELAGGREGATES('${guid(15)}',$,$,$,#21,(#31));
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(50)}',$,$,$,(#40),#31);
#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(51)}',$,$,$,(#40),#32);
ENDSEC;
END-ISO-10303-21;
`;

const DISCONNECTED_AGG_WITH_STRAY_CONTAINMENT_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('disconnected-agg-stray-contain.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#20=IFCBUILDING('${guid(20)}',$,'Building Connected',$,$,$,$,$,.ELEMENT.,$,$,$);
#21=IFCBUILDING('${guid(21)}',$,'Building Disconnected',$,$,$,$,$,.ELEMENT.,$,$,$);
#31=IFCBUILDINGSTOREY('${guid(31)}',$,'Storey A',$,$,$,$,$,.ELEMENT.,0.);
#32=IFCBUILDINGSTOREY('${guid(32)}',$,'Storey B',$,$,$,$,$,.ELEMENT.,3.);
#40=IFCWALL('${guid(40)}',$,'Wall 1',$,$,$,$,'W1',$);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#20));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#20,(#32));
#14=IFCRELAGGREGATES('${guid(14)}',$,$,$,#21,(#31));
#15=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(15)}',$,$,$,(#31),#20);
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(50)}',$,$,$,(#40),#31);
#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(51)}',$,$,$,(#40),#32);
ENDSEC;
END-ISO-10303-21;
`;

const NESTING_BEFORE_AGGREGATION_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('nesting-before-agg.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#20=IFCBUILDING('${guid(20)}',$,'Building Connected',$,$,$,$,$,.ELEMENT.,$,$,$);
#21=IFCBUILDING('${guid(21)}',$,'Building Disconnected',$,$,$,$,$,.ELEMENT.,$,$,$);
#31=IFCBUILDINGSTOREY('${guid(31)}',$,'Storey A',$,$,$,$,$,.ELEMENT.,0.);
#32=IFCBUILDINGSTOREY('${guid(32)}',$,'Storey B',$,$,$,$,$,.ELEMENT.,3.);
#40=IFCWALL('${guid(40)}',$,'Wall 1',$,$,$,$,'W1',$);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#20));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#20,(#32));
#14=IFCRELNESTS('${guid(14)}',$,$,$,#21,(#31));
#15=IFCRELAGGREGATES('${guid(15)}',$,$,$,#20,(#31));
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(50)}',$,$,$,(#40),#31);
#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(51)}',$,$,$,(#40),#32);
ENDSEC;
END-ISO-10303-21;
`;

const SPATIAL_NODE_STRAY_CONTAINMENT_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('spatial-stray-contain.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#20=IFCBUILDING('${guid(20)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#31=IFCBUILDINGSTOREY('${guid(31)}',$,'Storey Canonical',$,$,$,$,$,.ELEMENT.,0.);
#32=IFCBUILDINGSTOREY('${guid(32)}',$,'Storey Stray',$,$,$,$,$,.ELEMENT.,3.);
#35=IFCSPACE('${guid(35)}',$,'Room 1',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#20));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#20,(#31,#32));
#14=IFCRELAGGREGATES('${guid(14)}',$,$,$,#31,(#35));
#15=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(15)}',$,$,$,(#35),#32);
ENDSEC;
END-ISO-10303-21;
`;

function buildContainmentRingModel(size: number): string {
  const lines: string[] = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('containment-ring.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    `#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);`,
    `#2=IFCBUILDING('${guid(2)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);`,
    `#3=IFCBUILDINGSTOREY('${guid(3)}',$,'Connected',$,$,$,$,$,.ELEMENT.,0.);`,
    `#4=IFCRELAGGREGATES('${guid(4)}',$,$,$,#1,(#2));`,
    `#5=IFCRELAGGREGATES('${guid(5)}',$,$,$,#2,(#3));`,
  ];
  const baseId = 100;
  for (let i = 0; i < size; i++) {
    const id = baseId + i;
    lines.push(`#${id}=IFCSPACE('${guid(id)}',$,'Ring ${i}',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);`);
  }
  let relId = baseId + size + 10;
  for (let i = 0; i < size; i++) {
    const cur = baseId + i;
    const next = baseId + ((i + 1) % size);
    // First-declared containment forms an N-cycle; second containment connects to Storey #3.
    lines.push(`#${relId}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(relId)}',$,$,$,(#${cur}),#${next});`);
    relId++;
    lines.push(`#${relId}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(relId)}',$,$,$,(#${cur}),#3);`);
    relId++;
  }
  lines.push('ENDSEC;', 'END-ISO-10303-21;', '');
  return lines.join('\n');
}

function buildLongChainModel(depth: number): string {
  const lines: string[] = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('long-chain.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    `#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);`,
  ];
  let nextId = 10;
  let prevConnected = 1;
  let prevDisconnected: number | null = null;
  const connectedStoreys: number[] = [];
  const disconnectedStoreys: number[] = [];

  for (let i = 0; i < depth; i++) {
    const cId = nextId++;
    const dId = nextId++;
    const cRel = nextId++;
    lines.push(`#${cId}=IFCBUILDINGSTOREY('${guid(cId)}',$,'Conn ${i}',$,$,$,$,$,.ELEMENT.,${i}.);`);
    lines.push(`#${dId}=IFCBUILDINGSTOREY('${guid(dId)}',$,'Disc ${i}',$,$,$,$,$,.ELEMENT.,${i}.);`);
    lines.push(`#${cRel}=IFCRELAGGREGATES('${guid(cRel)}',$,$,$,#${prevConnected},(#${cId}));`);
    if (prevDisconnected !== null) {
      const dRel = nextId++;
      lines.push(`#${dRel}=IFCRELAGGREGATES('${guid(dRel)}',$,$,$,#${prevDisconnected},(#${dId}));`);
    }
    prevConnected = cId;
    prevDisconnected = dId;
    connectedStoreys.push(cId);
    disconnectedStoreys.push(dId);
  }

  for (let i = 0; i < depth; i++) {
    const wallId = nextId++;
    const relDisc = nextId++;
    const relConn = nextId++;
    lines.push(`#${wallId}=IFCWALL('${guid(wallId)}',$,'Wall ${i}',$,$,$,$,'W${i}',$);`);
    lines.push(`#${relDisc}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(relDisc)}',$,$,$,(#${wallId}),#${disconnectedStoreys[i]});`);
    lines.push(`#${relConn}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(relConn)}',$,$,$,(#${wallId}),#${connectedStoreys[i]});`);
  }

  lines.push('ENDSEC;', 'END-ISO-10303-21;', '');
  return lines.join('\n');
}

describe('SDK containment lookup prefers first-project reachable non-cyclic parents (#16209)', () => {
  it('picks project-connected storey B over earlier-declared disconnected storey A', async () => {
    const session = await openModel(new TextEncoder().encode(DISCONNECTED_FIRST_MODEL), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    try {
      const wallRef = { modelId: 'm', expressId: 40 };
      expect(session.store.spatialHierarchy?.elementToStorey.get(40)).toBe(32);

      const container = session.bim.containedIn(wallRef);
      expect(container?.ref.expressId).toBe(32);
      expect(container?.name).toBe('Storey B');

      const storey = session.bim.storey(wallRef);
      expect(storey?.ref.expressId).toBe(32);
      expect(storey?.name).toBe('Storey B');

      expect(session.bim.path(wallRef).map((e) => e.ref.expressId)).toEqual([1, 20, 32, 40]);
    } finally {
      session.close();
    }
  });

  it('rejects aggregation back-edge cycles instead of walking back through the child', async () => {
    const session = await openModel(new TextEncoder().encode(CYCLIC_BACKEDGE_MODEL), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    try {
      const storeyARef = { modelId: 'm', expressId: 31 };
      const wallRef = { modelId: 'm', expressId: 40 };
      // #32 -> #31 is declared before #20 -> #31, but #32 is aggregated by #31 (cycle).
      expect(session.bim.decomposedBy(storeyARef)?.ref.expressId).toBe(20);
      expect(session.bim.path(wallRef).map((e) => e.ref.expressId)).toEqual([1, 20, 31, 40]);
    } finally {
      session.close();
    }
  });

  it('roots reachability at the first IfcProject in multi-project files, matching SpatialHierarchyBuilder', async () => {
    const session = await openModel(new TextEncoder().encode(MULTI_PROJECT_MODEL), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    try {
      const wallRef = { modelId: 'm', expressId: 40 };
      expect(session.store.spatialHierarchy?.elementToStorey.get(40)).toBe(32);
      expect(session.bim.containedIn(wallRef)?.ref.expressId).toBe(32);
      expect(session.bim.storey(wallRef)?.name).toBe('Storey P1');
      expect(session.bim.path(wallRef).map((e) => e.ref.expressId)).toEqual([1, 20, 32, 40]);
    } finally {
      session.close();
    }
  });

  it('honours overlay relationship edits that swap which storey is connected to the project', async () => {
    const session = await openModel(new TextEncoder().encode(DISCONNECTED_FIRST_MODEL), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    try {
      const wallRef = { modelId: 'm', expressId: 40 };
      expect(session.bim.storey(wallRef)?.ref.expressId).toBe(32);

      // Disconnect Storey B (#13) and connect Storey A (#31) to Building (#20) in the session overlay.
      session.bim.store.removeEntity({ modelId: 'm', expressId: 13 });
      session.bim.store.addEntity('m', {
        type: 'IfcRelAggregates',
        attributes: [`'${guid(90)}'`, null, null, null, '#20', ['#31']],
      });

      expect(session.bim.containedIn(wallRef)?.ref.expressId).toBe(31);
      expect(session.bim.storey(wallRef)?.ref.expressId).toBe(31);
      expect(session.bim.path(wallRef).map((e) => e.ref.expressId)).toEqual([1, 20, 31, 40]);
    } finally {
      session.close();
    }
  });

  it('picks an overlay-created connected storey over a parsed disconnected storey', async () => {
    const session = await openModel(new TextEncoder().encode(SINGLE_DISCONNECTED_MODEL), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    try {
      const wallRef = { modelId: 'm', expressId: 40 };
      expect(session.bim.storey(wallRef)?.ref.expressId).toBe(31);

      const storeyC = session.bim.store.addEntity('m', {
        type: 'IfcBuildingStorey',
        attributes: [`'${guid(91)}'`, null, "'Storey C'", null, null, null, null, null, '.ELEMENT.', 6],
      });
      session.bim.store.addEntity('m', {
        type: 'IfcRelAggregates',
        attributes: [`'${guid(92)}'`, null, null, null, '#20', [`#${storeyC.expressId}`]],
      });
      session.bim.store.addEntity('m', {
        type: 'IfcRelContainedInSpatialStructure',
        attributes: [`'${guid(93)}'`, null, null, null, ['#40'], `#${storeyC.expressId}`],
      });

      expect(session.bim.containedIn(wallRef)?.ref.expressId).toBe(storeyC.expressId);
      expect(session.bim.storey(wallRef)?.ref.expressId).toBe(storeyC.expressId);
      expect(session.bim.storey(wallRef)?.name).toBe('Storey C');
    } finally {
      session.close();
    }
  });

  it('falls back to the first-declared storey when no candidate reaches the first IfcProject', async () => {
    const session = await openModel(new TextEncoder().encode(BOTH_DISCONNECTED_MODEL), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    try {
      const wallRef = { modelId: 'm', expressId: 40 };
      expect(session.bim.containedIn(wallRef)?.ref.expressId).toBe(31);
      expect(session.bim.storey(wallRef)?.ref.expressId).toBe(31);
    } finally {
      session.close();
    }
  });

  it('follows canonical aggregation parents over stray containment edges (matching parser SpatialHierarchyBuilder)', async () => {
    const session = await openModel(new TextEncoder().encode(DISCONNECTED_AGG_WITH_STRAY_CONTAINMENT_MODEL), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    try {
      const wallRef = { modelId: 'm', expressId: 40 };
      // Storey A (#31) is aggregated under disconnected Building #21 and stray-contained by connected Building #20.
      // Canonical parent of #31 is #21 (disconnected), so genuinely reachable Storey B (#32) must win.
      expect(session.store.spatialHierarchy?.elementToStorey.get(40)).toBe(32);
      expect(session.bim.containedIn(wallRef)?.ref.expressId).toBe(32);
      expect(session.bim.storey(wallRef)?.ref.expressId).toBe(32);
      expect(session.bim.path(wallRef).map((e) => e.ref.expressId)).toEqual([1, 20, 32, 40]);
    } finally {
      session.close();
    }
  });

  it('resolves long spatial chains linearly with O(n) memoization', async () => {
    const depth = 300;
    const session = await openModel(new TextEncoder().encode(buildLongChainModel(depth)), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    try {
      const walls = session.bim.query().byType('IfcWall').toArray();
      expect(walls).toHaveLength(depth);
      for (const wall of walls) {
        const index = Number(wall.name.replace('Wall ', ''));
        expect(session.bim.storey(wall.ref)?.name).toBe(`Conn ${index}`);
      }
    } finally {
      session.close();
    }
  });

  it('preserves declaration order across IfcRelNests and IfcRelAggregates matching parser canonical parents', async () => {
    const session = await openModel(new TextEncoder().encode(NESTING_BEFORE_AGGREGATION_MODEL), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    try {
      const wallRef = { modelId: 'm', expressId: 40 };
      // Storey A (#31) has disconnected nesting parent #21 declared BEFORE connected aggregation parent #20.
      // Parser canonical parent of #31 is #21 (disconnected), so genuinely reachable Storey B (#32) wins.
      expect(session.store.spatialHierarchy?.elementToStorey.get(40)).toBe(32);
      expect(session.bim.containedIn(wallRef)?.ref.expressId).toBe(32);
      expect(session.bim.storey(wallRef)?.ref.expressId).toBe(32);
      expect(session.bim.path(wallRef).map((e) => e.ref.expressId)).toEqual([1, 20, 32, 40]);
    } finally {
      session.close();
    }
  });

  it('walks canonical aggregation parent before stray containment on spatial nodes in storey() and path()', async () => {
    const session = await openModel(new TextEncoder().encode(SPATIAL_NODE_STRAY_CONTAINMENT_MODEL), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    try {
      const spaceRef = { modelId: 'm', expressId: 35 };
      // Space #35 is canonically aggregated under Storey Canonical (#31) and stray-contained by Storey Stray (#32).
      expect(session.bim.storey(spaceRef)?.ref.expressId).toBe(31);
      expect(session.bim.storey(spaceRef)?.name).toBe('Storey Canonical');
      expect(session.bim.path(spaceRef).map((e) => e.ref.expressId)).toEqual([1, 20, 31, 35]);
    } finally {
      session.close();
    }
  });

  it('resolves multi-parent containment rings in linear time through openModel() without throwing capability errors', async () => {
    const ringSize = 400;
    const session = await openModel(new TextEncoder().encode(buildContainmentRingModel(ringSize)), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    try {
      for (let i = 0; i < ringSize; i++) {
        const ref = { modelId: 'm', expressId: 100 + i };
        // Every ring node's first containment candidate closes the N-node ring; the second connects to #3.
        expect(session.bim.containedIn(ref)?.ref.expressId).toBe(3);
        expect(session.bim.storey(ref)?.ref.expressId).toBe(3);
      }
    } finally {
      session.close();
    }
  });

  it('resolves overlay-created spatial chains and multi-parent graphs linearly and invalidates cleanly on mutation', async () => {
    const baseModel = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('overlay-chain-base.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;
    const session = await openModel(new TextEncoder().encode(baseModel), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    try {
      const depth = 200;
      const connected: number[] = [];
      const disconnected: number[] = [];
      const walls: number[] = [];
      let prevConnected = 1;
      let prevDisconnected: number | null = null;
      let connRootRelId = 0;
      let guidSeq = 1000;

      for (let i = 0; i < depth; i++) {
        const c = session.bim.store.addEntity('m', {
          type: 'IfcBuildingStorey',
          attributes: [`'${guid(guidSeq++)}'`, null, `'OverlayConn ${i}'`, null, null, null, null, null, '.ELEMENT.', i],
        });
        const d = session.bim.store.addEntity('m', {
          type: 'IfcBuildingStorey',
          attributes: [`'${guid(guidSeq++)}'`, null, `'OverlayDisc ${i}'`, null, null, null, null, null, '.ELEMENT.', i],
        });
        const cRel = session.bim.store.addEntity('m', {
          type: 'IfcRelAggregates',
          attributes: [`'${guid(guidSeq++)}'`, null, null, null, `#${prevConnected}`, [`#${c.expressId}`]],
        });
        if (i === 0) connRootRelId = cRel.expressId;
        if (prevDisconnected !== null) {
          session.bim.store.addEntity('m', {
            type: 'IfcRelAggregates',
            attributes: [`'${guid(guidSeq++)}'`, null, null, null, `#${prevDisconnected}`, [`#${d.expressId}`]],
          });
        }
        prevConnected = c.expressId;
        prevDisconnected = d.expressId;
        connected.push(c.expressId);
        disconnected.push(d.expressId);

        const wall = session.bim.store.addEntity('m', {
          type: 'IfcWall',
          attributes: [`'${guid(guidSeq++)}'`, null, `'OverlayWall ${i}'`, null, null, null, null, `'OW${i}'`, null],
        });
        walls.push(wall.expressId);
        // Declare disconnected parent first, connected parent second.
        session.bim.store.addEntity('m', {
          type: 'IfcRelContainedInSpatialStructure',
          attributes: [`'${guid(guidSeq++)}'`, null, null, null, [`#${wall.expressId}`], `#${d.expressId}`],
        });
        session.bim.store.addEntity('m', {
          type: 'IfcRelContainedInSpatialStructure',
          attributes: [`'${guid(guidSeq++)}'`, null, null, null, [`#${wall.expressId}`], `#${c.expressId}`],
        });
      }

      for (let i = 0; i < depth; i++) {
        const wallRef = { modelId: 'm', expressId: walls[i]! };
        expect(session.bim.containedIn(wallRef)?.ref.expressId).toBe(connected[i]);
        expect(session.bim.storey(wallRef)?.name).toBe(`OverlayConn ${i}`);
      }

      // Mutate overlay topology: detach connected chain root and attach disconnected chain root to #1.
      session.bim.store.removeEntity({ modelId: 'm', expressId: connRootRelId });
      session.bim.store.addEntity('m', {
        type: 'IfcRelAggregates',
        attributes: [`'${guid(guidSeq++)}'`, null, null, null, '#1', [`#${disconnected[0]}`]],
      });

      // Cache must invalidate immediately and flip every wall to the newly connected chain.
      for (let i = 0; i < depth; i++) {
        const wallRef = { modelId: 'm', expressId: walls[i]! };
        expect(session.bim.containedIn(wallRef)?.ref.expressId).toBe(disconnected[i]);
        expect(session.bim.storey(wallRef)?.name).toBe(`OverlayDisc ${i}`);
      }
    } finally {
      session.close();
    }
  });

  it('reflects in-place mutations to a created relationship retained attributes array without advancing mutationRevision', async () => {
    const parsed = await parseModel(new TextEncoder().encode(DISCONNECTED_FIRST_MODEL), {
      disableWorkerScan: true,
    });
    const backend = new HeadlessBackend(parsed.store, 'disconnected-storey.ifc', 'm');
    const bim = createBimContext({ backend });
    try {
      const view = backend.getOrCreateMutationView();
      const wallRef = { modelId: 'm', expressId: 40 };
      const buildingRef = { modelId: 'm', expressId: 20 };
      const storeyARef = { modelId: 'm', expressId: 31 };
      const storeyBRef = { modelId: 'm', expressId: 32 };

      // Replace parsed #13 (#20 -> #32) with an overlay-created IfcRelAggregates whose
      // retained attributes array is held by the caller (entity-read-barrier pattern).
      view.deleteEntity(13);
      const rel = view.createEntity('IfcRelAggregates', [
        `'${guid(95)}'`,
        null,
        null,
        null,
        '#20',
        ['#32'],
      ]);
      const retainedAttrs = rel.attributes;
      const relatedTargets = retainedAttrs[5] as string[];

      expect(bim.containedIn(wallRef)?.ref.expressId).toBe(32);
      expect(bim.storey(wallRef)?.ref.expressId).toBe(32);
      expect(bim.decomposedBy(storeyBRef)?.ref.expressId).toBe(20);
      expect(bim.decomposedBy(storeyARef)).toBeNull();
      expect(
        bim.relationships(buildingRef).relations?.some(
          (edge) => edge.relationshipId === rel.expressId && edge.direction === 'forward' && edge.entity.id === 32,
        ),
      ).toBe(true);

      const revBefore = view.getMutationRevision();

      // Mutate the nested related-objects array in place: no mutation API call, no revision bump.
      relatedTargets[0] = '#31';
      expect(view.getMutationRevision()).toBe(revBefore);

      expect(bim.containedIn(wallRef)?.ref.expressId).toBe(31);
      expect(bim.storey(wallRef)?.ref.expressId).toBe(31);
      expect(bim.path(wallRef).map((e) => e.ref.expressId)).toEqual([1, 20, 31, 40]);
      expect(bim.decomposedBy(storeyARef)?.ref.expressId).toBe(20);
      expect(bim.decomposedBy(storeyBRef)).toBeNull();
      const relsAfterNested = bim.relationships(buildingRef).relations ?? [];
      expect(
        relsAfterNested.some(
          (edge) => edge.relationshipId === rel.expressId && edge.direction === 'forward' && edge.entity.id === 31,
        ),
      ).toBe(true);
      expect(
        relsAfterNested.some(
          (edge) => edge.relationshipId === rel.expressId && edge.direction === 'forward' && edge.entity.id === 32,
        ),
      ).toBe(false);

      // Mutate the top-level retained attributes slot in place to swap back to #32.
      retainedAttrs[5] = ['#32'];
      expect(view.getMutationRevision()).toBe(revBefore);

      expect(bim.containedIn(wallRef)?.ref.expressId).toBe(32);
      expect(bim.storey(wallRef)?.ref.expressId).toBe(32);
      expect(bim.path(wallRef).map((e) => e.ref.expressId)).toEqual([1, 20, 32, 40]);
      expect(bim.decomposedBy(storeyBRef)?.ref.expressId).toBe(20);
      expect(bim.decomposedBy(storeyARef)).toBeNull();
    } finally {
      backend.dispose();
    }
  });

  it('falls back cleanly for proxied mutation views with pending created relationships and in-place attribute edits', async () => {
    const parsed = await parseModel(new TextEncoder().encode(DISCONNECTED_FIRST_MODEL), {
      disableWorkerScan: true,
    });
    const backend = new HeadlessBackend(parsed.store, 'disconnected-storey.ifc', 'm');
    try {
      const view = backend.getOrCreateMutationView();
      const wallRef = { modelId: 'm', expressId: 40 };
      const buildingRef = { modelId: 'm', expressId: 20 };
      const storeyARef = { modelId: 'm', expressId: 31 };
      const storeyBRef = { modelId: 'm', expressId: 32 };

      view.deleteEntity(13);
      const rel = view.createEntity('IfcRelAggregates', [
        `'${guid(96)}'`,
        null,
        null,
        null,
        '#20',
        ['#32'],
      ]);
      const retainedAttrs = rel.attributes;
      const relatedTargets = retainedAttrs[5] as string[];

      const proxiedView = new Proxy(view, {});
      expect(overlayFromView(proxiedView, parsed.store)).not.toBeNull();

      backend.getMutationView = () => proxiedView;
      backend.pendingOverlay = () => overlayFromView(proxiedView, parsed.store);
      const bim = createBimContext({ backend });

      expect(bim.containedIn(wallRef)?.ref.expressId).toBe(32);
      expect(bim.storey(wallRef)?.ref.expressId).toBe(32);
      expect(bim.path(wallRef).map((e) => e.ref.expressId)).toEqual([1, 20, 32, 40]);
      expect(bim.decomposedBy(storeyBRef)?.ref.expressId).toBe(20);
      expect(bim.decomposedBy(storeyARef)).toBeNull();
      expect(
        bim.relationships(buildingRef).relations?.some(
          (edge) => edge.relationshipId === rel.expressId && edge.direction === 'forward' && edge.entity.id === 32,
        ),
      ).toBe(true);

      const revBefore = view.getMutationRevision();

      // Mutate retained nested attributes array in place without advancing mutationRevision.
      relatedTargets[0] = '#31';
      expect(view.getMutationRevision()).toBe(revBefore);

      expect(bim.containedIn(wallRef)?.ref.expressId).toBe(31);
      expect(bim.storey(wallRef)?.ref.expressId).toBe(31);
      expect(bim.path(wallRef).map((e) => e.ref.expressId)).toEqual([1, 20, 31, 40]);
      expect(bim.decomposedBy(storeyARef)?.ref.expressId).toBe(20);
      expect(bim.decomposedBy(storeyBRef)).toBeNull();
      const relsAfterNested = bim.relationships(buildingRef).relations ?? [];
      expect(
        relsAfterNested.some(
          (edge) => edge.relationshipId === rel.expressId && edge.direction === 'forward' && edge.entity.id === 31,
        ),
      ).toBe(true);
      expect(
        relsAfterNested.some(
          (edge) => edge.relationshipId === rel.expressId && edge.direction === 'forward' && edge.entity.id === 32,
        ),
      ).toBe(false);

      // Swap top-level retained attributes slot back to #32 without advancing mutationRevision.
      retainedAttrs[5] = ['#32'];
      expect(view.getMutationRevision()).toBe(revBefore);

      expect(bim.containedIn(wallRef)?.ref.expressId).toBe(32);
      expect(bim.storey(wallRef)?.ref.expressId).toBe(32);
      expect(bim.path(wallRef).map((e) => e.ref.expressId)).toEqual([1, 20, 32, 40]);
      expect(bim.decomposedBy(storeyBRef)?.ref.expressId).toBe(20);
      expect(bim.decomposedBy(storeyARef)).toBeNull();

      // Unexpected errors from trackEntityChanges must still propagate.
      const failingProxy = new Proxy(view, {
        get(target, prop, receiver) {
          if (prop === 'trackEntityChanges') {
            return () => {
              throw new Error('Unexpected tracker failure');
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      expect(() => overlayFromView(failingProxy, parsed.store)).toThrow('Unexpected tracker failure');
    } finally {
      backend.dispose();
    }
  });
});
