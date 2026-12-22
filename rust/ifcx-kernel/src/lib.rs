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
//!   a whole micrometre comes back as itself once bake has rounded the result.
//! - **Near faces**: a cutter's face, or a face of another operand of a union, that runs within
//!   about 8 micrometres of a parallel one is taken to lie in its plane. From 32 m off the origin
//!   on, that distance grows with the coordinates.
//! - **Triangles** are the kernel's own. Flat faces are not merged again (provisional).
//! - **Failures**: a spent work budget leaves the instance pending. An arrangement that does not
//!   conform, and a result that is open or whose volume its operands rule out, are rejections.

mod check;

use std::collections::HashMap;

use ifc_lite_geometry::kernel::arrangement::Tri;
use ifc_lite_geometry::kernel::mesh_bridge::{subtract_solid, union_solids, SolidBooleanFailure};
use ifcx_param::kernel::{Kernel, KernelFailure, Mesh};

/// Kernel units per metre. The kernel's grid is 2^-16 of its unit; 16 makes that 2^-20 m. A power
/// of two, so scaling there and back changes no digit.
const UNITS_PER_METRE: f64 = 16.0;

/// The ifc-lite [`Kernel`].
#[derive(Debug, Default, Clone, Copy)]
pub struct IfcLiteKernel;

impl Kernel for IfcLiteKernel {
    fn difference(&mut self, first: &Mesh, others: &[Mesh]) -> Result<Mesh, KernelFailure> {
        let host = to_kernel(first)?;
        let cutters = all_to_kernel(others)?;
        // The kernel does not intersect a cutter with another, so they become one solid first.
        let united;
        let cutter = match cutters.as_slice() {
            [] => return Ok(first.clone()),
            [one] => one,
            many => {
                united = union(many)?;
                &united
            }
        };
        let out = subtract_solid(&host, cutter).map_err(failure)?;
        check::difference(&host, cutter, &out).map_err(rejected)?;
        from_kernel(&out)
    }

    fn union(&mut self, operands: &[Mesh]) -> Result<Mesh, KernelFailure> {
        from_kernel(&union(&all_to_kernel(operands)?)?)
    }
}

fn union(operands: &[Vec<Tri>]) -> Result<Vec<Tri>, KernelFailure> {
    let out = union_solids(operands).map_err(failure)?;
    check::union(operands, &out).map_err(rejected)?;
    Ok(out)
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

/// The triangles as an indexed mesh in metres: each point once, in the order the triangles name
/// it. A triangle whose corners the f64 coordinates bring together has no area and is left out.
fn from_kernel(tris: &[Tri]) -> Result<Mesh, KernelFailure> {
    let mut mesh = Mesh::default();
    let mut index: HashMap<[u64; 3], u32> = HashMap::new();
    for tri in tris {
        let mut corners = [0; 3];
        for (corner, point) in corners.iter_mut().zip(tri) {
            // `+ 0.0` writes -0 as 0, which is the same place.
            let point = point.map(|v| v / UNITS_PER_METRE + 0.0);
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
