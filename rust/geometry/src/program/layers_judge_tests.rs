// SPDX-License-Identifier: MPL-2.0
//! Thousands of random walls in two layers, made by the entry that renderers use and once more
//! on the grid of the cut, and compared in full (`own_planes::same`). The engine only
//! looks at the cut and at the finished wall, so this shows what that overlooks: a wall it
//! takes off the grid has to have the same layers, triangles and joined corners, also after
//! it was turned by any angle and stored again, as `processing` does on a turned site. And its
//! volume, layers included, must not be further from the file than on the grid.
use super::grid_tests::{layered, model, on_site, rect, step_by_step, volume};
use crate::rect_fast::own_planes::closed;
use crate::rect_fast::own_planes::same::{same, Surface};
use crate::{Mesh, SubMeshCollection};
use ifc_lite_core::EntityDecoder;

/// Uniform numbers from a fixed seed (splitmix64).
struct Random(u64);

impl Random {
    fn unit(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        ((z ^ (z >> 31)) >> 11) as f64 / (1u64 << 53) as f64
    }

    fn between(&mut self, low: f64, high: f64) -> f64 {
        low + (high - low) * self.unit()
    }

    fn one_in(&mut self, n: u32) -> bool {
        self.unit() * f64::from(n) < 1.0
    }

    /// A distance that matters to one of the limits, from micrometres to a few millimetres.
    fn small(&mut self) -> f64 {
        10.0_f64.powf(self.between(-6.0, -2.4))
    }
}

/// Where the walls of one test are: the middle of the wall, and the x axis of the site.
type Site = fn(&mut Random) -> ([f64; 3], [f64; 2]);

/// One random wall: what it is, its volume in the file, made by the entry, and on the grid.
fn wall(random: &mut Random, lengths: [f64; 2], site: Site) -> (String, f64, SubMeshCollection, SubMeshCollection) {
    let length = random.between(lengths[0], lengths[1]);
    let half = random.between(0.05, 0.25);
    // One boundary, often just before or behind the end of a recess or a face.
    let boundary = random.between(-half + 0.004, half - 0.004);
    let count = 1 + (random.unit() * 4.0) as usize;
    let slot = length / count as f64;
    let mut openings = Vec::new();
    let mut file = length * 2.0 * half * 3.0;
    for i in 0..count {
        let from = -0.5 * length + slot * i as f64;
        // Now and then it begins at the end of the wall or where the one before it ends.
        let x0 = from + if random.one_in(4) { 0.0 } else { random.between(0.001, 0.4) * slot };
        let x1 = from + slot * if random.one_in(4) { 1.0 } else { random.between(0.5, 0.999) };
        let down0 = if random.one_in(4) { -1.5 + random.small() } else { random.between(-1.4, -0.1) };
        let down1 = if random.one_in(4) { 1.5 } else { random.between(0.1, 1.4) };
        let near = boundary + if random.one_in(2) { random.small() } else { -random.small() };
        let end = if random.one_in(2) { near } else { random.between(-half + 0.002, half - 0.002) };
        let (y0, y1) = match (random.unit() * 3.0) as u32 {
            0 => (-half - 0.1, half + 0.1),
            1 => (-half - 0.1, end),
            _ => (end, half + 0.1),
        };
        openings.push((y0, y1, rect(x0, x1, down0, down1)));
        // They are beside each other, and only across the wall they reach past it.
        file -= (x1 - x0) * (down1 - down0) * (y1.min(half) - y0.max(-half));
    }
    let (content, voids) = model([length, 2.0 * half], &openings);
    let (at, turn) = site(random);
    let content = on_site(&content, at, turn);
    // The first layer begins before the wall, so that the boundary may be near its face.
    let router = || layered(-half - 0.01, [boundary + half + 0.01, 2.0 * half + 0.01]);
    let mut decoder = EntityDecoder::new(&content);
    let element = decoder.decode_by_id(9).unwrap();
    let entry = router().process_element_with_submeshes_and_voids(&element, &mut decoder, &voids).unwrap();
    let grid = step_by_step(&element, &voids[&9], &router(), &mut decoder);
    (format!("{length} x {half}, boundary {boundary}, at {at:?} {turn:?}, {openings:?}"), file, entry, grid)
}

fn surfaces(wall: &SubMeshCollection) -> Vec<Surface<'_>> {
    wall.sub_meshes.iter().map(|sub| (sub.geometry_id, &sub.mesh)).collect()
}

/// The parts of `wall` turned about the vertical axis, rounded as `convert_mesh_to_site_local`
/// does it: the corners in `f32`, the origin in `f64`.
fn turned(wall: &SubMeshCollection, angle: f64) -> SubMeshCollection {
    let (sin, cos) = angle.sin_cos();
    let turn = |[x, y, z]: [f64; 3]| [cos * x - sin * y, sin * x + cos * y, z];
    let mut wall = wall.clone();
    for Mesh { positions, origin, .. } in wall.sub_meshes.iter_mut().map(|sub| &mut sub.mesh) {
        for p in positions.chunks_exact_mut(3) {
            p.copy_from_slice(&turn([p[0], p[1], p[2]].map(f64::from)).map(|c| c as f32));
        }
        *origin = turn(*origin);
    }
    wall
}

fn closes(wall: &SubMeshCollection) -> bool {
    closed(&wall.sub_meshes.iter().map(|sub| &sub.mesh).collect::<Vec<_>>())
}

/// Judge `count` walls at `site`. At least `least` of them have to leave the grid, or nothing
/// was tested.
fn judge(seed: u64, count: usize, least: usize, lengths: [f64; 2], site: Site) {
    let mut random = Random(seed);
    let mut left = 0;
    let mut faults = Vec::new();
    for i in 0..count {
        let (name, file, entry, grid) = wall(&mut random, lengths, site);
        if entry.ids_are_materials != grid.ids_are_materials {
            faults.push(format!("wall {i}: layers in one of the two only: {name}"));
        }
        if let Err(reason) = same(&surfaces(&grid), &surfaces(&entry)) {
            faults.push(format!("wall {i}: {reason}: {name}"));
        }
        let corners = |wall: &SubMeshCollection| wall.sub_meshes.iter().map(|sub| sub.mesh.positions.clone()).collect::<Vec<_>>();
        if corners(&entry) == corners(&grid) {
            continue;
        }
        left += 1;
        if closes(&grid) {
            let [off, before] = [&entry, &grid].map(|wall| (volume(wall).abs() - file).abs() * 1.0e6);
            if off > before + 0.1 {
                faults.push(format!("wall {i}: {off} cm³ off the file, {before} on the grid: {name}"));
            }
        }
        for _ in 0..3 {
            let angle = random.between(0.0, std::f64::consts::TAU);
            let (entry, grid) = (turned(&entry, angle), turned(&grid, angle));
            if !closes(&entry) {
                faults.push(format!("wall {i}: open after a turn by {angle}: {name}"));
            } else if closes(&grid) {
                // Otherwise the turn has spoiled the wall on the grid, and there is nothing to compare.
                if let Err(reason) = same(&surfaces(&grid), &surfaces(&entry)) {
                    faults.push(format!("wall {i}: {reason} after a turn by {angle}: {name}"));
                }
            }
        }
    }
    assert!(faults.is_empty(), "{} of {count} walls differ:\n{}", faults.len(), faults[..faults.len().min(10)].join("\n"));
    assert!(left >= least, "only {left} of {count} walls left the grid");
}

const AHEAD: [f64; 2] = [1.0, 0.0];

#[test]
fn walls_near_the_origin() {
    judge(1, 1_000, 100, [2.0, 30.0], |_| ([0.0; 3], AHEAD));
}

#[test]
fn walls_across_a_site() {
    judge(2, 1_000, 50, [2.0, 30.0], |random| ([random.between(-900.0, 900.0), random.between(-900.0, 900.0), random.between(-50.0, 400.0)], AHEAD));
}

/// Where a mesh gets an origin near itself, within a few steps on both sides of it.
#[test]
fn walls_one_kilometre_out() {
    judge(3, 1_000, 10, [2.0, 30.0], |random| {
        let out = 1_000.0 + if random.one_in(2) { random.small() } else { -random.small() };
        (if random.one_in(2) { [out, 0.0, 0.0] } else { [random.between(-999.0, 999.0), out, 0.0] }, AHEAD)
    });
}

/// The router has no offset here, so nothing is turned later and they may leave the grid. What
/// the boundary of the layers can take from such a wall keeps most of them there.
#[test]
fn walls_on_a_turned_site() {
    judge(4, 500, 0, [2.0, 30.0], |random| {
        let (sin, cos) = random.between(0.0, std::f64::consts::TAU).sin_cos();
        ([random.between(-900.0, 900.0), random.between(-900.0, 900.0), 0.0], [cos, sin])
    });
}

/// Longer than any real wall: no length is refused as such.
#[test]
fn walls_of_kilometres() {
    judge(5, 300, 0, [300.0, 3_000.0], |_| ([0.0; 3], AHEAD));
}
