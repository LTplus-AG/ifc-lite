/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Three walls (#101 W-Ext-1, #102 W-Int-1, #103 W-Int-2) in one storey, and a "Facade" Lens that groups them. */
import { IfcParser } from '@ifc-lite/parser';
import type { Lens } from '@ifc-lite/lens';
import { Rule, type FilterGroup, type FilterRule } from '@ifc-lite/rules';
import type { FederatedModel } from '@/store';
import { fixtureModel } from './store-fixture';

const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('0Proj000000000000000001',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCLOCALPLACEMENT($,#21);
#50= IFCBUILDINGSTOREY('0Sto000000000000000001',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);
#101= IFCWALL('0Wal100000000000000001',$,'W-Ext-1',$,$,#40,$,$,$);
#102= IFCWALL('0Wal200000000000000002',$,'W-Int-1',$,$,#40,$,$,$);
#103= IFCWALL('0Wal300000000000000003',$,'W-Int-2',$,$,#40,$,$,$);
#110= IFCRELAGGREGATES('0Rel000000000000000001',$,$,$,#1,(#50));
#111= IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel000000000000000002',$,$,$,(#101,#102,#103),#50);
ENDSEC;
END-ISO-10303-21;
`;

export async function facadeModel(id = 'facade'): Promise<FederatedModel> {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer, { disableWorkerScan: true });
  return { ...fixtureModel(id), ifcDataStore: store, schemaVersion: 'IFC4', maxExpressId: 111 };
}

export const and = (...rules: FilterRule[]): FilterGroup => ({ combinator: 'AND', rules });
export const lensRule = (id: string, name: string, groups: FilterGroup[]) =>
  ({ id, name, enabled: true, groups, action: 'colorize' as const, color: '#E53935' });
export const FACADE: Lens = {
  id: 'lens-facade', name: 'Facade',
  rules: [lensRule('r1', 'Exterior', [and(Rule.name('startsWith', 'W-Ext'))]), lensRule('r2', 'Interior', [and(Rule.ifcType(['IfcWall'], 'in'))])],
};
