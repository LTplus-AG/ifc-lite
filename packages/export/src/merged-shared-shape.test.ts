/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12265: a product two merged files share by GlobalId keeps the first file's
 * record, and its `Representation` / `ObjectPlacement` used to be dropped in
 * silence. A kept product without a shape adopts the repeat's when that cannot
 * move it; a repeat whose shape or placement differs and goes unused is
 * reported once. Every case runs through both writers (sync and streaming),
 * which must agree byte for byte.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MergedExporter, type MergeExportOptions, type MergeModelInput } from './merged-exporter.js';

const WALL = '00000000000000000000WA';
const num = (n: number): string => (Number.isInteger(n) ? `${n}.` : String(n));

interface Spec {
  /** The wall's GlobalId. */
  guid?: string;
  /** The wall's ObjectPlacement point, in the file's unit; null leaves the slot `$`. */
  at?: [number, number, number] | null;
  /** Extrusion height, in the file's unit; null leaves Representation `$`. */
  height?: number | null;
  unit?: 'm' | 'mm';
  /** Where the context's WCS sits; a different one stops the contexts being unified. */
  contextAt?: number;
  /** Write an IfcMapConversion on the context, which a normalized model keeps through a georef plan. */
  mapConversion?: boolean;
  /** Spelling of the profile width, to compare equal content written differently. */
  width?: string;
  /** Extra records, e.g. a second wall. */
  extra?: string[];
  /** Product type. */
  type?: string;
  /** Write the heights and placements as given, whatever the unit. */
  raw?: boolean;
  /** Hang the placement from a parent turned a quarter about Z. */
  turn?: boolean;
}

function file({ guid = WALL, at = [0, 0, 0], height = null, unit = 'm', contextAt = 0, mapConversion = false, width = '1.', extra = [], type = 'IFCWALL', raw = false, turn = false }: Spec = {}): string[] {
  const k = unit === 'mm' && !raw ? 1000 : 1;
  const lines = [
    `#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10),#20);`,
    `#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);`,
    `#11=IFCAXIS2PLACEMENT3D(#12,$,$);`,
    `#12=IFCCARTESIANPOINT((${num(contextAt)},0.,0.));`,
    `#20=IFCUNITASSIGNMENT((#21));`,
    `#21=IFCSIUNIT(*,.LENGTHUNIT.,${unit === 'mm' ? '.MILLI.' : '$'},.METRE.);`,
  ];
  if (mapConversion) lines.push(`#22=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);`, `#23=IFCMAPCONVERSION(#10,#22,2600000.,1200000.,500.,1.,0.,$);`);
  if (at !== null && turn) lines.push(`#35=IFCLOCALPLACEMENT($,#36);`, `#36=IFCAXIS2PLACEMENT3D(#37,$,#38);`, `#37=IFCCARTESIANPOINT((0.,0.,0.));`, `#38=IFCDIRECTION((0.,1.,0.));`);
  if (at !== null) lines.push(`#30=IFCLOCALPLACEMENT(${turn ? '#35' : '$'},#31);`, `#31=IFCAXIS2PLACEMENT3D(#32,$,$);`, `#32=IFCCARTESIANPOINT((${at.map(v => num(v * k)).join(',')}));`);
  lines.push(`#40=${type}('${guid}',$,'W',$,$,${at === null ? '$' : '#30'},${height === null ? '$' : '#50'},$,$);`);
  if (height !== null) {
    lines.push(
      `#50=IFCPRODUCTDEFINITIONSHAPE($,$,(#51));`, `#51=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#52));`,
      `#52=IFCEXTRUDEDAREASOLID(#53,#11,#54,${num(height * k)});`, `#53=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,${width === '1.' ? num(k) : width},${num(k)});`,
      `#54=IFCDIRECTION((0.,0.,1.));`,
    );
  }
  return [...lines, ...extra];
}

async function model(id: string, lines: string[], lengthUnitScale?: number): Promise<MergeModelInput> {
  const text = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');", "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;', 'DATA;', ...lines, 'ENDSEC;', 'END-ISO-10303-21;',
  ].join('\n');
  const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
  return { id, name: id, dataStore, ...(lengthUnitScale === undefined ? {} : { lengthUnitScale }) };
}

/** Merge through both writers; they must produce one file. */
async function merge(specs: Array<Spec | string[]>, options: Partial<MergeExportOptions> = {}): Promise<{ content: string; warnings: string[] }> {
  const build = async () => Promise.all(specs.map((spec, index) => model(`m${index}`, Array.isArray(spec) ? spec : file(spec), undefined)));
  const sync = new MergedExporter(await build()).export({ schema: 'IFC4', ...options });
  const streamed = await new MergedExporter(await build()).exportAsync({ schema: 'IFC4', ...options });
  const content = new TextDecoder().decode(sync.content);
  const undated = (text: string) => text.replace(/(FILE_NAME\('[^']*',)'[^']*'/, "$1''");
  expect(undated(new TextDecoder().decode(streamed.content))).toBe(undated(content));
  expect(streamed.stats.warnings).toEqual(sync.stats.warnings);
  return { content, warnings: sync.stats.warnings.filter(w => w.includes('shared by GlobalId')) };
}

/** Split `#id=TYPE(a,b,(c,d));` arguments at top level. */
function split(body: string): string[] {
  const inner = body.slice(body.indexOf('(') + 1, body.lastIndexOf(')'));
  const out: string[] = [];
  let depth = 0, quoted = false, start = 0;
  for (let i = 0; i <= inner.length; i++) {
    const c = inner[i];
    if (c === "'") quoted = !quoted;
    else if (!quoted && c === '(') depth++;
    else if (!quoted && c === ')') depth--;
    else if (!quoted && depth === 0 && (c === ',' || i === inner.length)) { out.push(inner.slice(start, i)); start = i + 1; }
  }
  return out;
}

/** The wall as the output has it: its shape's extrusion height and its placement's point, null where `$`. */
function wall(content: string, guid = WALL, type = 'IFCWALL'): { height: number | null; at: number[] | null } {
  const records = new Map<number, string>();
  for (const line of content.split('\n')) {
    const m = /^#(\d+)=(.*);$/.exec(line);
    if (m) records.set(Number(m[1]), m[2]);
  }
  const arg = (id: number, index: number) => split(records.get(id)!)[index];
  const stripComments = (raw: string): string => raw.replace(/\/\*[\s\S]*?\*\//g, '');
  const ref = (raw: string): number => Number(stripComments(raw).replace(/[#()]/g, '').trim());
  const found = [...records].filter(([, body]) => body.startsWith(`${type}('${guid}'`));
  expect(found).toHaveLength(1);
  const id = found[0][0];
  const rep = arg(id, 6), placement = arg(id, 5);
  const height = rep === '$' ? null : Number(stripComments(arg(ref(arg(ref(arg(ref(rep), 2)), 3)), 3)).trim());
  const at = placement === '$' ? null : stripComments(arg(ref(arg(ref(arg(ref(placement), 1)), 0)), 0)).replace(/[()]/g, '').split(',').map(Number);
  return { height, at };
}

/** `lines` with `from` replaced by `to` in record `#id`; throws when nothing changed, so a stale edit cannot pass as a test. */
function edit(lines: string[], id: string, from: string, to: string): string[] {
  const out = lines.map(line => (line.startsWith(`#${id}=`) ? line.replace(from, () => to) : line));
  if (out.every((line, index) => line === lines[index])) throw new Error(`edit: #${id} has no ${from}`);
  return out;
}

describe('the kept product adopts the repeat\'s shape (#12265)', () => {
  it('adopts a shape the kept product lacks, at the placement both share', async () => {
    const { content, warnings } = await merge([{ height: null }, { height: 3 }]);
    const result = wall(content);
    expect(result.height).toBe(3);
    expect(result.at).toEqual([0, 0, 0]);
    expect(warnings).toEqual([]);
    expect(content.match(/=IFCPRODUCTDEFINITIONSHAPE\(/g)).toHaveLength(1);
    expect(content.match(/=IFCGEOMETRICREPRESENTATIONCONTEXT\(/g)).toHaveLength(1); // its context is the unified one
  });

  it('adopts a shape into a kept product whose head has a comment before its = (#13370)', async () => {
    const kept = file({ height: null }).map(line => line.replace(/^#40=/, '#40 /* c */='));
    const { content } = await merge([kept, { height: 3 }]);
    const line = content.split('\n').find(l => l.includes(`IFCWALL('${WALL}'`));
    expect(line).toMatch(/^#\d+ \/\* c \*\/=IFCWALL\(/);
    expect(split(line!)[6]).toMatch(/^#\d+$/);
  });

  it('adopts the placement too when the kept product has none', async () => {
    const { content, warnings } = await merge([{ at: null, height: null }, { at: [7, 2, 0], height: 3 }]);
    expect(wall(content)).toMatchObject({ height: 3, at: [7, 2, 0] });
    expect(warnings).toEqual([]);
  });

  it('adopts a grid placement with the shape and does not report it as unused', async () => {
    const grid = edit(file({ height: 3, extra: [`#33=IFCVIRTUALGRIDINTERSECTION($,(0.,0.));`] }), '30', 'IFCLOCALPLACEMENT($,#31)', 'IFCGRIDPLACEMENT(#33,$)');
    const { content, warnings } = await merge([{ at: null, height: null }, grid]);
    const placed = /^#(\d+)=IFCGRIDPLACEMENT\(/m.exec(content);
    expect(placed).not.toBeNull();
    expect(content).toMatch(new RegExp(`=IFCWALL\\('${WALL}',\\$,'W',\\$,\\$,#${placed![1]},#\\d+,`));
    expect(warnings).toEqual([]);
  });

  it('adopts nothing when both have no placement', async () => {
    const { content, warnings } = await merge([{ at: null, height: null }, { at: null, height: 3 }]);
    expect(wall(content)).toMatchObject({ height: 3, at: null });
    expect(warnings).toEqual([]);
  });

  it('does not adopt a shape that would move: a repeat whose placement differs is kept apart (#13040)', async () => {
    const { content, warnings } = await merge([{ at: [0, 0, 0], height: null }, { at: [7, 0, 0], height: 3 }]);
    expect(wall(content)).toMatchObject({ height: null, at: [0, 0, 0] });
    expect(content.match(/=IFCWALL\(/g)).toHaveLength(2);
    expect(warnings).toEqual([]);
  });

  it('does not adopt when the repeat has a shape but the kept product sits at a placement and the repeat has none', async () => {
    const { content, warnings } = await merge([{ at: [4, 0, 0], height: null }, { at: null, height: 3 }]);
    expect(wall(content)).toMatchObject({ height: null, at: [4, 0, 0] });
    expect(warnings).toHaveLength(1);
  });

  it('adopts at one world position when the placements are written in different units', async () => {
    const { content, warnings } = await merge([{ at: [3, 0, 0], height: null }, { unit: 'mm', at: [3, 0, 0], height: 3 }], { unitReconciliation: 'normalize' });
    expect(wall(content)).toMatchObject({ height: 3, at: [3, 0, 0] });
    expect(warnings).toEqual([]);
  });

  it('adopts the later model\'s placement scaled into the primary unit', async () => {
    const { content } = await merge([{ at: null, height: null }, { unit: 'mm', at: [3, 0, 0], height: 3 }], { unitReconciliation: 'normalize' });
    expect(wall(content)).toMatchObject({ height: 3, at: [3, 0, 0] });
  });

  it('adopts from a normalized model that carries a georeference, scaled like its other records', async () => {
    const { content, warnings } = await merge([{ height: null }, { unit: 'mm', height: 3, mapConversion: true }], { unitReconciliation: 'normalize' });
    expect(wall(content).height).toBe(3);
    expect(warnings).toEqual([]);
  });

  it('adopts under a rotated parent placement when both resolve to one frame', async () => {
    const { content, warnings } = await merge([{ turn: true, at: [1, 0, 0], height: null }, { turn: true, at: [1, 0, 0], height: 3 }]);
    expect(wall(content).height).toBe(3);
    expect(warnings).toEqual([]);
  });

  it('does not adopt when only the rotation differs: same origin, other axes', async () => {
    const { content, warnings } = await merge([{ turn: true, at: [1, 0, 0], height: null }, { at: [0, 1, 0], height: 3 }]);
    expect(wall(content).height).toBeNull();
    expect(content.match(/=IFCWALL\(/g)).toHaveLength(2); // the placements differ, so the repeat is kept apart (#13040)
    expect(warnings).toEqual([]);
  });

  it('does not adopt when the rotation moves the origin: the parent turns a point the repeat leaves where it is', async () => {
    const { content } = await merge([{ turn: true, at: [1, 0, 0], height: null }, { at: [1, 0, 0], height: 3 }]);
    expect(wall(content).height).toBeNull();
  });

  it('does not adopt a shape in a context the merge kept apart', async () => {
    const { content, warnings } = await merge([{ height: null }, { height: 3, contextAt: 5 }]);
    expect(wall(content).height).toBeNull();
    expect(warnings).toHaveLength(1);
  });

  it('does not adopt a shape the export does not write (a hidden repeat under visibleOnly)', async () => {
    const hidden = new Map([['m1', new Set([40])]]);
    const { content, warnings } = await merge([{ height: null }, { height: 3 }], { visibleOnly: true, hiddenEntityIdsByModel: hidden });
    expect(wall(content).height).toBeNull();
    expect(content).not.toContain('IFCEXTRUDEDAREASOLID');
    expect(warnings).toEqual([]);
  });

  it('keeps apart a third copy whose shape differs from the one adopted onto the first (#13132)', async () => {
    const { content, warnings } = await merge([{ height: null }, { height: 3 }, { height: 5 }]);
    expect(wall(content).height).toBe(3);
    expect(content.match(/=IFCWALL\(/g)).toHaveLength(2);
    expect(content.match(/=IFCEXTRUDEDAREASOLID\(/g)).toHaveLength(2);
    expect(warnings).toEqual([]);
  });

  it('skips a refused candidate and lets a later one adopt', async () => {
    const { content, warnings } = await merge([{ height: null }, { height: 3, contextAt: 5 }, { height: 5 }]);
    expect(wall(content).height).toBe(5);
    expect(warnings).toHaveLength(1);
  });

  it('adopts for a product that is not a wall', async () => {
    const { content } = await merge([{ type: 'IFCBEAM' }, { type: 'IFCBEAM', height: 2 }]);
    expect(wall(content, WALL, 'IFCBEAM').height).toBe(2);
  });
});

describe('a comment around a slot token does not change what it reads (#12265)', () => {
  it('adopts a shape whose reference is wrapped in comments', async () => {
    const repeat = edit(file({ height: 3 }), '40', ',#30,#50,', ',/* at */ #30 /* here */,/* shape */ #50 /* end */,');
    const { content, warnings } = await merge([{ height: null }, repeat]);
    expect(wall(content)).toMatchObject({ height: 3, at: [0, 0, 0] });
    expect(warnings).toEqual([]);
  });

  it('reads a commented `$` as no shape on the kept product', async () => {
    const kept = edit(file({ height: null }), '40', ',#30,$,', ',#30,/* none */ $,');
    const { content } = await merge([kept, { height: 3 }]);
    expect(wall(content).height).toBe(3);
  });
});

describe('a repeat whose shape cannot be checked is not adopted (#12265)', () => {
  it('refuses a shape with no representation to check the context of', async () => {
    const empty = edit(file({ height: 3 }), '50', '(#51)', '()');
    const { content, warnings } = await merge([{ height: null }, empty]);
    expect(wall(content).height).toBeNull();
    expect(warnings).toHaveLength(1); // the shape it did not use is reported
  });
});

describe('a shared record that cannot take a shape is left alone (#12265)', () => {
  it('does not patch a product type that is not a product (the kept record is a wall type)', async () => {
    const type = file({ at: null }).map(line => (line.startsWith('#40=') ? `#40=IFCWALLTYPE('${WALL}',$,'T',$,$,$,$,$,$,.STANDARD.);` : line));
    const { content } = await merge([type, { height: 3 }]);
    expect(content).toContain(`IFCWALLTYPE('${WALL}',$,'T',$,$,$,$,$,$,.STANDARD.)`);
  });

  it('does not report a type object that shares a product\'s GlobalId', async () => {
    const type = file({ at: null }).map(line => (line.startsWith('#40=') ? `#40=IFCWALLTYPE('${WALL}',$,'T',$,$,$,(#99),$,$,.STANDARD.);` : line));
    const { warnings } = await merge([{ height: null }, type]);
    expect(warnings).toEqual([]);
  });

  it('leaves a federated model\'s repeat alone: its GlobalId is re-stamped, not unified', async () => {
    const { content, warnings } = await merge([{ height: null }, { unit: 'mm', height: 3 }]);
    expect(content.match(/=IFCWALL\(/g)).toHaveLength(2);
    expect(content.match(/=IFCPRODUCTDEFINITIONSHAPE\(/g)).toHaveLength(1);
    expect(content.split('\n').filter(l => l.includes('=IFCWALL(')).map(l => l.split(',')[6])).toEqual(['$', '#' + content.match(/#(\d+)=IFCPRODUCTDEFINITIONSHAPE/)![1]]);
    expect(warnings).toEqual([]);
  });

  it('survives a repeat too short to hold a shape', async () => {
    const { content, warnings } = await merge([{ height: null }, [`#40=IFCWALL('${WALL}');`]]);
    expect(wall(content).height).toBeNull();
    expect(warnings).toEqual([]);
  });
  it('keeps an adopted shape that a unified property set\'s shape aspect also names, and withholds one it does not adopt (#12718)', async () => {
    // `ShapeAspectStyle` keys as a position, so `$` and `#71` unify, and the later set's members are withheld.
    const lining = (aspect: string, rel: string) => [
      `#70=IFCDOORLININGPROPERTIES('0000000000000000000LIN',$,'Lining',$,0.1,$,$,$,$,$,$,$,$,$,${aspect},$,$);`,
      `#80=IFCRELDEFINESBYPROPERTIES('${rel}',$,$,$,(#40),#70);`,
    ];
    // The later wall repeats the kept one's shape when it has one: a differing shape would keep it apart (#13040).
    const later = (height: number) => file({ height, extra: [...lining('#71', '0000000000000000000RL2'), `#71=IFCSHAPEASPECT((#51),'Lining',$,.T.,#50);`] });
    const dangling = (content: string) => {
      const defined = new Set([...content.matchAll(/^#(\d+)=/gm)].map(m => m[1]));
      return [...content.replace(/'(?:[^']|'')*'/g, '').matchAll(/=.*$/gm)].flatMap(m => [...m[0].matchAll(/#(\d+)/g)].map(r => r[1])).filter(id => !defined.has(id));
    };
    for (const [first, height] of [[null, 3], [5, 5]] as const) {
      const { content } = await merge([file({ height: first, extra: lining('$', '0000000000000000000RL1') }), later(height)]);
      expect(wall(content).height).toBe(height);
      expect(content.match(/=IFCPRODUCTDEFINITIONSHAPE\(/g)).toHaveLength(1);
      expect(content.match(/=IFCDOORLININGPROPERTIES\(/g)).toHaveLength(1);
      expect(content).not.toContain('=IFCSHAPEASPECT(');
      expect(dangling(content)).toEqual([]);
    }
    // A later wall whose shape differs is kept apart with that shape (#13040): the set still unifies, its aspect is withheld.
    const { content } = await merge([file({ height: 5, extra: lining('$', '0000000000000000000RL1') }), later(3)]);
    expect(content.match(/=IFCWALL\(/g)).toHaveLength(2);
    expect(content.match(/=IFCPRODUCTDEFINITIONSHAPE\(/g)).toHaveLength(2);
    expect(content.match(/=IFCDOORLININGPROPERTIES\(/g)).toHaveLength(1);
    expect(content).not.toContain('=IFCSHAPEASPECT(');
    expect(dangling(content)).toEqual([]);
  });
});

describe('a repeat that differs and goes unused is reported once (#12265)', () => {
  it('keeps apart a repeat whose shape differs, rather than warning about it (#13040)', async () => {
    const { content, warnings } = await merge([{ height: 3 }, { height: 5 }]);
    expect(wall(content).height).toBe(3);
    expect(content.match(/=IFCWALL\(/g)).toHaveLength(2);
    expect(warnings).toEqual([]);
  });

  it('keeps apart a repeat whose placement differs (#13040)', async () => {
    const { content, warnings } = await merge([{ at: [0, 0, 0], height: 3 }, { at: [2, 0, 0], height: 3 }]);
    expect(content.match(/=IFCWALL\(/g)).toHaveLength(2);
    expect(warnings).toEqual([]);
  });

  it('warns when a shape the kept product lacks cannot be adopted, and names the GlobalId', async () => {
    const { content, warnings } = await merge([{ height: null }, { height: 3, contextAt: 5 }]);
    expect(wall(content).height).toBeNull();
    expect(warnings).toEqual([expect.stringContaining(WALL)]);
    expect(warnings[0]).toMatch(/^1 product shared by GlobalId/);
  });

  // Beams with no shape of their own in the first file; `shaped` gives the second file's theirs, in a context the merge keeps apart, so none can be adopted.
  const bareBeams = [1, 2, 3, 4, 5].map(n => `#${60 + n}=IFCBEAM('0000000000000000000B0${n}',$,'B',$,$,$,$,$,$);`);
  const shapedBeams = [1, 2, 3, 4, 5].flatMap(n => [`#${60 + n}=IFCBEAM('0000000000000000000B0${n}',$,'B',$,$,$,#${70 + n},$,$);`,
    `#${70 + n}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${80 + n}));`, `#${80 + n}=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#${90 + n}));`, `#${90 + n}=IFCEXTRUDEDAREASOLID(#53,#11,#54,4.);`]);

  it('counts several products on one line and names the first three', async () => {
    const { warnings } = await merge([file({ height: null, extra: bareBeams }), file({ height: 3, contextAt: 5, extra: bareBeams })]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^1 product/); // the wall's shape cannot be adopted; the beams, identical, do not count
  });

  it('counts several differing products and names the first three', async () => {
    const { warnings } = await merge([file({ height: 3, extra: bareBeams }), file({ height: 3, contextAt: 5, extra: shapedBeams })]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^5 products/);
    expect(warnings[0]).toContain('and 2 more');
    for (const n of [1, 2, 3]) expect(warnings[0]).toContain(`0000000000000000000B0${n}`);
    for (const n of [4, 5]) expect(warnings[0]).not.toContain(`0000000000000000000B0${n}`);
  });

  it('does not warn when the shapes are equal by content, ids and number spelling aside', async () => {
    const { warnings } = await merge([{ height: 3 }, { height: 3, width: '1.0' }]);
    expect(warnings).toEqual([]);
  });

  it('does not warn when the shapes differ only in spacing and comments outside literals', async () => {
    const spaced = file({ height: 3 }).map(line => (line.startsWith('#54=') ? '#54=IFCDIRECTION(( 0., /* up */ 0.,\t1. ));' : line));
    expect((await merge([{ height: 3 }, spaced])).warnings).toEqual([]);
  });

  it('keeps apart a repeat whose shape differs only in spacing inside a string literal (#13040)', async () => {
    const spaced = edit(file({ height: 3 }), '51', "'SweptSolid'", "'Swept Solid'");
    const { content, warnings } = await merge([{ height: 3 }, spaced]);
    expect(content.match(/=IFCWALL\(/g)).toHaveLength(2);
    expect(warnings).toEqual([]);
  });

  it('does not warn when the repeat has no shape or no placement of its own', async () => {
    expect((await merge([{ height: 3 }, { height: null }])).warnings).toEqual([]);
    expect((await merge([{ at: [1, 0, 0], height: 3 }, { at: null, height: null }])).warnings).toEqual([]);
  });

  it('does not warn for two identical files (the Building-Structural plus Building-Hvac case)', async () => {
    expect((await merge([{ height: 3 }, { height: 3 }])).warnings).toEqual([]);
  });

  it('unifies physically equal geometry after normalization (#12720, #13040)', async () => {
    const { content } = await merge([{ at: [3, 0, 0], height: 3 }, { unit: 'mm', at: [3, 0, 0], height: 3 }], { unitReconciliation: 'normalize' });
    expect(content.match(/=IFCWALL\(/g)).toHaveLength(1);
  });

  it('keeps both shapes if raw dimensions match but their units differ (#12720, #13040)', async () => {
    const { content, warnings } = await merge([{ height: 3 }, { unit: 'mm', height: 3, raw: true }], { unitReconciliation: 'normalize' });
    expect(content.match(/=IFCWALL\(/g)).toHaveLength(2);
    expect(content.match(/=IFCEXTRUDEDAREASOLID\(/g)).toHaveLength(2);
    expect(warnings).toEqual([]);
  });

  it('does not warn for distinct GlobalIds', async () => {
    const { content, warnings } = await merge([{ height: 3 }, { guid: '00000000000000000000WB', height: 5 }]);
    expect(content.match(/=IFCWALL\(/g)).toHaveLength(2);
    expect(warnings).toEqual([]);
  });

  it('does not warn for a shared non-product (a property set)', async () => {
    const pset = [`#80=IFCPROPERTYSET('0000000000000000000PS1',$,'Pset',$,(#81));`, `#81=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x'),$);`];
    const pset2 = [`#80=IFCPROPERTYSET('0000000000000000000PS1',$,'Pset',$,(#81));`, `#81=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('y'),$);`];
    expect((await merge([file({ extra: pset }), file({ extra: pset2 })])).warnings).toEqual([]);
  });

  it('does not warn for a relationship repeating a GlobalId', async () => {
    const rel = [`#80=IFCRELDEFINESBYPROPERTIES('0000000000000000000RL1',$,$,$,(#40),#81);`, `#81=IFCPROPERTYSET('0000000000000000000PS1',$,'Pset',$,(#82));`, `#82=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x'),$);`];
    expect((await merge([file({ extra: rel }), file({ height: 3, extra: rel })])).warnings).toEqual([]);
  });

  it('adopts a shape and matches placements when representation and coordinate lists carry surrounding comments (#12740)', async () => {
    const commented = edit(
      edit(file({ at: [1, 2, 3], height: 3 }), '50', '(#51)', '/* c */(/* a */#51)/* d */'),
      '32',
      '(1.,2.,3.)',
      '/* c */(/* a */1.,/* b */2.,3.)/* d */',
    );
    const { content, warnings } = await merge([{ at: [1, 2, 3], height: null }, commented]);
    expect(warnings).toEqual([]);
    expect(content.match(/=IFCPRODUCTDEFINITIONSHAPE\(/g)).toHaveLength(1);
    expect(content).toMatch(new RegExp(`=IFCWALL\\('${WALL}',\\$,'W',\\$,\\$,#\\d+,#\\d+,`));
    expect(wall(content)).toEqual({ at: [1, 2, 3], height: 3 });
  });
});
