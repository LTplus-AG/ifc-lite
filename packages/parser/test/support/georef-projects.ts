/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Files with several projects for the georeference tests of #14634: each
 * project with its own length unit, and at most one of them georeferenced.
 * Text only, so the tests of other packages can parse it with their own parser.
 */

/** Ids of project `index` start at `index * LATER`. */
export const LATER = 1_000_000;

export type Unit = 'm' | 'mm' | 'unreadable' | 'none';
export type Georef = 'conversion' | 'epset' | 'site' | 'rigid' | 'none';
export type Angle = 'degree' | 'radian' | 'unreadable' | 'none';

const LENGTH: Record<Exclude<Unit, 'none'>, string> = {
  m: 'IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)',
  mm: 'IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)',
  // A conversion-based unit whose factor names no record: declared, and unreadable.
  unreadable: "IFCCONVERSIONBASEDUNIT(#9,.LENGTHUNIT.,'ROD',#999)",
};

/** Metres per unit of a readable `unit`. */
export const METRES: Record<'m' | 'mm', number> = { m: 1, mm: 0.001 };

/**
 * One project, georeferenced by `georef`. Its map conversion maps the same
 * site to the same map position and size in any length unit: Scale is the
 * project unit in metres, and the IFC2X3 property-set offsets are stated in
 * project units.
 */
export function project(index: number, unit: Unit, georef: Georef = 'none', angle: Angle = 'none'): string {
  const id = (n: number) => `#${n + index * LATER}`;
  const units = [
    ...(unit === 'none' ? [] : [`${id(3)}=${LENGTH[unit].replace('#9', id(9)).replace('#999', id(999))};`]),
    ...(angle === 'degree' ? [`${id(4)}=IFCCONVERSIONBASEDUNIT(${id(9)},.PLANEANGLEUNIT.,'DEGREE',${id(8)});`, `${id(8)}=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),${id(7)});`, `${id(7)}=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);`]
      : angle === 'radian' ? [`${id(4)}=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);`]
        : angle === 'unreadable' ? [`${id(4)}=IFCCONVERSIONBASEDUNIT(${id(9)},.PLANEANGLEUNIT.,'GRADIAN',${id(998)});`] : []),
  ];
  const listed = [unit === 'none' ? null : id(3), angle === 'none' ? null : id(4)].filter(Boolean).join(',');
  // The map conversion's Scale is the project unit in metres over a metre MapUnit; the property sets state no MapUnit,
  // so their offsets are in the project unit and Scale is 1.
  const scale = unit === 'mm' ? '0.001' : '1.';
  const inUnit = (metres: number) => `${unit === 'mm' ? metres * 1000 : metres}.`;
  const lines = [
    // A project that declares no unit at all saves `$`, as authoring tools do: an empty assignment is not one.
    `${id(1)}=IFCPROJECT('${index}project0000000000000',$,'P${index}',$,$,$,$,(${id(10)}),${listed ? id(2) : '$'});`,
    ...(listed ? [`${id(2)}=IFCUNITASSIGNMENT((${listed}));`] : []),
    ...units,
    `${id(9)}=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);`,
    `${id(5)}=IFCCARTESIANPOINT((0.,0.,0.));`,
    `${id(6)}=IFCAXIS2PLACEMENT3D(${id(5)},$,$);`,
    `${id(10)}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,${id(6)},$);`,
    `${id(11)}=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${id(10)},$,.MODEL_VIEW.,$);`,
    `${id(20)}=IFCSITE('${index}site0000000000000000',$,'S${index}',$,$,$,$,$,.ELEMENT.,${georef === 'site' ? '(47,30,0,0),(8,15,0,0)' : '$,$'},${georef === 'site' ? inUnit(400) : '$'},$,$);`,
    `${id(21)}=IFCRELAGGREGATES('${index}aggregates00000000000',$,$,$,${id(1)},(${id(20)}));`,
  ];
  if (georef === 'conversion') {
    lines.push(
      `${id(30)}=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+',$,$,$,${id(31)});`,
      `${id(31)}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`,
      // On the Body sub-context: its owner is found through ParentContext.
      `${id(32)}=IFCMAPCONVERSION(${id(11)},${id(30)},2600000.,1200000.,400.,$,$,${scale});`,
    );
  } else if (georef === 'epset') {
    lines.push(
      `${id(40)}=IFCPROPERTYSET('${index}mapconversion00000000',$,'ePSet_MapConversion',$,(${id(41)},${id(42)},${id(43)},${id(44)}));`,
      `${id(41)}=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(${inUnit(2600000)}),$);`,
      `${id(42)}=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(${inUnit(1200000)}),$);`,
      `${id(43)}=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(${inUnit(400)}),$);`,
      `${id(44)}=IFCPROPERTYSINGLEVALUE('Scale',$,IFCREAL(1.),$);`,
      `${id(45)}=IFCPROPERTYSET('${index}projectedcrs000000000',$,'ePSet_ProjectedCRS',$,(${id(46)}));`,
      `${id(46)}=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);`,
      `${id(47)}=IFCRELDEFINESBYPROPERTIES('${index}defines0000000000000',$,$,$,(${id(1)}),${id(40)});`,
      `${id(48)}=IFCRELDEFINESBYPROPERTIES('${index}definescrs0000000000',$,$,$,(${id(1)}),${id(45)});`,
    );
  } else if (georef === 'rigid') {
    lines.push(
      `${id(50)}=IFCGEOGRAPHICCRS('EPSG:4326',$,'WGS84',$,$,$);`,
      // Degrees in a degree project, radians in a radian one: the same place.
      `${id(51)}=IFCRIGIDOPERATION(${id(10)},${id(50)},IFCPLANEANGLEMEASURE(${angle === 'radian' ? 0.15 : 8.594366926962348}),IFCPLANEANGLEMEASURE(${angle === 'radian' ? 0.8 : 45.83662361046586}),0.);`,
    );
  }
  return lines.join('\n');
}

/** The STEP file of `projects`, in that order. */
export function file(...projects: string[]): string {
  return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('g','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${projects.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
}
