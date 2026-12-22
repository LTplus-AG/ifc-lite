// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The ifcx-param [`Kernel`] over ifc-lite geometry.
//!
//! `ifcx-param` evaluates a parametric definition to records and bakes them. It meshes a `block`,
//! `extrude` or `revolve` itself, by the rules of its `spec/ops.md`, and asks a [`Kernel`] only
//! for a `difference` or a `union`. This crate is the kernel ifc-lite brings: callers pass
//! [`IfcLiteKernel`] to `Evaluation::bake` and learn nothing about ifc-lite's meshes.
//!
//! - **Coordinates** stay f64. They are snapped to 2^-20 m, less than a micrometre, so a point on
//!   a whole micrometre comes back as itself once bake has rounded the result. Each call works
//!   around the middle of its operands, so where they stand does not matter.
//! - **Near planes**: a corner of a cutter within about 8 micrometres of the plane of a face of the
//!   first operand moves onto that plane, also where the face itself ends short of it. In a union
//!   the corners of all operands move like that, between operands whose boxes come this close.
//!   So a corner on a whole micrometre can move by that much. More than 32 m off the middle the
//!   distance grows with the coordinates.
//! - **Thin gaps**: where two surfaces cross, the kernel can leave out a triangle a few micrometres
//!   wide or less. Such a gap is closed between the corners around it. One wider than 31
//!   micrometres is not, and the result is rejected.
//! - **Triangles** are the kernel's own. Flat faces are not merged again (provisional).
//! - **Failures**: a call that spends its work budget leaves the instance pending. The budget is
//!   for one call: a [`Kernel`] is not told where an instance starts, so it cannot keep one for
//!   the instance. An arrangement that does not conform, and a result that is open or whose volume
//!   its operands rule out, are rejections.

mod check;

use std::collections::HashMap;

use ifc_lite_geometry::kernel::arrangement::Tri;
use ifc_lite_geometry::kernel::mesh_bridge::{subtract_solids, union_solids, SolidBooleanFailure};
use ifcx_param::kernel::{Kernel, KernelFailure, Mesh};

/// Kernel units per metre. The kernel's grid is 2^-16 of its unit; 16 makes that 2^-20 m. A power
/// of two, so scaling there and back changes no digit.
const UNITS_PER_METRE: f64 = 16.0;

/// The ifc-lite [`Kernel`].
#[derive(Debug, Default, Clone, Copy)]
pub struct IfcLiteKernel;

impl Kernel for IfcLiteKernel {
    fn difference(&mut self, first: &Mesh, others: &[Mesh]) -> Result<Mesh, KernelFailure> {
        if others.is_empty() {
            return Ok(first.clone());
        }
        let mut host = [to_kernel(first)?];
        let mut cutters = all_to_kernel(others)?;
        let middle = middle(host.iter().chain(&cutters))?;
        shift(&mut host, middle);
        shift(&mut cutters, middle);
        let [host] = host;
        let out = subtract_solids(&host, &cutters).map_err(failure)?;
        check::difference(&host, &cutters, &out).map_err(rejected)?;
        from_kernel(&out, middle)
    }

    fn union(&mut self, operands: &[Mesh]) -> Result<Mesh, KernelFailure> {
        let mut solids = all_to_kernel(operands)?;
        let middle = middle(solids.iter())?;
        shift(&mut solids, middle);
        let out = union_solids(&solids).map_err(failure)?;
        check::union(&solids, &out).map_err(rejected)?;
        from_kernel(&out, middle)
    }
}

/// The furthest middle of the operands, in kernel units: about 4 million km. Up to there f64 holds
/// every step of the kernel's grid.
const FURTHEST: f64 = 68_719_476_736.0;

/// The middle of the box around the solids, in whole kernel units: moving there and back keeps a
/// point on the grid. The kernel's distances grow with the coordinates, so it works from here.
fn middle<'a>(solids: impl Iterator<Item = &'a Vec<Tri>>) -> Result<[f64; 3], KernelFailure> {
    let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for point in solids.flatten().flatten() {
        for ((low, high), v) in low.iter_mut().zip(&mut high).zip(point) {
            *low = low.min(*v);
            *high = high.max(*v);
        }
    }
    if low[0] > high[0] {
        return Ok([0.0; 3]); // no points
    }
    let middle = [0, 1, 2].map(|k| ((low[k] + high[k]) / 2.0).round());
    // A coordinate that is no number fails this too.
    if middle.iter().all(|v| v.abs() <= FURTHEST) {
        Ok(middle)
    } else {
        Err(rejected("the operands stand too far out"))
    }
}

fn shift(solids: &mut [Vec<Tri>], middle: [f64; 3]) {
    for point in solids.iter_mut().flatten().flatten() {
        for (v, m) in point.iter_mut().zip(middle) {
            *v -= m;
        }
    }
}

fn failure(why: SolidBooleanFailure) -> KernelFailure {
    match why {
        SolidBooleanFailure::BudgetTripped => KernelFailure::Pending,
        SolidBooleanFailure::Nonconforming => {
            rejected("the faces could not be split along their intersections")
        }
    }
}

fn rejected(what: &str) -> KernelFailure {
    KernelFailure::Rejected(format!("ifc-lite boolean: {what}"))
}

fn all_to_kernel(meshes: &[Mesh]) -> Result<Vec<Vec<Tri>>, KernelFailure> {
    meshes.iter().map(to_kernel).collect()
}

/// The mesh's triangles in kernel units.
fn to_kernel(mesh: &Mesh) -> Result<Vec<Tri>, KernelFailure> {
    let corner = |i: u32| {
        let point = mesh.points.get(i as usize)?;
        Some(point.map(|v| v * UNITS_PER_METRE))
    };
    mesh.triangles
        .iter()
        .map(|&[a, b, c]| Some([corner(a)?, corner(b)?, corner(c)?]))
        .collect::<Option<_>>()
        .ok_or_else(|| rejected("a triangle of an operand has no such point"))
}

/// The triangles as an indexed mesh in metres, back from `middle`: each point once, in the order
/// the triangles name it. A triangle whose corners the f64 coordinates bring together has no area
/// and is left out.
fn from_kernel(tris: &[Tri], middle: [f64; 3]) -> Result<Mesh, KernelFailure> {
    let mut mesh = Mesh::default();
    let mut index: HashMap<[u64; 3], u32> = HashMap::new();
    for tri in tris {
        let mut corners = [0; 3];
        for (corner, point) in corners.iter_mut().zip(tri) {
            // `+ 0.0` writes -0 as 0, which is the same place.
            let point = [0, 1, 2].map(|k| (point[k] + middle[k]) / UNITS_PER_METRE + 0.0);
            let next = u32::try_from(mesh.points.len()).map_err(|_| rejected("too many points"))?;
            *corner = *index.entry(point.map(f64::to_bits)).or_insert(next);
            if *corner == next {
                mesh.points.push(point);
            }
        }
        let [a, b, c] = corners;
        if a != b && b != c && c != a {
            mesh.triangles.push(corners);
        }
    }
    Ok(mesh)
}
