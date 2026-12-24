// The synthetic files: groups of 12 records (a wall with its geometry and three labels), numbered in four ways.
export const HEADER = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n";
export const END = 'ENDSEC;\nEND-ISO-10303-21;\n';
export const GROUP = 12;
const PRIME = 32_452_843;
export const kinds = {
  ascending: { records: 4_000_000, id: i => i + 1 },
  jumps: { records: 7_800_000, id: i => 3 * Math.floor(i / 3) + [2, 3, 1][i % 3] },
  descending: { records: 2_700_000, id: (i, n) => n - i },
  scattered: { records: 5_400_000, id: i => 1 + (i * 12_582_917) % PRIME },
};
export function record(kind, i, n) {
  const id = j => '#' + kinds[kind].id(j, n), g = i - i % GROUP, at = k => id(g + k), x = (g / GROUP) % 1000, y = Math.floor(g / GROUP / 1000);
  switch (i % GROUP) {
    case 0: return `${id(i)}=IFCWALL('${String(i).padStart(22, '0')}',$,'r${i}',$,$,${at(6)},${at(1)},$);\n`;
    case 1: return `${id(i)}=IFCPRODUCTDEFINITIONSHAPE('r${i}',$,(${at(2)}));\n`;
    case 2: return `${id(i)}=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(${at(3)}));\n`;
    case 3: return `${id(i)}=IFCEXTRUDEDAREASOLID(${at(4)},${at(7)},${at(5)},2.);\n`;
    case 4: return `${id(i)}=IFCRECTANGLEPROFILEDEF(.AREA.,'r${i}',$,1.,0.1);\n`;
    case 5: return `${id(i)}=IFCDIRECTION((0.,0.,1.));\n`;
    case 6: return `${id(i)}=IFCLOCALPLACEMENT($,${at(7)});\n`;
    case 7: return `${id(i)}=IFCAXIS2PLACEMENT3D(${at(8)},$,$);\n`;
    case 8: return `${id(i)}=IFCCARTESIANPOINT((${x}.,${y}.,0.));\n`;
    default: return `${id(i)}=IFCLABEL('r${i}');\n`;
  }
}
