// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::Scanned;
use crate::{mesh_frame::MeshFrame, ProcessingSink};
use ifc_lite_geometry::GeometryRouter;

/// Collects door topology evidence and keeps only the bodies it needs.
#[inline(never)]
pub(super) fn collect_door_topology(
    content: &[u8],
    scanned: &mut Scanned<'_>,
    sink: &mut dyn ProcessingSink,
    probe_frame: Option<(&GeometryRouter, &MeshFrame)>,
    spatial: bool,
) {
    let mut inputs = crate::door_topology::DoorTopologyInputs::default();
    inputs.collect(
        scanned.jobs.iter().map(|job| (job.id, &job.ifc_type)),
        &scanned.spans.fills_rels,
        &scanned.spans.void_rels,
        &mut scanned.decoder,
        spatial,
    );
    inputs.collect_curtain_panels(&scanned.spans.aggregate_rels, &mut scanned.decoder);
    inputs.collect_boundaries(content, &mut scanned.decoder);
    inputs.collect_finish_walls(content, &scanned.spans.defines_by_type, &mut scanned.decoder);
    if let Some((router, frame)) = probe_frame {
        inputs.keep_nearby_separators(router, frame, &mut scanned.decoder);
    }
    scanned.jobs.retain(|job| inputs.needs_mesh(job.id));
    sink.on_door_topology_inputs(inputs);
}
