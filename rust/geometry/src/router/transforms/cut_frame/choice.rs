// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The frame one voided host is cut in: chosen for the host, fitted to its
//! walked geometry, and taken once to place the finished cut.

use super::{bounds_in, finite_inverse, is_finite_matrix, is_out_of_reach, CutFrameScope, OpenFrame};
use crate::math::aabb::Aabb3;
use crate::placement::{self, LinkKind};
use crate::{coord_is_large, GeometryRouter, Mesh};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};
use nalgebra::{Matrix4, Point3, Vector3};

/// Where a finished cut goes. `root` maps the cut frame into the world and
/// `host` is the host's whole placement, both in metres; `to_host` maps the
/// cut frame into the host's own, and is `None` when the host placement is
/// singular or not finite.
pub(crate) struct RootPlacement {
    pub(crate) root: Matrix4<f64>,
    pub(crate) host: Matrix4<f64>,
    pub(super) to_host: Option<Matrix4<f64>>,
}

/// The frame one voided host is cut in.
pub(crate) enum CutFrame {
    /// Not chosen yet: the host's first request chooses it.
    Unchosen,
    /// The frame the caller is in.
    Outer,
    /// The root `base` of the host's placement chain, or the caller's frame
    /// without one, less `offset`; where the finished cut goes, and the
    /// caller's RTC offset.
    Root { base: Option<u32>, offset: (f64, f64, f64), at: RootPlacement, rtc: (f64, f64, f64) },
}

impl CutFrame {
    /// Choose the frame once. The caller's frame is kept when `own_frame` is
    /// false (the host's geometry arrived placed), when a cut frame is open
    /// already, and when the host's placement cannot be read or inverted.
    pub(crate) fn choose(
        &mut self,
        host: &DecodedEntity,
        own_frame: bool,
        router: &GeometryRouter,
        decoder: &mut EntityDecoder,
    ) {
        if !matches!(self, Self::Unchosen) {
            return;
        }
        *self = Self::Outer;
        if !own_frame || router.in_cut_frame() {
            return;
        }
        let Some(frame) = Self::root_of(host, router, decoder).or_else(|| Self::around(host, router, decoder)) else {
            return;
        };
        *self = frame;
        // The host lies where its placement puts its own first point.
        let Self::Root { at: RootPlacement { to_host: Some(to_host), .. }, .. } = self else {
            return;
        };
        let first = router.first_raw_vertex(host, decoder).unwrap_or_default();
        if let Some(in_frame) = to_host.try_inverse() {
            let p = in_frame.transform_point(&Point3::new(first.0, first.1, first.2));
            self.move_near([p.x, p.y, p.z]);
        }
    }

    /// The root of the host's placement chain. `None` when the chain has no
    /// root that moves anything: no placement, an unreadable one, a root that
    /// is not an `IfcSite`'s `IfcLocalPlacement`, one that is the identity or
    /// singular, or a host placement that does not resolve relative to it.
    fn root_of(host: &DecodedEntity, router: &GeometryRouter, decoder: &mut EntityDecoder) -> Option<Self> {
        let placement = decoder.resolve_optional(host, slot::IfcProduct::OBJECT_PLACEMENT.index()).ok()??;
        let base = *placement::chain(&placement, decoder).ok()?.last()?;
        if base.kind != LinkKind::Local {
            return None;
        }
        let base_entity = decoder.decode_by_id(base.id).ok()?;
        let mut root = placement::resolve_chain(&base_entity, decoder).ok()?;
        router.scale_transform(&mut root);
        // The frame is left through the root's inverse (`placement_in_frame`),
        // so that must be finite too: a finite root far out can overflow it.
        let moves = root != Matrix4::identity() && is_finite_matrix(&root) && finite_inverse(&root).is_some();
        // The site lookup reads the source once per model; a root that moves
        // nothing never needs it.
        if !moves || !decoder.is_site_placement(base.id) {
            return None;
        }
        let mut in_root = placement::resolve_chain_relative(&placement, &base_entity, decoder).ok()?;
        router.scale_transform(&mut in_root);
        let at = RootPlacement { root, host: root * in_root, to_host: finite_inverse(&in_root) };
        Some(Self::Root { base: Some(base.id), offset: (0.0, 0.0, 0.0), at, rtc: router.rtc_offset() })
    }

    /// The caller's own frame, ready to be moved to the host.
    fn around(host: &DecodedEntity, router: &GeometryRouter, decoder: &mut EntityDecoder) -> Option<Self> {
        let host = router.resolve_object_placement(host, decoder).ok()?.transform;
        Self::outer(host, router.rtc_offset())
    }

    fn outer(host: Matrix4<f64>, rtc: (f64, f64, f64)) -> Option<Self> {
        let root = Matrix4::new_translation(&Vector3::new(rtc.0, rtc.1, rtc.2));
        let to_host = Some(finite_inverse(&host)? * root);
        Some(Self::Root { base: None, offset: rtc, at: RootPlacement { root, host, to_host }, rtc })
    }

    /// Whether this is another frame than the caller's.
    fn differs(&self) -> bool {
        matches!(self, Self::Root { base, offset, rtc, .. } if base.is_some() || offset != rtc)
    }

    /// Open the frame on `router`, if this host is cut in one of its own.
    pub(crate) fn enter<'r>(&self, router: &'r GeometryRouter) -> Option<CutFrameScope<'r>> {
        match self {
            Self::Root { base, offset, .. } if self.differs() => {
                Some(router.enter_cut_frame(OpenFrame { base: *base, offset: *offset }))
            }
            _ => None,
        }
    }

    /// Move the frame's origin by whole metres to `centre`, a point in it
    /// that is out of reach. Returns the step.
    fn move_near(&mut self, centre: [f64; 3]) -> Option<[f64; 3]> {
        let Self::Root { offset, at, .. } = self else {
            return None;
        };
        if !is_out_of_reach(centre) || centre.iter().any(|v| !v.is_finite()) {
            return None;
        }
        let step = centre.map(f64::round);
        *offset = (offset.0 + step[0], offset.1 + step[1], offset.2 + step[2]);
        let by = Matrix4::new_translation(&Vector3::from(step));
        at.root *= by;
        at.to_host = at.to_host.map(|to_host| to_host * by);
        Some(step)
    }

    /// Fit the frame to the host's walked geometry. Geometry beyond
    /// [`crate::LARGE_COORD_THRESHOLD_METERS`] in a root frame gives that
    /// frame up: f32 positions that far out need the model RTC offset, which
    /// only the caller's frame applies. The host must then be walked again.
    /// Geometry out of reach otherwise takes the frame along: whole metres
    /// come off its positions without rounding.
    pub(crate) fn fit<'m>(&mut self, meshes: impl Iterator<Item = &'m mut Mesh>) -> Fit {
        let Self::Root { base, at, rtc, .. } = self else {
            return Fit::Kept;
        };
        let meshes: Vec<_> = meshes.filter(|mesh| !mesh.is_empty()).collect();
        let identity = Matrix4::identity();
        let bounds = meshes.iter().fold(Aabb3::EMPTY, |all, mesh| all.union(&bounds_in(mesh, &identity)));
        let large = |p: [f64; 3]| coord_is_large((p[0], p[1], p[2]));
        if base.is_some() && !meshes.is_empty() && (large(bounds.min) || large(bounds.max)) {
            *self = Self::outer(at.host, *rtc).unwrap_or(Self::Outer);
            return Fit::GivenUp;
        }
        let centre = [0, 1, 2].map(|k| (bounds.min[k] + bounds.max[k]) / 2.0);
        let Some(step) = self.move_near(centre) else {
            return Fit::Kept;
        };
        for mesh in meshes {
            if mesh.origin == [0.0; 3] {
                for p in mesh.positions.chunks_exact_mut(3) {
                    (0..3).for_each(|k| p[k] = (f64::from(p[k]) - step[k]) as f32);
                }
            } else {
                (0..3).for_each(|k| mesh.origin[k] -= step[k]);
            }
        }
        Fit::Moved
    }

    /// The bounds `mesh` has in the caller's frame once placed, for the host
    /// diagnostic. `None` when the mesh is in the caller's frame already.
    pub(crate) fn outer_bounds(&self, mesh: &Mesh) -> Option<((f32, f32, f32), (f32, f32, f32))> {
        let Self::Root { at, rtc, .. } = self else {
            return None;
        };
        if !self.differs() {
            return None;
        }
        let Aabb3 { min, max } = bounds_in(mesh, &at.root);
        let (lo, hi) = ([min[0] - rtc.0, min[1] - rtc.1, min[2] - rtc.2], [max[0] - rtc.0, max[1] - rtc.1, max[2] - rtc.2]);
        Some(((lo[0] as f32, lo[1] as f32, lo[2] as f32), (hi[0] as f32, hi[1] as f32, hi[2] as f32)))
    }

    /// The root and host placements in the caller's frame, handed out once:
    /// the finished cut is placed by them exactly one time, and the host is
    /// in the caller's frame from then on.
    pub(crate) fn take_placement(&mut self) -> Option<RootPlacement> {
        let differs = self.differs();
        match std::mem::replace(self, Self::Outer) {
            Self::Root { at, .. } if differs => Some(at),
            _ => None,
        }
    }
}

/// What [`CutFrame::fit`] did to the frame.
#[derive(PartialEq)]
pub(crate) enum Fit {
    Kept,
    /// The frame and the walked geometry moved to the host.
    Moved,
    /// The host must be walked again in the caller's frame.
    GivenUp,
}
