// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! ifcx-param's bake through the ifc-lite kernel: the example pins and the slice file. The same
//! tests run on wasm32 in Node, with those of `booleans`:
//! `wasm-pack test --node rust/ifcx-kernel --test kernel` (.github/workflows/determinism.yml).

mod booleans;
mod slice;

#[cfg(target_arch = "wasm32")]
use wasm_bindgen_test::wasm_bindgen_test as test;

use ifcx_param::hash::digest;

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
