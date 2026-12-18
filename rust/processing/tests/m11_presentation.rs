// SPDX-License-Identifier: MPL-2.0
#![cfg(feature = "retained-runtime")]
// Exercise the production copy with hand mesh evidence, without a fabricated runtime receipt.
use ifc_lite_geometry::{program::transactions::Resources as OwnedResourceContext, resource::{self, Reservation}};
use ifc_lite_processing::element::retained_runtime::{RetainedExecutionError, ShapePart};
mod runtime { pub use ifc_lite_processing::element::retained_runtime::ReceiptMesh; }
mod publication { pub(super) use super::ShapePart; }
#[allow(dead_code)]
#[path = "../src/element/session_retained/storage.rs"]
mod storage;
use storage::Storage;
#[path = "../src/element/session_retained/publication_mesh.rs"]
mod publication_mesh;

const POSITIONS: [f64; 15] = [0.,0.,0., 1.,0.,0., 1.,1.,0., 0.,1.,0., 0.,0.,1.];
const INDICES: [u32; 9] = [0,1,2, 0,2,3, 0,4,1];
const FACES: [u32; 3] = [17,17,93]; // two triangles of one plane, one of another; not dense indices
const FRAME: [f64; 16] = [1.,0.,0.,0., 0.,1.,0.,0., 0.,0.,1.,0., 10.,20.,30.,1.];

fn copy(curved: bool) -> Result<ShapePart, RetainedExecutionError> {
    publication_mesh::copy_part(runtime::ReceiptMesh { positions: &POSITIONS, indices: &INDICES, faces: &FACES },
        FRAME, curved, &OwnedResourceContext::capture_current(), &mut Storage::default())
}

#[test]
fn m11_0_7955_copy_preserves_triangle_face_partition_without_claiming_persistent_identity() {
    for curved in [false, true] {
        let part = copy(curved).unwrap();
        assert_eq!(part.positions, POSITIONS);
        assert_eq!(part.indices, INDICES);
        assert_eq!(part.world_from_object, FRAME);
        assert_eq!(part.curved, curved, "the receipt's curvature flag is copied, not defaulted");
        assert_eq!(part.revision_local_faces, FACES, "every triangle retains the authenticated revision-local face partition");
        assert!(part.normals.is_none() && part.appearance.is_none() && part.faces.is_none() && part.instance_key.is_none());
        assert!(part.layer.is_none() && part.capped_volume_m3.is_none() && part.surface.is_none());
        assert!(!part.halfspace_clipped && !part.source_exact, "a copy claims no clip or exact-source proof");
    }
}

// #7955: the copy reserves its storage before it grows, so a spent live-byte
// budget refuses the receipt instead of copying it uncharged.
#[test]
fn m11_0_7955_copy_refuses_when_the_live_byte_budget_cannot_hold_it() {
    use resource::{Dimension, ExecutionAccount, ExecutionPolicy, ProgramStop, ResourceLimits};
    let limits = ResourceLimits { live_bytes: Some(64), ..Default::default() };
    let account = ExecutionAccount::new(ExecutionPolicy::Bounded(limits));
    let refusal = account.scope(|| copy(false)).expect_err("15 positions need more than 64 live bytes");
    assert!(matches!(&refusal, RetainedExecutionError::Stopped(ProgramStop::ResourceRefused(failure))
        if failure.dimension == Dimension::LiveBytes), "{refusal:?}");
    assert!(ExecutionAccount::new(ExecutionPolicy::Bounded(ResourceLimits::default())).scope(|| copy(false)).is_ok(),
        "the same copy fits the default budget");
}
