// SPDX-License-Identifier: MPL-2.0
//! B187 (#14048): the rational-disk gate opens only on sound meshes of BOTH
//! pipes. A fault peer proves refusal; `retained_sweep.rs` runs the actual SDK.
#![cfg(unix)]
use ifc_lite_geometry_runtime::{SmlibWorker, WorkerError};
use std::path::Path;

fn qualify(mode: &str) -> (SmlibWorker, Result<Vec<f64>, WorkerError>) {
    let directory =
        std::env::temp_dir().join(format!("ifclite-disk-{}-{mode}", std::process::id()));
    let _ = std::fs::remove_dir_all(&directory);
    std::fs::create_dir(&directory).unwrap();
    let peer = directory.join("peer");
    std::os::unix::fs::symlink(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/disk-witness-peer.py"),
        &peer,
    )
    .unwrap();
    std::fs::write(directory.join("mode"), mode).unwrap();
    let mut worker = SmlibWorker::spawn(&peer).unwrap();
    let result = worker.qualify_rational_disks();
    std::fs::remove_dir_all(directory).unwrap();
    (worker, result)
}

#[test]
fn analytic_bounds_of_both_pipes_qualify() {
    let (worker, result) = qualify("sound");
    assert_eq!(result.unwrap().len(), 2);
    assert_ne!(worker.incarnation(), 0);
}

/// Volume and manifold answers are sound here: only the mesh is wrong.
fn assert_mesh_refused(mode: &str) {
    let (worker, result) = qualify(mode);
    assert!(
        matches!(
            result,
            Err(WorkerError::Unqualified(
                "rational pipe bounds witness failed"
            ))
        ),
        "{mode}: {result:?}"
    );
    assert_ne!(
        worker.incarnation(),
        0,
        "{mode}: a refusal keeps the worker"
    );
}

#[test]
fn empty_curved_pipe_mesh_does_not_qualify() {
    assert_mesh_refused("empty");
}

#[test]
fn curved_pipe_mesh_outside_its_analytic_bounds_does_not_qualify() {
    for mode in ["misplaced", "truncated"] {
        assert_mesh_refused(mode);
    }
}
