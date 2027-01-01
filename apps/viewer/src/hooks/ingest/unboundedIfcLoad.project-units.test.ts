/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A large merged file keeps one IfcProject for each model it was made from, and each is written in its own units
 * (#14634). Opened read-only, every object must have its own size, place, tile and storey height.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { cleanup } from '@/test/render.js';
import { MemoryOpfs } from '@/test/memory-opfs.js';
import { skipStreaming as skip, withStreamed, type StreamedSession, type WorldBox } from '@/test/streaming-session.js';

afterEach(cleanup);

type Length = 'm' | 'mm' | 'paces' | 'none';
type Angle = 'rad' | 'deg';
interface Project {
  base: number; length: Length; angle: Angle; x: number;
  /** Where the relations go, when they do not stand behind the objects. */
  relations?: string[];
  /** Metres per unit of the numbers, when the project declares no unit that tells. */
  written?: number;
}

const HEADER = "ISO-10303-21;HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('merged.ifc','2026-01-01T00:00:00',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;DATA;";
const END = 'ENDSEC;END-ISO-10303-21;\n';
const real = (n: number) => { const text = String(Number(n.toPrecision(12))); return /[.e]/.test(text) ? text : `${text}.`; };
const guid = (id: number) => `'${String(id).padStart(22, '0')}'`;

/** One model, 4 m wide walls and all, in the units of its project. */
function project({ base, length, angle, x, relations, written }: Project): string[] {
  const $ = (n: number) => `#${base + n}`, size = 1 / (written ?? (length === 'mm' ? 0.001 : 1));
  const L = (metres: number) => real(metres * size), at = (n: number, px: number, py: number, pz: number) => [
    `${$(n)}=IFCCARTESIANPOINT((${L(px)},${L(py)},${L(pz)}));`, `${$(n + 1)}=IFCAXIS2PLACEMENT3D(${$(n)},$,$);`, `${$(n + 2)}=IFCLOCALPLACEMENT($,${$(n + 1)});`];
  const related = [
    `${$(70)}=IFCRELAGGREGATES(${guid(base + 70)},$,$,$,${$(1)},(${$(10)}));`,
    `${$(71)}=IFCRELAGGREGATES(${guid(base + 71)},$,$,$,${$(10)},(${$(11)},${$(12)}));`,
    `${$(72)}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(base + 72)},$,$,$,(${$(20)},${$(21)},${$(22)}),${$(11)});`,
    `${$(73)}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(base + 73)},$,$,$,(${$(23)}),${$(12)});`,
  ];
  relations?.push(...related);
  return [
    `${$(1)}=IFCPROJECT(${guid(base + 1)},$,'P${base}',$,$,$,$,(${$(6)}),${$(2)});`,
    `${$(2)}=IFCUNITASSIGNMENT((${length === 'none' ? '' : `${$(3)},`}${$(4)}));`,
    ...(length === 'none' ? [] : [length === 'paces' ? `${$(3)}=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'PACES');`
      : `${$(3)}=IFCSIUNIT(*,.LENGTHUNIT.,${length === 'mm' ? '.MILLI.' : '$'},.METRE.);`]),
    ...(angle === 'rad' ? [`${$(4)}=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);`] : [
      `${$(4)}=IFCCONVERSIONBASEDUNIT(#${base + 7},.PLANEANGLEUNIT.,'DEGREE',${$(5)});`,
      `${$(5)}=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),${$(8)});`, `${$(8)}=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);`]),
    `${$(7)}=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);`,
    ...at(30, 0, 0, 0),
    `${$(6)}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,${$(31)},$);`,
    `${$(10)}=IFCBUILDING(${guid(base + 10)},$,'B',$,$,${$(32)},$,$,.ELEMENT.,$,$,$);`,
    // One storey says how high it is, the other leaves it to its placement.
    ...at(33, 0, 0, 3), `${$(11)}=IFCBUILDINGSTOREY(${guid(base + 11)},$,'Low',$,$,${$(35)},$,$,.ELEMENT.,${L(3)});`,
    ...at(36, 0, 0, 6), `${$(12)}=IFCBUILDINGSTOREY(${guid(base + 12)},$,'High',$,$,${$(38)},$,$,.ELEMENT.,$);`,
    `${$(40)}=IFCDIRECTION((0.,0.,1.));`, `${$(41)}=IFCDIRECTION((0.,1.,0.));`,
    `${$(42)}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,${L(4)},${L(1)});`, `${$(43)}=IFCEXTRUDEDAREASOLID(${$(42)},${$(31)},${$(40)},${L(3)});`,
    `${$(44)}=IFCSHAPEREPRESENTATION(${$(6)},'Body','SweptSolid',(${$(43)}));`, `${$(45)}=IFCPRODUCTDEFINITIONSHAPE($,$,(${$(44)}));`,
    // A shape that several objects share.
    `${$(46)}=IFCREPRESENTATIONMAP(${$(31)},${$(44)});`, `${$(47)}=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,${$(30)},1.,$);`,
    `${$(48)}=IFCMAPPEDITEM(${$(46)},${$(47)});`, `${$(49)}=IFCSHAPEREPRESENTATION(${$(6)},'Body','MappedRepresentation',(${$(48)}));`,
    `${$(50)}=IFCPRODUCTDEFINITIONSHAPE($,$,(${$(49)}));`,
    // A quarter of a ring: only the right unit of the angle gives it both ends.
    `${$(51)}=IFCCARTESIANPOINT((${L(3)},0.));`, `${$(52)}=IFCAXIS2PLACEMENT2D(${$(51)},$);`, `${$(53)}=IFCRECTANGLEPROFILEDEF(.AREA.,$,${$(52)},${L(1)},${L(1)});`,
    `${$(54)}=IFCAXIS1PLACEMENT(${$(30)},${$(41)});`, `${$(55)}=IFCREVOLVEDAREASOLID(${$(53)},${$(31)},${$(54)},${angle === 'deg' ? '90.' : '1.5707963267949'});`,
    `${$(56)}=IFCSHAPEREPRESENTATION(${$(6)},'Body','SweptSolid',(${$(55)}));`, `${$(57)}=IFCPRODUCTDEFINITIONSHAPE($,$,(${$(56)}));`,
    ...at(60, x, 0, 3), `${$(20)}=IFCWALL(${guid(base + 20)},$,'Wall',$,$,${$(62)},${$(45)},$,$);`,
    ...at(63, x + 30, 0, 3), `${$(21)}=IFCFURNISHINGELEMENT(${guid(base + 21)},$,'Shared',$,$,${$(65)},${$(50)},$);`,
    ...at(66, x + 60, 0, 3), `${$(22)}=IFCBUILDINGELEMENTPROXY(${guid(base + 22)},$,'Ring',$,$,${$(68)},${$(57)},$,$);`,
    ...at(80, x + 90, 0, 6), `${$(23)}=IFCWALL(${guid(base + 23)},$,'Up',$,$,${$(82)},${$(45)},$,$);`,
    ...(relations ? [] : related),
  ];
}

const merged = (...records: string[][]) => new File([[HEADER, ...records.flat(), END].join('\n')], 'merged.ifc', { lastModified: 1 });

/** Where the objects of a model are, whatever its units. */
const expected = ({ base, x }: Project): Record<number, WorldBox> => ({
  [base + 20]: { min: [x - 2, -0.5, 3], max: [x + 2, 0.5, 6] },
  [base + 21]: { min: [x + 28, -0.5, 3], max: [x + 32, 0.5, 6] },
  [base + 22]: { min: [x + 60, -0.5, -0.5], max: [x + 63.5, 0.5, 3] },
  [base + 23]: { min: [x + 88, -0.5, 6], max: [x + 92, 0.5, 9] },
});

const rounded = (box: WorldBox | null) => box && [...box.min, ...box.max].map(n => Math.round(n * 1000) / 1000 + 0);

async function checkModels(session: StreamedSession, models: Project[]): Promise<void> {
  const drawn = await session.drawnTiles(), tiles = new Map(session.tiles().map(tile => [tile.tileId, tile]));
  for (const model of models) {
    for (const [id, box] of Object.entries(expected(model))) {
      const where = `#${id}, in ${model.length} and ${model.angle}`;
      assert.deepEqual(rounded(await session.boxOf(Number(id))), rounded(box), `size and place of ${where}`);
      const own = [...drawn].filter(([, { productIds }]) => productIds.includes(Number(id)));
      const shared = own.length ? own : [...drawn].filter(([, tile]) => box.min.every((low, axis) => tile.min[axis]! <= low + 0.01 && tile.max[axis]! >= box.max[axis]! - 0.01));
      assert.equal(shared.length, 1, `one tile draws ${where}`);
      // The view loads a tile when the camera is near this box.
      const { min, max } = tiles.get(shared[0]![0])!;
      const centre = box.min.map((low, axis) => (low + box.max[axis]!) / 2);
      assert.ok(centre.every((c, axis) => c >= min[axis]! - 5 && c <= max[axis]! + 5), `the tile of ${where} is where it is drawn: ${JSON.stringify({ min, max })}`);
    }
    const { storeyElevations } = session.store.spatialHierarchy!;
    assert.deepEqual([model.base + 11, model.base + 12].map(id => Math.round(storeyElevations.get(id)! * 1e6) / 1e6), [3, 6], `storeys of the model in ${model.length}`);
  }
}

describe('a streamed file with projects in different units (#14634)', { skip, concurrency: false }, () => {
  const pairs: Array<[Length, Angle, Length, Angle]> = [
    ['m', 'rad', 'mm', 'rad'], ['mm', 'rad', 'm', 'rad'],
    ['m', 'deg', 'm', 'rad'], ['m', 'rad', 'm', 'deg'],
    ['m', 'deg', 'mm', 'rad'], ['mm', 'rad', 'm', 'deg'],
  ];
  for (const [length, angle, length2, angle2] of pairs) {
    it(`draws ${length}/${angle} and then ${length2}/${angle2} each in its own, also from the saved index`, async () => {
      const models: Project[] = [{ base: 1000, length, angle, x: 0 }, { base: 2000, length: length2, angle: angle2, x: 200 }];
      const file = merged(...models.map(project)), opfs = new MemoryOpfs();
      for (const warm of [false, true]) {
        await withStreamed(file, opfs, async session => {
          assert.equal(session.warm, warm, 'the second time, the saved index serves the file');
          await checkModels(session, models);
          assert.deepEqual([session.messages(), session.mixedUnits()], [[], []], 'nothing is wrong, so nothing is said');
        });
      }
    });
  }

  const metres: Project = { base: 1000, length: 'm', angle: 'rad', x: 0 }, millimetres: Project = { base: 2000, length: 'mm', angle: 'rad', x: 200 };
  const box = async (session: StreamedSession, id: number) => rounded(await session.boxOf(id));

  it('keeps both where they are on a national grid, whichever project comes first', async () => {
    for (const order of [[metres, millimetres], [millimetres, metres]]) {
      // The millimetres have the lower share of the first 256 objects, or all of them: the origin must fit either way.
      const models = order.map(model => ({ ...model, x: model.x + 2_600_000 }));
      await withStreamed(merged(...models.map(project)), new MemoryOpfs(), async session => {
        for (const model of models) {
          for (const [id, { min, max }] of Object.entries(expected(model))) {
            const drawn = await session.boxOf(Number(id));
            // The scanner keeps places as 32-bit numbers, so only the origin has to be near.
            assert.ok(drawn && [...min, ...max].every((n, i) => Math.abs([...drawn.min, ...drawn.max][i]! - n) < 0.02), `#${id}: ${JSON.stringify(drawn)}`);
          }
        }
      });
    }
  });

  it('takes the unit of an object from its project by the rules of a parsed file', async () => {
    const wall = (id: number, x: number, placed = '2045') => {
      const n = 3000 + 10 * (id - 2900);
      return [`#${n}=IFCCARTESIANPOINT((${real(x * 1000)},0.,0.));`, `#${n + 1}=IFCAXIS2PLACEMENT3D(#${n},$,$);`, `#${n + 2}=IFCLOCALPLACEMENT($,#${n + 1});`,
        `#${id}=IFCWALL(${guid(id)},$,'W',$,$,#${n + 2},#${placed},$,$);`];
    };
    const extra = [
      // Without a place, but of a type that the second project declares.
      ...wall(2901, 300), `#2801=IFCWALLTYPE(${guid(2801)},$,'T',$,$,$,$,$,$,.STANDARD.);`,
      `#2802=IFCRELDEFINESBYTYPE(${guid(2802)},$,$,$,(#2901),#2801);`, `#2803=IFCRELDECLARES(${guid(2803)},$,$,$,#2001,(#2801));`,
      // Part of an assembly, which is nested below a wall of the storey.
      ...wall(2902, 310), ...wall(2903, 320), `#2804=IFCRELAGGREGATES(${guid(2804)},$,$,$,#2903,(#2902));`, `#2805=IFCRELNESTS(${guid(2805)},$,$,$,#2020,(#2903));`,
      // In a group that serves the building.
      ...wall(2904, 330), `#2806=IFCSYSTEM(${guid(2806)},$,'S',$,$);`, `#2807=IFCRELASSIGNSTOGROUP(${guid(2807)},$,$,$,(#2904),$,#2806);`,
      `#2808=IFCRELSERVICESBUILDINGS(${guid(2808)},$,$,$,#2806,(#2010));`,
      // In both projects: the first one of the file counts.
      ...wall(2905, 0.34), `#2809=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(2809)},$,$,$,(#2905),#2011);`, `#2810=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(2810)},$,$,$,(#2905),#1011);`,
      // No relation names it: the first project, as in a parsed file, although its number is among those of the second.
      ...wall(2906, 0.35),
      // The shape of an object of the first project, read in the units of the second.
      ...wall(2907, 2, '1050'), `#2811=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(2811)},$,$,$,(#2907),#2011);`,
    ];
    const opfs = new MemoryOpfs(), file = merged(project(metres), project(millimetres), extra);
    for (const warm of [false, true]) {
      await withStreamed(file, opfs, async session => {
        assert.equal(session.warm, warm);
        for (const [id, x] of [[2901, 300], [2902, 310], [2903, 320], [2904, 330]] as const) {
          assert.deepEqual(await box(session, id), [x - 2, -0.5, 0, x + 2, 0.5, 3], `#${id} is in millimetres`);
        }
        for (const [id, x] of [[2905, 340], [2906, 350]] as const) {
          assert.deepEqual(await box(session, id), [x - 2000, -500, 0, x + 2000, 500, 3000], `#${id} is in metres`);
        }
        assert.deepEqual(await box(session, 2907), [1.998, -0.001, 0, 2.002, 0.001, 0.003], 'one shape in two units is two shapes');
        assert.deepEqual(await box(session, 1021), [28, -0.5, 3, 32, 0.5, 6], 'and the first one keeps its size');
      });
    }
  });

  it('scans a file again when its saved index is from before, and then shows the right unit', async () => {
    const file = merged(project(metres), project(millimetres)), opfs = new MemoryOpfs();
    await withStreamed(file, opfs, async session => { assert.equal(session.warm, false); });
    const [name, saved] = [...opfs.files].find(([, bytes]) => new TextDecoder().decode(bytes).includes('"tileRing"'))!;
    const manifest = JSON.parse(new TextDecoder().decode(saved)) as Record<string, unknown>;
    // Version 12 has one unit for the whole file, and its tiles are in it.
    delete manifest.projectUnits;
    opfs.files.set(name, new TextEncoder().encode(JSON.stringify({ ...manifest, version: 12 })));
    await withStreamed(file, opfs, async session => {
      assert.equal(session.warm, false, 'the index of version 12 is not served');
      await checkModels(session, [metres, millimetres]);
    });
  });

  it('names only the project whose unit cannot be read', async () => {
    const models: Project[] = [metres, { base: 3000, length: 'paces', angle: 'rad', x: 400 }, millimetres];
    const opfs = new MemoryOpfs(), file = merged(...models.map(project));
    for (const warm of [false, true]) {
      await withStreamed(file, opfs, async session => {
        assert.equal(session.warm, warm);
        // The one in paces is drawn as before, in the unit of the first project.
        await checkModels(session, models);
        assert.deepEqual(session.messages(), [
          '"merged.ifc" holds projects in different units, and the length unit of at least one of them cannot be read. The 3D view draws that project in m, so its objects can have the wrong size and position. All other projects are drawn in their own unit.',
        ]);
      });
    }
  });

  it('does not take the size of a unit from its name when the normal loader refuses it', async () => {
    const models: Project[] = [metres, { base: 3000, length: 'paces', angle: 'rad', x: 400 }];
    const second = project(models[1]!).flatMap(record => !record.startsWith('#3003=') ? [record] : [
      "#3003=IFCCONVERSIONBASEDUNIT(#3007,.LENGTHUNIT.,'US SURVEY FOOT',#3090);", '#3090=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.),#3091);', '#3091=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);']);
    await withStreamed(merged(project(metres), second, project(millimetres)), new MemoryOpfs(), async session => {
      await checkModels(session, models);
      assert.match(session.messages().join(), /the length unit of at least one of them cannot be read\. The 3D view draws that project in m,/);
    });
  });

  it('puts a storey that no relation names in the unit of the first project, like an object', async () => {
    const storey = "#2015=IFCBUILDINGSTOREY('0000000000000000002015',$,'Alone',$,$,$,$,$,.ELEMENT.,7.);";
    const opfs = new MemoryOpfs(), file = merged(project(metres), project(millimetres), [storey]);
    for (const warm of [false, true]) {
      await withStreamed(file, opfs, async session => {
        assert.equal(session.warm, warm);
        const { storeyElevations } = session.store.spatialHierarchy!;
        assert.deepEqual([1011, 2011, 2015].map(id => storeyElevations.get(id)), [3, 3, 7]);
      });
    }
  });

  it('names a project whose unit cannot be read behind more storeys than the tree shows', async () => {
    const storeys = Array.from({ length: 16_500 }, (_, i) => `#${10_000 + i}=IFCBUILDINGSTOREY('s',$,'S',$,$,$,$,$,.ELEMENT.,1.);`);
    const opfs = new MemoryOpfs(), file = merged(project(metres), project(millimetres), storeys, project({ base: 90_000, length: 'paces', angle: 'rad', x: 400 }));
    for (const warm of [false, true]) {
      await withStreamed(file, opfs, async session => {
        assert.equal(session.warm, warm);
        assert.match(session.messages().join(), /the length unit of at least one of them cannot be read/);
      });
    }
  });

  it('reads a project without a length unit in the one of the first project', async () => {
    const models: Project[] = [millimetres, { base: 3000, length: 'none', written: 0.001, angle: 'rad', x: 400 }, metres];
    await withStreamed(merged(...models.map(project)), new MemoryOpfs(), async session => {
      await checkModels(session, models);
      assert.deepEqual(session.messages(), []);
    });
  });

  it('scans a file only once when it has one project, or projects in one unit', async () => {
    const other: Project = { ...metres, base: 3000, x: 200 };
    for (const models of [[metres], [millimetres], [metres, other]]) {
      const file = merged(...models.map(project)), reads: string[] = [], slice = file.slice.bind(file);
      Object.defineProperty(file, 'slice', { value: (start = 0, end = file.size) => { if (start === 0 && end === file.size) reads.push('all'); return slice(start, end); } });
      await withStreamed(file, new MemoryOpfs(), async session => {
        assert.deepEqual(session.scannerReplies, ['scanComplete'], 'no second scan');
        if (models.length === 1) assert.deepEqual(reads, ['all', 'all'], 'once to look at the start, once to index it');
        await checkModels(session, models);
        assert.deepEqual(session.messages(), []);
      });
    }
  });

  it('draws everything in one unit and says so when there are more projects than it tells apart', async () => {
    const more = Array.from({ length: 4100 }, (_, i) => `#${100_000 + i}=IFCPROJECT('p',$,'P',$,$,$,$,(#1006),#1002);`);
    await withStreamed(merged(project(metres), project(millimetres), more), new MemoryOpfs(), async session => {
      assert.deepEqual(session.scannerReplies, ['scanComplete']);
      assert.deepEqual(await box(session, 1020), [-2, -0.5, 3, 2, 0.5, 6]);
      assert.deepEqual(await box(session, 2020), [198_000, -500, 3000, 202_000, 500, 6000], 'as before');
      assert.match(session.messages().join(), /in different length units \(m, mm\)\. The 3D view draws everything in one unit \(m\)/);
    });
  });

  it('puts objects whose place is only in their coordinates where they belong', async () => {
    // As in a city model: every object is placed at the origin.
    const city = ({ base, length, x }: Project) => Array.from({ length: 12 }, (_, i) => {
      const id = base + 500 + 10 * i, L = (n: number) => real(length === 'mm' ? n * 1000 : n), at = x + 40 * i;
      const corners = [[at, 0, 0], [at + 8, 0, 0], [at, 8, 0], [at, 0, 8]].map(p => `(${p.map(L).join()})`).join();
      return [`#${id}=IFCCARTESIANPOINTLIST3D((${corners}));`, `#${id + 1}=IFCTRIANGULATEDFACESET(#${id},$,.T.,((1,3,2),(1,2,4),(2,3,4),(1,4,3)),$);`,
        `#${id + 2}=IFCSHAPEREPRESENTATION(#${base + 6},'Body','Tessellation',(#${id + 1}));`, `#${id + 3}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${id + 2}));`,
        `#${id + 4}=IFCBUILDINGELEMENTPROXY(${guid(id + 4)},$,'House',$,$,#${base + 32},#${id + 3},$,$);`,
        `#${id + 5}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(id + 5)},$,$,$,(#${id + 4}),#${base + 11});`];
    }).flat();
    const models: Project[] = [{ ...metres, x: 1000 }, { ...millimetres, x: 3000 }];
    /** The tiles and what is drawn in each, to the millimetre. */
    const tilesOf = (written: Project[]) => withStreamed(merged(...written.flatMap(model => [project(model), city(model)])), new MemoryOpfs(), async session => {
      for (const { base, x } of written) {
        for (let i = 0; i < 12; i++) assert.deepEqual(await box(session, base + 504 + 10 * i), [x + 40 * i, 0, 0, x + 40 * i + 8, 8, 8]);
      }
      const drawn = await session.drawnTiles();
      return session.tiles().map(tile => {
        const { productIds, ...bounds } = drawn.get(tile.tileId)!;
        return { products: tile.productCount, tile: rounded(tile), drawn: rounded(bounds), ids: [...new Set(productIds)].sort((a, b) => a - b) };
      });
    });
    // The same buildings in metres throughout are the measure: they never needed a conversion.
    assert.deepEqual(await tilesOf(models), await tilesOf(models.map(model => ({ ...model, length: 'm' }))));
  });

  it('uses the last definition of a repeated record, in the unit of its project', async () => {
    // The unit of the second project and the place of its first wall are both defined twice.
    const again = ['#2003=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);', '#2060=IFCCARTESIANPOINT((500000.,0.,3000.));'];
    const before = project(millimetres).map(record => record.startsWith('#2003=') ? '#2003=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);' : record);
    await withStreamed(merged(project(metres), before, again), new MemoryOpfs(), async session => {
      assert.deepEqual(await box(session, 2020), [498, -0.5, 3, 502, 0.5, 6]);
      assert.deepEqual(await box(session, 2023), [288, -0.5, 6, 292, 0.5, 9]);
      assert.deepEqual(await box(session, 1020), [-2, -0.5, 3, 2, 0.5, 6]);
      assert.deepEqual(session.messages(), []);
    });
  });

  describe('larger than what is read first', () => {
    /** Records that belong to nothing, longer than the start or the end that the first look reads. */
    const filler = (from: number, mebibytes: number) => {
      const lines: string[] = [];
      for (let id = from, bytes = 0; bytes < mebibytes * 1024 * 1024; id++) {
        const line = `#${id}=IFCPROPERTYSINGLEVALUE('${'x'.repeat(1000)}',$,$,$);`;
        lines.push(line);
        bytes += line.length + 1;
      }
      return lines;
    };

    const all = [-2, -0.5, -0.5, 292, 0.5, 9], onlyFirst = [-2, -0.5, -0.5, 92, 0.5, 9];
    /** The records of the second model whose number ends in one of `parts` stand apart, as some programs write them. */
    const apart = (parts: number[]) => {
      const records = project(millimetres), moved = (record: string) => parts.some(part => record.startsWith(`#${2000 + part}=`));
      return [records.filter(record => !moved(record)), records.filter(moved)] as const;
    };
    const firstPictureOf = (...records: string[][]) => withStreamed(merged(...records), new MemoryOpfs(), async session => {
      await checkModels(session, [metres, millimetres]);
      return rounded(session.preview);
    });

    it('shows no object of unknown size first, and all of them in the end', async () => {
      const models = [metres, millimetres].map(model => ({ ...model, relations: [] as string[] }));
      const objects = models.map(project), relations = models.flatMap(model => model.relations);
      assert.equal(await firstPictureOf(...objects, filler(1_000_000, 17), relations, filler(2_000_000, 5)), null,
        'neither the start nor the end tells to which project an object belongs');
      const { scoutFile } = await import('@/lib/unbounded/unbounded-file-scan.js');
      const scout = await scoutFile(merged(...objects, filler(1_000_000, 17), relations, filler(2_000_000, 5)));
      assert.ok(Math.max(...scout.window0BoundsMax) < 300, `the camera does not go to a wrong place either: ${scout.window0BoundsMax.join()}`);
      assert.deepEqual(await firstPictureOf(...objects, filler(1_000_000, 21), relations), all, 'the end tells it');
    });

    it('knows first of a project or its units that only the end of the file holds', async () => {
      for (const parts of [[1, 2, 3, 4], [2, 3, 4], [3]]) {
        const [objects, rest] = apart(parts);
        assert.deepEqual(await firstPictureOf(project(metres), objects, filler(1_000_000, 21), rest), all, `records ${parts.join()} at the end`);
      }
    });

    it('leaves the objects out of the first picture whose units stand in the middle', async () => {
      for (const parts of [[2, 3, 4], [3]]) {
        const [objects, rest] = apart(parts);
        assert.deepEqual(await firstPictureOf(project(metres), objects, filler(1_000_000, 17), rest, filler(2_000_000, 5)), onlyFirst, `records ${parts.join()} in the middle`);
      }
    });

    it('reads the end of the file only once before it scans', async () => {
      const file = merged(project(metres), project(millimetres), filler(1_000_000, 21)), slice = file.slice.bind(file), ends: number[] = [];
      Object.defineProperty(file, 'slice', { value: (start = 0, end = file.size) => { if (end === file.size) ends.push(file.size - start); return slice(start, end); } });
      await withStreamed(file, new MemoryOpfs(), async () => {});
      assert.equal(ends.filter(length => length === 4 * 1024 * 1024 + 3).length, 1);
    });

    it('refuses a file whose first project has no usable length unit, wherever that project stands', async () => {
      const first = project({ ...metres, length: 'paces' }), second = project(millimetres);
      const refusals: string[] = [];
      for (const records of [[first, second], [first, second, filler(1_000_000, 21)], [filler(1_000_000, 17), first, filler(2_000_000, 5), second]]) {
        await assert.rejects(withStreamed(merged(...records), new MemoryOpfs(), async () => {}), (error: Error) => { refusals.push(error.message); return true; });
      }
      assert.equal(new Set(refusals).size, 1, refusals.join('\n'));
    });

    it('draws a first picture of the objects that the start can tell, in their own units', async () => {
      await withStreamed(merged(project(millimetres), project(metres), filler(1_000_000, 17)), new MemoryOpfs(), async session => {
        assert.ok(session.preview);
        assert.deepEqual(rounded(session.preview), [-2, -0.5, -0.5, 292, 0.5, 9]);
      });
    });

    it('reads the first project even when it stands where the first look does not reach', async () => {
      const models = [metres, millimetres];
      await withStreamed(merged(filler(1_000_000, 17), project(metres), filler(2_000_000, 5), project(millimetres)), new MemoryOpfs(), async session => {
        await checkModels(session, models);
        assert.deepEqual(session.messages(), []);
      });
    });
  });
});
