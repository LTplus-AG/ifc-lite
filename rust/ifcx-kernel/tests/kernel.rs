// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The ifc-lite kernel against ifcx-param's bake: the example pins, the outlines the slice
//! emits, and the failures ifc-lite contributes. The same tests run on wasm32 in Node:
//! `wasm-pack test --node rust/ifcx-kernel --test kernel` (.github/workflows/determinism.yml).

mod slice;

#[cfg(target_arch = "wasm32")]
use wasm_bindgen_test::wasm_bindgen_test as test;

use ifc_lite_ifcx_kernel::IfcLiteKernel;
use ifcx_param::hash::digest;
use ifcx_param::kernel::{Kernel, KernelFailure, Outline};

#[test]
fn the_examples_bake_to_their_pinned_digests_and_paths() {
    slice::assert_pins();
}

/// The handle's `ifcxparam::ref` digest and `inputsHash` are the ones `casement-in-wall.ifcx`
/// stores, so the bake writer's occurrence is the example's.
#[test]
fn the_handle_occurrence_hashes_as_the_example() {
    let h = &slice::HANDLE;
    assert_eq!(
        digest(h.definition.as_bytes()),
        "sha256-304c23bed51decaec839fa4f6ed093d25c0988d8c412128d5155bf3a2bf9321b"
    );
    let slice = slice::write_slice();
    assert!(slice.contains(
        "\"inputsHash\":\"sha256-3cc388874b5b1912382c4201c7f3c560a095e58304e4ead920fb407801f1819b\""
    ));
}

#[test]
fn the_slice_file_is_pinned() {
    slice::assert_slice_pinned();
}

/// The viewer's sample is the writer's output; regenerate it with the `bake_writer` example.
#[cfg(not(target_arch = "wasm32"))]
#[test]
fn the_viewer_sample_is_the_slice_file() {
    let sample = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../apps/viewer/public/samples/param-slice.ifcx"
    );
    let committed = std::fs::read_to_string(sample).expect("the viewer sample is committed");
    assert!(
        committed == slice::write_slice(),
        "{sample} is stale: run `cargo run -p ifc-lite-ifcx-kernel --example bake_writer -- apps/viewer/public/samples/param-slice.ifcx` from the repo root"
    );
}

fn square(side: f64) -> Vec<[f64; 2]> {
    vec![[0.0, 0.0], [side, 0.0], [side, side], [0.0, side]]
}

/// A hollow outline extrudes, its inner ring a hole, and the kernel hands back the rules mesh:
/// eight triangles per outline point, none on the caps of a circle-free hollow.
#[test]
fn a_hollow_outline_extrudes() {
    let inner = vec![[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]];
    let hollow = Outline::Hollow {
        outer: square(1.0),
        inner,
    };
    let mesh = IfcLiteKernel
        .extrude(&hollow, [0.0, 2.0])
        .expect("extrudes");
    assert_eq!(mesh.points.len(), 16);
    assert_eq!(mesh.triangles.len(), 32);
}

/// A solid ifc-lite cannot extrude is rejected, whatever the rules would give: here a zero
/// depth, which the rules mesh as two coincident caps.
#[test]
fn ifc_lite_rejects_what_it_cannot_extrude() {
    match IfcLiteKernel.extrude(&Outline::Polygon(square(1.0)), [1.0, 1.0]) {
        Err(KernelFailure::Rejected(reason)) => assert!(reason.contains("ifc-lite"), "{reason}"),
        other => panic!("expected a rejection, got {other:?}"),
    }
}

/// A circle whose ring points coincide (a tiny radius far from the origin) extrudes to no
/// triangles in ifc-lite and is rejected, though the rules would mesh it as degenerate fans.
#[test]
fn ifc_lite_rejects_an_empty_extrusion() {
    let circle = Outline::Circle {
        ring: vec![[1000.0, 0.0]; 16],
        centre: [1000.0, 0.0],
    };
    match IfcLiteKernel.extrude(&circle, [0.0, 1.0]) {
        Err(KernelFailure::Rejected(reason)) => {
            assert!(reason.contains("no triangles"), "{reason}")
        }
        other => panic!("expected a rejection, got {other:?}"),
    }
}

/// An outline its own frame placed comes with its cap triangulated. The kernel keeps that cap: the
/// one here is not the one clipping these points would give.
#[test]
fn a_placed_outline_keeps_its_cap() {
    let cap = vec![[1, 2, 3], [1, 3, 0]];
    let placed = Outline::PlacedPolygon {
        points: square(1.0),
        cap: cap.clone(),
    };
    let mesh = IfcLiteKernel
        .extrude(&placed, [0.0, 2.0])
        .expect("extrudes");
    assert_eq!(mesh.points.len(), 8);
    assert_eq!(mesh.triangles.len(), 12);
    let top: Vec<_> = cap.iter().map(|t| t.map(|i| i + 4)).collect();
    assert_eq!(mesh.triangles[2..4], top);

    let clipped = IfcLiteKernel
        .extrude(&Outline::Polygon(square(1.0)), [0.0, 2.0])
        .expect("extrudes");
    assert_ne!(mesh.triangles[2..4], clipped.triangles[2..4]);
}

/// A full turn has no caps, so a placed outline arrives there with an empty one.
#[test]
fn a_placed_outline_turns_fully_without_a_cap() {
    let points = square(1.0).into_iter().map(|[u, v]| [u + 1.0, v]).collect();
    let placed = Outline::PlacedPolygon {
        points,
        cap: Vec::new(),
    };
    let mesh = IfcLiteKernel
        .revolve(&placed, std::f64::consts::TAU)
        .expect("revolves");
    assert!(!mesh.triangles.is_empty());
}
