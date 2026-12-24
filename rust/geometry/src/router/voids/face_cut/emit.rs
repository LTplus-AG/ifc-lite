// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Writing solids back as one mesh: untouched faces from their own source
//! triangles, bit for bit, and each touched face triangulated once.

use super::polygon::view;
use super::stitch::straight;
use super::{magnitude, Face, Solid};
use crate::math::v3::V3;
use crate::mesh::Mesh;
use nalgebra::Point2;
use rustc_hash::FxHashMap;

type Ring = Vec<u32>;

/// The solids as one mesh in the frame of `source`. `None` when an outline
/// cannot be triangulated over exactly its own corners.
pub(super) fn emit(solids: &[Solid], source: &Mesh) -> Option<Mesh> {
    let mut positions: Vec<f32> = Vec::with_capacity(source.positions.len());
    let mut normals: Vec<f32> = Vec::with_capacity(source.positions.len());
    let mut indices: Vec<u32> = Vec::with_capacity(source.indices.len());
    let with_normals = source.normals.len() == source.positions.len();
    let mut copied: FxHashMap<u32, u32> = FxHashMap::default();
    for solid in solids {
        let mut kept: Vec<u32> = solid.faces.iter().filter(|f| !f.changed).flat_map(|f| f.tris.iter().copied()).collect();
        kept.sort_unstable();
        let used: Vec<u32> = kept.iter().flat_map(|&t| (0..3).map(move |k| t as usize * 3 + k)).map(|i| source.indices[i]).collect();
        // In the order of the source, so a body no opening reaches is returned as it came.
        let mut fresh = used.clone();
        fresh.sort_unstable();
        fresh.dedup();
        for v in fresh {
            copied.entry(v).or_insert_with(|| {
                let at = v as usize * 3;
                positions.extend_from_slice(&source.positions[at..at + 3]);
                normals.extend_from_slice(if with_normals { &source.normals[at..at + 3] } else { &[0.0; 3] });
                (positions.len() / 3 - 1) as u32
            });
        }
        indices.extend(used.iter().map(|v| copied[v]));
        for (face, rings) in outlines(solid)? {
            crate::progress::tick();
            for (corners, tris) in triangulate(solid, face, &rings)? {
                let base = (positions.len() / 3) as u32;
                for v in corners {
                    positions.extend(solid.pts[v as usize].map(|x| x as f32));
                    normals.extend(face.n.map(|x| x as f32));
                }
                let stored = |i: usize| -> [u32; 3] {
                    std::array::from_fn(|k| (positions[(base as usize + i) * 3 + k] + 0.0).to_bits())
                };
                // Two corners on one stored point: the two edges left cancel.
                let whole = |t: &&[usize]| {
                    let [a, b, c] = [stored(t[0]), stored(t[1]), stored(t[2])];
                    a != b && b != c && c != a
                };
                indices.extend(tris.chunks_exact(3).filter(whole).flatten().map(|&i| i as u32 + base));
            }
        }
    }
    Some(source.reframed_like(positions, normals, indices, source.origin))
}

/// The chained outlines of every touched face, without the points a cut left
/// in the middle of a straight edge between just two faces.
fn outlines(solid: &Solid) -> Option<Vec<(&Face, Vec<Ring>)>> {
    let mut all = solid
        .faces
        .iter()
        .filter(|f| f.changed)
        .map(|f| Some((f, chain(f, &solid.pts)?)))
        .collect::<Option<Vec<_>>>()?;
    let slack = (magnitude(&solid.bounds) * 1.0e-7).max(1.0e-6);
    // Per point: how often it is used, and by how many straight corners.
    let mut uses: FxHashMap<u32, (u32, u32)> = FxHashMap::default();
    for ring in all.iter().flat_map(|(_, rings)| rings) {
        for i in 0..ring.len() {
            let v = ring[i];
            if (v as usize) < solid.authored {
                continue;
            }
            let (prev, next) = (ring[(i + ring.len() - 1) % ring.len()], ring[(i + 1) % ring.len()]);
            let [lo, hi] = [prev.min(next), prev.max(next)].map(|i| solid.pts[i as usize]);
            let entry = uses.entry(v).or_default();
            entry.0 += 1;
            entry.1 += u32::from(straight(lo, solid.pts[v as usize], hi, slack));
        }
    }
    let spare = |v: &u32| uses.get(v) == Some(&(2, 2));
    if all.iter().flat_map(|(_, r)| r).all(|r| r.iter().filter(|v| !spare(v)).count() >= 3) {
        for ring in all.iter_mut().flat_map(|(_, rings)| rings) {
            ring.retain(|v| !spare(v));
        }
    }
    Some(all)
}

/// A right-handed flat view of a face, seen from outside.
fn flat(n: V3) -> impl Fn(V3) -> [f64; 2] {
    let [u, v] = view(n);
    let up = n[3 - u - v] > 0.0;
    move |p| if up { [p[u], p[v]] } else { [p[v], p[u]] }
}

/// Grows with the direction's angle, over 0..4; exact ratios, no trigonometry.
fn turn(d: [f64; 2]) -> f64 {
    let size = d[0].abs() + d[1].abs();
    let t = d[0] / size;
    if d[1] >= 0.0 { 1.0 - t } else { 3.0 + t }
}

/// Follow a face's edges into closed rings. Where outlines touch at a point,
/// the ring turns along the same piece of material.
fn chain(face: &Face, pts: &[V3]) -> Option<Vec<Ring>> {
    let mut leaving: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    for &(a, b) in &face.edges {
        leaving.entry(a).or_default().push(b);
    }
    let flat = flat(face.n);
    let heading = |a: u32, b: u32| {
        let (p, q) = (flat(pts[a as usize]), flat(pts[b as usize]));
        turn([q[0] - p[0], q[1] - p[1]])
    };
    let mut rings = Vec::new();
    for &(start, second) in &face.edges {
        let Some(at) = leaving.get(&start).and_then(|l| l.iter().position(|&b| b == second)) else {
            continue;
        };
        leaving.get_mut(&start)?.remove(at);
        let mut ring = vec![start];
        let (mut from, mut here) = (start, second);
        while here != start {
            ring.push(here);
            let next = leaving.get_mut(&here)?;
            let pick = match next.len() {
                0 => return None,
                1 => 0,
                _ => {
                    let back = heading(here, from);
                    let clockwise = |b: u32| (back - heading(here, b)).rem_euclid(4.0);
                    (0..next.len()).min_by(|&i, &j| clockwise(next[i]).total_cmp(&clockwise(next[j])))?
                }
            };
            (from, here) = (here, next.remove(pick));
        }
        rings.push(ring);
    }
    Some(rings)
}

/// One outer ring with its holes at a time: corners and triangles over them.
fn triangulate(solid: &Solid, face: &Face, rings: &[Ring]) -> Option<Vec<(Vec<u32>, Vec<usize>)>> {
    let flat = flat(face.n);
    let draw = |ring: &Ring| -> Vec<Point2<f64>> {
        ring.iter().map(|&v| flat(solid.pts[v as usize])).map(|p| Point2::new(p[0], p[1])).collect()
    };
    let drawn: Vec<Vec<Point2<f64>>> = rings.iter().map(draw).collect();
    let area: Vec<f64> = drawn.iter().map(|r| signed_area(r)).collect();
    let outer: Vec<usize> = (0..rings.len()).filter(|&i| area[i] >= 0.0).collect();
    let mut holes: Vec<Vec<usize>> = vec![Vec::new(); rings.len()];
    for h in (0..rings.len()).filter(|&i| area[i] < 0.0) {
        let home = match outer[..] {
            [only] => only,
            _ => {
                let free = |o: usize| {
                    let i = rings[h].iter().position(|v| !rings[o].contains(v));
                    i.map_or_else(|| nalgebra::center(&drawn[h][0], &drawn[h][1]), |i| drawn[h][i])
                };
                let around = |&o: &usize| holds(&drawn[o], free(o));
                outer.iter().copied().filter(around).min_by(|&a, &b| area[a].total_cmp(&area[b]))?
            }
        };
        holes[home].push(h);
    }
    let mut out = Vec::with_capacity(outer.len());
    for o in outer {
        let inner: Vec<Vec<Point2<f64>>> = holes[o].iter().map(|&h| drawn[h].clone()).collect();
        let corners: Vec<u32> = std::iter::once(o).chain(holes[o].iter().copied()).flat_map(|r| rings[r].iter().copied()).collect();
        let wanted = 3 * (corners.len() + 2 * inner.len()).checked_sub(2)?;
        let tris = match crate::cdt::triangulate_constrained(&drawn[o], &inner) {
            Some((pts, tris)) if pts.len() == corners.len() && tris.len() == wanted => tris,
            _ => {
                let tris = crate::triangulation::triangulate_polygon_with_holes(&drawn[o], &inner).ok()?;
                if tris.len() != wanted {
                    return None;
                }
                let all: Vec<Point2<f64>> = drawn[o].iter().chain(inner.iter().flatten()).copied().collect();
                tris.chunks_exact(3)
                    .flat_map(|t| if signed_area(&[all[t[0]], all[t[1]], all[t[2]]]) < 0.0 { [t[0], t[2], t[1]] } else { [t[0], t[1], t[2]] })
                    .collect()
            }
        };
        out.push((corners, tris));
    }
    Some(out)
}

fn signed_area(ring: &[Point2<f64>]) -> f64 {
    let o = ring[0];
    ring.iter()
        .zip(ring.iter().cycle().skip(1))
        .map(|(a, b)| (a.x - o.x) * (b.y - o.y) - (b.x - o.x) * (a.y - o.y))
        .sum::<f64>()
        * 0.5
}

fn holds(ring: &[Point2<f64>], p: Point2<f64>) -> bool {
    ring.iter().zip(ring.iter().cycle().skip(1)).fold(false, |inside, (a, b)| {
        inside ^ ((a.y > p.y) != (b.y > p.y) && p.x < a.x + (p.y - a.y) / (b.y - a.y) * (b.x - a.x))
    })
}
