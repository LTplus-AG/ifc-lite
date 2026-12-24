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

/// Every export path has to put the model in the same place. Each centres it
/// its own way, so what must agree is the world, not the root's translation.
#[test]
fn every_export_path_agrees_where_the_model_is() {
    let opts = GltfOptions::default();
    let bytes = ROTATED_SITE.as_bytes();

    let glb = try_export_glb(bytes, &opts).expect("has geometry");
    let plain = root_trs(&glb_json(&glb));
    let mut buffers = Vec::new();
    let streamed = export_gltf_streaming(bytes, &opts, usize::MAX, |b| buffers.push(b.bytes))
        .expect("the fixture has render geometry");
    let streaming = root_trs(&streamed);

    assert_eq!(plain.1, streaming.1, "streaming disagrees about the rotation");
    let (json, bin) = super::tests::parse_glb(&glb);
    let runs: Vec<&[u8]> = buffers.iter().map(Vec::as_slice).collect();
    let streamed = serde_json::from_slice(&streamed).expect("glTF JSON");
    let (a, b) = (super::tests::world_aabb(&json, &[&bin]), super::tests::world_aabb(&streamed, &runs));
    for k in 0..3 {
        let off = (a.0[k] - b.0[k]).abs().max((a.1[k] - b.1[k]).abs());
        assert!(off < 1e-4, "axis {k}: {a:?} against {b:?}");
    }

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

/// The GLB, plain and quantized, and the multi-buffer glTF have the same bytes
/// on every run.
#[test]
fn every_export_path_is_byte_deterministic() {
    let bytes = ROTATED_SITE.as_bytes();
    let plain = || try_export_glb(bytes, &GltfOptions::default()).expect("GLB");
    assert!(plain() == plain(), "GLB bytes must be deterministic");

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
