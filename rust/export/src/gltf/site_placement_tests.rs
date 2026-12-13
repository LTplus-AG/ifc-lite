// SPDX-License-Identifier: MPL-2.0
//! Cross-assembler site-placement parity tests for `gltf.rs`.

use super::*;

use crate::frame_fixtures::ROTATED_SITE;

/// The scene root's TRS, read back out of a glTF JSON document.
fn root_trs(json: &[u8]) -> (Option<Vec<f64>>, Option<Vec<f64>>) {
    let v: serde_json::Value = serde_json::from_slice(json).expect("glTF JSON");
    let scene = v["scenes"][0]["nodes"][0].as_u64().expect("a scene root") as usize;
    let node = &v["nodes"][scene];
    let read = |k: &str| {
        node.get(k)
            .and_then(|a| a.as_array())
            .map(|a| a.iter().map(|x| x.as_f64().expect("number")).collect::<Vec<_>>())
    };
    (read("translation"), read("rotation"))
}

fn glb_json(glb: &[u8]) -> Vec<u8> {
    let len = u32::from_le_bytes(glb[12..16].try_into().expect("header")) as usize;
    glb[20..20 + len].to_vec()
}

/// Every export path has to put the model in the same place.
#[test]
fn every_export_path_agrees_where_the_model_is() {
    let opts = GltfOptions::default();
    let bytes = ROTATED_SITE.as_bytes();

    let plain = root_trs(&glb_json(&try_export_glb(bytes, &opts).expect("has geometry")));
    let bounded = root_trs(&glb_json(
        &try_export_glb_streaming_bounded(bytes, &opts).expect("has geometry").0,
    ));
    let streaming = root_trs(
        &export_gltf_streaming(bytes, &opts, usize::MAX, |_| {})
            .expect("the fixture has render geometry"),
    );

    assert_eq!(plain, bounded, "bounded disagrees with plain");
    assert_eq!(plain, streaming, "streaming disagrees with plain");

    let (t, r) = plain;
    let t = t.expect("the root carries the site translation");
    let r = r.expect("the root carries the site rotation");
    // Site at (1000, 2000, 0) in IFC Z-up is (1000, 0, -2000) in Y-up.
    assert!((t[0] - 1000.0).abs() < 1.0, "translation {t:?}");
    assert!((t[2] + 2000.0).abs() < 3.0, "translation {t:?}");
    // 90 degrees about the glTF up-axis.
    assert!(r[1].abs() > 0.7 && r[3].abs() > 0.7, "rotation {r:?}");
    assert!(r[0].abs() < 1e-6 && r[2].abs() < 1e-6, "rotation {r:?}");
}

/// Bounded (single-pass retained vs forced two-pass), quantized, and streaming
/// glTF paths must remain byte-deterministic across repeated invocations.
#[test]
fn bounded_quantized_and_streaming_paths_are_byte_deterministic() {
    let bytes = ROTATED_SITE.as_bytes();

    let single_pass = GltfOptions::default().with_single_pass_budget_bytes(u64::MAX);
    let two_pass = GltfOptions {
        single_pass_budget_bytes: 0,
        ..GltfOptions::default()
    };
    let (glb_retained, stats_retained) =
        try_export_glb_streaming_bounded(bytes, &single_pass).expect("retained bounded GLB");
    let (glb_twopass, stats_twopass) =
        try_export_glb_streaming_bounded(bytes, &two_pass).expect("two-pass bounded GLB");
    assert_eq!(glb_retained, glb_twopass, "retained vs two-pass bounded GLB bytes diverged");
    assert_eq!(stats_retained.meshes, stats_twopass.meshes);
    assert_eq!(stats_retained.triangles, stats_twopass.triangles);

    let quant_opts = GltfOptions {
        quantize: true,
        ..GltfOptions::default()
    };
    let q1 = try_export_glb(bytes, &quant_opts).expect("quantized GLB 1");
    let q2 = try_export_glb(bytes, &quant_opts).expect("quantized GLB 2");
    assert_eq!(q1, q2, "quantized GLB bytes must be deterministic");

    let mut bufs_a: Vec<(String, Vec<u8>)> = Vec::new();
    let mut bufs_b: Vec<(String, Vec<u8>)> = Vec::new();
    let stream_opts = GltfOptions::default();
    let json_a = export_gltf_streaming(bytes, &stream_opts, usize::MAX, |b| {
        bufs_a.push((b.name, b.bytes));
    })
    .expect("streaming A");
    let json_b = export_gltf_streaming(bytes, &stream_opts, usize::MAX, |b| {
        bufs_b.push((b.name, b.bytes));
    })
    .expect("streaming B");
    assert_eq!(json_a, json_b, "streaming glTF JSON bytes diverged");
    assert_eq!(bufs_a, bufs_b, "streaming glTF BIN bytes diverged");
}
