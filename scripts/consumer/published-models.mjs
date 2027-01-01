/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #16104. Dimensions and placements below are in metres. Keep the oracle
// independent of the parser, the mesher and the renderer.
function box(id, x, y, z, type = false) {
  // Centred rectangle (1 x 0.25), extruded upwards 2 m. IFC -> Y-up.
  const corners = [];
  for (const dx of [-0.5, 0.5]) {
    for (const dy of [-0.125, 0.125]) {
      for (const dz of [0, 2]) corners.push([x + dx, z + dz, -(y + dy)]);
    }
  }
  return { id, type, corners };
}

export function model(name) {
  if (!['tiny', 'doors', 'catalogue'].includes(name)) throw new Error(`Unknown fixture ${name}`);
  const repeated = name === 'doors';
  const rows = [`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('doors.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Doors',$,$,$,$,(#6),#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);
#7=IFCDIRECTION((0.,0.,1.));
#8=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,0.25);
#9=IFCEXTRUDEDAREASOLID(#8,#5,#7,2.);
#10=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(${name === 'tiny' ? '#9,#16' : '#9'}));
#11=IFCPRODUCTDEFINITIONSHAPE($,$,(#10));`];
  const expected = [];
  if (name === 'tiny') {
    // Two separate leaves, one product ID.
    rows.push(`#14=IFCCARTESIANPOINT((1.,0.,0.));
#15=IFCAXIS2PLACEMENT3D(#14,$,$);
#16=IFCEXTRUDEDAREASOLID(#8,#15,#7,2.);`);
  } else {
    rows.push(`#12=IFCREPRESENTATIONMAP(#5,#10);
#13=IFCDOORTYPE('0000000000000000000013',$,'Catalogue',$,$,$,(#12),$,$,.DOOR.,.SINGLE_SWING_LEFT.,.F.,$);`);
    if (!repeated) expected.push(box(13, 0, 0, 0, true));
  }
  // Each excluded class has its own placed solid. The unfiltered control
  // must deliver all five, so missing shapes cannot pass the exclusion check.
  const volumes = [];
  if (repeated) {
    // #13 is an orphan (class 1). #18 has a real occurrence (class 2).
    rows.push(`#17=IFCREPRESENTATIONMAP(#5,#10);
#18=IFCDOORTYPE('0000000000000000000018',$,'Used',$,$,$,(#17),$,$,.DOOR.,.SINGLE_SWING_LEFT.,.F.,$);
#19=IFCRELDEFINESBYTYPE('0000000000000000000019',$,$,$,(#100),#18);`);
    for (const [id, kind, tail] of [
      [20, 'IFCSPACE', '$,.ELEMENT.,.NOTDEFINED.,$'],
      [24, 'IFCOPENINGELEMENT', '$,.OPENING.'],
      [28, 'IFCOPENINGSTANDARDCASE', '$,.OPENING.'],
      [32, 'IFCSPATIALZONE', '$,.NOTDEFINED.'],
      [36, 'IFCVIRTUALELEMENT', '$'],
    ]) {
      const x = 500083.125 + id;
      rows.push(`#${id + 1}=IFCCARTESIANPOINT((${x},200000.25,64.5));
#${id + 2}=IFCAXIS2PLACEMENT3D(#${id + 1},$,$);
#${id + 3}=IFCLOCALPLACEMENT($,#${id + 2});
#${id}=${kind}('${String(id).padStart(22, '0')}',$,'Volume',$,$,#${id + 3},#11,${tail});`);
      volumes.push(box(id, x, 200000.25, 64.5));
    }
  }
  const count = repeated ? 512 : name === 'tiny' ? 1 : 0;
  for (let i = 0; i < count; i++) {
    const id = 100 + i * 4;
    const x = repeated ? 500000.125 + (i % 32) * 3 : 3.5;
    const y = repeated ? 200000.25 + Math.floor(i / 32) * 4 : -1.25;
    const z = repeated ? 64.5 : 2.5;
    rows.push(`#${id + 1}=IFCCARTESIANPOINT((${x},${y},${z}));
#${id + 2}=IFCAXIS2PLACEMENT3D(#${id + 1},$,$);
#${id + 3}=IFCLOCALPLACEMENT($,#${id + 2});
#${id}=IFCDOOR('${String(id).padStart(22, '0')}',$,'Door',$,$,#${id + 3},#11,$,2.,1.,.DOOR.,.SINGLE_SWING_LEFT.,$);`);
    expected.push(box(id, x, y, z));
    if (!repeated) expected.push(box(id, x + 1, y, z));
  }
  const data = rows.join('\n');
  // Cross processAdaptive's 2 MiB threshold without thousands of extra products.
  const body = repeated ? data.padEnd(2 * 1024 * 1024) : data;
  return { name, volumes, ifc: body + '\nENDSEC;\nEND-ISO-10303-21;\n', expected };
}
