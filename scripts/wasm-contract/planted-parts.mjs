// SPDX-License-Identifier: MPL-2.0
// #16102. Each file has a known body list even if the prepass loses a job.
// #100 is the subject, #200 a sound neighbour, #300 has no shape.
const guid = id => String(id).padStart(22, '0');
const wall = (id, shape, placement = '#5') =>
  `#${id}=IFCWALL('${guid(id)}',$,'Wall',$,$,${placement},${shape},$,.NOTDEFINED.);`;

function file(records) {
  return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Part balance'),'2;1');
FILE_NAME('balance.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
${records}
ENDSEC;
END-ISO-10303-21;
`);
}

function model(records, { type = 'SweptSolid', placement, copies = 1, items = '#20' } = {}) {
  return file(`#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCAXIS2PLACEMENT3D(#1,$,$);
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);
#5=IFCLOCALPLACEMENT($,#3);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCUNITASSIGNMENT((#6));
#8=IFCPROJECT('${guid(8)}',$,'Project',$,$,$,$,(#4),#7);
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,2.);
#11=IFCEXTRUDEDAREASOLID(#10,#3,#2,1.);
#12=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#11));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
${records}
#30=IFCSHAPEREPRESENTATION(#4,'Body','${type}',(${items}));
#31=IFCPRODUCTDEFINITIONSHAPE($,$,(#30));
${Array.from({ length: copies }, (_, i) => wall(100 + i, '#31', placement)).join('\n')}
${wall(200, '#13')}
${copies === 1 ? wall(300, '$') : ''}`);
}

function sections(end, station, profiles = '#10,#10', start = '0.') {
  return model(`#14=IFCCARTESIANPOINT((${end}));
#15=IFCPOLYLINE((#1,#14));
#16=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(${start}),$,$,$,#15);
#17=IFCAXIS2PLACEMENTLINEAR(#16,$,$);
#18=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(${station}),$,$,$,#15);
#19=IFCAXIS2PLACEMENTLINEAR(#18,$,$);
#20=IFCSECTIONEDSOLIDHORIZONTAL(#15,(${profiles}),(#17,#19));`, { type: 'AdvancedSweptSolid' });
}

function halfSpace(z, boundary) {
  return model(`#14=IFCCARTESIANPOINT((0.,0.,${z}));
#15=IFCAXIS2PLACEMENT3D(#14,$,$);
#16=IFCPLANE(#15);
#17=IFCPOLYGONALBOUNDEDHALFSPACE(#16,.T.,#3,${boundary});
#20=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#11,#17);
#21=IFCCARTESIANPOINT((-2.,-2.));
#22=IFCCARTESIANPOINT((2.,-2.));
#23=IFCCARTESIANPOINT((2.,2.));
#24=IFCCARTESIANPOINT((-2.,2.));
#25=IFCPOLYLINE((#21,#22,#23,#24,#21));`, { type: 'Clipping' });
}

// Open cube from #4083. A bad bound removes one more face. A union with
// the unbroken five faces exercises the kernel's topology diagnostic.
function shell(union) {
  const vertices = ['0,0,0', '1,0,0', '1,1,0', '0,1,0', '0,0,1', '1,0,1', '1,1,1', '0,1,1'];
  const faces = ['0321', '0154', '1265', '2376', '3047'];
  const points = vertices.map((v, i) => `#${40 + i}=IFCCARTESIANPOINT((${v.replaceAll(',', '.,')}.));`);
  const bounds = faces.map((face, i) => `#${50 + i}=IFCPOLYLOOP((${[...face].map(n => '#' + (40 + Number(n)))}));
#${60 + i}=IFCFACEOUTERBOUND(#${50 + i},.T.);
#${70 + i}=IFCFACE((#${60 + i}${!union && i === 0 ? ',#999' : ''}));`);
  return model(`${points.join('\n')}
${bounds.join('\n')}
#14=IFCCLOSEDSHELL((#70,#71,#72,#73,#74));
${union ? `#15=IFCFACETEDBREP(#14);
#16=IFCCARTESIANPOINT((0.5,0.5,0.5));
#17=IFCAXIS2PLACEMENT3D(#16,$,$);
#18=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);
#19=IFCEXTRUDEDAREASOLID(#18,#17,#2,1.);
#20=IFCBOOLEANRESULT(.UNION.,#15,#19);` : '#20=IFCFACETEDBREP(#14);'}`, { type: union ? 'CSG' : 'Brep' });
}

function triangles(x, last) {
  return model(`#14=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(${x},0.,0.)));
#20=IFCTRIANGULATEDFACESET(#14,$,.F.,((1,2,3),(2,${last},3)),$);`, { type: 'Tessellation' });
}

function project(base, bad) {
  const ref = n => '#' + (base + n);
  return `${ref(1)}=IFCPROJECT('${guid(base + 1)}',$,'Project',$,$,$,$,(${ref(2)}),${ref(3)});
${ref(2)}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,${ref(5)},$);
${ref(3)}=IFCUNITASSIGNMENT((${ref(6)}));
${ref(4)}=IFCCARTESIANPOINT((0.,0.,0.));
${ref(5)}=IFCAXIS2PLACEMENT3D(${ref(4)},$,$);
${bad ? `${ref(6)}=IFCCONVERSIONBASEDUNIT(${ref(7)},.LENGTHUNIT.,'Broken',${ref(8)});
${ref(7)}=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
${ref(8)}=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.),${ref(9)});
${ref(9)}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);` : `${ref(6)}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`}
${ref(10)}=IFCSITE('${guid(base + 10)}',$,'Site',$,$,${ref(11)},$,$,.ELEMENT.,$,$,$,$,$);
${ref(11)}=IFCLOCALPLACEMENT($,${ref(5)});
${ref(20)}=IFCRELAGGREGATES('${guid(base + 20)}',$,$,$,${ref(1)},(${ref(10)}));
${ref(33)}=IFCPRODUCTDEFINITIONSHAPE($,$,(${ref(34)}));
${ref(34)}=IFCSHAPEREPRESENTATION(${ref(2)},'Body','SweptSolid',(${ref(35)}));
${ref(35)}=IFCEXTRUDEDAREASOLID(${ref(36)},${ref(5)},${ref(37)},1.);
${ref(36)}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);
${ref(37)}=IFCDIRECTION((0.,0.,1.));
${wall(base + 100, ref(33), ref(11))}
${ref(40)}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(base + 40)}',$,$,$,(${ref(100)}),${ref(10)});`;
}

// Rows 12 and 13 use other engines (single-mesh and retained). Row 19
// requires an impossible *result*, not a particular IFC instruction.
// Row 24 also has a native test with a deliberately tiny work allowance.
// Row 26 also covers archive and editing paths outside this loader.
// Row 27 concerns only 2D symbols.
export function plantedParts() {
  const missing = (name, bytes, options = {}) => ({ name, bytes, absent: [100], ...options });
  const damaged = (name, bytes, evidence, volumeM3) => ({ name, bytes, absent: [], faults: [100], evidence, volumeM3 });
  const mapping = '#21=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);';
  const shared = { type: 'MappedRepresentation', copies: 3 };
  const three = { bodyless: [], bodies: [100, 101, 102, 200], absent: [100, 101, 102], batchSize: 2 };
  return [
    { name: 'control: section within line', bytes: sections('10.,0.,0.', '8.'), absent: [] },
    { name: 'control: no placement', bytes: model('', { items: '#11', placement: '$' }), absent: [] },
    { name: 'control: one of two items survives', bytes: model(
      '#20=IFCEXTRUDEDAREASOLID(#10,#3,#2,0.);', { items: '#20,#11' },
    ), absent: [], evidence: 12 },
    missing('1 sections beyond line', sections('10.,0.,0.', '12.', '#10,#10', '11.')),
    missing('2 mismatched section counts', sections('10.,0.,0.', '8.', '#10,#10,#10')),
    missing('3 vertical guide', sections('0.,0.,10.', '8.')),
    missing('4 zero extrusion depth', model('#20=IFCEXTRUDEDAREASOLID(#10,#3,#2,0.);')),
    missing('5 tube thicker than its radius', model(`#14=IFCCIRCLEHOLLOWPROFILEDEF(.AREA.,$,$,1.,2.);
#20=IFCEXTRUDEDAREASOLID(#14,#3,#2,1.);`)),
    missing('6 malformed profile point', model(`#14=IFCCARTESIANPOINTLIST2D(((0.,0.),(1.),(1.,1.),(0.,0.)));
#15=IFCINDEXEDPOLYCURVE(#14,$,.F.);
#16=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#15);
#20=IFCEXTRUDEDAREASOLID(#16,#3,#2,1.);`)),
    missing('7 no processor', model('#20=IFCRIGHTCIRCULARCYLINDER(#3,2.,1.);', { type: 'CSG' })),
    missing('8 zero side', model('#20=IFCBLOCK(#3,1.,0.,1.);', { type: 'CSG' })),
    missing('9 unresolved shared source', model(`${mapping}
#20=IFCMAPPEDITEM(#999,#21);`, shared), three),
    missing('9 broken shared leaf', model(`${mapping}
#20=IFCMAPPEDITEM(#22,#21);
#22=IFCREPRESENTATIONMAP(#3,#23);
#23=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#24));
#24=IFCEXTRUDEDAREASOLID(#10,#3,#2,-1.);`, shared), three),
    missing('10 unresolved placement', model('', { placement: '#999', items: '#11' })),
    missing('11 unreadable depth', model('#20=IFCEXTRUDEDAREASOLID(#10,#3,#2,1.E400);')),
    damaged('14 opening without a usable solid', model(`#14=IFCEXTRUDEDAREASOLID(#10,#3,#2,0.);
#15=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#14));
#16=IFCPRODUCTDEFINITIONSHAPE($,$,(#15));
#17=IFCOPENINGELEMENT('${guid(17)}',$,'Opening',$,$,#5,#16,$,.OPENING.);
#18=IFCRELVOIDSELEMENT('${guid(18)}',$,$,$,#100,#17);`, { items: '#11' }), 'unsupported', 4),
    damaged('15 lost cutter', model('#20=IFCBOOLEANRESULT(.DIFFERENCE.,#11,#999);', { type: 'CSG' }), 'cut', 4),
    // The host is 2 × 2 × 1 m. A plane halfway up removes half its volume.
    // A plane that would erase the host must leave all of it in place.
    damaged('16 missing boundary, plane used', halfSpace('0.5', '$'), 'cut', 2),
    damaged('16 missing boundary, cut omitted', halfSpace('2.', '$'), 'cut', 4),
    missing('17 half-space consumes wall', halfSpace('2.', '#25')),
    missing('17 empty boolean', model(`#14=IFCBOOLEANRESULT(.INTERSECTION.,#11,#11);
#20=IFCBOOLEANRESULT(.DIFFERENCE.,#11,#14);`, { type: 'CSG' })),
    damaged('18 open union', shell(true), 'cut'),
    damaged('20 unreadable face bound', shell(false), 8),
    damaged('21 invalid point index', triangles('2.', 99), 1),
    damaged('22 collapsed triangle', triangles('1.000000001', 4), 1),
    missing('23 second project with unusable unit', file(project(100, false) + '\n' + project(0, true)), { bodyless: [10, 110] }),
    missing('25 finite double outside mesh range', triangles('1.E39', 4)),
    missing('26 oversized record', model(`#20=IFCEXTRUDEDAREASOLID(#10,#3,#2,1.${',$'.repeat(500)});`)),
  ];
}
