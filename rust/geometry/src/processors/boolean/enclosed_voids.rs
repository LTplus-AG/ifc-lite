// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cavities that touch nothing need no boolean.
//!
//! A closed void shell strictly inside a closed outer shell bounds the solid as
//! it stands: outer minus void is the outer shell plus the void shell turned
//! inside out. Proving that takes one pass over the outer shell; the boolean
//! would take every triangle of a large brep through the arrangement for a
//! cavity of six faces.

use crate::kernel::mesh_bridge::tris_to_mesh;
use crate::mesh_orient::{orient_mesh_outward_verdict, winding_number};
use crate::Mesh;

/// A point is inside a closed shell only beyond this winding number; 0.5 is a
/// point on it, 1 one inside.
const INSIDE: f64 = 0.75;

type Tri = [[f64; 3]; 3];
type Bounds = [[f64; 3]; 2];

/// `outer` minus `voids` when each void is a closed shell whose box lies free
/// inside the closed `outer`: no outer triangle and no other void reaches into
/// it. `None` when that is not shown, which says nothing about the voids.
pub(super) fn subtract_enclosed(outer: &Mesh, voids: &[Mesh]) -> Option<Mesh> {
    let mut solid = closed_outward(outer)?;
    let shell = solid.len();
    let mut boxes: Vec<Bounds> = Vec::with_capacity(voids.len());
    for void in voids {
        if void.origin != outer.origin {
            return None;
        }
        let mut tris = closed_outward(void)?;
        let bounds = bounds_of(tris.iter().flatten());
        let apart = |other: Bounds| (0..3).any(|k| other[1][k] < bounds[0][k] || other[0][k] > bounds[1][k]);
        let free = boxes.iter().all(|&other| apart(other))
            && solid[..shell].iter().all(|tri| apart(bounds_of(tri.iter())));
        if !free || winding_number(&solid[..shell], tris[0][0]) < INSIDE {
            return None;
        }
        boxes.push(bounds);
        tris.iter_mut().for_each(|tri| tri.swap(1, 2));
        solid.append(&mut tris);
    }
    let mut mesh = tris_to_mesh(&solid);
    mesh.plane_tags = None;
    mesh.origin = outer.origin;
    Some(mesh)
}

/// The triangles of `mesh` wound outward, if it is one closed shell.
fn closed_outward(mesh: &Mesh) -> Option<Vec<Tri>> {
    let mut mesh = mesh.clone();
    if !orient_mesh_outward_verdict(&mut mesh).is_single_closed_solid() {
        return None;
    }
    let corner = |i: u32| [0, 1, 2].map(|axis| f64::from(mesh.positions[i as usize * 3 + axis]));
    Some(mesh.indices.chunks_exact(3).map(|t| [corner(t[0]), corner(t[1]), corner(t[2])]).collect())
}

fn bounds_of<'a>(points: impl Iterator<Item = &'a [f64; 3]>) -> Bounds {
    points.fold([[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]], |[low, high], p| {
        [[0, 1, 2].map(|k| low[k].min(p[k])), [0, 1, 2].map(|k| high[k].max(p[k]))]
    })
}
