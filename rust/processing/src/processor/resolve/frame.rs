// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Placement resolution and frame publication before the first batch.

use super::super::model_needs::RtcGeometrySpans;
use super::super::unit_routers::UnitRouters;
use super::Scanned;
use crate::mesh_frame::MeshFrame;
use crate::processor::{
    diagnostics, native_to_baked, FrameEvent, ProcessingRequest, ProcessingSink,
};
use crate::project_units::ProjectUnitPlan;
use ifc_lite_geometry::GeometryRouter;

/// The auxiliary router, the IfcSite and IfcBuilding placements and the mesh
/// frame, each placement read in the units of its own project. The returned
/// router has project 1's. Raises `on_frame` before any batch.
pub(super) fn placement_phase(
    content: &[u8],
    req: &ProcessingRequest,
    sink: &mut dyn ProcessingSink,
    s: &mut Scanned<'_>,
    project_units: &ProjectUnitPlan,
    rtc_spans: &RtcGeometrySpans,
) -> (
    GeometryRouter,
    Option<Vec<f64>>,
    Option<Vec<f64>>,
    MeshFrame,
) {
    // Not drained: meshes nothing. Pinned by rust/geometry/tests/issue_3821_auxiliary_routers_mesh_nothing.rs.
    let mut router = diagnostics::unit_router(project_units.scales_for_class(0)); // refused with the unit (#7678)
    router.set_tessellation_quality(req.quality);
    let routers = UnitRouters::new(project_units, &router);
    let mut placement = |pos: Option<(usize, usize)>| -> Option<Vec<f64>> {
        pos.and_then(|(start, end)| {
            let entity = s.decoder.decode_at_uncached(start, end).ok()?;
            let matrix = routers
                .of(entity.id, &mut s.decoder)?
                .resolve_scaled_placement(&entity, &mut s.decoder)
                .ok()?;
            Some(matrix.to_vec())
        })
    };
    // A cancelled pass still announces a frame, but skips the file sampling.
    let cancelled = req.is_cancelled();
    let site_transform = placement(s.site_pos.filter(|_| !cancelled));
    let building_transform = placement(s.building_pos.filter(|_| !cancelled));

    // The RTC sample window is the file's, not this pipeline's job list
    // (#4611): `rtc_spans` preserves the scan's original file-order geometry
    // spans before priority sorting or filtering, avoiding a redundant
    // whole-file `EntityScanner` pass.
    let detected_rtc_offset = (!cancelled)
        .then(|| rtc_spans.detect(&routers, content, &s.jobs, &mut s.decoder))
        .flatten();
    routers.finish(&mut s.decoder);

    // The three-tier frame selection lives on `MeshFrame::select`; this is
    // the site-tier caller (the browser pre-pass passes no site).
    let frame = MeshFrame::select(site_transform.as_deref(), detected_rtc_offset);
    router.set_rtc_offset(frame.rtc_offset());
    // Basis and frame come from one value, so they cannot disagree; fires before any batch.
    let (rx, ry, rz) = frame.rtc_offset();
    let baked_basis = native_to_baked(
        frame.coordinate_space(),
        site_transform.as_deref(),
        [rx, ry, rz],
    );
    sink.on_frame(&FrameEvent { frame, baked_basis });
    (router, site_transform, building_transform, frame)
}
