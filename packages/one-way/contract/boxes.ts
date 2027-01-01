/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export const BOX = { wall: '000000000000000000Wall', stair: '00000000000000000Stair', flight: '0000000000000000Flight', room: '000000000000000000Room', hole: '000000000000000000Hole', type: '00000000000000WallType', storey: '00000000000000000Storey'.slice(-22) };

export interface BoxOptions { at?: readonly [number, number, number]; unit?: string; only?: 'type'; schema?: string }

/** A wall with a hole, a stair of one flight, a room and a wall type with a shape that nobody uses. Each is a box of 2 x 1 x 3 m with a corner at `at`. */
export function boxes({ at = [0, 0, 0], unit = '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', only, schema = 'IFC4' }: BoxOptions = {}): Uint8Array {
  const point = (p: readonly number[]) => `(${p.map((n) => (Number.isInteger(n) ? `${n}.` : String(n))).join(',')})`;
  const element = only ? '' : `
#40=IFCWALL('${BOX.wall}',$,'Wall',$,$,#21,#33,$,$);
#41=IFCSTAIR('${BOX.stair}',$,'Stair',$,$,#21,$,$,$);
#42=IFCSTAIRFLIGHT('${BOX.flight}',$,'Flight',$,$,#21,#33,$,$,$,$,$,$);
#43=IFCSPACE('${BOX.room}',$,'Room',$,$,#21,#33,$,.ELEMENT.,$,$);
#44=IFCOPENINGELEMENT('${BOX.hole}',$,'Hole',$,$,#23,#38,$,$);
#50=IFCRELVOIDSELEMENT('0000000000000000000R50',$,$,$,#40,#44);
#51=IFCRELAGGREGATES('0000000000000000000R51',$,$,$,#41,(#42));
#52=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000R52',$,$,$,(#40,#41),#13);
#53=IFCRELAGGREGATES('0000000000000000000R53',$,$,$,#13,(#43));`;
  return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('boxes.ifc','2027-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${unit}
#2=IFCUNITASSIGNMENT((#1));
#3=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#3,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#10=IFCPROJECT('000000000000000Project',$,'Boxes',$,$,$,$,(#5),#2);
#11=IFCSITE('000000000000000000Site',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#12=IFCBUILDING('00000000000000Building',$,'House',$,$,$,$,$,.ELEMENT.,$,$,$);
#13=IFCBUILDINGSTOREY('${BOX.storey}',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);
#14=IFCRELAGGREGATES('0000000000000000000R14',$,$,$,#10,(#11));
#15=IFCRELAGGREGATES('0000000000000000000R15',$,$,$,#11,(#12));
#16=IFCRELAGGREGATES('0000000000000000000R16',$,$,$,#12,(#13));
#17=IFCCARTESIANPOINT(${point(at)});
#18=IFCAXIS2PLACEMENT3D(#17,$,$);
#21=IFCLOCALPLACEMENT($,#18);
#22=IFCAXIS2PLACEMENT3D(#3,$,$);
#23=IFCLOCALPLACEMENT(#21,#22);
#24=IFCCARTESIANPOINT((1.,0.5));
#25=IFCAXIS2PLACEMENT2D(#24,$);
#26=IFCRECTANGLEPROFILEDEF(.AREA.,$,#25,2.,1.);
#27=IFCDIRECTION((0.,0.,1.));
#28=IFCEXTRUDEDAREASOLID(#26,#4,#27,3.);
#29=IFCCOLOURRGB($,1.,0.5,0.);
#30=IFCSURFACESTYLERENDERING(#29,0.25,$,$,$,$,$,$,.FLAT.);
#31=IFCSURFACESTYLE($,.BOTH.,(#30));
#32=IFCSTYLEDITEM(#28,(#31),$);
#34=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#28));
#33=IFCPRODUCTDEFINITIONSHAPE($,$,(#34));
#35=IFCRECTANGLEPROFILEDEF(.AREA.,$,#25,1.,2.);
#36=IFCEXTRUDEDAREASOLID(#35,#4,#27,1.);
#37=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#36));
#38=IFCPRODUCTDEFINITIONSHAPE($,$,(#37));
#60=IFCREPRESENTATIONMAP(#4,#34);
#61=IFCWALLTYPE('${BOX.type}',$,'Unused',$,$,$,(#60),$,$,.SOLIDWALL.);${element}
ENDSEC;
END-ISO-10303-21;
`);
}
