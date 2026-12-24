// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The frame a voided host is cut in: the root of its placement chain.
//!
//! Opening classification and the void-cut strategy chain read axis
//! alignment, bounds and f32 positions in whatever frame the operands are in.
//! In world coordinates that made the cut depend on where the model sits: the
//! same building under a rotated `IfcSite` took different strategies and came
//! back with a different triangulation.
//!
//! The root of a host's placement chain, when it is an `IfcSite`'s placement,
//! is the rigid placement of the whole model. While a
//! [`CutFrameScope`] is open, every placement the router resolves is
//! expressed relative to that root and the model RTC offset reads as zero, so
//! the host, its openings and the whole cut see what they would see with the
//! root at the origin. The void program then places the finished cut by the
//! root placement, and the RTC shift with it.
//!
//! Relative placements come from [`placement::resolve_chain_relative`], which
//! composes only the links below the root: the root's own numbers never enter
//! the cut. A chain whose root is the identity is in this frame already and
//! keeps the caller's, and so does a chain whose root places something other
//! than a site (a storey or a host placed absolutely): moving such a host to
//! another root that keeps it where it is must leave its mesh as it was, and
//! only the caller's frame does that.
//!
//! Either frame is moved by whole metres to the host ([`CutFrame`])
//! when the host lies [`FRAME_REACH_M`] or more from its origin. Host and
//! cutters hold f32 positions, whose rounding out there tilts and shifts
//! their faces by more than the cut's own grid: a recess then no longer
//! starts on the face it was modelled on (#14570). The offset is read as the
//! router's RTC offset, so everything that places a mesh or a cutter
//! subtracts it in f64 before rounding.

mod choice;
pub(crate) use choice::{CutFrame, Fit, RootPlacement};

use super::{instancing_enabled, GeometryRouter};
use crate::math::aabb::Aabb3;
use crate::math::mat4;
use crate::placement::{self, PlacementResult};
use crate::{coord_is_large, Mesh};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};
use nalgebra::Matrix4;
use rustc_hash::FxHashMap;
use std::cell::{Cell, RefCell};

/// How far from the origin of its cut frame a host may lie: from here on one
/// f32 step is at least half the kernel's snap grid.
pub(crate) const FRAME_REACH_M: f64 = 64.0;

/// Whether a point is [`FRAME_REACH_M`] or more out on an axis.
fn is_out_of_reach(p: [f64; 3]) -> bool {
    p.iter().any(|v| v.abs() >= FRAME_REACH_M)
}

/// A frame placements resolve in: relative to the placement `base`, or the
/// caller's frame without one, and `offset` as the RTC offset (metres).
#[derive(Clone, Copy, PartialEq)]
struct OpenFrame {
    base: Option<u32>,
    offset: (f64, f64, f64),
}

/// The open cut frame of one router, and the relative placements resolved
/// under its base, keyed by placement id.
#[derive(Default)]
pub(crate) struct CutFrameSlot {
    open: Cell<Option<OpenFrame>>,
    relative: RefCell<FxHashMap<u32, Matrix4<f64>>>,
}

/// Restores the frame that was open before it on drop, an unwind included.
pub(crate) struct CutFrameScope<'a> {
    slot: &'a CutFrameSlot,
    previous: Option<OpenFrame>,
}

impl Drop for CutFrameScope<'_> {
    fn drop(&mut self) {
        if self.slot.open.replace(self.previous) != self.previous {
            self.slot.relative.borrow_mut().clear();
        }
    }
}

impl GeometryRouter {
    /// Resolve placements in `frame` until the scope drops.
    fn enter_cut_frame(&self, frame: OpenFrame) -> CutFrameScope<'_> {
        let slot = &self.cut_frame;
        let previous = slot.open.replace(Some(frame));
        if previous != Some(frame) {
            slot.relative.borrow_mut().clear();
        }
        CutFrameScope { slot, previous }
    }

    #[inline]
    pub(crate) fn in_cut_frame(&self) -> bool {
        self.cut_frame.open.get().is_some()
    }

    /// The offset the open cut frame is read with; `None` when none is open.
    #[inline]
    pub(in crate::router) fn cut_frame_offset(&self) -> Option<(f64, f64, f64)> {
        self.cut_frame.open.get().map(|frame| frame.offset)
    }

    /// Whether raw coordinates at `point` (metres, item frame) are rebased in
    /// f64 before they are rounded. A cut needs its operands on the kernel's
    /// grid, so a moved cut frame rebases them from [`FRAME_REACH_M`] on.
    pub(in crate::router) fn raw_point_is_far(&self, point: (f64, f64, f64)) -> bool {
        coord_is_large(point) || (self.in_cut_frame() && is_out_of_reach([point.0, point.1, point.2]))
    }

    /// `product`'s unscaled `ObjectPlacement` in the open frame: the world
    /// transform when none is open. `Ok(None)` is an absent placement in the
    /// world frame; under a cut frame an absent placement is the world
    /// origin, so it resolves to the inverse of the frame's root.
    pub(super) fn placement_in_frame(
        &self,
        product: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> PlacementResult<Option<Matrix4<f64>>> {
        let Some(base_id) = self.cut_frame.open.get().and_then(|frame| frame.base) else {
            return placement::resolve_object_placement(product, decoder);
        };
        let target = decoder.resolve_optional(product, slot::IfcProduct::OBJECT_PLACEMENT.index())?;
        // No placement has id 0, so it keys the absent one.
        let key = target.as_ref().map_or(0, |placement| placement.id);
        if let Some(known) = self.cut_frame.relative.borrow().get(&key) {
            return Ok(Some(*known));
        }
        let base = decoder.decode_by_id(base_id)?;
        let relative = match &target {
            Some(placement) => placement::resolve_chain_relative(placement, &base, decoder)?,
            None => finite_inverse(&placement::resolve_chain(&base, decoder)?).ok_or(
                placement::PlacementError::Policy { at: base_id, rule: "placement frame is not invertible" },
            )?,
        };
        self.cut_frame.relative.borrow_mut().insert(key, relative);
        Ok(Some(relative))
    }

    /// Place a mesh cut in a root frame into the caller's frame by the root
    /// placement. Runs with the cut frame closed, so the world step sees the
    /// caller's RTC offset. The object-frame capture (#1474) is the cut's
    /// bounds in the host's own frame, paired with the host's whole
    /// placement; with a singular host placement every part carries none.
    ///
    /// The cut is welded first, for the reason [`Self::place_mesh`] gives:
    /// the weld keys on f32 bits, so welding the placed result would make the
    /// vertex buffer depend on where the model sits (#4103).
    pub(crate) fn place_root_frame_cut(&self, mesh: &mut Mesh, at: &RootPlacement) {
        crate::mesh_weld::weld_mesh(mesh);
        // As `place_mesh` does for a placed product: a host cut in a root
        // frame has a placement.
        if let Some(meta) = mesh.instance_meta.as_mut() {
            meta.transform = mat4::from_na(&at.host);
        }
        self.bake_root_frame_cut(mesh, at);
    }

    /// [`Self::place_root_frame_cut`] for a sub-mesh, carrying its UVs.
    pub(crate) fn place_root_frame_cut_sub(&self, sub: &mut crate::SubMesh, at: &RootPlacement) {
        crate::mesh_weld::weld_sub_mesh(sub);
        // As `place_sub_meshes` does: only with instancing on.
        if instancing_enabled() {
            if let Some(meta) = sub.mesh.instance_meta.as_mut() {
                meta.transform = mat4::from_na(&at.host);
            }
        }
        self.bake_root_frame_cut(&mut sub.mesh, at);
    }

    // Out of line, as is `bounds_in`: both placement paths reach it, and
    // inlining it into each cost 500 bytes of engine wasm.
    #[inline(never)]
    fn bake_root_frame_cut(&self, mesh: &mut Mesh, at: &RootPlacement) {
        debug_assert!(!self.in_cut_frame(), "a root-frame cut is placed with its frame closed");
        // Bounds the cut carried could be in any frame it passed through, so
        // they are recomputed. The bake would pair root-frame bounds with
        // `root`; the host's own frame is what the capture promises.
        let bounds = at.to_host.filter(|_| !mesh.positions.is_empty()).map(|to_host| {
            let b = bounds_in(mesh, &to_host);
            let enclose = super::super::processing::raw_rebase::enclosing_f32;
            let (lo, hi) = (b.min.map(|v| enclose(v, true)), b.max.map(|v| enclose(v, false)));
            [lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]]
        });
        // The frame's offset is part of `root`; only the caller's is left.
        mesh.rtc_applied = false;
        self.transform_mesh_world(mesh, &at.root);
        // Written after the bake, which captures its own pair.
        (mesh.local_bounds, mesh.local_to_world) = (bounds, at.to_host.map(|_| mat4::from_na(&at.host)));
    }
}

fn finite_inverse(m: &Matrix4<f64>) -> Option<Matrix4<f64>> {
    m.try_inverse().filter(is_finite_matrix)
}

fn is_finite_matrix(m: &Matrix4<f64>) -> bool {
    m.iter().all(|v| v.is_finite())
}

/// The f64 box of `mesh`'s positions mapped by `m`.
#[inline(never)]
fn bounds_in(mesh: &Mesh, m: &Matrix4<f64>) -> Aabb3 {
    let o = mesh.origin;
    Aabb3::from_points(mesh.positions.chunks_exact(3).map(|c| {
        let p = m.transform_point(&nalgebra::Point3::new(c[0] as f64 + o[0], c[1] as f64 + o[1], c[2] as f64 + o[2]));
        [p.x, p.y, p.z]
    }))
}
