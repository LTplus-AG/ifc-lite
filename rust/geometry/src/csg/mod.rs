// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! CSG (Constructive Solid Geometry) Operations
//!
//! Fast triangle clipping and boolean operations.

use crate::diagnostics::{BoolFailure, BoolFailureReason, BoolOp};
use crate::error::Result;
use crate::mesh::Mesh;
use nalgebra::Point3;
use std::cell::RefCell;

mod census;
pub use census::{reset_csg_census, take_csg_census, CsgCensus, CsgCensusContext, CsgOpRecord};
use census::record_csg_op;
mod consolidate;
mod cut_loss;
mod degenerate_check;
mod finer_cut;
mod folded_cut;
mod group_cut;
mod half;
mod level_plate;
pub(crate) use level_plate::is_level_plate;
mod normals;
mod open_host;
mod opening_pairing;
mod single_cut;
pub(crate) mod plane_eps;
mod primitives;
mod source_cleanup;
mod topology_diagnostic;
mod union;
mod work_refusal;
pub(crate) use work_refusal::FailureBatch;

pub use group_cut::{GroupCut, GroupReject};
pub use normals::calculate_normals;
pub use primitives::{ClipResult, Plane, Triangle, TriangleVec};
pub(crate) use consolidate::{boundary_rings, tri_is_needle, ConsolidationBoundary, ConsolidationOutcome};

/// CSG Clipping Processor
pub struct ClippingProcessor {
    /// Floor for [`Self::clip_mesh`]'s projected classification epsilon (and
    /// the whole tolerance [`Self::clip_triangle`] still uses). Raw `f64`,
    /// never rescaled by `unit_scale`, so its unit is the caller's: file units
    /// on the `processors/boolean` path, METRES on `router/layers`. See
    /// [`plane_eps`] for the frames, the sizing and the KNOWN LIMITATION.
    pub epsilon: f64,
    /// Metres per caller unit (consolidation, closure audit, and open-host recut).
    length_unit_scale: f64,
    /// Whether an opening can end on a floor inside this host ([`is_level_plate`]).
    pocket_host: bool,
    /// Boolean / CSG failures recorded since the last `take_failures()`.
    /// Interior-mutable so the existing `&self` API stays unchanged.
    failures: RefCell<Vec<BoolFailure>>,
    work_refusals: RefCell<Vec<(usize, crate::kernel::budget::incidence_work::Refusal)>>,
}

impl ClippingProcessor {
    /// For the openings of one host.
    pub(crate) fn for_openings(pocket_host: bool) -> Self {
        Self { pocket_host, ..Self::new() }
    }

    /// Create a new clipping processor
    pub fn new() -> Self {
        Self {
            epsilon: 1e-6,
            length_unit_scale: 1.0,
            pocket_host: false,
            failures: RefCell::new(Vec::new()),
            work_refusals: RefCell::default(),
        }
    }

    /// Drain and return the failures recorded by this processor since its
    /// creation (or the last `take_failures` call). The processor's internal
    /// log is cleared.
    pub fn take_failures(&self) -> Vec<BoolFailure> {
        self.take_failure_batch().failures
    }

    /// Number of failures currently buffered (without draining).
    pub fn failure_count(&self) -> usize {
        self.failures.borrow().len()
    }

    /// Discard the failures of a cut replaced by a certified same-host retry, or
    /// of a speculative cut whose result was not kept.
    pub(crate) fn truncate_failures(&self, checkpoint: usize) {
        self.failures.borrow_mut().truncate(checkpoint);
        self.truncate_work_refusals(checkpoint);
    }

    /// Whether any failure recorded since index `since` (a prior
    /// [`failure_count`](Self::failure_count)) was an `OperandTooLarge`
    /// rejection. The void router uses this flag in its warning about
    /// the box fallback (#635). It does not identify which budget tripped.
    pub(crate) fn has_operand_too_large_since(&self, since: usize) -> bool {
        let failures = self.failures.borrow();
        let since = since.min(failures.len());
        failures[since..]
            .iter()
            .any(|f| matches!(f.reason, BoolFailureReason::OperandTooLarge { .. }))
    }

    /// Internal: append a failure record. Public-crate so the boolean
    /// processor in `processors/boolean.rs` can record fallbacks that
    /// happen above the kernel layer.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn record_failure(&self, op: BoolOp, reason: BoolFailureReason) {
        #[cfg(feature = "opening-perf-trace")]
        crate::opening_perf_trace::record(|c| {
            let index = match &reason {
                BoolFailureReason::KernelError(_) => 0,
                BoolFailureReason::KernelOutputInvalid => 1,
                BoolFailureReason::OperandTooLarge { .. } => 2,
                _ => 3,
            };
            c.csg_failures[index] = c.csg_failures[index].saturating_add(1);
        });
        self.failures.borrow_mut().push(BoolFailure::new(op, reason));
    }

    /// Clip a triangle against a plane
    /// Returns triangles that are in front of the plane
    pub fn clip_triangle(&self, triangle: &Triangle, plane: &Plane) -> ClipResult {
        plane_eps::clip_triangle_with_epsilon(triangle, plane, self.epsilon)
    }

    /// Validate mesh for common issues
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn validate_mesh(&self, mesh: &Mesh) -> bool {
        // Check for NaN/Inf in positions
        if mesh.positions.iter().any(|v| !v.is_finite()) {
            return false;
        }
        // Check for NaN/Inf in normals
        if mesh.normals.iter().any(|v| !v.is_finite()) {
            return false;
        }
        // Check for valid triangle indices
        let vertex_count = mesh.vertex_count();
        for idx in &mesh.indices {
            if *idx as usize >= vertex_count {
                return false;
            }
        }

        true
    }

    /// Clip an entire mesh against a plane.
    ///
    /// The classification epsilon is per-axis f32 rounding noise projected
    /// onto `plane`'s own normal and floored at [`Self::epsilon`]; see
    /// [`plane_eps`] for why it must scale with coordinate magnitude, why the
    /// magnitude is tracked per axis rather than maxed over all three, and why
    /// `near_band_from_extent` is deliberately not reused.
    pub fn clip_mesh(&self, mesh: &Mesh, plane: &Plane) -> Result<Mesh> {
        Ok(self.clip_mesh_at(mesh, plane, self.clip_eps(mesh, plane)))
    }

    /// The epsilon [`Self::clip_mesh`] classifies `mesh` against `plane` with.
    pub(crate) fn clip_eps(&self, mesh: &Mesh, plane: &Plane) -> f64 {
        plane_eps::PlaneEps::new(mesh, self.epsilon).for_normal(&plane.normal)
    }

    /// [`Self::clip_mesh`] with an epsilon already taken, such as that of the
    /// whole host for one part of it. A kept vertex lies up to that far behind
    /// `plane`, so whoever looks for the section has to look that far too.
    pub(crate) fn clip_mesh_at(&self, mesh: &Mesh, plane: &Plane, eps: f64) -> Mesh {
        self.clip_triangles(mesh, &mesh.indices, plane, eps)
    }

    /// The part in front of `plane` of the triangles of `mesh` named by `indices`.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn clip_triangles(&self, mesh: &Mesh, indices: &[u32], plane: &Plane, eps: f64) -> Mesh {
        record_csg_op(3, mesh.triangle_count(), 0);
        let mut result = Mesh::new();
        // Spares small clips the first growth steps, for a few kilobytes at most.
        let corners = indices.len().min(192);
        result.indices.reserve(corners);
        result.positions.reserve(3 * corners);
        result.normals.reserve(3 * corners);

        // Process each triangle
        let vert_count = mesh.positions.len() / 3;
        for i in (0..indices.len()).step_by(3) {
            if i + 2 >= indices.len() {
                break;
            }
            let i0 = indices[i] as usize;
            let i1 = indices[i + 1] as usize;
            let i2 = indices[i + 2] as usize;

            // Bounds check vertex indices
            if i0 >= vert_count || i1 >= vert_count || i2 >= vert_count {
                continue;
            }

            // Get triangle vertices
            let v0 = Point3::new(
                mesh.positions[i0 * 3] as f64,
                mesh.positions[i0 * 3 + 1] as f64,
                mesh.positions[i0 * 3 + 2] as f64,
            );
            let v1 = Point3::new(
                mesh.positions[i1 * 3] as f64,
                mesh.positions[i1 * 3 + 1] as f64,
                mesh.positions[i1 * 3 + 2] as f64,
            );
            let v2 = Point3::new(
                mesh.positions[i2 * 3] as f64,
                mesh.positions[i2 * 3 + 1] as f64,
                mesh.positions[i2 * 3 + 2] as f64,
            );

            let triangle = Triangle::new(v0, v1, v2);

            // Clip triangle
            match plane_eps::clip_triangle_with_epsilon(&triangle, plane, eps) {
                ClipResult::AllFront(tri) => {
                    // Keep original triangle
                    add_triangle_to_mesh(&mut result, &tri);
                }
                ClipResult::AllBehind => {
                    // Discard triangle
                }
                ClipResult::Split(triangles) => {
                    // Add clipped triangles
                    for tri in triangles {
                        add_triangle_to_mesh(&mut result, &tri);
                    }
                }
            }
        }

        result
    }
}

impl Default for ClippingProcessor {
    fn default() -> Self {
        Self::new()
    }
}

/// Add a triangle to a mesh
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn add_triangle_to_mesh(mesh: &mut Mesh, triangle: &Triangle) {
    let base_idx = mesh.vertex_count() as u32;

    // One append per buffer: this runs for every triangle a clip keeps.
    let (a, b, c, n) = (triangle.v0, triangle.v1, triangle.v2, triangle.normal());
    let corners = [a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z];
    let normals = [n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z];
    mesh.positions.extend_from_slice(&corners.map(|v| v as f32));
    mesh.normals.extend_from_slice(&normals.map(|v| v as f32));
    mesh.indices.extend_from_slice(&[base_idx, base_idx + 1, base_idx + 2]);
}

#[cfg(test)]
#[path = "csg_tests.rs"]
mod csg_tests;
