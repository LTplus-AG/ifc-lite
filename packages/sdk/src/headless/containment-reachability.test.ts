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
});
