#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deterministic dense MEP + heavy-instancing synthetic IFC4 generator for
 * clash detection benchmarking (~1 GB, ~130k elements, ~17M triangles,
 * ~300k broad-phase candidate pairs, ~69% GPU-instanced via IfcRepresentationMap).
 *
 * Zero client or project identifiers. Pure function of CLI flags.
 * Always write multi-GB outputs to `/mnt/c/ifc-bench/clash/`, never `/dev/sdd`.
 *
 * Usage:
 *   node scripts/perf/gen-clash-bench-ifc.mjs /mnt/c/ifc-bench/clash/mep-dense-1gb.ifc [--bays 10000] [--target-mb 1024]
 */

import { closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { isMainEntry } from '../lib/is-main-entry.mjs';
import { guid, prng, real } from './gen-dense-ifc.mjs';

/** Closed box subdivided along its length into `segs` slices (4*segs + 4 tris, 4*(segs+1) verts). */
function subdividedBox(x0, y0, z0, x1, y1, z1, segs, jitterAmp, rand) {
  const pts = [];
  const tris = [];
  const j = () => (jitterAmp > 0 ? (rand() - 0.5) * jitterAmp : 0);
  for (let s = 0; s <= segs; s++) {
    const t = s / segs;
    const x = x0 + (x1 - x0) * t;
    pts.push(
      [x, y0 + j(), z0 + j()],
      [x, y1 + j(), z0 + j()],
      [x, y1 + j(), z1 + j()],
      [x, y0 + j(), z1 + j()],
    );
  }
  // Start cap (x = x0)
  tris.push([0, 2, 1], [0, 3, 2]);
  for (let s = 0; s < segs; s++) {
    const a = s * 4;
    const b = (s + 1) * 4;
    for (let k = 0; k < 4; k++) {
      const kn = (k + 1) & 3;
      tris.push([a + k, b + k, b + kn], [a + k, b + kn, a + kn]);
    }
  }
  // End cap (x = x1)
  const last = segs * 4;
  tris.push([last, last + 1, last + 2], [last, last + 2, last + 3]);
  return { pts, tris };
}

/** Closed circular tube between p0 and p1 with `radial` sides and `rings` length segments. */
function tubeMesh(p0, p1, radius, radial, rings, jitterAmp = 0, rand = null) {
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  const ax = dx / len, ay = dy / len, az = dz / len;
  // Orthogonal frame (u, v) perpendicular to axis a
  const ref = Math.abs(az) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  let ux = ay * ref[2] - az * ref[1];
  let uy = az * ref[0] - ax * ref[2];
  let uz = ax * ref[1] - ay * ref[0];
  const ulen = Math.hypot(ux, uy, uz) || 1;
  ux /= ulen; uy /= ulen; uz /= ulen;
  const vx = ay * uz - az * uy;
  const vy = az * ux - ax * uz;
  const vz = ax * uy - ay * ux;

  const pts = [p0.slice()]; // index 0 = start cap center
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const cx = p0[0] + dx * t, cy = p0[1] + dy * t, cz = p0[2] + dz * t;
    for (let k = 0; k < radial; k++) {
      const ang = (2 * Math.PI * k) / radial;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const rad = radius * (1 + (jitterAmp && rand ? (rand() - 0.5) * jitterAmp : 0));
      pts.push([
        cx + rad * (ca * ux + sa * vx),
        cy + rad * (ca * uy + sa * vy),
        cz + rad * (ca * uz + sa * vz),
      ]);
    }
  }
  const endCenter = pts.length;
  pts.push(p1.slice());

  const ringIdx = (r, k) => 1 + r * radial + (k % radial);
  const tris = [];
  for (let k = 0; k < radial; k++) {
    tris.push([0, ringIdx(0, k + 1), ringIdx(0, k)]);
  }
  for (let r = 0; r < rings; r++) {
    for (let k = 0; k < radial; k++) {
      const a = ringIdx(r, k), b = ringIdx(r, k + 1);
      const c = ringIdx(r + 1, k), d = ringIdx(r + 1, k + 1);
      tris.push([a, b, d], [a, d, c]);
    }
  }
  for (let k = 0; k < radial; k++) {
    tris.push([endCenter, ringIdx(rings, k), ringIdx(rings, k + 1)]);
  }
  return { pts, tris };
}

function aabbOf(pts, tx = 0, ty = 0, tz = 0) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const [x, y, z] of pts) {
    const wx = x + tx, wy = y + ty, wz = z + tz;
    if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
    if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;
  }
  return [minX, minY, minZ, maxX, maxY, maxZ];
}

function boxesOverlap(a, b, margin = 0.002) {
  return (
    a[0] <= b[3] + margin && a[3] >= b[0] - margin &&
    a[1] <= b[4] + margin && a[4] >= b[1] - margin &&
    a[2] <= b[5] + margin && a[5] >= b[2] - margin
  );
}

/** Compact STEP real with 6 decimals (matches Revit/MagiCAD exports); STEP requires the '.'. */
function real6(x) {
  let s = x.toFixed(6);
  if (s === '-0.000000') return '0.0';
  return s;
}

/** Format an IfcTriangulatedFaceSet + point list. */
function emitTfs(rec, pts, tris) {
  const pl = rec(`IFCCARTESIANPOINTLIST3D((${pts.map(([x, y, z]) => `(${real6(x)},${real6(y)},${real6(z)})`).join(',')}))`);
  return rec(`IFCTRIANGULATEDFACESET(#${pl},$,.T.,(${tris.map(([i, j, k]) => `(${i + 1},${j + 1},${k + 1})`).join(',')}),$)`);
}

export function generateClashBenchIfc(sink, options = {}) {
  const bays = options.bays ?? 10000;
  const seed = options.seed ?? 42;
  const psetsPerFlat = options.psetsPerFlat ?? 0;
  const padBytesPerBay = options.padBytesPerBay ?? 0;
  const rand = prng(seed);

  const BAY_X = 6.0, BAY_Y = 6.0, BAY_Z = 4.0;
  const GRID_X = 25, GRID_Y = 20; // 500 bays per storey -> 20 storeys for 10,000 bays

  let id = 0, bytes = 0, g = 0;
  const raw = (s) => { bytes += s.length; sink(s); };
  const rec = (body) => { raw(`#${++id}=${body};\n`); return id; };
  const gid = () => guid(++g);

  raw(
    `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n` +
    `FILE_NAME('mep-dense-clash.ifc','2026-12-10T00:00:00',('ifc-lite'),('ifc-lite'),'gen-clash-bench-ifc','gen-clash-bench-ifc','');\n` +
    `FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n`,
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

  // Shared identity mapping operator for all IfcMappedItem occurrences (per-occurrence position lives on IfcLocalPlacement).
  const identOp = rec(`IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#${origin},1.,$)`);

  // 9 GPU-instanced MEP/Structural prototypes (IfcRepresentationMap) — each occurs 10,000x!
  // Carefully designed in bay-local coordinates [0..6]x[0..6]x[0..4] so:
  // - Diagonal tubes have wide overlapping AABBs (~30 candidate pairs/bay = ~300k pairs for 10k bays)
  // - ~2-3 genuine hard clashes per bay across MEPxSTR, HVACxSTR, HVACxMEP, ELECxMEP, HVACxARCH
  // - ~27-28 broad-phase AABB overlaps per bay whose triangles do NOT intersect (true narrow-phase work)
  const protoSpecs = [
    // P0: Hot water pipe (IFCPIPESEGMENT), diagonal parallel-offset (-1, +1) -> crosses beam at (2.0, 3.0, 3.06) [MEPxSTR clash]
    { type: 'IFCPIPESEGMENT', name: 'HW_Pipe', mesh: tubeMesh([0.4, 1.4, 2.98], [4.6, 5.6, 2.98], 0.09, 12, 4) },
    // P1: Chilled water pipe (IFCPIPESEGMENT), diagonal offset (+1, -1) -> clears beam in Z, overlaps many AABBs [near-miss]
    { type: 'IFCPIPESEGMENT', name: 'CW_Pipe', mesh: tubeMesh([1.4, 0.4, 2.74], [5.6, 4.6, 2.74], 0.09, 12, 4) },
    // P2: Pipe fitting / branch loop (IFCPIPEFITTING), offset diagonal near middle -> AABB overlaps pipes/ducts/trays [near-miss]
    { type: 'IFCPIPEFITTING', name: 'Pipe_Elbow', mesh: tubeMesh([1.2, 4.8, 2.68], [4.8, 1.2, 2.68], 0.08, 14, 4) },
    // P3: Branch supply duct (IFCDUCTSEGMENT), anti-diagonal -> crosses main duct around (2.95, 2.95, 2.78) [HVACxHVAC / HVACxMEP]
    { type: 'IFCDUCTSEGMENT', name: 'Branch_Duct', mesh: tubeMesh([0.5, 5.4, 2.74], [5.4, 0.5, 2.74], 0.14, 12, 4) },
    // P4: Duct fitting (IFCDUCTFITTING), diagonal under beam -> overlaps duct, pipes, trays [near-miss]
    { type: 'IFCDUCTFITTING', name: 'Duct_Transition', mesh: tubeMesh([0.8, 2.0, 2.66], [4.4, 5.6, 2.66], 0.12, 12, 4) },
    // P5: Primary cable tray (IFCCABLECARRIERSEGMENT), diagonal -> overlaps pipes, ducts, trays [ELECxMEP clash when shifted]
    { type: 'IFCCABLECARRIERSEGMENT', name: 'Cable_Tray_A', mesh: tubeMesh([0.6, 0.8, 2.62], [5.2, 5.4, 2.62], 0.10, 10, 4) },
    // P6: Secondary cable tray (IFCCABLECARRIERSEGMENT), anti-diagonal shifted -> overlaps trays, pipes, sprinkler [near-miss]
    { type: 'IFCCABLECARRIERSEGMENT', name: 'Cable_Tray_B', mesh: tubeMesh([1.0, 5.4, 2.58], [5.4, 1.0, 2.58], 0.09, 10, 4) },
    // P7: Sprinkler / diffuser rail (IFCFLOWTERMINAL), diagonal lower plenum -> overlaps trays, pipes, ducts [near-miss + duplicates]
    { type: 'IFCFLOWTERMINAL', name: 'Sprinkler_Rail', mesh: tubeMesh([0.7, 4.5, 2.55], [5.1, 0.7, 2.55], 0.08, 12, 4) },
    // P8: Structural column (IFCCOLUMN), vertical at bay corner (0.35, 0.35, 0.18..3.45) -> overlaps slab/wall/beam
    { type: 'IFCCOLUMN', name: 'Column', mesh: tubeMesh([0.35, 0.35, 0.18], [0.35, 0.35, 3.45], 0.15, 10, 4) },
  ];

  const protos = protoSpecs.map((spec) => {
    const item = emitTfs(rec, spec.mesh.pts, spec.mesh.tris);
    const rep = rec(`IFCSHAPEREPRESENTATION(#${body},'Body','Tessellation',(#${item}))`);
    const mapId = rec(`IFCREPRESENTATIONMAP(#${ax},#${rep})`);
    return {
      ...spec,
      mapId,
      triCount: spec.mesh.tris.length,
      localBox: aabbOf(spec.mesh.pts),
    };
  });

  // Create storeys (1 storey per GRID_X * GRID_Y bays)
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

  let flatElements = 0;
  let instancedElements = 0;
  let duplicateElements = 0;
  let flatTriangles = 0;
  let instancedTriangles = 0;
  let sampleBayBroadPairs = 0;

  // Flat mesh geometry sizes:
  // Beam: 21 segs -> 88 tris? Wait: 4*2 + 4 per seg = 8*segs + 4 tris!
  // Let's target ~720 flat tris/bay -> 4 flat meshes * ~180 tris each:
  // subdividedBox(segs=22) -> 8*22 + 4 = 180 tris (92 verts)
  // tubeMesh(radial=16, rings=5) -> 16*2 + 16*5*2 = 192 tris (98 verts)
  for (let bay = 0; bay < bays; bay++) {
    const sIdx = Math.floor(bay / (GRID_X * GRID_Y));
    const inStorey = bay % (GRID_X * GRID_Y);
    const bx = inStorey % GRID_X;
    const by = Math.floor(inStorey / GRID_X);
    const ox = bx * BAY_X;
    const oy = by * BAY_Y;
    const storey = storeys[sIdx];
    const bayBoxes = bay === 0 ? [] : null;

    const placeAt = (dx, dy, dz) => {
      const p = rec(`IFCCARTESIANPOINT((${real(ox + dx)},${real(oy + dy)},${real(dz)}))`);
      const a = rec(`IFCAXIS2PLACEMENT3D(#${p},$,$)`);
      return rec(`IFCLOCALPLACEMENT(#${storey.pl},#${a})`);
    };

    const emitFlat = (ifcType, name, mesh, dx, dy, dz) => {
      const pl = placeAt(dx, dy, dz);
      const item = emitTfs(rec, mesh.pts, mesh.tris);
      const rep = rec(`IFCSHAPEREPRESENTATION(#${body},'Body','Tessellation',(#${item}))`);
      const pds = rec(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${rep}))`);
      const el = rec(`${ifcType}('${gid()}',#${oh},'${name}_${bay}',$,$,#${pl},#${pds},$,.ELEMENT.)`);
      storey.members.push(el);
      flatElements++;
      flatTriangles += mesh.tris.length;
      if (bayBoxes) bayBoxes.push(aabbOf(mesh.pts, ox + dx, oy + dy, dz));
      if (psetsPerFlat > 0) {
        const vals = [];
        for (let k = 0; k < psetsPerFlat; k++) {
          vals.push(rec(`IFCPROPERTYSINGLEVALUE('CoordinationProp_${k}',$,IFCLABEL('Bay_${bx}_${by}_L${sIdx}_${ifcType}_Spec_${k}_RevA_CoordinationZone_${bay}'),$)`));
        }
        const ps = rec(`IFCPROPERTYSET('${gid()}',#${oh},'Pset_Coordination_${bay}',$,(${vals.map((v) => `#${v}`).join(',')}))`);
        rec(`IFCRELDEFINESBYPROPERTIES('${gid()}',#${oh},$,$,(#${el}),#${ps})`);
      }
    };

    const emitInstanced = (proto, tagSuffix, dx, dy, dz) => {
      const pl = placeAt(dx, dy, dz);
      const mi = rec(`IFCMAPPEDITEM(#${proto.mapId},#${identOp})`);
      const rep = rec(`IFCSHAPEREPRESENTATION(#${body},'Body','MappedRepresentation',(#${mi}))`);
      const pds = rec(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${rep}))`);
      const el = rec(`${proto.type}('${gid()}',#${oh},'${proto.name}_${bay}${tagSuffix}',$,$,#${pl},#${pds},$,.ELEMENT.)`);
      storey.members.push(el);
      instancedElements++;
      instancedTriangles += proto.triCount;
      if (bayBoxes) {
        const lb = proto.localBox;
        bayBoxes.push([lb[0] + ox + dx, lb[1] + oy + dy, lb[2] + dz, lb[3] + ox + dx, lb[4] + oy + dy, lb[5] + dz]);
      }
    };

    // 4 flat unique elements per bay (slight seeded jitter keeps them genuinely unique, non-instanced)
    const beamMesh = subdividedBox(0.2, 2.85, 3.00, 5.8, 3.15, 3.45, 28, 0.002, rand);
    emitFlat('IFCBEAM', 'Beam', beamMesh, 0, 0, 0);

    const wallMesh = subdividedBox(0.20, 0.20, 0.25, 0.42, 5.75, 3.35, 28, 0.002, rand);
    emitFlat('IFCWALL', 'Wall', wallMesh, 0, 0, 0);

    // Main supply duct: on 25% of bays raises to genuinely penetrate Beam (HVACxSTR); else clears Beam below while overlapping AABB
    const ductZ = (bay % 4 === 0) ? 2.98 : 2.82;
    const ductMesh = tubeMesh([0.35, 0.35, ductZ], [5.55, 5.55, ductZ], 0.16, 16, 6, 0.004, rand);
    emitFlat('IFCDUCTSEGMENT', 'MainDuct', ductMesh, 0, 0, 0);

    const slabMesh = subdividedBox(0.15, 0.15, 0.00, 5.85, 5.85, 0.20, 26, 0.002, rand);
    emitFlat('IFCSLAB', 'Slab', slabMesh, 0, 0, 0);

    // 9 GPU-instanced elements per bay (shared IfcRepresentationMap prototypes!)
    for (let pi = 0; pi < protos.length; pi++) {
      // Vary Z slightly on selected bays so we get realistic mix of hard clashes & near-misses across disciplines:
      // - P0 (HW_Pipe) penetrates Beam on 25% of bays (dz=+0.06 -> z=3.04..3.12 hits Beam z=3.00..3.45)
      // - P5 (Cable_Tray_A) penetrates P1 (CW_Pipe) on 20% of bays (dz=+0.12 -> ELECxMEP)
      let dz = 0;
      if (pi === 0) dz = (bay % 4 === 1) ? 0.06 : -0.10;
      else if (pi === 5) dz = (bay % 5 === 0) ? 0.12 : 0.0;
      emitInstanced(protos[pi], '', 0, 0, dz);
    }

    // 5% of bays get an exact or near duplicate sprinkler rail (500 duplicates across 10k bays)
    if (bay % 20 === 0) {
      const dupOffset = (bay % 40 === 0) ? 0.0004 : 0.004; // half exact (major), half near (minor)
      emitInstanced(protos[7], '_Dup', dupOffset, 0, 0);
      duplicateElements++;
    }

    // Optional realistic per-bay coordination property sets attached to the bay's elements when targeting ~1 GB
    if (padBytesPerBay > 0) {
      const targetEl = storey.members[storey.members.length - 1];
      if (targetEl) {
        const vals = [];
        let emitted = 0;
        let k = 0;
        while (emitted < padBytesPerBay) {
          const before = bytes;
          vals.push(rec(`IFCPROPERTYSINGLEVALUE('CoordAttr_${k}',$,IFCLABEL('Zone_${bx}_${by}_L${sIdx}_System_MEP_HVAC_STR_ELEC_Spec_RevA_Bay_${bay}_Item_${k}'),$)`));
          emitted += bytes - before;
          k++;
        }
        const ps = rec(`IFCPROPERTYSET('${gid()}',#${oh},'Pset_BayCoordination_${bay}',$,(${vals.map((v) => `#${v}`).join(',')}))`);
        rec(`IFCRELDEFINESBYPROPERTIES('${gid()}',#${oh},$,$,(#${targetEl}),#${ps})`);
      }
    }

    // Flush containment in chunks of 4000 to keep STEP lines compact
    if (storey.members.length >= 4000) {
      rec(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${gid()}',#${oh},$,$,(${storey.members.map((e) => `#${e}`).join(',')}),#${storey.id})`);
      storey.members.length = 0;
    }

    if (bayBoxes) {
      for (let i = 0; i < bayBoxes.length; i++) {
        for (let j = i + 1; j < bayBoxes.length; j++) {
          if (boxesOverlap(bayBoxes[i], bayBoxes[j], 0.002)) sampleBayBroadPairs++;
        }
      }
    }
  }

  for (const storey of storeys) {
    if (storey.members.length > 0) {
      rec(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${gid()}',#${oh},$,$,(${storey.members.map((e) => `#${e}`).join(',')}),#${storey.id})`);
    }
  }

  raw('ENDSEC;\nEND-ISO-10303-21;\n');

  const totalElements = flatElements + instancedElements;
  const totalTriangles = flatTriangles + instancedTriangles;
  return {
    bays,
    storeys: storeyCount,
    totalElements,
    flatElements,
    instancedElements,
    duplicateElements,
    prototypes: protos.length,
    totalTriangles,
    flatTriangles,
    instancedTriangles,
    estBroadPhasePairs: sampleBayBroadPairs * bays,
    sampleBayBroadPairs,
    entities: id,
    bytes,
    sizeMiB: +(bytes / (2 ** 20)).toFixed(2),
  };
}

export function writeClashBenchIfc(out, options = {}) {
  mkdirSync(dirname(out), { recursive: true });
  if (existsSync(out) && statSync(out).isDirectory()) throw new Error(`${out} is a directory`);
  const tmp = `${out}.tmp`;
  const fd = openSync(tmp, 'w');
  let buf = [], len = 0, open = true;
  const close = () => { if (open) { open = false; closeSync(fd); } };
  const flush = () => {
    if (!len) return;
    const data = Buffer.from(buf.join(''), 'latin1');
    for (let off = 0; off < data.length;) off += writeSync(fd, data, off, data.length - off);
    buf = []; len = 0;
  };
  try {
    const stats = generateClashBenchIfc((s) => {
      buf.push(s);
      len += s.length;
      if (len >= 1 << 22) flush();
    }, options);
    flush();
    close();
    renameSync(tmp, out);
    return { out, ...stats };
  } catch (err) {
    close();
    rmSync(tmp, { force: true });
    throw err;
  }
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      bays: { type: 'string' },
      seed: { type: 'string' },
      'psets-per-flat': { type: 'string' },
      'target-mb': { type: 'string' },
    },
  });
  const out = positionals[0];
  if (!out) {
    console.error('Usage: node scripts/perf/gen-clash-bench-ifc.mjs OUT.ifc [--bays 10000] [--target-mb 1024] [--psets-per-flat 0] [--seed 42]');
    process.exit(2);
  }
  const bays = values.bays ? Number(values.bays) : 10000;
  const seed = values.seed ? Number(values.seed) : 42;
  const psetsPerFlat = values['psets-per-flat'] ? Number(values['psets-per-flat']) : 2;
  const targetMb = values['target-mb'] ? Number(values['target-mb']) : null;

  // Measure bytes/bay on a tiny dry-run if --target-mb is requested so we hit ~1 GB accurately.
  let padBytesPerBay = 0;
  if (targetMb !== null && bays > 0) {
    const probe = generateClashBenchIfc(() => {}, { bays: Math.min(bays, 20), seed, psetsPerFlat, padBytesPerBay: 0 });
    const estTotal = (probe.bytes / Math.min(bays, 20)) * bays;
    const targetBytes = targetMb * 1e6;
    if (estTotal < targetBytes) {
      padBytesPerBay = Math.ceil((targetBytes - estTotal) / bays);
    }
  }

  const t0 = Date.now();
  const stats = writeClashBenchIfc(out, { bays, seed, psetsPerFlat, padBytesPerBay });
  console.log(JSON.stringify({ ...stats, genSeconds: +((Date.now() - t0) / 1000).toFixed(2) }));
}

if (isMainEntry(import.meta.url)) main();
