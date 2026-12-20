#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deterministic dense MEP + heavy-instancing synthetic IFC4 generator for
 * clash detection benchmarking (~1 GB, ~130k elements, ~19M triangles,
 * ~360k broad-phase candidate pairs, ~69% GPU-instanced via IfcRepresentationMap).
 *
 * Usage:
 *   node scripts/perf/gen-clash-bench-ifc.mjs OUT.ifc [--bays 10000] [--target-mb 1024] [--psets-per-flat 2] [--seed 42]
 */

import { closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { isMainEntry } from '../lib/is-main-entry.mjs';
import { guid, prng, real } from './gen-dense-ifc.mjs';
import { aabbOf, boxesOverlap, emitTfs, subdividedBox, tubeMesh } from './clash-bench-meshes.mjs';

const PROTO_SPECS = [
  { type: 'IFCPIPESEGMENT', name: 'HW_Pipe', mesh: () => tubeMesh([0.58, 0.88, 2.72], [5.25, 5.55, 2.88], 0.08, 12, 4) },
  { type: 'IFCPIPESEGMENT', name: 'CW_Pipe', mesh: () => tubeMesh([1.45, 0.55, 2.72], [5.55, 4.65, 2.88], 0.08, 12, 4) },
  { type: 'IFCPIPEFITTING', name: 'Pipe_Elbow', mesh: () => tubeMesh([0.58, 1.48, 2.72], [4.65, 5.55, 2.88], 0.08, 14, 4) },
  { type: 'IFCDUCTSEGMENT', name: 'Branch_Duct', mesh: () => tubeMesh([0.60, 5.40, 2.56], [5.40, 0.60, 2.56], 0.10, 12, 4) },
  { type: 'IFCDUCTFITTING', name: 'Duct_Transition', mesh: () => tubeMesh([2.05, 0.55, 2.72], [5.55, 4.05, 2.88], 0.09, 12, 4) },
  { type: 'IFCCABLECARRIERSEGMENT', name: 'Cable_Tray_A', mesh: () => tubeMesh([0.58, 2.08, 2.72], [4.05, 5.55, 2.88], 0.08, 10, 4) },
  { type: 'IFCCABLECARRIERSEGMENT', name: 'Cable_Tray_B', mesh: () => tubeMesh([2.65, 0.55, 2.72], [5.55, 3.45, 2.88], 0.08, 10, 4) },
  { type: 'IFCFLOWTERMINAL', name: 'Sprinkler_Rail', mesh: () => tubeMesh([0.58, 2.68, 2.72], [3.45, 5.55, 2.88], 0.07, 12, 4) },
  { type: 'IFCCOLUMN', name: 'Column', mesh: () => tubeMesh([0.35, 0.35, 0.36], [0.35, 0.35, 3.45], 0.14, 10, 4) },
];

export function generateClashBenchIfc(sink, options = {}) {
  const bays = options.bays ?? 10000;
  const seed = options.seed ?? 42;
  const psetsPerFlat = options.psetsPerFlat ?? 0;
  const padBytesPerBay = options.padBytesPerBay ?? 0;
  const rand = prng(seed);
  const BAY_X = 6.0, BAY_Y = 6.0, BAY_Z = 4.0, GRID_X = 25, GRID_Y = 20;

  let id = 0, bytes = 0, g = 0;
  const raw = (s) => { bytes += s.length; sink(s); };
  const rec = (body) => { raw(`#${++id}=${body};\n`); return id; };
  const gid = () => guid(++g);

  raw(
    `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n`
    + `FILE_NAME('mep-dense-clash.ifc','2026-12-10T00:00:00',('ifc-lite'),('ifc-lite'),'gen-clash-bench-ifc','gen-clash-bench-ifc','');\n`
    + `FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n`,
  );

  const person = rec("IFCPERSON($,$,'bench',$,$,$,$,$)");
  const org = rec("IFCORGANIZATION($,'bench',$,$,$)");
  const po = rec(`IFCPERSONANDORGANIZATION(#${person},#${org},$)`);
  const app = rec(`IFCAPPLICATION(#${org},'1','gen-clash-bench-ifc','gen-clash-bench-ifc')`);
  const oh = rec(`IFCOWNERHISTORY(#${po},#${app},$,.NOCHANGE.,$,$,$,0)`);
  const origin = rec('IFCCARTESIANPOINT((0.,0.,0.))');
  const zdir = rec('IFCDIRECTION((0.,0.,1.))');
  const xdir = rec('IFCDIRECTION((1.,0.,0.))');
  const ax = rec(`IFCAXIS2PLACEMENT3D(#${origin},#${zdir},#${xdir})`);
  const ctx = rec(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#${ax},$)`);
  const body = rec(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#${ctx},$,.MODEL_VIEW.,$)`);
  const lu = rec('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)');
  const au = rec('IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)');
  const units = rec(`IFCUNITASSIGNMENT((#${lu},#${au}))`);
  const proj = rec(`IFCPROJECT('${gid()}',#${oh},'MEP Dense Clash Bench',$,$,$,$,(#${ctx}),#${units})`);
  const sp = rec(`IFCLOCALPLACEMENT($,#${ax})`);
  const site = rec(`IFCSITE('${gid()}',#${oh},'Site',$,$,#${sp},$,$,.ELEMENT.,$,$,$,$,$)`);
  const bp = rec(`IFCLOCALPLACEMENT(#${sp},#${ax})`);
  const bldg = rec(`IFCBUILDING('${gid()}',#${oh},'Building',$,$,#${bp},$,$,.ELEMENT.,$,$,$)`);
  rec(`IFCRELAGGREGATES('${gid()}',#${oh},$,$,#${proj},(#${site}))`);
  rec(`IFCRELAGGREGATES('${gid()}',#${oh},$,$,#${site},(#${bldg}))`);
  const identOp = rec(`IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#${origin},1.,$)`);

  const protos = PROTO_SPECS.map((spec) => {
    const mesh = spec.mesh();
    const item = emitTfs(rec, mesh.pts, mesh.tris);
    const rep = rec(`IFCSHAPEREPRESENTATION(#${body},'Body','Tessellation',(#${item}))`);
    const mapId = rec(`IFCREPRESENTATIONMAP(#${ax},#${rep})`);
    return { type: spec.type, name: spec.name, mapId, triCount: mesh.tris.length, localBox: aabbOf(mesh.pts) };
  });

  const storeyCount = Math.max(1, Math.ceil(bays / (GRID_X * GRID_Y)));
  const storeys = [];
  for (let s = 0; s < storeyCount; s++) {
    const elev = s * BAY_Z;
    const pt = rec(`IFCCARTESIANPOINT((0.,0.,${real(elev)}))`);
    const sax = rec(`IFCAXIS2PLACEMENT3D(#${pt},$,$)`);
    const stp = rec(`IFCLOCALPLACEMENT(#${bp},#${sax})`);
    const st = rec(`IFCBUILDINGSTOREY('${gid()}',#${oh},'Level ${s}',$,$,#${stp},$,$,.ELEMENT.,${real(elev)})`);
    storeys.push({ id: st, pl: stp, elev, members: [] });
  }
  rec(`IFCRELAGGREGATES('${gid()}',#${oh},$,$,#${bldg},(${storeys.map((s) => `#${s.id}`).join(',')}))`);

  let flatElements = 0, instancedElements = 0, duplicateElements = 0;
  let flatTriangles = 0, instancedTriangles = 0, sampleBayBroadPairs = 0;

  for (let bay = 0; bay < bays; bay++) {
    const sIdx = Math.floor(bay / (GRID_X * GRID_Y));
    const inStorey = bay % (GRID_X * GRID_Y);
    const bx = inStorey % GRID_X, by = Math.floor(inStorey / GRID_X);
    const ox = bx * BAY_X, oy = by * BAY_Y;
    const storey = storeys[sIdx];
    const bayBoxes = bay === 0 ? [] : null;

    const placeAt = (dx, dy, dz) => {
      const p = rec(`IFCCARTESIANPOINT((${real(ox + dx)},${real(oy + dy)},${real(dz)}))`);
      const a = rec(`IFCAXIS2PLACEMENT3D(#${p},$,$)`);
      return rec(`IFCLOCALPLACEMENT(#${storey.pl},#${a})`);
    };

    const emitFlat = (ifcType, name, mesh) => {
      const pl = placeAt(0, 0, 0);
      const item = emitTfs(rec, mesh.pts, mesh.tris);
      const rep = rec(`IFCSHAPEREPRESENTATION(#${body},'Body','Tessellation',(#${item}))`);
      const pds = rec(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${rep}))`);
      const el = rec(`${ifcType}('${gid()}',#${oh},'${name}_${bay}',$,$,#${pl},#${pds},$,$)`);
      storey.members.push(el);
      flatElements++;
      flatTriangles += mesh.tris.length;
      if (bayBoxes) bayBoxes.push(aabbOf(mesh.pts, ox, oy, 0));
      if (psetsPerFlat > 0) {
        const vals = [];
        for (let k = 0; k < psetsPerFlat; k++) {
          vals.push(rec(`IFCPROPERTYSINGLEVALUE('CoordinationProp_${k}',$,IFCLABEL('Bay_${bx}_${by}_L${sIdx}_${ifcType}_Spec_${k}_RevA_CoordinationZone_${bay}'),$)`));
        }
        const ps = rec(`IFCPROPERTYSET('${gid()}',#${oh},'Pset_Coordination_${bay}',$,(${vals.map((v) => `#${v}`).join(',')}))`);
        rec(`IFCRELDEFINESBYPROPERTIES('${gid()}',#${oh},$,$,(#${el}),#${ps})`);
      }
    };

    const emitInstanced = (proto, tagSuffix, dx, dz) => {
      const pl = placeAt(dx, 0, dz);
      const mi = rec(`IFCMAPPEDITEM(#${proto.mapId},#${identOp})`);
      const rep = rec(`IFCSHAPEREPRESENTATION(#${body},'Body','MappedRepresentation',(#${mi}))`);
      const pds = rec(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${rep}))`);
      const el = rec(`${proto.type}('${gid()}',#${oh},'${proto.name}_${bay}${tagSuffix}',$,$,#${pl},#${pds},$${proto.type === 'IFCFLOWTERMINAL' ? '' : ',$'})`);
      storey.members.push(el);
      instancedElements++;
      instancedTriangles += proto.triCount;
      if (bayBoxes) {
        const lb = proto.localBox;
        bayBoxes.push([lb[0] + ox + dx, lb[1] + oy, lb[2] + dz, lb[3] + ox + dx, lb[4] + oy, lb[5] + dz]);
      }
    };

    emitFlat('IFCBEAM', 'Beam', subdividedBox(0.55, 2.85, 3.00, 5.80, 3.15, 3.45, 28, 0.002, rand));
    emitFlat('IFCWALL', 'Wall', subdividedBox(0.18, 0.75, 0.25, 0.38, 5.75, 2.95, 28, 0.002, rand));
    const ductZ = (bay % 4 === 0) ? 2.98 : 2.80;
    emitFlat('IFCDUCTSEGMENT', 'MainDuct', tubeMesh([0.85, 0.55, ductZ - 0.06], [5.55, 5.25, ductZ + 0.06], 0.12, 16, 6, 0.004, rand));
    emitFlat('IFCSLAB', 'Slab', subdividedBox(0.15, 0.15, 0.00, 5.85, 5.85, 0.20, 26, 0.002, rand));

    for (let pi = 0; pi < protos.length; pi++) {
      let dx = 0, dz = 0;
      if (pi === 0 && bay % 4 === 1) dz = 0.22;
      else if (pi === 3 && bay % 4 === 2) dz = 0.24;
      else if (pi === 5 && bay % 4 === 3) dx = 0.58;
      else if (pi === 6 && bay % 5 === 0) dz = 0.22;
      else if (pi === 7 && bay % 5 === 1) dx = 0.56;
      emitInstanced(protos[pi], '', dx, dz);
    }

    if (bay % 20 === 0) {
      emitInstanced(protos[7], '_Dup', (bay % 40 === 0) ? 0.0004 : 0.004, 0);
      duplicateElements++;
    }

    if (padBytesPerBay > 0 && storey.members.length > 0) {
      const targetEl = storey.members[storey.members.length - 1];
      const vals = [];
      for (let emitted = 0, k = 0; emitted < padBytesPerBay; k++) {
        const before = bytes;
        vals.push(rec(`IFCPROPERTYSINGLEVALUE('CoordAttr_${k}',$,IFCLABEL('Zone_${bx}_${by}_L${sIdx}_System_MEP_HVAC_STR_ELEC_Spec_RevA_Bay_${bay}_Item_${k}'),$)`));
        emitted += bytes - before;
      }
      const ps = rec(`IFCPROPERTYSET('${gid()}',#${oh},'Pset_BayCoordination_${bay}',$,(${vals.map((v) => `#${v}`).join(',')}))`);
      rec(`IFCRELDEFINESBYPROPERTIES('${gid()}',#${oh},$,$,(#${targetEl}),#${ps})`);
    }

    if (storey.members.length >= 4000) {
      rec(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${gid()}',#${oh},$,$,(${storey.members.map((e) => `#${e}`).join(',')}),#${storey.id})`);
      storey.members.length = 0;
    }
  if (bayBoxes) {
      for (let i = 0; i < bayBoxes.length; i++) for (let j = i + 1; j < bayBoxes.length; j++) if (boxesOverlap(bayBoxes[i], bayBoxes[j], 0.002)) sampleBayBroadPairs++;
    }
  }
  for (const storey of storeys) if (storey.members.length > 0) rec(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${gid()}',#${oh},$,$,(${storey.members.map((e) => `#${e}`).join(',')}),#${storey.id})`);
  raw('ENDSEC;\nEND-ISO-10303-21;\n');
  return {
    bays, storeys: storeyCount, totalElements: flatElements + instancedElements, flatElements, instancedElements, duplicateElements,
    prototypes: protos.length, totalTriangles: flatTriangles + instancedTriangles, flatTriangles, instancedTriangles,
    estBroadPhasePairs: sampleBayBroadPairs * bays, sampleBayBroadPairs, entities: id, bytes, sizeMiB: +(bytes / (2 ** 20)).toFixed(2),
  };
}

export function writeClashBenchIfc(out, options = {}) {
  mkdirSync(dirname(out), { recursive: true });
  if (existsSync(out) && statSync(out).isDirectory()) throw new Error(`${out} is a directory`);
  const tmp = `${out}.tmp`, fd = openSync(tmp, 'w');
  let buf = [], len = 0, open = true;
  const close = () => { if (open) { open = false; closeSync(fd); } };
  const flush = () => {
    if (!len) return;
    const data = Buffer.from(buf.join(''), 'latin1');
    for (let off = 0; off < data.length;) off += writeSync(fd, data, off, data.length - off);
    buf = []; len = 0;
  };
  try {
    const stats = generateClashBenchIfc((s) => { buf.push(s); len += s.length; if (len >= 1 << 22) flush(); }, options);
    flush(); close(); renameSync(tmp, out);
    return { out, ...stats };
  } catch (err) { close(); rmSync(tmp, { force: true }); throw err; }
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { bays: { type: 'string' }, seed: { type: 'string' }, 'psets-per-flat': { type: 'string' }, 'target-mb': { type: 'string' } },
  });
  const out = positionals[0];
  if (!out) {
    console.error('Usage: node scripts/perf/gen-clash-bench-ifc.mjs OUT.ifc [--bays 10000] [--target-mb 1024] [--psets-per-flat 2] [--seed 42]');
    process.exit(2);
  }
  const bays = values.bays ? Number(values.bays) : 10000;
  const seed = values.seed ? Number(values.seed) : 42;
  const psetsPerFlat = values['psets-per-flat'] ? Number(values['psets-per-flat']) : 2;
  const targetMb = values['target-mb'] ? Number(values['target-mb']) : null;

  let padBytesPerBay = 0;
  if (targetMb !== null && bays > 0) {
    const sampleBays = Math.min(bays, 20);
    const probe = generateClashBenchIfc(() => {}, { bays: sampleBays, seed, psetsPerFlat, padBytesPerBay: 0 });
    const estTotal = (probe.bytes / sampleBays) * bays;
    if (estTotal < targetMb * 1e6) padBytesPerBay = Math.ceil((targetMb * 1e6 - estTotal) / bays);
  }

  const t0 = Date.now();
  const stats = writeClashBenchIfc(out, { bays, seed, psetsPerFlat, padBytesPerBay });
  console.log(JSON.stringify({ ...stats, genSeconds: +((Date.now() - t0) / 1000).toFixed(2) }));
}

if (isMainEntry(import.meta.url)) main();
