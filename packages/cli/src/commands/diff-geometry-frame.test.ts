/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `diff --geometry`, `git-diff` and `git-merge` mesh the files they compare in
 * one frame (follow-up to #4956). The engine takes a file's offset from its own
 * elements, so one added element moves it, and a coordinate on half a
 * millimetre then falls on the other side of the 1 mm hash grid.
 */

import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runGitDiff, runGitMerge } from '../git/index.js';
import { runGeometryPass } from './diff-geometry.js';
import { guid } from './diff-test-helpers.js';

const WASM_AVAILABLE = existsSync(fileURLToPath(new URL('../../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url)));

/** An engine that finds its own offset in every file, and notes the frame of each batch call. */
function engine(fromSource: boolean) {
  const frames: unknown[] = [];
  const batch = (_jobs: Uint32Array, _scale: number, ...frame: unknown[]) => {
    frames.push(frame.slice(0, 4));
    return { geometryHashIds: new Uint32Array(), geometryHashValues: new BigUint64Array(), free: () => undefined };
  };
  const api = {
    buildPrePassOnce: () => ({
      totalJobs: 1, jobs: Uint32Array.of(7, 0, 1), unitScale: 1, rtcOffset: Float64Array.of(1e6, 2e6, 3), needsShift: true,
    }),
    clearPrePassCache: () => undefined,
    ...(fromSource
      ? { setSourceBytes: () => undefined, processGeometryBatchFromSource: batch }
      : { processGeometryBatch: (_bytes: Uint8Array, jobs: Uint32Array, scale: number, ...rest: unknown[]) => batch(jobs, scale, ...rest) }),
  };
  return { api: api as unknown as Parameters<typeof runGeometryPass>[0], frames };
}

describe.each([['from the installed source', true], ['with the bytes', false]])('runGeometryPass %s', (_name, fromSource) => {
  it('meshes in the frame it is given instead of the one it detects', () => {
    const { api, frames } = engine(fromSource);
    runGeometryPass(api, new Uint8Array(1), { rtcOffset: [4e6, 5e6, 6], needsShift: true });
    expect(frames).toEqual([[4e6, 5e6, 6, true]]);
  });

  it('meshes in the detected frame when it is given none', () => {
    const { api, frames } = engine(fromSource);
    runGeometryPass(api, new Uint8Array(1));
    expect(frames).toEqual([[1e6, 2e6, 3, true]]);
  });
});

type Place = readonly [number, number, number];
interface Wall { readonly tag: string; readonly name: string; readonly at: Place }

/** Places near the origin whose coordinates end on half a millimetre. */
const NEAR: readonly Place[] = [[-8.863, -8.789, 430.9], [12.548, 9.644, 431.1385], [15.6855, 12.0555, 431.155],
  [18.8225, 14.466, 431.172], [21.959, 16.877, 431.189], [28.233, 21.6995, 431.223], [31.37, 24.11, 431.2405]];
/** The same places at map coordinates. */
const MAP: readonly Place[] = NEAR.map(([x, y, z]) => [x + 2_600_000, y + 1_200_000, z]);

const walls = (places: readonly Place[], tag: string, name = 'Wall'): Wall[] =>
  places.map((at, i) => ({ tag: `${tag}${i}_`, name: `${name} ${i}`, at }));

/** Walls of 2 x 0.25 x 3 m. */
function model(all: readonly Wall[]): string {
  const records = all.map(({ tag, name, at }, i) => {
    const n = 100 + 10 * i;
    return `#${n}=IFCCARTESIANPOINT((${at.map((v) => v.toFixed(4)).join(',')}));
#${n + 1}=IFCAXIS2PLACEMENT3D(#${n},$,$);
#${n + 2}=IFCLOCALPLACEMENT($,#${n + 1});
#${n + 3}=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#54));
#${n + 4}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${n + 3}));
#${n + 5}=IFCWALL('${guid(tag)}',$,'${name}',$,$,#${n + 2},#${n + 4},$,$);
`;
  });
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('PROJ')}',$,'Proj',$,$,$,$,(#20),#30);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#50=IFCDIRECTION((0.,0.,1.));
#51=IFCCARTESIANPOINT((0.,0.));
#52=IFCAXIS2PLACEMENT2D(#51,$);
#53=IFCRECTANGLEPROFILEDEF(.AREA.,$,#52,2.,0.25);
#54=IFCEXTRUDEDAREASOLID(#53,#21,#50,3.);
${records.join('')}ENDSEC;
END-ISO-10303-21;
`;
}

describe.runIf(WASM_AVAILABLE)('files compared with the engine', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'ifc-lite-frame-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  const save = async (name: string, all: readonly Wall[]): Promise<string> => {
    const path = join(dir, `${name}.ifc`);
    await writeFile(path, model(all), 'utf-8');
    return path;
  };

  const diff = async (base: readonly Wall[], head: readonly Wall[]) => {
    const [oldPath, newPath] = [await save('old', base), await save('new', head)];
    const { geometryMode, added, deleted, modified } = await runGitDiff({ displayPath: 'm.ifc', oldPath, newPath, geometry: true });
    return { geometryMode, added: added.length, deleted: deleted.length, modified: modified.length };
  };

  const NEW: Wall = { tag: 'N', name: 'New', at: MAP[0] };

  it('reports only the added wall when it moves the offset', async () => {
    const base = walls(MAP.slice(1), 'W');
    expect(await diff(base, [NEW, ...base])).toEqual({ geometryMode: 'wasm-mesh', added: 1, deleted: 0, modified: 0 });
  });

  it.each([['added', false], ['deleted', true]])('reports only the %s walls when only one file has an offset', async (_name, swap) => {
    const small = walls(NEAR, 'W');
    const large = [...small, ...walls([...MAP, ...MAP.map(([x, y, z]): Place => [x, y, z + 10])], 'N')]; // 14 of 21, so the median is far
    expect(await (swap ? diff(large, small) : diff(small, large)))
      .toEqual({ geometryMode: 'wasm-mesh', added: swap ? 0 : 14, deleted: swap ? 14 : 0, modified: 0 });
  });

  const merge = async (base: readonly Wall[], ours: readonly Wall[], theirs: readonly Wall[]) => {
    const result = await runGitMerge({
      basePath: await save('base', base), oursPath: await save('ours', ours), theirsPath: await save('theirs', theirs),
    });
    return {
      status: result.status,
      aligned: result.contentAlignments.length,
      walls: result.mergedStep.match(/IFCWALL\(/g)?.length,
    };
  };

  // New GlobalIds and new names: only the geometry hash can pair these walls.
  it.each([['ours', false], ['theirs', true]])('git-merge pairs renamed walls when %s also adds a wall that moves the offset', async (_name, swap) => {
    const base = walls(MAP.slice(1), 'W');
    const renamed = [NEW, ...walls(MAP.slice(1), 'X', 'Renamed')];
    const other = [...base, { tag: 'O', name: 'Other', at: MAP[6] }];
    expect(await (swap ? merge(base, other, renamed) : merge(base, renamed, other)))
      .toEqual({ status: 'clean', aligned: 6, walls: 8 });
  });

  it.each([['theirs', false], ['ours', true]])('git-merge compares each side in its own frame when only %s has an offset', async (_name, swap) => {
    const base = walls(NEAR, 'W');
    const renamed = walls(NEAR, 'X', 'Renamed');
    const moved = walls(MAP, 'W');
    expect(await (swap ? merge(base, moved, renamed) : merge(base, renamed, moved)))
      .toEqual({ status: 'clean', aligned: 7, walls: 7 });
  });
});
