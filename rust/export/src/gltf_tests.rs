// SPDX-License-Identifier: MPL-2.0
//! Tests for `gltf.rs`, split out under the house pattern (AGENTS.md).
//!
//! The module-size ratchet counts non-test lines, so tests that grow with the
//! module live beside it rather than inside it.

use super::*;
// The exporters route through the quality-carrying entry point now, so the
// plain one is named here rather than inherited from the parent module.
use ifc_lite_processing::process_geometry;
use ifc_lite_processing::TessellationQuality;

#[test]
fn issue_7955_j5_texture_option_matches_the_encoder_feature() {
    let bytes = include_bytes!("../../geometry/tests/fixtures/mapped_instances_synthetic.ifc");
    let result = try_export_glb(bytes, &GltfOptions::default().with_textures(true));
    if cfg!(feature = "gltf-textures") {
        assert!(result.is_ok(), "enabled texture export accepts the option");
    } else {
        assert_eq!(result.unwrap_err().code(), "UNSUPPORTED_OPTION");
    }
}

/// Parse a GLB and return (json: Value, bin: Vec<u8>).
pub(crate) fn parse_glb(glb: &[u8]) -> (Value, Vec<u8>) {
    // Assert the literal magic bytes (not a derived constant) so a wrong magic
    // constant in the writer can't pass the test self-consistently.
    assert_eq!(&glb[0..4], b"glTF", "glTF magic");
    assert_eq!(u32::from_le_bytes(glb[4..8].try_into().unwrap()), 2, "version 2");
    let total = u32::from_le_bytes(glb[8..12].try_into().unwrap()) as usize;
    assert_eq!(total, glb.len(), "header total length matches");

    let json_len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    assert_eq!(&glb[16..20], b"JSON", "JSON chunk tag");
    let json_start = 20;
    let json_end = json_start + json_len;
    let json: Value = serde_json::from_slice(&glb[json_start..json_end]).expect("valid JSON");

    let bin_len = u32::from_le_bytes(glb[json_end..json_end + 4].try_into().unwrap()) as usize;
    assert_eq!(&glb[json_end + 4..json_end + 8], b"BIN\0", "BIN tag");
    let bin = glb[json_end + 8..json_end + 8 + bin_len].to_vec();
    (json, bin)
}

#[test]
fn with_index_glb_is_byte_identical() {
    // The shared-index path must emit byte-for-byte the same GLB as the
    // self-indexing path — it only injects an index equal to the one
    // `try_export_glb_with_stats` builds internally. Guards the two from drifting.
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");
    let opts = GltfOptions::default();
    let (plain, _) = try_export_glb_with_stats(&bytes, &opts).expect("has geometry");
    let idx = Arc::new(crate::build_entity_index(&bytes));
    let (shared, _) =
        try_export_glb_with_stats_with_index(&bytes, &opts, idx).expect("has geometry");
    assert_eq!(plain, shared, "shared-index GLB must equal self-indexed GLB");
}

#[test]
fn tessellation_quality_reaches_the_exporter_and_changes_the_mesh() {
    // The feature this PR adds, pinned end to end rather than at the seam.
    //
    // `GltfOptions::default()` is Medium and is the golden-output identity, so
    // a test that only exercises the default cannot tell whether the option is
    // wired at all - it would pass identically against the old
    // `process_geometry` call that ignored quality entirely. Coarse must
    // therefore produce a DIFFERENT GLB, and the direction matters too: a
    // coarser tessellation on a curve-bearing model emits fewer vertices, so
    // asserting merely "not equal" would also pass if the option were routed
    // to the wrong parameter and produced some other change.
    // `fixture_opt`, not `fixture`: the house rule is to SKIP when the corpus
    // is not fetched rather than throw. The eprintln keeps a zero-coverage run
    // visible instead of masquerading as a pass (the Greptile #1511 lesson).
    let Some(bytes) = crate::test_support::fixture_opt("ara3d/duplex.ifc") else {
        eprintln!("skipping tessellation_quality_reaches_the_exporter: corpus not fetched");
        return;
    };

    let (medium, medium_stats) =
        try_export_glb_with_stats(&bytes, &GltfOptions::default()).expect("has geometry");
    let (coarse, coarse_stats) = try_export_glb_with_stats(
        &bytes,
        &GltfOptions { tessellation_quality: TessellationQuality::Low, ..Default::default() },
    )
    .expect("has geometry");

    assert_ne!(
        medium, coarse,
        "Low tessellation must not produce the Medium GLB - the option is not reaching \
         `process_geometry_filtered_with_quality` if these are equal"
    );
    assert!(
        coarse.len() < medium.len(),
        "coarser tessellation should emit a SMALLER GLB (medium {} bytes, coarse {} bytes); \
         a difference in the other direction means the quality was routed somewhere unintended",
        medium.len(),
        coarse.len()
    );
    // Both must still be real exports: a quality value that broke meshing
    // would also satisfy the two assertions above by emitting nothing.
    assert!(medium_stats.meshes > 0, "medium export produced no meshes");
    assert!(coarse_stats.meshes > 0, "coarse export produced no meshes");
}

#[test]
fn default_tessellation_quality_is_the_golden_medium() {
    // Guards the identity the rest of the golden tests rest on: adding the
    // option must not have moved the default output.
    let Some(bytes) = crate::test_support::fixture_opt("ara3d/duplex.ifc") else {
        eprintln!("skipping default_tessellation_quality_is_the_golden_medium: corpus not fetched");
        return;
    };
    let (implicit, _) =
        try_export_glb_with_stats(&bytes, &GltfOptions::default()).expect("has geometry");
    let (explicit, _) = try_export_glb_with_stats(
        &bytes,
        &GltfOptions { tessellation_quality: TessellationQuality::Medium, ..Default::default() },
    )
    .expect("has geometry");
    assert_eq!(implicit, explicit, "default must be byte-identical to explicit Medium");
}

// ── #1516: streaming shared-index + fail-fast size ────────────────────

/// The names and the option kept for callers of the former two-pass route
/// write the same file as the plain ones.
#[test]
#[allow(deprecated)]
fn deprecated_glb_names_write_the_same_file() {
    let bytes = far_apart_fixture("10.", true);
    let bytes = bytes.as_bytes();
    for quantize in [false, true] {
        let opts = GltfOptions { quantize, ..GltfOptions::default() };
        let plain = try_export_glb_with_stats(bytes, &opts).expect("has geometry");
        let index = Arc::new(crate::build_entity_index(bytes));
        let same = [
            try_export_glb_streaming_bounded(bytes, &opts),
            try_export_glb_streaming_bounded_with_index(bytes, &opts, index),
            try_export_glb_with_stats(bytes, &opts.with_single_pass_budget_bytes(1)),
        ];
        for other in same {
            assert!(other.expect("has geometry") == plain, "quantize={quantize}");
        }
    }
}

/// The shared-index MULTI-BUFFER path must produce an identical `.gltf` JSON
/// and identical external buffers as the self-indexing one.
#[test]
fn gltf_streaming_with_index_is_byte_identical() {
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");
    let opts = GltfOptions::default();
    let cap = 256 * 1024;

    let mut plain_bufs: Vec<Vec<u8>> = Vec::new();
    let plain_json = export_gltf_streaming(&bytes, &opts, cap, |b| plain_bufs.push(b.bytes)).expect("duplex has geometry");

    let idx = Arc::new(crate::build_entity_index(&bytes));
    let mut shared_bufs: Vec<Vec<u8>> = Vec::new();
    let shared_json =
        export_gltf_streaming_with_index(&bytes, &opts, idx, cap, |b| shared_bufs.push(b.bytes))
            .expect("duplex has geometry");

    assert_eq!(plain_json, shared_json, "shared-index .gltf JSON must match");
    assert_eq!(plain_bufs, shared_bufs, "shared-index buffers must match");
}

/// `project_glb_size` returns the EXACT size of the GLB, without holding its
/// geometry, so a caller can pick single GLB or multi-buffer up front.
#[test]
fn project_glb_size_matches_the_export() {
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");
    for quantize in [false, true] {
        let opts = GltfOptions { quantize, ..GltfOptions::default() };
        let proj = project_glb_size(&bytes, &opts);
        let (glb, stats) = try_export_glb_with_stats(&bytes, &opts).expect("has geometry");
        assert_eq!(proj.total_bytes as usize, glb.len(), "quantize={quantize}");
        assert_eq!(proj.bin_bytes as usize, parse_glb(&glb).1.len(), "quantize={quantize}");
        assert!(proj.fits_single_glb, "duplex fits a single GLB");
        assert_eq!(proj.stats, stats, "projected stats must match the export");
        // Shared-index projection must agree with the self-indexed one.
        let idx = Arc::new(crate::build_entity_index(&bytes));
        let proj_idx = project_glb_size_with_index(&bytes, &opts, idx);
        assert_eq!(proj_idx.total_bytes, proj.total_bytes);
        assert_eq!(proj_idx.bin_bytes, proj.bin_bytes);
    }
}

/// A file or stream gets the bytes the in-memory export returns, and is told
/// their number first; its errors come back typed.
#[test]
fn write_glb_streams_the_same_file() {
    let ifc = far_apart_fixture("10.", true);
    let opts = GltfOptions::default().with_include_metadata(true);
    let (want, stats) = try_export_glb_with_stats(ifc.as_bytes(), &opts).expect("has geometry");
    let mut told = 0;
    let open = |size| {
        told = size;
        Ok(Vec::new())
    };
    let (got, streamed) = write_glb(ifc.as_bytes(), &opts, None, open).expect("has geometry");
    assert!(got == want && told as usize == want.len());
    assert_eq!(streamed, stats);

    let full = |_| Err::<Vec<u8>, _>(std::io::Error::other("disk full"));
    let err = write_glb(ifc.as_bytes(), &opts, None, full).expect_err("nothing to write to");
    assert_eq!(err.code(), "SERIALIZATION_FAILED");
    assert!(err.to_string().contains("disk full"), "{err}");
    // A refused export opens nothing.
    let refused = write_glb(GEOMETRYLESS_IFC.as_bytes(), &opts, None, |_| -> std::io::Result<Vec<u8>> {
        panic!("opened a file for an empty model")
    });
    assert_eq!(refused.map(drop), Err(ExportError::NoRenderGeometry));
}

// ── KHR_mesh_quantization ────────────────────────────────────────────

/// Column-major 4x4 multiply, `a * b`.
fn mat_mul(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut c = [0.0; 16];
    for col in 0..4 {
        for row in 0..4 {
            c[col * 4 + row] = (0..4).map(|k| a[k * 4 + row] * b[col * 4 + k]).sum();
        }
    }
    c
}
fn transform_point(m: &[f64; 16], p: [f64; 3]) -> [f64; 3] {
    [
        m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
        m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
        m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
    ]
}
/// Local transform of a glTF node from its `matrix`, or its `translation`/`scale` TRS.
fn node_local(node: &Value) -> [f64; 16] {
    if let Some(m) = node.get("matrix").and_then(Value::as_array) {
        let mut out = [0.0; 16];
        for (i, v) in m.iter().enumerate() {
            out[i] = v.as_f64().unwrap();
        }
        return out;
    }
    let t = node.get("translation").and_then(Value::as_array);
    let s = node.get("scale").and_then(Value::as_array);
    let r = node.get("rotation").and_then(Value::as_array);
    let g = |a: Option<&Vec<Value>>, i: usize, d: f64| {
        a.and_then(|a| a.get(i)).and_then(Value::as_f64).unwrap_or(d)
    };
    // Unit quaternion (x, y, z, w) -> 3x3, then T * R * S (column-major).
    let (qx, qy, qz, qw) = (g(r, 0, 0.0), g(r, 1, 0.0), g(r, 2, 0.0), g(r, 3, 1.0));
    let rot = [
        [1.0 - 2.0 * (qy * qy + qz * qz), 2.0 * (qx * qy - qz * qw), 2.0 * (qx * qz + qy * qw)],
        [2.0 * (qx * qy + qz * qw), 1.0 - 2.0 * (qx * qx + qz * qz), 2.0 * (qy * qz - qx * qw)],
        [2.0 * (qx * qz - qy * qw), 2.0 * (qy * qz + qx * qw), 1.0 - 2.0 * (qx * qx + qy * qy)],
    ];
    let sc = [g(s, 0, 1.0), g(s, 1, 1.0), g(s, 2, 1.0)];
    let mut out = [0.0; 16];
    for c in 0..3 {
        for row in 0..3 {
            out[c * 4 + row] = rot[row][c] * sc[c];
        }
    }
    out[12] = g(t, 0, 0.0);
    out[13] = g(t, 1, 0.0);
    out[14] = g(t, 2, 0.0);
    out[15] = 1.0;
    out
}
/// Decode one POSITION accessor (f32 or normalized SHORT) to local-space points.
fn decode_positions(json: &Value, bufs: &[&[u8]], acc_idx: usize) -> Vec<[f64; 3]> {
    let acc = &json["accessors"][acc_idx];
    let bv = &json["bufferViews"][acc["bufferView"].as_u64().unwrap() as usize];
    let bin = bufs[bv["buffer"].as_u64().unwrap() as usize];
    let base = bv["byteOffset"].as_u64().unwrap_or(0) as usize
        + acc["byteOffset"].as_u64().unwrap_or(0) as usize;
    let count = acc["count"].as_u64().unwrap() as usize;
    let ct = acc["componentType"].as_u64().unwrap();
    // Respect the declared byteStride (don't assume tight packing — the quantized
    // SHORT VEC3 attrs are padded to an 8-byte stride).
    let csz = if ct == 5126 { 4 } else { 2 };
    let stride = bv["byteStride"].as_u64().map(|s| s as usize).unwrap_or(csz * 3);
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let comp = |k: usize| -> f64 {
            let o = base + i * stride + k * csz;
            match ct {
                5126 => f32::from_le_bytes(bin[o..o + 4].try_into().unwrap()) as f64,
                5122 => {
                    let s = i16::from_le_bytes(bin[o..o + 2].try_into().unwrap());
                    (s as f64 / 32767.0).max(-1.0) // normalized SHORT
                }
                other => panic!("unexpected POSITION componentType {other}"),
            }
        };
        out.push([comp(0), comp(1), comp(2)]);
    }
    out
}
/// World-space AABB over every mesh node, walking the scene graph (handles the
/// quantized nested dequant child nodes via the accumulated transform).
pub(crate) fn world_aabb(json: &Value, bufs: &[&[u8]]) -> ([f64; 3], [f64; 3]) {
    let nodes = json["nodes"].as_array().unwrap();
    let ident = {
        let mut m = [0.0; 16];
        m[0] = 1.0; m[5] = 1.0; m[10] = 1.0; m[15] = 1.0;
        m
    };
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    let mut stack: Vec<(usize, [f64; 16])> = json["scenes"][0]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| (n.as_u64().unwrap() as usize, ident))
        .collect();
    while let Some((ni, parent)) = stack.pop() {
        let node = &nodes[ni];
        let world = mat_mul(&parent, &node_local(node));
        if let Some(mi) = node.get("mesh").and_then(Value::as_u64) {
            let acc = json["meshes"][mi as usize]["primitives"][0]["attributes"]["POSITION"]
                .as_u64()
                .unwrap() as usize;
            for p in decode_positions(json, bufs, acc) {
                let w = transform_point(&world, p);
                for k in 0..3 {
                    lo[k] = lo[k].min(w[k]);
                    hi[k] = hi[k].max(w[k]);
                }
            }
        }
        if let Some(children) = node.get("children").and_then(Value::as_array) {
            for c in children {
                stack.push((c.as_u64().unwrap() as usize, world));
            }
        }
    }
    (lo, hi)
}

#[test]
fn quantized_glb_matches_f32_world_bounds() {
    // The quantized path reconstructs the same WORLD geometry as f32 — proves the
    // per-mesh dequant + placement (incl. the nested instanced dequant nodes)
    // compose correctly. Compared via world-space AABB within a few mm.
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");
    let (f32_glb, _) =
        try_export_glb_with_stats(&bytes, &GltfOptions::default()).expect("has geometry");
    let (q_glb, _) = try_export_glb_with_stats(
        &bytes,
        &GltfOptions { quantize: true, ..Default::default() },
    )
    .expect("has geometry");
    let (j0, b0) = parse_glb(&f32_glb);
    let (j1, b1) = parse_glb(&q_glb);
    let (lo0, hi0) = world_aabb(&j0, &[&b0]);
    let (lo1, hi1) = world_aabb(&j1, &[&b1]);
    for k in 0..3 {
        assert!(
            (lo0[k] - lo1[k]).abs() < 0.01 && (hi0[k] - hi1[k]).abs() < 0.01,
            "world AABB axis {k} drifted: f32 [{},{}] vs quant [{},{}]",
            lo0[k], hi0[k], lo1[k], hi1[k]
        );
    }
}

// ── multi-buffer glTF ────────────────────────────────────────────────

/// Run a streaming export and collect the buffers in index order.
fn streaming_export(bytes: &[u8], opts: &GltfOptions, cap: usize) -> (Value, Vec<Vec<u8>>) {
    let mut buffers: Vec<Vec<u8>> = Vec::new();
    let json = export_gltf_streaming(bytes, opts, cap, |b| {
        // Buffers are flushed in order buffer0.bin, buffer1.bin, ...
        assert_eq!(b.name, format!("buffer{}.bin", buffers.len()));
        buffers.push(b.bytes);
    })
    .expect("the fixture has render geometry");
    (serde_json::from_slice(&json).unwrap(), buffers)
}

#[test]
fn multibuffer_splits_and_matches_single_glb() {
    // A tiny cap forces the geometry across several < cap buffers; the reconstructed
    // world geometry must equal the single-GLB output exactly (f32, same bytes, just
    // split). Proves the chunked bufferView/accessor reindexing is correct.
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");
    let opts = GltfOptions::default();
    let (glb, _) = try_export_glb_with_stats(&bytes, &opts).expect("has geometry");
    let (gj, gb) = parse_glb(&glb);
    let (lo0, hi0) = world_aabb(&gj, &[&gb]);

    // Above duplex's largest single mesh (~67 KB) so the cap is respected, but small
    // enough to force a multi-buffer split. (A single mesh over the cap legitimately
    // gets its own over-cap buffer — geometry can't span buffers.)
    let cap = 256 * 1024;
    let (j, bufs) = streaming_export(&bytes, &opts, cap);
    assert!(bufs.len() >= 2, "cap must split; got {} buffers", bufs.len());
    for b in &bufs {
        assert!(b.len() <= cap, "buffer {} exceeds cap {cap}", b.len());
    }
    // The .gltf declares one buffer per chunk, each with an external uri.
    let decl = j["buffers"].as_array().unwrap();
    assert_eq!(decl.len(), bufs.len());
    for (k, b) in decl.iter().enumerate() {
        assert_eq!(b["uri"], Value::String(format!("buffer{k}.bin")));
        assert_eq!(b["byteLength"].as_u64().unwrap() as usize, bufs[k].len());
    }
    let refs: Vec<&[u8]> = bufs.iter().map(Vec::as_slice).collect();
    let (lo1, hi1) = world_aabb(&j, &refs);
    for k in 0..3 {
        assert!(
            (lo0[k] - lo1[k]).abs() < 1e-4 && (hi0[k] - hi1[k]).abs() < 1e-4,
            "multi-buffer world AABB axis {k} drifted from single GLB"
        );
    }
}

#[test]
fn multibuffer_quantized_roundtrips() {
    // Quantization + multi-buffer compose: quantized geometry split across chunks
    // still reconstructs the f32 world bounds (within mm) and stays < cap.
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");
    let (glb, _) =
        try_export_glb_with_stats(&bytes, &GltfOptions::default()).expect("has geometry");
    let (gj, gb) = parse_glb(&glb);
    let (lo0, hi0) = world_aabb(&gj, &[&gb]);

    let cap = 64 * 1024;
    let (j, bufs) = streaming_export(&bytes, &GltfOptions { quantize: true, ..Default::default() }, cap);
    assert!(bufs.len() >= 2);
    assert!(j["extensionsRequired"].as_array().unwrap().iter().any(|e| e == "KHR_mesh_quantization"));
    let refs: Vec<&[u8]> = bufs.iter().map(Vec::as_slice).collect();
    let (lo1, hi1) = world_aabb(&j, &refs);
    for k in 0..3 {
        assert!((lo0[k] - lo1[k]).abs() < 0.01 && (hi0[k] - hi1[k]).abs() < 0.01);
    }
}

#[test]
fn quantized_normal_compensation_survives_nonuniform_scale() {
    // The bug Greptile caught: a normal stored raw is distorted by the node's
    // non-uniform dequant scale. Verify the compensation — store `normalize(half⊙N)`,
    // and after the renderer applies `S(1/half)` (inverse-transpose of the node
    // scale) the rendered direction is the original N. Includes the 10×10×0.3 m slab.
    let cases: [([f64; 3], [f64; 3]); 3] = [
        ([5.0, 5.0, 0.15], [0.70710678, 0.0, 0.70710678]), // slab, 45° face
        ([5.0, 5.0, 0.15], [0.0, 0.0, 1.0]),               // axis-aligned (already ok)
        ([3.0, 0.2, 7.0], [0.3, 0.5, 0.81]),               // arbitrary beam-ish
    ];
    for (half, n_in) in cases {
        // normalize input
        let l = (n_in[0] * n_in[0] + n_in[1] * n_in[1] + n_in[2] * n_in[2]).sqrt();
        let n = [n_in[0] / l, n_in[1] / l, n_in[2] / l];
        // stored = normalize(half ⊙ N)  (what push_mesh_quantized writes)
        let mut s = [n[0] * half[0], n[1] * half[1], n[2] * half[2]];
        let sl = (s[0] * s[0] + s[1] * s[1] + s[2] * s[2]).sqrt();
        s = [s[0] / sl, s[1] / sl, s[2] / sl];
        // rendered = normalize(S(1/half) · stored)  (renderer's normal-matrix step)
        let mut r = [s[0] / half[0], s[1] / half[1], s[2] / half[2]];
        let rl = (r[0] * r[0] + r[1] * r[1] + r[2] * r[2]).sqrt();
        r = [r[0] / rl, r[1] / rl, r[2] / rl];
        for k in 0..3 {
            assert!(
                (r[k] - n[k]).abs() < 1e-6,
                "normal {n:?} under half {half:?} rendered {r:?}, not the original"
            );
        }
    }
}

#[test]
fn multibuffer_is_deterministic() {
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");
    let opts = GltfOptions::default();
    let (j1, b1) = streaming_export(&bytes, &opts, 64 * 1024);
    let (j2, b2) = streaming_export(&bytes, &opts, 64 * 1024);
    assert_eq!(j1, j2, "multi-buffer JSON must be deterministic");
    assert_eq!(b1, b2, "multi-buffer .bin set must be deterministic");
}

#[test]
fn quantized_glb_is_structurally_valid() {
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");
    let (glb, stats) = try_export_glb_with_stats(
        &bytes,
        &GltfOptions { quantize: true, ..Default::default() },
    )
    .expect("has geometry");
    let (json, bin) = parse_glb(&glb);
    assert!(stats.meshes > 0);
    // Extension declared and required.
    let req = json["extensionsRequired"].as_array().expect("extensionsRequired");
    assert!(req.iter().any(|e| e == "KHR_mesh_quantization"));
    // Positions/normals are normalized SHORT; indices are u16 or u32.
    for acc in json["accessors"].as_array().unwrap() {
        let ct = acc["componentType"].as_u64().unwrap();
        if acc["type"] == "VEC3" {
            assert_eq!(ct, 5122, "VEC3 attrs must be SHORT when quantized");
            assert_eq!(acc["normalized"], Value::Bool(true));
        } else {
            assert!(ct == 5123 || ct == 5125, "indices must be u16/u32, got {ct}");
        }
    }
    // Vertex-attribute bufferViews must declare a byteStride that is a multiple of 4
    // (glTF requirement for a bufferView shared by multiple accessors). SHORT VEC3 is
    // padded to 8.
    for bv in json["bufferViews"].as_array().unwrap() {
        if let Some(stride) = bv["byteStride"].as_u64() {
            assert_eq!(stride, 8, "quantized SHORT VEC3 stride must be 8");
            assert!(stride % 4 == 0, "byteStride must be a multiple of 4");
        }
    }
    // Every accessor fits its bufferView (component sizes incl. the quantized types).
    let comp_size = |ct: u64| match ct {
        5126 | 5125 => 4,
        5122 | 5123 => 2,
        5120 | 5121 => 1,
        other => panic!("size for {other}"),
    };
    let n_per = |t: &str| if t == "VEC3" { 3 } else { 1 };
    for acc in json["accessors"].as_array().unwrap() {
        let bv = &json["bufferViews"][acc["bufferView"].as_u64().unwrap() as usize];
        let end = acc["byteOffset"].as_u64().unwrap_or(0)
            + acc["count"].as_u64().unwrap()
                * n_per(acc["type"].as_str().unwrap())
                * comp_size(acc["componentType"].as_u64().unwrap());
        assert!(end <= bv["byteLength"].as_u64().unwrap(), "accessor overruns bufferView");
    }
    assert_eq!(bin.len() as u64, json["buffers"][0]["byteLength"].as_u64().unwrap());
}

#[test]
fn quantized_glb_is_byte_deterministic() {
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");
    let opts = GltfOptions { quantize: true, ..Default::default() };
    let (a, _) = try_export_glb_with_stats(&bytes, &opts).expect("has geometry");
    let (b, _) = try_export_glb_with_stats(&bytes, &opts).expect("has geometry");
    assert_eq!(a, b, "quantized GLB must be byte-deterministic");
}

#[test]
fn quantization_roundtrip_precision() {
    // Per-mesh 16-bit quantize -> dequantize keeps error within one bin (extent /
    // 65534 per axis). Synthetic 10 m mesh: error must be well under a mm.
    let mut pos = Vec::new();
    for i in 0..200u32 {
        let t = i as f32 / 199.0;
        pos.extend_from_slice(&[t * 10.0, t * 3.0, 5.0 - t * 5.0]);
    }
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for p in pos.chunks_exact(3) {
        for k in 0..3 {
            lo[k] = lo[k].min(p[k] as f64);
            hi[k] = hi[k].max(p[k] as f64);
        }
    }
    let center: Vec<f64> = (0..3).map(|k| (lo[k] + hi[k]) * 0.5).collect();
    let half: Vec<f64> = (0..3).map(|k| ((hi[k] - lo[k]) * 0.5).max(f64::MIN_POSITIVE)).collect();
    let mut worst = 0.0f64;
    for p in pos.chunks_exact(3) {
        for k in 0..3 {
            let n = ((p[k] as f64 - center[k]) / half[k]).clamp(-1.0, 1.0);
            let q = (n * 32767.0).round();
            let deq = q / 32767.0 * half[k] + center[k];
            worst = worst.max((deq - p[k] as f64).abs());
        }
    }
    assert!(worst < 0.001, "per-axis quant error {worst} m exceeds 1 mm on a 10 m mesh");
}

#[test]
fn duplex_exports_valid_glb() {
    let (glb, stats) =
        try_export_glb_with_stats(&fixture_or_skip!("ara3d/duplex.ifc"), &GltfOptions::default())
            .expect("has geometry");
    assert!(stats.meshes > 0 && stats.triangles > 0);

    let (json, bin) = parse_glb(&glb);
    assert_eq!(json["asset"]["version"], "2.0");
    assert_eq!(json["asset"]["generator"], "IFC-Lite");
    assert_eq!(json["scene"], 0);

    let nodes = json["nodes"].as_array().unwrap();
    let meshes = json["meshes"].as_array().unwrap();
    // Instancing: one node per element OCCURRENCE + a single root that parents
    // them all. `meshes` is the DEDUPED unique-geometry count (repeated shapes
    // share one mesh), so meshes <= occurrences and json meshes == stats.meshes.
    let occurrences = nodes.len() - 1;
    assert_eq!(meshes.len(), stats.meshes, "json meshes == deduped mesh count");
    assert!(stats.meshes <= occurrences, "unique meshes <= occurrences");

    // Scene has exactly one top-level node: the root. It carries the model
    // centre translation and parents every occurrence node.
    let scene_nodes = json["scenes"][0]["nodes"].as_array().unwrap();
    assert_eq!(scene_nodes.len(), 1, "single root node");
    let root_idx = scene_nodes[0].as_u64().unwrap() as usize;
    let root = &nodes[root_idx];
    assert!(root.get("mesh").is_none(), "root is a transform node, no mesh");
    assert_eq!(
        root["children"].as_array().unwrap().len(),
        occurrences,
        "root parents every occurrence node"
    );
    // Every non-root node references a mesh, and places it by a TRANSLATION, or
    // by a MATRIX when the shape is turned, mirrored or scaled.
    // glTF forbids both `matrix` and `translation` on one node — assert that.
    let mut instanced_nodes = 0usize;
    for (i, n) in nodes.iter().enumerate() {
        if i != root_idx {
            assert!(n["mesh"].is_number(), "element nodes reference a mesh");
            assert!(
                !(n.get("matrix").is_some() && n.get("translation").is_some()),
                "a node never carries both matrix and translation"
            );
            if let Some(m) = n.get("matrix") {
                assert_eq!(m.as_array().unwrap().len(), 16, "node matrix is a 4x4");
                instanced_nodes += 1;
            }
        }
    }
    // duplex repeats geometry, so instancing must have fired: fewer unique meshes
    // than occurrences AND at least one turned occurrence, placed via a node matrix.
    assert!(stats.meshes < occurrences, "duplex repeats geometry -> dedup fired");
    assert!(instanced_nodes > 0, "shared templates are placed via node matrix");

    // Materials present + LIT by default (#1321: no KHR_materials_unlit) +
    // double-sided.
    assert!(!json["materials"].as_array().unwrap().is_empty());
    assert!(
        json.get("extensionsUsed").is_none(),
        "lit by default: no extensionsUsed / unlit extension"
    );
    assert!(
        json["materials"].as_array().unwrap().iter().all(|m| m.get("extensions").is_none()),
        "lit materials carry no extensions"
    );
    assert!(
        json["materials"].as_array().unwrap().iter().all(|m| m["doubleSided"] == true),
        "materials double-sided (IFC winding isn't reliably outward)"
    );

    // Every accessor must fit inside its bufferView (validator-critical).
    let bvs = json["bufferViews"].as_array().unwrap();
    for acc in json["accessors"].as_array().unwrap() {
        let bv = &bvs[acc["bufferView"].as_u64().unwrap() as usize];
        let comp = match acc["componentType"].as_u64().unwrap() {
            5126 | 5125 => 4,
            5123 => 2,
            other => panic!("unexpected componentType {other}"),
        };
        let per = match acc["type"].as_str().unwrap() {
            "VEC3" => 3,
            "SCALAR" => 1,
            other => panic!("unexpected type {other}"),
        };
        let len = acc["count"].as_u64().unwrap() * per * comp;
        let end = acc["byteOffset"].as_u64().unwrap() + len;
        assert!(end <= bv["byteLength"].as_u64().unwrap(), "accessor overruns bufferView");
    }

    // Binary buffer length matches the declared buffer.
    assert_eq!(bin.len(), json["buffers"][0]["byteLength"].as_u64().unwrap() as usize);
}

#[test]
fn from_meshes_glb_preserves_source_welded_vertices() {
    // The faceted-brep per-face vertex duplication is now welded at the mesh
    // SOURCE (`ifc_lite_processing::element::build_mesh_data`), so the
    // viewer's `MeshData` reaches `export_glb_from_meshes` already welded and
    // this path must NOT re-weld — it is a faithful pass-through. Feed a
    // PRE-WELDED GxG plate (unique grid points, shared indices) and assert
    // the export preserves its vertex count and extent exactly. The
    // per-face-duplicated form and its collapse are covered at the source
    // (processing `source_vertex_weld` + geometry `mesh_weld` unit tests).
    const G: usize = 4;
    // (G+1)^2 unique grid vertices, all +Z.
    let mut positions: Vec<f32> = Vec::new();
    let mut normals: Vec<f32> = Vec::new();
    for x in 0..=G {
        for y in 0..=G {
            positions.extend_from_slice(&[x as f32, y as f32, 0.0]);
            normals.extend_from_slice(&[0.0, 0.0, 1.0]);
        }
    }
    let welded_verts = (G + 1) * (G + 1); // 25
    assert_eq!(positions.len() / 3, welded_verts);
    // Two triangles per cell, indexing the shared grid vertices.
    let vid = |x: usize, y: usize| (x * (G + 1) + y) as u32;
    let mut indices: Vec<u32> = Vec::new();
    for x in 0..G {
        for y in 0..G {
            let (a, b, c, d) = (vid(x, y), vid(x + 1, y), vid(x + 1, y + 1), vid(x, y + 1));
            indices.extend_from_slice(&[a, b, c, a, c, d]);
        }
    }

    let (glb, stats) = export_glb_from_meshes(
        &positions,
        &normals,
        &indices,
        &[welded_verts as u32],
        &[indices.len() as u32],
        &[0.5, 0.5, 0.5, 1.0],
        &[0.0, 0.0, 0.0],
        &[1u32],
        true,
        false,
        false, // emissive off (#1427 added the emissive param)
    );
    assert_eq!(stats.triangles, 2 * G * G, "triangles unchanged");

    let (json, _bin) = parse_glb(&glb);
    let pos_acc = json["accessors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["type"] == "VEC3" && a["min"].is_array())
        .expect("position accessor");
    let pos_count = pos_acc["count"].as_u64().unwrap() as usize;
    assert_eq!(
        pos_count, welded_verts,
        "pre-welded source vertices pass through unchanged (no export re-weld / inflation)"
    );

    // World extent preserved: the plate is still GxG and flat (one axis span
    // is 0, the other two are G), regardless of the Y-up axis order.
    let mn: Vec<f64> = pos_acc["min"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
    let mx: Vec<f64> = pos_acc["max"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
    let mut spans: Vec<f64> = (0..3).map(|i| mx[i] - mn[i]).collect();
    spans.sort_by(|a, b| a.partial_cmp(b).unwrap());
    assert!(
        spans[0].abs() < 1e-4 && (spans[1] - G as f64).abs() < 1e-4 && (spans[2] - G as f64).abs() < 1e-4,
        "welded plate keeps its GxG flat extent (spans {spans:?})"
    );
}

#[test]
fn from_meshes_assembles_valid_glb() {
    // Two meshes (a quad each) supplied as already-produced buffers — no re-meshing.
    // Mesh 0: unit quad at origin; Mesh 1: same quad with a non-zero RTC origin.
    let positions: Vec<f32> = vec![
        0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0, // mesh 0
        0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0, // mesh 1
    ];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 0.0, 1.0], 8).flatten().collect();
    let indices: Vec<u32> = vec![0, 1, 2, 0, 2, 3, 0, 1, 2, 0, 2, 3];
    let vertex_counts = vec![4u32, 4];
    let index_counts = vec![6u32, 6];
    let colors = vec![1.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.5]; // red opaque, green translucent
    let origins = vec![0.0, 0.0, 0.0, 1000.0, 2000.0, 3000.0]; // mesh 1 has RTC offset
    let express_ids = vec![10u32, 20];

    let (glb, stats) = export_glb_from_meshes(
        &positions, &normals, &indices, &vertex_counts, &index_counts, &colors, &origins,
        &express_ids, true, true, false,
    );
    assert_eq!(stats.meshes, 2);
    assert_eq!(stats.triangles, 4);
    assert_eq!(stats.materials, 2, "two distinct colors → two materials");

    let (json, bin) = parse_glb(&glb);
    assert_eq!(json["asset"]["generator"], "IFC-Lite");
    let nodes = json["nodes"].as_array().unwrap();
    // 2 element nodes + 1 root.
    assert_eq!(nodes.len(), 3);

    // One root; each element stands where its origin says, through its node.
    // The quads are 1000 / 2000 / 3000 m apart, which no vertex carries.
    let scene_nodes = json["scenes"][0]["nodes"].as_array().unwrap();
    assert_eq!(scene_nodes.len(), 1);
    let root = node_local(&nodes[scene_nodes[0].as_u64().unwrap() as usize]);
    let accs = json["accessors"].as_array().unwrap();
    for (node, want) in nodes[..2].iter().zip([[0.0, 0.0, 0.0], [1000.0, 2000.0, 3000.0]]) {
        let mesh = node["mesh"].as_u64().unwrap() as usize;
        let pa = json["meshes"][mesh]["primitives"][0]["attributes"]["POSITION"].as_u64().unwrap() as usize;
        let world = mat_mul(&root, &node_local(node));
        for (bound, size) in [("min", [0.0; 3]), ("max", [1.0, 1.0, 0.0])] {
            let local: [f64; 3] = std::array::from_fn(|k| accs[pa][bound][k].as_f64().unwrap());
            assert!(local.iter().all(|c| c.abs() <= 1.0), "vertices stay local: {local:?}");
            let want: [f64; 3] = std::array::from_fn(|k| want[k] + size[k]);
            assert_eq!(transform_point(&world, local), want);
        }
    }
    assert_eq!(accs.len(), 3, "equal quads share their geometry across colours");

    // Translucent material → BLEND.
    assert!(json["materials"].as_array().unwrap().iter().any(|m| m["alphaMode"] == "BLEND"));
    assert_eq!(bin.len(), json["buffers"][0]["byteLength"].as_u64().unwrap() as usize);

    // Lit (the call above passed lit = true): no unlit extension anywhere.
    assert!(json.get("extensionsUsed").is_none(), "lit export omits extensionsUsed");
    assert!(
        json["materials"].as_array().unwrap().iter().all(|m| m.get("extensions").is_none()),
        "lit materials carry no extensions"
    );
}

#[test]
fn try_from_meshes_matches_infallible_on_valid_input() {
    // A single unit quad supplied as flat buffers. The fail-closed variant must
    // return byte-for-byte the same GLB as the infallible one when counts are valid.
    let positions: Vec<f32> = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let normals: Vec<f32> = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    let indices: Vec<u32> = vec![0, 1, 2, 0, 2, 3];
    let (vc, ic) = (vec![4u32], vec![6u32]);
    let color = vec![0.5, 0.5, 0.5, 1.0];
    let origin = vec![0.0, 0.0, 0.0];
    let ids = vec![1u32];
    let (want, _) = export_glb_from_meshes(
        &positions, &normals, &indices, &vc, &ic, &color, &origin, &ids, false, true, false,
    );
    let (got, _) = try_export_glb_from_meshes(
        &positions, &normals, &indices, &vc, &ic, &color, &origin, &ids, false, true, false, None,
    )
    .expect("valid counts must not be MalformedMeshInput");
    assert_eq!(want, got, "try_ path equals infallible path on valid input");
}

#[test]
fn try_from_meshes_rejects_counts_past_buffers() {
    // Buffers hold one quad (4 verts / 6 indices) but the counts claim two meshes —
    // the second runs past the end. The infallible path silently drops it (returns
    // only the valid prefix); the fail-closed path must reject.
    let positions: Vec<f32> = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let normals: Vec<f32> = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    let indices: Vec<u32> = vec![0, 1, 2, 0, 2, 3];
    // Two meshes of 4 verts each, but only 4 verts of positions exist.
    let (vc, ic) = (vec![4u32, 4u32], vec![6u32, 6u32]);
    let color = vec![0.5, 0.5, 0.5, 1.0, 0.5, 0.5, 0.5, 1.0];
    let origin = vec![0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
    let ids = vec![1u32, 2u32];

    // Infallible: silently truncates to the first (valid) mesh — the data-loss bug.
    let (_, stats) = export_glb_from_meshes(
        &positions, &normals, &indices, &vc, &ic, &color, &origin, &ids, false, true, false,
    );
    assert_eq!(stats.meshes, 1, "infallible path drops the un-backed second mesh silently");

    // Fail-closed: surfaces it as a typed error the caller can act on.
    let err = try_export_glb_from_meshes(
        &positions, &normals, &indices, &vc, &ic, &color, &origin, &ids, false, true, false, None,
    )
    .expect_err("counts past the buffers must be MalformedMeshInput");
    assert!(matches!(err, ExportError::MalformedMeshInput { .. }), "got {err:?}");
    assert_eq!(err.code(), "MALFORMED_MESH_INPUT");
}

#[test]
fn try_from_meshes_rejects_short_normals() {
    // One quad (4 verts) needs 12 normal floats, but only 6 are supplied — the
    // under-covered mesh would fall back to an empty normal slice and vanish.
    let positions: Vec<f32> = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let normals: Vec<f32> = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0]; // short of vsum*3 = 12
    let indices: Vec<u32> = vec![0, 1, 2, 0, 2, 3];
    let (vc, ic) = (vec![4u32], vec![6u32]);
    let color = vec![0.5, 0.5, 0.5, 1.0];
    let origin = vec![0.0, 0.0, 0.0];
    let ids = vec![1u32];
    let err = try_export_glb_from_meshes(
        &positions, &normals, &indices, &vc, &ic, &color, &origin, &ids, false, true, false, None,
    )
    .expect_err("short normals must be MalformedMeshInput");
    assert!(matches!(err, ExportError::MalformedMeshInput { .. }), "got {err:?}");

    // Empty normals is the degenerate case that would drop the WHOLE model.
    let err_empty = try_export_glb_from_meshes(
        &positions, &[], &indices, &vc, &ic, &color, &origin, &ids, false, true, false, None,
    )
    .expect_err("empty normals must be MalformedMeshInput");
    assert!(matches!(err_empty, ExportError::MalformedMeshInput { .. }), "got {err_empty:?}");
}

#[test]
fn try_from_meshes_rejects_index_counts_past_buffer() {
    // `index_counts` declares more indices than `indices` holds — the overrun the
    // infallible path's per-mesh `break` would silently truncate at.
    let positions: Vec<f32> = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let normals: Vec<f32> = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    let indices: Vec<u32> = vec![0, 1, 2, 0, 2, 3];
    let (vc, ic) = (vec![4u32], vec![12u32]); // 12 > indices.len() == 6
    let color = vec![0.5, 0.5, 0.5, 1.0];
    let origin = vec![0.0, 0.0, 0.0];
    let ids = vec![1u32];
    let err = try_export_glb_from_meshes(
        &positions, &normals, &indices, &vc, &ic, &color, &origin, &ids, false, true, false, None,
    )
    .expect_err("index_counts past `indices` must be MalformedMeshInput");
    assert!(matches!(err, ExportError::MalformedMeshInput { .. }), "got {err:?}");
}

#[test]
fn try_from_meshes_rejects_an_index_past_its_own_mesh() {
    // Every check the fail-closed gate had was about a COUNT running past a
    // buffer. An index whose VALUE is out of range passes all of them — the
    // sums here are exact — and the assembler then copies the index buffer
    // into the BIN chunk verbatim (`bytemuck::cast_slice`), so it reached the
    // file. glTF 2.0 3.7.2.1: "index values MUST be less than the number of
    // vertices". `try_export_collada_from_meshes` refuses the same arrays through
    // the same predicate (#4684); `mesh_input`'s tests pin the two together.
    let positions: Vec<f32> =
        vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 0.0, 1.0], 6).flatten().collect();
    // Mesh 1's last index names vertex 7; mesh 1 has three vertices.
    let indices: Vec<u32> = vec![0, 1, 2, 0, 1, 7];
    let (vc, ic) = (vec![3u32, 3u32], vec![3u32, 3u32]);
    let color = vec![0.5, 0.5, 0.5, 1.0, 0.5, 0.5, 0.5, 1.0];
    let origin = vec![0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
    let ids = vec![1u32, 2u32];

    // The gate refuses, naming the mesh and the index.
    let err = try_export_glb_from_meshes(
        &positions, &normals, &indices, &vc, &ic, &color, &origin, &ids, false, true, false, None,
    )
    .expect_err("an index past its mesh's vertex count must be MalformedMeshInput");
    assert!(matches!(err, ExportError::MalformedMeshInput { .. }), "got {err:?}");
    assert_eq!(err.code(), "MALFORMED_MESH_INPUT");
    assert!(err.to_string().contains("mesh 1"), "names the offending mesh: {err}");
    assert!(err.to_string().contains('7'), "names the offending index: {err}");

    // The boundary, both ways round. An index EQUAL to the vertex count is out
    // of range (indices are zero-based), and `vertex_count - 1` is the last
    // legal one, so a `>` where the rule wants `>=` is caught here rather than
    // by the 7-against-3 case above, which both spellings reject.
    let at_count: Vec<u32> = vec![0, 1, 2, 0, 1, 3];
    assert!(
        try_export_glb_from_meshes(
            &positions, &normals, &at_count, &vc, &ic, &color, &origin, &ids, false, true, false, None,
        )
        .is_err(),
        "index == vertex_count is out of range"
    );

    let ok_indices: Vec<u32> = vec![0, 1, 2, 0, 1, 2];
    try_export_glb_from_meshes(
        &positions, &normals, &ok_indices, &vc, &ic, &color, &origin, &ids, false, true, false, None,
    )
    .expect("in-range indices must still export");
}

#[test]
fn try_from_meshes_rejects_empty_input() {
    // Zero meshes (e.g. a viewer selection whose visible set filtered to
    // nothing) passes every per-count-consistency check trivially — vsum=0,
    // isum=0, index_counts.len() 0 >= n 0 — so the checked path fell through
    // to the infallible assembler and returned Ok with a "successful" GLB.
    //
    // glTF-Validator (npm `gltf-validator`, the reference implementation)
    // rejects that GLB outright: `accessors`/`bufferViews`/`meshes`/`nodes`
    // are EMPTY_ENTITY (glTF schema requires each `minItems: 1` when
    // present) and `buffers[0].byteLength` is 0 (schema `minimum: 1`).
    // `try_export_glb` (the from-bytes sibling, #1438/#1516) already fails
    // closed on an empty visible-mesh set with `ExportError::NoRenderGeometry`
    // for exactly this reason; this from-meshes entry point — reachable from
    // the viewer's `exportGlbFromMeshes` — did not.
    let err = try_export_glb_from_meshes(&[], &[], &[], &[], &[], &[], &[], &[], false, true, false, None)
        .expect_err("zero meshes must be NoRenderGeometry, not a spec-invalid empty GLB");
    assert!(matches!(err, ExportError::NoRenderGeometry), "got {err:?}");
    assert_eq!(err.code(), "NO_RENDER_GEOMETRY");
}

#[test]
fn export_is_byte_deterministic() {
    // Shapes arrive from several threads and are found again by hash; the order in
    // the file must not depend on either.
    let content = fixture_or_skip!("ara3d/C20-Institute-Var-2.ifc");
    let a = try_export_glb(&content, &GltfOptions { include_metadata: true, ..Default::default() })
        .expect("has geometry");
    let b = try_export_glb(&content, &GltfOptions { include_metadata: true, ..Default::default() })
        .expect("has geometry");
    assert_eq!(a, b, "repeated GLB exports must be byte-identical");
}

#[test]
fn nodes_carry_global_id_and_model_id() {
    // From-bytes export with metadata + a model id: every element node carries
    // `modelId`, and elements with an IFC GlobalId carry `GlobalId`.
    let content = fixture_or_skip!("ara3d/duplex.ifc");
    let opts = GltfOptions {
        include_metadata: true,
        model_id: Some("model-42".to_string()),
        ..GltfOptions::default()
    };
    let (glb, _stats) = try_export_glb_with_stats(&content, &opts).expect("has geometry");
    let (json, _bin) = parse_glb(&glb);
    let nodes = json["nodes"].as_array().unwrap();

    let mut saw_global = false;
    let mut element_nodes = 0;
    for n in nodes {
        let Some(extras) = n.get("extras") else { continue };
        if extras.get("expressId").is_none() {
            continue; // structural node (e.g. root), not an element
        }
        element_nodes += 1;
        assert_eq!(
            extras["modelId"].as_str(),
            Some("model-42"),
            "every element node carries the model id"
        );
        if let Some(g) = extras.get("GlobalId").and_then(|v| v.as_str()) {
            assert!(!g.is_empty(), "GlobalId is non-empty when present");
            saw_global = true;
        }
    }
    assert!(element_nodes > 0, "expected element nodes with metadata");
    assert!(saw_global, "at least one node carries an IFC GlobalId");

    // Without a model id, no `modelId` key is emitted.
    let plain = GltfOptions { include_metadata: true, ..GltfOptions::default() };
    let (glb2, _) = try_export_glb_with_stats(&content, &plain).expect("has geometry");
    let (json2, _) = parse_glb(&glb2);
    for n in json2["nodes"].as_array().unwrap() {
        if let Some(extras) = n.get("extras") {
            assert!(extras.get("modelId").is_none(), "no modelId without a model id");
        }
    }
}

/// #1496 regression — the join contract: every meshed GLB node's `expressId`
/// must resolve to an export-model row, so a viewer can always look up
/// attributes on pick. The whole legacy-entity class (`IfcProxy`,
/// `IfcSolidStratum`, and the common IFC2x3 `*StandardCase`/`*ElementedCase`
/// entities) used to render *without* a row: the geometry pass meshes them via
/// the legacy table, but the attribute pass tested a bare `from_str`
/// (→ `Unknown`) against `IfcProduct`. Both now use `legacy_aware_ifc_type`.
/// These fixtures cover the proxy + geoscience cases; the mechanism generalises
/// to every legacy product. (Type-only geometry — `IfcBoilerType` in the
/// tessellation-with-*-texture fixtures — is a separate, harder case tracked as
/// a follow-up and intentionally NOT covered here.)
#[test]
fn glb_nodes_have_export_rows_for_legacy_products() {
    let mut found = 0;
    for rel in [
        "ifcopenshell/1030-sphere.ifc",
        "ifcopenshell/1032-curve.ifc",
        "issues/860_solid_stratum.ifc",
    ] {
        let Some(content) = crate::test_support::fixture_opt(rel) else { continue };
        found += 1;
        let opts = GltfOptions {
            include_metadata: true,
            ..GltfOptions::default()
        };
        let (glb, _stats) = try_export_glb_with_stats(&content, &opts).expect("has geometry");
        let (json, _bin) = parse_glb(&glb);
        let rows: std::collections::HashSet<u32> = crate::model::build_export_model(&content)
            .entities
            .iter()
            .map(|e| e.express_id)
            .collect();
        let mut checked = 0;
        for n in json["nodes"].as_array().unwrap() {
            let Some(extras) = n.get("extras") else { continue };
            let Some(eid) = extras.get("expressId").and_then(|v| v.as_u64()) else {
                continue;
            };
            checked += 1;
            assert!(
                rows.contains(&(eid as u32)),
                "{rel}: GLB node expressId {eid} (ifcType {:?}) has no export-model row (#1496)",
                extras.get("ifcType")
            );
        }
        assert!(checked > 0, "{rel}: expected at least one meshed element node");
    }
    // Per the fixture_opt house rule the test is green when the corpus isn't
    // fetched — but say so, so a silent zero-coverage run (Greptile #1511) is
    // visible rather than masquerading as a real pass. CI fetches the corpus,
    // so `found` is 3 there and the join contract is actually exercised.
    if found == 0 {
        eprintln!(
            "skipping glb_nodes_have_export_rows: no legacy fixtures fetched \
             (run `pnpm fixtures`)"
        );
    }
}

#[test]
fn instanced_occurrences_reconstruct_world_positions() {
    // Decisive precision round-trip on a REAL repetitive model: every part
    // must reconstruct its true baked world geometry via
    //   world = root.translation + node transform · stored vertex
    // matching `process_geometry`'s per-occurrence baked Y-up world (origin +
    // position). This exercises the full chain — shared shapes, the
    // Z-up→Y-up conjugation, scene-center folding, and the f32 node matrix — on
    // genuinely rotated, placed occurrences, so any frame/RTC error surfaces.
    let content = fixture_or_skip!("ara3d/C20-Institute-Var-2.ifc");
    let opts = GltfOptions { include_metadata: true, ..GltfOptions::default() };
    let (glb, _stats) = try_export_glb_with_stats(&content, &opts).expect("has geometry");
    let (json, bin) = parse_glb(&glb);

    // Truth: express id -> the occurrence's baked Y-up world vertices.
    let result = process_geometry(&content[..]);
    let default_opts = GltfOptions::default();
    let mut truth: HashMap<u32, Vec<[f64; 3]>> = HashMap::new();
    let mut dup_ids: std::collections::HashSet<u32> = std::collections::HashSet::new();
    let mut yscratch = crate::frame::YUpScratch::new();
    for m in &result.meshes {
        if !super::mesh_visible(m, &default_opts) || m.positions.len() < 9 {
            continue;
        }
        crate::frame::to_yup_into(&mut yscratch, &m.positions, &m.normals, &m.indices, m.origin);
        let y = &yscratch;
        let verts: Vec<[f64; 3]> = y
            .positions
            .chunks_exact(3)
            .map(|c| {
                [
                    c[0] as f64 + y.origin[0],
                    c[1] as f64 + y.origin[1],
                    c[2] as f64 + y.origin[2],
                ]
            })
            .collect();
        // An express id with >1 visible mesh (submeshes) is ambiguous to match
        // 1:1 against a single template, so exclude it from the check.
        if truth.insert(m.express_id, verts).is_some() {
            dup_ids.insert(m.express_id);
        }
    }

    let nodes = json["nodes"].as_array().unwrap();
    let accs = json["accessors"].as_array().unwrap();
    let bviews = json["bufferViews"].as_array().unwrap();
    let meshes_j = json["meshes"].as_array().unwrap();
    let scene_nodes = json["scenes"][0]["nodes"].as_array().unwrap();
    let root = &nodes[scene_nodes[0].as_u64().unwrap() as usize];
    let root_t = root
        .get("translation")
        .map(|v| {
            let a = v.as_array().unwrap();
            [a[0].as_f64().unwrap(), a[1].as_f64().unwrap(), a[2].as_f64().unwrap()]
        })
        .unwrap_or([0.0; 3]);

    // Read a mesh's POSITION accessor floats straight out of the BIN chunk.
    let read_positions = |mesh_idx: usize| -> Vec<[f32; 3]> {
        let pa = meshes_j[mesh_idx]["primitives"][0]["attributes"]["POSITION"]
            .as_u64()
            .unwrap() as usize;
        let acc = &accs[pa];
        let count = acc["count"].as_u64().unwrap() as usize;
        let bv = &bviews[acc["bufferView"].as_u64().unwrap() as usize];
        let base = bv["byteOffset"].as_u64().unwrap() as usize
            + acc["byteOffset"].as_u64().unwrap() as usize;
        (0..count)
            .map(|i| {
                let o = base + i * 12;
                [
                    f32::from_le_bytes(bin[o..o + 4].try_into().unwrap()),
                    f32::from_le_bytes(bin[o + 4..o + 8].try_into().unwrap()),
                    f32::from_le_bytes(bin[o + 8..o + 12].try_into().unwrap()),
                ]
            })
            .collect()
    };

    let mut checked = 0usize;
    let mut max_err = 0.0f64;
    for child in root["children"].as_array().unwrap() {
        let node = &nodes[child.as_u64().unwrap() as usize];
        let express = node["extras"]["expressId"].as_u64().unwrap() as u32;
        if dup_ids.contains(&express) {
            continue;
        }
        let Some(truth_verts) = truth.get(&express) else { continue };
        let locals = read_positions(node["mesh"].as_u64().unwrap() as usize);
        if locals.len() != truth_verts.len() {
            continue;
        }
        let place = node_local(node);
        for (lv, t) in locals.iter().zip(truth_verts) {
            let at = transform_point(&place, lv.map(f64::from));
            let world: [f64; 3] = std::array::from_fn(|k| root_t[k] + at[k]);
            for k in 0..3 {
                max_err = max_err.max((world[k] - t[k]).abs());
            }
        }
        checked += 1;
    }
    assert!(checked > 50, "expected many parts to verify, got {checked}");
    // f32 vertex/matrix precision at building scale: well under a millimetre.
    assert!(max_err < 1e-3, "instanced world reconstruction error {max_err} m too large");
}

#[test]
fn unlit_option_emits_khr_materials_unlit() {
    // #1321: lit = false reproduces the historical flat material — every
    // material tagged KHR_materials_unlit and the extension declared globally.
    let positions: Vec<f32> = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 0.0, 1.0], 4).flatten().collect();
    let indices: Vec<u32> = vec![0, 1, 2, 0, 2, 3];
    let (glb, _) = export_glb_from_meshes(
        &positions,
        &normals,
        &indices,
        &[4],
        &[6],
        &[0.5, 0.5, 0.5, 1.0],
        &[0.0, 0.0, 0.0],
        &[10],
        false,
        false, // lit = false ⇒ unlit
        false, // emissive off
    );
    let (json, _) = parse_glb(&glb);
    assert_eq!(json["extensionsUsed"][0], "KHR_materials_unlit");
    assert!(
        json["materials"].as_array().unwrap().iter().all(|m| m["extensions"]
            ["KHR_materials_unlit"]
            .is_object()),
        "unlit materials carry the KHR_materials_unlit extension"
    );
}

#[test]
fn emissive_option_sets_emissive_factor_to_base_colour() {
    // #1427: emissive = true self-illuminates every material at its base colour
    // so Google Earth (no ambient/IBL, hard sun) shows the true colour instead of
    // a near-black shaded surface. emissiveFactor is core glTF 2.0 — no extension.
    let positions: Vec<f32> = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 0.0, 1.0], 4).flatten().collect();
    let indices: Vec<u32> = vec![0, 1, 2, 0, 2, 3];
    let (glb, _) = export_glb_from_meshes(
        &positions,
        &normals,
        &indices,
        &[4],
        &[6],
        &[0.25, 0.5, 0.75, 1.0],
        &[0.0, 0.0, 0.0],
        &[10],
        true, // include_metadata
        true, // lit (no unlit extension — mutually exclusive with emissive)
        true, // emissive on
    );
    let (json, _) = parse_glb(&glb);
    let mats = json["materials"].as_array().unwrap();
    // emissiveFactor == baseColorFactor RGB (both linear-space per glTF 2.0 —
    // the sRGB-authored input [0.25, 0.5, 0.75] decoded to linear light).
    let m = &mats[0];
    let ef = m["emissiveFactor"].as_array().unwrap();
    assert!((ef[0].as_f64().unwrap() - 0.050_876_088).abs() < 1e-6);
    assert!((ef[1].as_f64().unwrap() - 0.214_041_14).abs() < 1e-6);
    assert!((ef[2].as_f64().unwrap() - 0.522_521_55).abs() < 1e-6);
    let bc = m["pbrMetallicRoughness"]["baseColorFactor"].as_array().unwrap();
    assert!(
        (bc[0].as_f64().unwrap() - ef[0].as_f64().unwrap()).abs() < 1e-9,
        "base colour and emissive agree (no regression from the emissive path)"
    );
    assert!(
        (bc[1].as_f64().unwrap() - ef[1].as_f64().unwrap()).abs() < 1e-9,
        "green channel: base colour and emissive agree"
    );
    assert!(
        (bc[2].as_f64().unwrap() - ef[2].as_f64().unwrap()).abs() < 1e-9,
        "blue channel: base colour and emissive agree"
    );
    // emissive is core glTF: no extension is declared for it.
    assert!(json.get("extensionsUsed").is_none(), "emissive needs no extension");
}

#[test]
fn emissive_takes_precedence_over_unlit() {
    // #1427: emissive and KHR_materials_unlit are mutually exclusive (the unlit
    // spec mandates emissiveFactor = 0). If a caller asks for BOTH (lit = false
    // AND emissive = true), emissive must win — never emit a material that
    // declares unlit alongside a non-zero emissiveFactor (a spec violation).
    let positions: Vec<f32> = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 0.0, 1.0], 4).flatten().collect();
    let indices: Vec<u32> = vec![0, 1, 2, 0, 2, 3];
    let (glb, _) = export_glb_from_meshes(
        &positions,
        &normals,
        &indices,
        &[4],
        &[6],
        &[0.5, 0.5, 0.5, 1.0],
        &[0.0, 0.0, 0.0],
        &[10],
        false,
        false, // lit = false (would normally request unlit)…
        true,  // …but emissive = true wins.
    );
    let (json, _) = parse_glb(&glb);
    assert!(json.get("extensionsUsed").is_none(), "emissive suppresses the unlit extension");
    assert!(
        json["materials"].as_array().unwrap().iter().all(|m| m.get("extensions").is_none()),
        "no material carries KHR_materials_unlit when emissive is on"
    );
    assert!(
        json["materials"].as_array().unwrap().iter().all(|m| m["emissiveFactor"].is_array()),
        "materials carry emissiveFactor"
    );
}

// ── colour VALUE fidelity: baseColorFactor is glTF-spec LINEAR ────────────
//
// `IfcColourRgb` is authored the way every BIM colour picker (and
// IfcOpenShell/BlenderBIM) works: a perceptual sRGB swatch. glTF's
// `baseColorFactor`/`emissiveFactor` are defined in LINEAR space (glTF 2.0
// "Reference Material"), so the writer must apply the sRGB→linear transfer
// function on write — a straight copy renders too bright/washed-out in any
// spec-compliant external consumer (Blender, three.js, Cesium).

#[test]
fn base_color_factor_is_srgb_decoded_to_linear() {
    // Oracle: a mid-grey (0.5) sits right at the sRGB/linear crossover, where a
    // missing transfer function is most visible (0.5 sRGB ≈ 0.214 linear, not
    // 0.5) — a good discriminator against "looks plausible either way" colours.
    let positions: Vec<f32> = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 0.0, 1.0], 4).flatten().collect();
    let indices: Vec<u32> = vec![0, 1, 2, 0, 2, 3];
    let (glb, _) = export_glb_from_meshes(
        &positions, &normals, &indices, &[4], &[6],
        &[0.5, 0.5, 0.5, 1.0], // sRGB-authored source colour
        &[0.0, 0.0, 0.0], &[10], false, true, false,
    );
    let (json, _) = parse_glb(&glb);
    let bc = json["materials"][0]["pbrMetallicRoughness"]["baseColorFactor"]
        .as_array()
        .unwrap();
    let expected_linear = 0.214_041_14_f64; // srgb_to_linear(0.5), IEC 61966-2-1
    assert!(
        (bc[0].as_f64().unwrap() - expected_linear).abs() < 1e-4,
        "R: got {}, want linear-decoded {expected_linear} (sRGB 0.5 copied straight through is the bug)",
        bc[0]
    );
    assert!((bc[1].as_f64().unwrap() - expected_linear).abs() < 1e-4);
    assert!((bc[2].as_f64().unwrap() - expected_linear).abs() < 1e-4);
}

#[test]
fn base_color_factor_control_endpoints_are_unchanged() {
    // Control: black and white are fixed points of the sRGB transfer function
    // (0 -> 0, 1 -> 1), so a colour that's already correct at either endpoint
    // must stay correct — the fix must not perturb values it shouldn't touch.
    let positions: Vec<f32> = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 0.0, 1.0], 4).flatten().collect();
    let indices: Vec<u32> = vec![0, 1, 2, 0, 2, 3];
    let (glb, _) = export_glb_from_meshes(
        &positions, &normals, &indices, &[4], &[6],
        &[1.0, 0.0, 1.0, 1.0],
        &[0.0, 0.0, 0.0], &[10], false, true, false,
    );
    let (json, _) = parse_glb(&glb);
    let bc = json["materials"][0]["pbrMetallicRoughness"]["baseColorFactor"]
        .as_array()
        .unwrap();
    assert!((bc[0].as_f64().unwrap() - 1.0).abs() < 1e-6, "white channel stays 1.0");
    assert!((bc[1].as_f64().unwrap() - 0.0).abs() < 1e-6, "black channel stays 0.0");
    assert!((bc[2].as_f64().unwrap() - 1.0).abs() < 1e-6, "white channel stays 1.0");
}

#[test]
fn alpha_channel_is_never_srgb_decoded() {
    // Alpha is opacity, not gamma-encoded light — it must pass through
    // unchanged and must equal the RAW source alpha, never the linear-decoded
    // RGB curve applied by mistake.
    let positions: Vec<f32> = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 0.0, 1.0], 4).flatten().collect();
    let indices: Vec<u32> = vec![0, 1, 2, 0, 2, 3];
    let (glb, _) = export_glb_from_meshes(
        &positions, &normals, &indices, &[4], &[6],
        &[0.8, 0.2, 0.2, 0.5], // sRGB colour, 50% opacity
        &[0.0, 0.0, 0.0], &[10], false, true, false,
    );
    let (json, _) = parse_glb(&glb);
    let m = &json["materials"][0];
    let bc = m["pbrMetallicRoughness"]["baseColorFactor"].as_array().unwrap();
    assert!((bc[3].as_f64().unwrap() - 0.5).abs() < 1e-6, "alpha passes through raw, not decoded");
    assert_eq!(m["alphaMode"], "BLEND", "alpha < 1.0 must set alphaMode BLEND");
    // R/G/B still decoded: a red channel of 0.8 sRGB is NOT ~0.8 linear.
    let expected_r = 0.603_827_34_f64; // srgb_to_linear(0.8)
    assert!((bc[0].as_f64().unwrap() - expected_r).abs() < 1e-4);
}

#[test]
fn opaque_material_omits_alpha_mode() {
    // Control: a fully-opaque colour (alpha == 1.0) must default to glTF's
    // implicit OPAQUE — no `alphaMode` key at all — regardless of the RGB fix.
    let positions: Vec<f32> = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 0.0, 1.0], 4).flatten().collect();
    let indices: Vec<u32> = vec![0, 1, 2, 0, 2, 3];
    let (glb, _) = export_glb_from_meshes(
        &positions, &normals, &indices, &[4], &[6],
        &[0.3, 0.6, 0.9, 1.0],
        &[0.0, 0.0, 0.0], &[10], false, true, false,
    );
    let (json, _) = parse_glb(&glb);
    assert!(json["materials"][0].get("alphaMode").is_none(), "opaque omits alphaMode");
}

/// #7777: one colour-key rule across glTF/COLLADA/USD (clamped, non-finite -> 0).
#[test]
fn out_of_gamut_colours_share_one_material() {
    let positions: Vec<f32> = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 1.0, 1.0, 1.0, 1.0];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 0.0, 1.0], 6).flatten().collect();
    let (glb, _) = export_glb_from_meshes(
        &positions, &normals, &[0, 1, 2, 0, 1, 2], &[3, 3], &[3, 3],
        &[1.5, 0.5, 0.5, 1.0, 1.0, 0.5, 0.5, 1.0],
        &[0.0, 0.0, 0.0, 0.0, 0.0, 0.0], &[10, 11], false, true, false,
    );
    let (json, _) = parse_glb(&glb);
    assert_eq!(json["materials"].as_array().unwrap().len(), 1, "{json}");
}

#[test]
fn metadata_and_isolation() {
    let with_meta = try_export_glb_with_stats(
        &fixture_or_skip!("ara3d/duplex.ifc"),
        &GltfOptions { include_metadata: true, ..GltfOptions::default() },
    )
    .expect("has geometry")
    .0;
    let (json, _) = parse_glb(&with_meta);
    assert!(json["asset"]["extras"]["meshCount"].as_u64().unwrap() >= 1);
    assert!(json["nodes"][0]["extras"]["expressId"].is_number());

    // Isolate one id ⇒ fewer or equal meshes than the full export.
    let full =
        try_export_glb_with_stats(&fixture_or_skip!("ara3d/duplex.ifc"), &GltfOptions::default())
            .expect("has geometry")
            .1;
    let some_id = process_geometry(&fixture_or_skip!("ara3d/duplex.ifc")[..])
        .meshes
        .iter()
        .find(|m| super::mesh_visible(m, &GltfOptions::default()))
        .map(|m| m.express_id)
        .unwrap();
    let iso = try_export_glb_with_stats(
        &fixture_or_skip!("ara3d/duplex.ifc"),
        &GltfOptions { isolated: Some(vec![some_id]), ..GltfOptions::default() },
    )
    .expect("has geometry")
    .1;
    assert!(iso.meshes >= 1 && iso.meshes <= full.meshes);
}

/// #4328 follow-up, three states over a real fixture: `None` (no filter) keeps
/// the full model, an active filter matching zero express ids exports NOTHING
/// (not the whole model), and an active filter matching one id exports exactly
/// that id's mesh(es) — the middle case is the one a careless fix breaks in
/// either direction (over-hiding a normal allowlist, or falling back to
/// "export everything" on an empty one).
#[test]
fn isolation_three_states_over_a_real_fixture() {
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");

    let no_filter =
        try_export_glb_with_stats(&bytes, &GltfOptions::default()).expect("has geometry").1;
    assert!(no_filter.meshes > 1, "fixture must have more than one visible mesh to discriminate");

    // Zero meshes is refused rather than shipped as an empty GLB (#4685).
    let empty_active = try_export_glb_with_stats(
        &bytes,
        &GltfOptions { isolated: Some(vec![]), ..GltfOptions::default() },
    )
    .map(|(_, stats)| stats.meshes);
    assert_eq!(
        empty_active,
        Err(ExportError::NoRenderGeometry),
        "an ACTIVE isolation filter matching zero express ids must be refused as empty, \
         not silently fall back to the whole model"
    );

    let some_id = process_geometry(&bytes[..])
        .meshes
        .iter()
        .find(|m| super::mesh_visible(m, &GltfOptions::default()))
        .map(|m| m.express_id)
        .unwrap();
    let one_match = try_export_glb_with_stats(
        &bytes,
        &GltfOptions { isolated: Some(vec![some_id]), ..GltfOptions::default() },
    )
    .expect("has geometry")
    .1;
    assert!(
        one_match.meshes >= 1 && one_match.meshes < no_filter.meshes,
        "a non-empty allowlist must still export exactly its matches, not everything and not nothing"
    );
}

/// A minimal but valid triangulated mesh (one triangle, matching normals),
/// so `mesh_visible`'s geometry-sanity checks pass and only the filter under
/// test can flip the result.
fn synthetic_mesh(express_id: u32, ifc_type: &str) -> MeshData {
    MeshData::new(
        express_id,
        ifc_type.to_string(),
        vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0],
        vec![0, 1, 2],
        [1.0, 0.0, 0.0, 1.0],
    )
}

#[test]
fn mesh_visible_hidden_excludes_only_the_listed_express_id() {
    // `hidden` is the per-element hide list (viewer "hide selection"): only the
    // express ids it names must be dropped, everything else stays visible.
    let hidden_mesh = synthetic_mesh(42, "IfcWall");
    let other_mesh = synthetic_mesh(43, "IfcWall");
    let opts = GltfOptions { hidden: vec![42], ..GltfOptions::default() };
    assert!(!mesh_visible(&hidden_mesh, &opts), "express id 42 is in `hidden` and must be excluded");
    assert!(mesh_visible(&other_mesh, &opts), "express id 43 is not in `hidden` and must stay visible");

    // With an empty hidden list both are visible again (no accidental default-hide).
    let none_hidden = GltfOptions::default();
    assert!(mesh_visible(&hidden_mesh, &none_hidden));
    assert!(mesh_visible(&other_mesh, &none_hidden));
}

#[test]
fn mesh_visible_hidden_types_excludes_the_whole_class() {
    // `hidden_types` is the class-level visibility toggle (viewer "hide IfcWall"):
    // every mesh of a hidden IFC type is dropped regardless of express id, and
    // meshes of other types are unaffected.
    let wall = synthetic_mesh(1, "IfcWall");
    let slab = synthetic_mesh(2, "IfcSlab");
    let opts = GltfOptions { hidden_types: vec!["IfcWall".to_string()], ..GltfOptions::default() };
    assert!(!mesh_visible(&wall, &opts), "IfcWall is in `hidden_types` and must be excluded");
    assert!(mesh_visible(&slab, &opts), "IfcSlab is not in `hidden_types` and must stay visible");

    // A different express id of the same hidden type is still excluded (the
    // filter is class-level, not per-instance).
    let another_wall = synthetic_mesh(3, "IfcWall");
    assert!(!mesh_visible(&another_wall, &opts));
}

/// A structurally valid IFC with zero products (no render geometry).
const GEOMETRYLESS_IFC: &str = "ISO-10303-21;\n\
HEADER;\n\
FILE_DESCRIPTION((''),'2;1');\n\
FILE_NAME('empty.ifc','2026-01-01T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\n\
ENDSEC;\n\
DATA;\n\
#1=IFCPROJECT('0000000000000000000001',$,'Empty',$,$,$,$,$,#2);\n\
#2=IFCUNITASSIGNMENT((#3));\n\
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
ENDSEC;\n\
END-ISO-10303-21;\n";

/// Every from-bytes GLB entry point refuses an empty model (#4685). The zero-mesh
/// GLB they used to return is not valid glTF: `accessors`, `bufferViews`,
/// `meshes` and `nodes` came out as empty arrays where the schema requires at
/// least one item, and `buffers[0].byteLength` as 0 where it requires >= 1.
#[test]
#[allow(deprecated)]
fn every_glb_entry_point_fails_closed_on_geometryless_model() {
    let content = GEOMETRYLESS_IFC.as_bytes();
    let opts = GltfOptions::default();
    let index = || Arc::new(crate::build_entity_index(content));
    let refused = Err(ExportError::NoRenderGeometry);

    let err = try_export_glb(content, &opts)
        .expect_err("a zero-mesh export must be an error, not a valid empty GLB");
    assert_eq!(err, ExportError::NoRenderGeometry);
    assert_eq!(err.code(), "NO_RENDER_GEOMETRY");

    let meshes = |r: Result<(Vec<u8>, GltfStats), ExportError>| r.map(|(_, s)| s.meshes);
    assert_eq!(meshes(try_export_glb_with_stats(content, &opts)), refused, "with_stats");
    assert_eq!(
        meshes(try_export_glb_with_stats_with_index(content, &opts, index())),
        refused,
        "with_stats_with_index"
    );
    assert_eq!(meshes(try_export_glb_streaming_bounded(content, &opts)), refused, "bounded");
    assert_eq!(
        meshes(try_export_glb_streaming_bounded_with_index(content, &opts, index())),
        refused,
        "bounded_with_index"
    );
}

/// The #1516 TooLarge variant carries the projected size and a stable code the
/// wasm/TS boundary can match on (mirroring NO_RENDER_GEOMETRY).
#[test]
fn too_large_error_code_and_message() {
    let err = ExportError::TooLarge { bytes: 5_000_000_000 };
    assert_eq!(err.code(), "TOO_LARGE");
    assert!(err.to_string().contains("5000000000"), "message carries the byte size");
    assert!(err.to_string().starts_with("TOO_LARGE"), "code prefixes the message");
}

// ── 16-bit indices: the 65,535-vertex boundary (issue #2802) ──

/// A single-face `IfcFacetedBrep` with exactly `n` loop points, arranged as a
/// (very slightly non-planar-safe) convex polygon. `triangulate_face`
/// (gltf.rs's neighbour in `brep/faceted.rs`) emits EXACTLY one output
/// vertex per input loop point -- unlike `IfcTriangulatedFaceSet` /
/// `IfcPolygonalFaceSet`, which flat-shade (duplicate 3 vertices per
/// triangle, forcing the output vertex count to always be a multiple of 3).
/// That's the only geometry type in the pipeline that lets a test land on an
/// EXACT vertex count -- needed here because 65535 and 65536 are not
/// multiples of any small tessellation quantum.
fn faceted_brep_fixture(n: u32) -> String {
    assert!(n >= 3);
    let mut points = String::with_capacity(n as usize * 40);
    let mut refs = String::with_capacity(n as usize * 8);
    for i in 0..n {
        let id = 1000 + i;
        // Points on a slowly-growing-radius circle: convex (fast, robust
        // earcut) and no three points exactly collinear.
        let angle = std::f64::consts::TAU * (i as f64) / (n as f64);
        let r = 1000.0 + (i as f64) * 1e-6;
        let x = r * angle.cos();
        let y = r * angle.sin();
        points.push_str(&format!("#{id}=IFCCARTESIANPOINT(({x:.9},{y:.9},0.));\n"));
        refs.push_str(&format!("#{id},"));
    }
    refs.pop(); // trailing comma
    let loop_id = 1000 + n;
    let ob_id = loop_id + 1;
    let face_id = loop_id + 2;
    let shell_id = loop_id + 3;
    let brep_id = loop_id + 4;
    format!(
        "ISO-10303-21;\n\
HEADER;\n\
FILE_DESCRIPTION((''),'2;1');\n\
FILE_NAME('','',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\n\
ENDSEC;\n\
DATA;\n\
#1=IFCPROJECT('0project00000000000001',$,'P',$,$,$,$,(#20),#30);\n\
#30=IFCUNITASSIGNMENT((#31));\n\
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);\n\
#21=IFCAXIS2PLACEMENT3D(#22,$,$);\n\
#22=IFCCARTESIANPOINT((0.,0.,0.));\n\
#40=IFCLOCALPLACEMENT($,#21);\n\
#50=IFCBUILDINGELEMENTPROXY('0elem00000000000000001',$,'E',$,$,#40,#60,$,$);\n\
#60=IFCPRODUCTDEFINITIONSHAPE($,$,(#61));\n\
#61=IFCSHAPEREPRESENTATION(#20,'Body','Brep',(#{brep_id}));\n\
{points}\
#{loop_id}=IFCPOLYLOOP(({refs}));\n\
#{ob_id}=IFCFACEOUTERBOUND(#{loop_id},.T.);\n\
#{face_id}=IFCFACE((#{ob_id}));\n\
#{shell_id}=IFCCLOSEDSHELL((#{face_id}));\n\
#{brep_id}=IFCFACETEDBREP(#{shell_id});\n\
ENDSEC;\n\
END-ISO-10303-21;\n"
    )
}

/// The index values of an accessor, read as the `UNSIGNED_SHORT` it declares.
fn decode_indices(json: &Value, bin: &[u8], acc_idx: usize) -> Vec<u64> {
    let acc = &json["accessors"][acc_idx];
    assert_eq!(acc["componentType"], 5123, "every index run is 16-bit");
    let bv = &json["bufferViews"][acc["bufferView"].as_u64().unwrap() as usize];
    let base = bv["byteOffset"].as_u64().unwrap_or(0) + acc["byteOffset"].as_u64().unwrap_or(0);
    let count = acc["count"].as_u64().unwrap() as usize;
    let bytes = &bin[base as usize..base as usize + count * 2];
    bytes.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]]) as u64).collect()
}

/// glTF 2.0 §3.7.2.1 bans 65535 as an `UNSIGNED_SHORT` index (it restarts the
/// primitive). 65,535 vertices are the most one primitive may have; one more
/// and the shape becomes two primitives of one mesh. Runs unconditionally: the
/// fixture is synthetic STEP text.
#[test]
fn a_mesh_past_65535_vertices_becomes_several_primitives() {
    for (n, quantize, parts) in [(65_535u32, false, 1), (65_535, true, 1), (65_536, false, 2), (65_536, true, 2)] {
        let content = faceted_brep_fixture(n);
        let opts = GltfOptions { quantize, ..GltfOptions::default() };
        let (glb, stats) = try_export_glb_with_stats(content.as_bytes(), &opts).expect("has geometry");
        let (json, bin) = parse_glb(&glb);
        let label = format!("{n} vertices, quantize={quantize}");
        assert_eq!(json["meshes"].as_array().unwrap().len(), 1, "{label}");
        let primitives = json["meshes"][0]["primitives"].as_array().unwrap();
        assert_eq!(primitives.len(), parts, "{label}");
        let mut corners = 0;
        for primitive in primitives {
            let position = primitive["attributes"]["POSITION"].as_u64().unwrap() as usize;
            let vertices = json["accessors"][position]["count"].as_u64().unwrap();
            let idx = decode_indices(&json, &bin, primitive["indices"].as_u64().unwrap() as usize);
            assert_eq!(idx.iter().min(), Some(&0), "{label}");
            // The highest index names the last vertex and is never the banned 65535.
            assert_eq!(idx.iter().max(), Some(&(vertices - 1)), "{label}");
            assert!(vertices <= 65_535, "{label}: {vertices}");
            corners += idx.len();
        }
        assert_eq!(corners, stats.triangles * 3, "{label}");
        assert_eq!(stats.triangles as u32, n - 2, "{label}: a fan of the polygon");
    }
}

/// Four occurrences of ONE `IfcRepresentationMap` in TWO colours: one stored
/// shape, one mesh per colour. Colour comes from the material chain, which is per PRODUCT,
/// so the four proxies share a representation while two of them are red and two
/// blue.
const ONE_IDENTITY_TWO_COLOURS: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('one rep map, two colours'),'2;1');
FILE_NAME('two-colour.ifc','2026-09-04T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0TwoColourProject0001',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCREPRESENTATIONMAP(#5,#21);
#21=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#22));
#22=IFCTRIANGULATEDFACESET(#23,$,.T.,((1,2,3),(1,2,4),(1,4,3),(2,3,4)),$);
#23=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.)));
#30=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#4,$,$);
#110=IFCCARTESIANPOINT((0.,0.,0.));
#111=IFCAXIS2PLACEMENT3D(#110,$,$);
#112=IFCLOCALPLACEMENT($,#111);
#113=IFCMAPPEDITEM(#20,#30);
#114=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#113));
#115=IFCPRODUCTDEFINITIONSHAPE($,$,(#114));
#116=IFCBUILDINGELEMENTPROXY('0TwoColourProxy0001A',$,'E',$,$,#112,#115,$,$);
#120=IFCCARTESIANPOINT((5.,0.,0.));
#121=IFCAXIS2PLACEMENT3D(#120,$,$);
#122=IFCLOCALPLACEMENT($,#121);
#123=IFCMAPPEDITEM(#20,#30);
#124=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#123));
#125=IFCPRODUCTDEFINITIONSHAPE($,$,(#124));
#126=IFCBUILDINGELEMENTPROXY('0TwoColourProxy0002A',$,'E',$,$,#122,#125,$,$);
#130=IFCCARTESIANPOINT((10.,0.,0.));
#131=IFCAXIS2PLACEMENT3D(#130,$,$);
#132=IFCLOCALPLACEMENT($,#131);
#133=IFCMAPPEDITEM(#20,#30);
#134=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#133));
#135=IFCPRODUCTDEFINITIONSHAPE($,$,(#134));
#136=IFCBUILDINGELEMENTPROXY('0TwoColourProxy0003B',$,'E',$,$,#132,#135,$,$);
#140=IFCCARTESIANPOINT((15.,0.,0.));
#141=IFCAXIS2PLACEMENT3D(#140,$,$);
#142=IFCLOCALPLACEMENT($,#141);
#143=IFCMAPPEDITEM(#20,#30);
#144=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#143));
#145=IFCPRODUCTDEFINITIONSHAPE($,$,(#144));
#146=IFCBUILDINGELEMENTPROXY('0TwoColourProxy0004B',$,'E',$,$,#142,#145,$,$);
#80=IFCMATERIAL('Red',$,$);
#81=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#82),#80);
#82=IFCSTYLEDREPRESENTATION(#2,'Style','Material',(#83));
#83=IFCSTYLEDITEM($,(#84),$);
#84=IFCSURFACESTYLE('Red',.BOTH.,(#85));
#85=IFCSURFACESTYLERENDERING(#86,$,$,$,$,$,$,$,.FLAT.);
#86=IFCCOLOURRGB($,1.,0.,0.);
#90=IFCMATERIAL('Blue',$,$);
#91=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#92),#90);
#92=IFCSTYLEDREPRESENTATION(#2,'Style','Material',(#93));
#93=IFCSTYLEDITEM($,(#94),$);
#94=IFCSURFACESTYLE('Blue',.BOTH.,(#95));
#95=IFCSURFACESTYLERENDERING(#96,$,$,$,$,$,$,$,.FLAT.);
#96=IFCCOLOURRGB($,0.,0.,1.);
#98=IFCRELASSOCIATESMATERIAL('0TwoColourRelRed00001',$,$,$,(#116,#126),#80);
#99=IFCRELASSOCIATESMATERIAL('0TwoColourRelBlue0001',$,$,$,(#136,#146),#90);
ENDSEC;
END-ISO-10303-21;
"#;

#[test]
fn mesh_visible_empty_isolated_set_is_indistinguishable_from_no_filter_bug_repro() {
    // #4328 follow-up: an ACTIVE isolation filter that matches nothing must hide
    // every mesh, not export the whole model. `GltfOptions::isolated` today is a
    // bare `Vec<u32>`, so "no filter" and "filter active, zero matches" both
    // arrive as an empty vec and collapse to the same `isolated_active = false`.
    // This test pins that collapse; it must go RED before the fix (isolated_active
    // becomes `Option<Vec<u32>>`-driven) and GREEN after.
    let mesh = synthetic_mesh(99, "IfcWall");

    let no_filter = GltfOptions::default();
    let empty_active_filter = GltfOptions { isolated: Some(vec![]), ..GltfOptions::default() };

    assert!(mesh_visible(&mesh, &no_filter), "no isolation filter: mesh stays visible");
    assert!(
        !mesh_visible(&mesh, &empty_active_filter),
        "an isolation filter active with zero matches must hide every mesh, not export everything \
         (currently BOTH read as `isolated_active = false` because `Vec::is_empty()` can't tell \
         'no filter' from 'filter matched nothing')"
    );
}

// ── Frame parity (#7734) ─────────────────────────────────────────────

use crate::frame_fixtures::{assert_aabb_close, frame_fixtures, reference_world_aabb};

/// A glTF (Y-up) world AABB as the IFC Z-up box it describes.
fn zup_aabb((lo, hi): ([f64; 3], [f64; 3])) -> ([f64; 3], [f64; 3]) {
    ([lo[0], -hi[2], lo[1]], [hi[0], -lo[2], hi[1]])
}

/// The viewer's flattened arrays for a result's meshes: Y-up, as the wasm FFI
/// hands them over, with the per-mesh origin swapped the same way.
#[allow(clippy::type_complexity)]
fn viewer_arrays(
    meshes: &[ifc_lite_processing::MeshData],
) -> (Vec<f32>, Vec<f32>, Vec<u32>, Vec<u32>, Vec<u32>, Vec<f32>, Vec<f64>, Vec<u32>) {
    let (mut p, mut n, mut i) = (Vec::new(), Vec::new(), Vec::new());
    let (mut vc, mut ic, mut colors, mut origins, mut ids) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for m in meshes {
        for c in m.positions.chunks_exact(3) {
            p.extend_from_slice(&ifc_lite_geometry::math::frame::zup_to_yup([c[0], c[1], c[2]]));
        }
        for c in m.normals.chunks_exact(3) {
            n.extend_from_slice(&ifc_lite_geometry::math::frame::zup_to_yup([c[0], c[1], c[2]]));
        }
        i.extend_from_slice(&m.indices);
        vc.push((m.positions.len() / 3) as u32);
        ic.push(m.indices.len() as u32);
        colors.extend_from_slice(&m.color);
        origins.extend_from_slice(&ifc_lite_geometry::math::frame::zup_to_yup(m.origin));
        ids.push(m.express_id);
    }
    (p, n, i, vc, ic, colors, origins, ids)
}

fn glb_world_zup(glb: &[u8]) -> ([f64; 3], [f64; 3]) {
    let (json, bin) = parse_glb(glb);
    zup_aabb(world_aabb(&json, &[&bin]))
}

/// #7734: the from-bytes GLB puts the model where the pipeline says it is.
#[test]
fn glb_from_bytes_lands_where_the_model_is() {
    for (label, content, tier) in frame_fixtures() {
        let want = reference_world_aabb(content, tier);
        let glb = try_export_glb(content.as_bytes(), &GltfOptions::default()).expect("has geometry");
        assert_aabb_close(&format!("GLB from bytes, {label}"), glb_world_zup(&glb), want, 1e-2);
    }
}

/// #7734, GLB from the viewer's meshes: handed the frame it was baked in, the
/// GLB lands exactly where the from-bytes GLB does. Without it the model sat in
/// the baked frame, kilometres off for a national-grid model.
#[test]
fn glb_from_meshes_lands_where_the_model_is_once_given_the_frame() {
    for (label, content, tier) in frame_fixtures() {
        let want = reference_world_aabb(content, tier);
        let result = process_geometry(content.as_bytes());
        let (p, n, i, vc, ic, colors, origins, ids) = viewer_arrays(&result.meshes);
        let world = result.frame.world_matrix();
        let (glb, _) = try_export_glb_from_meshes(
            &p, &n, &i, &vc, &ic, &colors, &origins, &ids, false, true, false, Some(&world),
        )
        .expect("valid arrays");
        assert_aabb_close(&format!("GLB from meshes, {label}"), glb_world_zup(&glb), want, 1e-2);

        // The same model with no frame is in the baked frame: this is what
        // the call did before it could be told, and it is not where the model is.
        let (bare, _) = try_export_glb_from_meshes(
            &p, &n, &i, &vc, &ic, &colors, &origins, &ids, false, true, false, None,
        )
        .expect("valid arrays");
        let got = glb_world_zup(&bare);
        assert!(
            (0..3).any(|k| (got.0[k] - want.0[k]).abs() > 1.0),
            "{label}: the unrestored GLB should be off by the frame, got {got:?} want {want:?}"
        );
    }
}

/// The restore matrix is read at the boundary like any other input: a short
/// or non-finite one is refused rather than moving the model somewhere.
#[test]
fn from_meshes_refuses_a_world_matrix_that_is_not_sixteen_finite_numbers() {
    let positions = [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    let normals = [0.0f32, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    let mut nan = [0.0f64; 16];
    nan[0] = f64::NAN;
    for bad in [&[1.0f64, 0.0, 0.0][..], &nan[..]] {
        let err = try_export_glb_from_meshes(
            &positions, &normals, &[0, 1, 2], &[3], &[3], &[0.5, 0.5, 0.5, 1.0], &[0.0; 3], &[1],
            false, true, false, Some(bad),
        )
        .expect_err("a bad world matrix is malformed input");
        assert!(matches!(err, ExportError::MalformedMeshInput { .. }), "got {err:?}");
    }
}

#[test]
fn authored_finishes_round_trip_for_same_colour_mapped_occurrences() {
    // #12436: four placements of one geometry and one apparent colour.
    // Two wear a partly metallic finish and two wear a dielectric finish.
    let ifc = ONE_IDENTITY_TWO_COLOURS.replace("('IFC4')", "('IFC4X3_ADD2')").replace("ENDSEC;\nEND-ISO", "#200=IFCCOLOURRGB($,0.5,0.5,0.5);
#201=IFCSURFACESTYLERENDERING(#200,0.,$,$,$,$,IFCNORMALISEDRATIOMEASURE(0.625),IFCSPECULARROUGHNESS(0.125),.PHYSICAL.);
#202=IFCSURFACESTYLERENDERING(#200,0.,$,$,$,$,$,IFCSPECULARROUGHNESS(0.75),.MATT.);
#203=IFCSURFACESTYLE('Metal',.BOTH.,(#201));
#204=IFCSURFACESTYLE('Matte',.BOTH.,(#202));
#205=IFCSTYLEDITEM(#113,(#203),$);
#206=IFCSTYLEDITEM(#123,(#203),$);
#207=IFCSTYLEDITEM(#133,(#204),$);
#208=IFCSTYLEDITEM(#143,(#204),$);
ENDSEC;\nEND-ISO");
    let opts = GltfOptions::default().with_lit(true);
    let plain = try_export_glb(ifc.as_bytes(), &opts).expect("export GLB");
    let streamed = export_gltf_streaming(ifc.as_bytes(), &opts, usize::MAX, |_| {})
        .expect("export multi-buffer glTF");
    let streamed: Value = serde_json::from_slice(&streamed).expect("parse streamed glTF");
    for document in [parse_glb(&plain).0, streamed] {
        let materials = document["materials"].as_array().unwrap();
        let mut finishes = Vec::new();
        for mesh in document["meshes"].as_array().unwrap() {
            for primitive in mesh["primitives"].as_array().unwrap() {
                let index = primitive["material"].as_u64().unwrap() as usize;
                let pbr = &materials[index]["pbrMetallicRoughness"];
                finishes.push((
                    pbr["metallicFactor"].as_f64().unwrap(),
                    pbr["roughnessFactor"].as_f64().unwrap(),
                ));
            }
        }
        finishes.dedup();
        assert_eq!(finishes, [(0.625, 0.125), (0.0, 0.75)]);
    }
}

#[test]
fn ac20_fzk_haus_exports_authored_glazing_roughness() {
    let bytes = fixture_or_skip!("ara3d/AC20-FZK-Haus.ifc");
    let opts = GltfOptions::default().with_lit(true);
    let glb = try_export_glb(&bytes, &opts).expect("export Archicad model");
    let (json, _) = parse_glb(&glb);
    assert!(json["materials"].as_array().unwrap().iter().any(|material| {
        let pbr = &material["pbrMetallicRoughness"];
        material["alphaMode"] == "BLEND"
            && pbr["roughnessFactor"] == 0.0
            && pbr["metallicFactor"] == 0.0
    }), "Archicad's 'Glas' authors a specular factor of 1 and a dielectric finish");
}

#[test]
fn loaded_mesh_finishes_reach_the_glb_material() {
    let (glb, _) = try_export_glb_from_meshes_with_finishes(
        &[0., 0., 0., 1., 0., 0., 0., 1., 0.],
        &[0., 0., 1., 0., 0., 1., 0., 0., 1.],
        &[0, 1, 2],
        &[3],
        &[3],
        &[0.5, 0.5, 0.5, 1.],
        &[],
        &[],
        false,
        true,
        false,
        None,
        Some(&[1., 0.125]),
    )
    .expect("export already-loaded mesh");
    let (json, _) = parse_glb(&glb);
    let material = json["meshes"][0]["primitives"][0]["material"].as_u64().unwrap() as usize;
    let pbr = &json["materials"][material]["pbrMetallicRoughness"];
    assert_eq!(pbr["metallicFactor"], 1.0);
    assert_eq!(pbr["roughnessFactor"], 0.125);
}

// ── glTF spec guards: material alpha, GLB size, geometry gate, large origins ──

/// One unit triangle per colour, at `origins`, through the public from-meshes path.
fn triangles_glb(colors: &[[f32; 4]], origins: &[f64]) -> Result<(Vec<u8>, GltfStats), ExportError> {
    let n = colors.len();
    let tri: [f32; 9] = [0., 0., 0., 1., 0., 0., 0., 1., 0.];
    let up: [f32; 9] = [0., 0., 1., 0., 0., 1., 0., 0., 1.];
    let positions: Vec<f32> = tri.iter().copied().cycle().take(9 * n).collect();
    let normals: Vec<f32> = up.iter().copied().cycle().take(9 * n).collect();
    let indices: Vec<u32> = [0, 1, 2].into_iter().cycle().take(3 * n).collect();
    let colors: Vec<f32> = colors.concat();
    let ids: Vec<u32> = (1..=n as u32).collect();
    try_export_glb_from_meshes(
        &positions, &normals, &indices, &vec![3; n], &vec![3; n], &colors, origins, &ids, false,
        true, false, None,
    )
}

/// The JSON path of every `null` reachable from `v`.
fn json_nulls(v: &Value, path: &str, out: &mut Vec<String>) {
    match v {
        Value::Null => out.push(path.to_string()),
        Value::Array(a) => a.iter().enumerate().for_each(|(i, x)| json_nulls(x, &format!("{path}[{i}]"), out)),
        Value::Object(o) => o.iter().for_each(|(k, x)| json_nulls(x, &format!("{path}.{k}"), out)),
        _ => {}
    }
}

/// glTF 2.0 `baseColorFactor` components must lie in `[0, 1]`. RGB was clamped
/// by the sRGB decode but alpha passed straight through, so an out-of-range
/// IFC transparency wrote alpha 1.7 (or -0.3) into the material.
#[test]
fn base_color_alpha_is_clamped_to_the_unit_interval() {
    for (alpha, want, blend) in [(1.7f32, 1.0, false), (-0.3, 0.0, true), (0.25, 0.25, true)] {
        let (glb, _) = triangles_glb(&[[0.5, 0.5, 0.5, alpha]], &[0., 0., 0.]).expect("one triangle");
        let (json, _) = parse_glb(&glb);
        let material = &json["materials"][0];
        let factor = material["pbrMetallicRoughness"]["baseColorFactor"][3].as_f64().unwrap();
        assert_eq!(factor, want, "alpha {alpha} must be written as {want}");
        assert_eq!(material["alphaMode"] == "BLEND", blend, "alphaMode for alpha {alpha}");
    }
}

/// A non-finite alpha reaching the assembler from the from-bytes path (no
/// `mesh_input` scrub there) must be opaque, not a `null` factor.
#[test]
fn non_finite_alpha_material_is_opaque() {
    for alpha in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        let color = [0.5, 0.5, 0.5, alpha];
        let m = material::make_material(color, crate::material_key::MaterialKey::new(color, None), true, false);
        assert_eq!(m.pbr.base_color_factor[3], 1.0, "alpha {alpha}");
        assert!(m.alpha_mode.is_none(), "alpha {alpha} must not be BLEND");
    }
}

/// The geometry gate refuses index blocks the glTF writer cannot emit validly:
/// a partial triangle (`count` not divisible by 3) and an index naming a vertex
/// the mesh does not have (§3.7.2.1).
#[test]
fn geometry_ok_refuses_partial_triangles_and_out_of_range_indices() {
    let positions = [0f32, 0., 0., 1., 0., 0., 0., 1., 0.];
    let normals = [0f32, 0., 1., 0., 0., 1., 0., 0., 1.];
    let ok = |indices: &[u32]| view::geometry_ok(&positions, &normals, indices);
    assert!(ok(&[0, 1, 2]), "a whole in-range triangle is fine");
    assert!(!ok(&[0, 1, 2, 0]), "4 indices is not whole triangles");
    assert!(!ok(&[0, 1, 3]), "index 3 names a vertex a 3-vertex mesh lacks");
}

/// A single mesh at a finite but huge origin: the scene centre was
/// `(min + max) * 0.5`, which overflows to infinity once both bounds pass
/// `f64::MAX / 2`, so the root translation and the baked positions' bounds
/// serialized as `null`.
#[test]
fn huge_finite_origin_keeps_the_document_finite() {
    let (glb, _) = triangles_glb(&[[0.5, 0.5, 0.5, 1.0]], &[1.0e308, 0., 0.]).expect("finite input");
    let (json, _) = parse_glb(&glb);
    let mut nulls = Vec::new();
    json_nulls(&json, "$", &mut nulls);
    assert!(nulls.is_empty(), "glTF JSON must not carry null numbers: {nulls:?}");
    let pos_acc = json["meshes"][0]["primitives"][0]["attributes"]["POSITION"].as_u64().unwrap() as usize;
    assert_eq!(json["accessors"][pos_acc]["max"][0], 1.0, "the mesh stays local to the centre");
}

/// Two distinct meshes whose finite origins sit 2e39 apart: whatever the
/// centre, one of them bakes (f64 -> f32) past `f32::MAX`, and its POSITION
/// bounds were written as `null` in a GLB reported as success. The
/// fail-closed entry point refuses it. Distinct colours keep the meshes out of
/// the content dedup, which would place one shared local mesh by f64 node
/// translations instead.
#[test]
fn origins_beyond_f32_range_are_refused() {
    let colors = [[0.5, 0.5, 0.5, 1.0], [0.9, 0.1, 0.1, 1.0]];
    let err = triangles_glb(&colors, &[-1.0e39, 0., 0., 1.0e39, 0., 0.])
        .expect_err("an infinite f32 position cannot be exported");
    assert_eq!(err.code(), "MALFORMED_MESH_INPUT", "{err}");
    // The same spread at f32-representable magnitude still exports.
    triangles_glb(&colors, &[-1.0e30, 0., 0., 1.0e30, 0., 0.]).expect("in range");
}

// ── Finite documents and the 4 GiB buffer limit on every path (#14048, after #14098) ──

/// Two triangle elements, the second placed three nested steps of `dx` metres
/// along X. A single placement beyond the f32 range is refused when it is
/// read, so only a sum of steps reaches the export guards. `shared`
/// gives both one `IfcProductDefinitionShape` (an instanced occurrence pair);
/// otherwise each has its own, non-identical, shape. The triangles lie in the
/// YZ plane: at a 9e38 spread an f64 X coordinate keeps nothing below about
/// 1e23, so an X extent would collapse and the triangle be dropped as degenerate.
fn far_apart_fixture(dx: &str, shared: bool) -> String {
    let second_shape = if shared { "#60" } else { "#70" };
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('0project00000000000001',$,'P',$,$,$,$,(#20),#30);\n\
#30=IFCUNITASSIGNMENT((#31));\n\
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);\n\
#21=IFCAXIS2PLACEMENT3D(#22,$,$);\n\
#22=IFCCARTESIANPOINT((0.,0.,0.));\n\
#40=IFCLOCALPLACEMENT($,#21);\n\
#41=IFCLOCALPLACEMENT($,#44);\n\
#42=IFCLOCALPLACEMENT(#41,#44);\n\
#43=IFCLOCALPLACEMENT(#42,#44);\n\
#44=IFCAXIS2PLACEMENT3D(#45,$,$);\n\
#45=IFCCARTESIANPOINT(({dx},0.,0.));\n\
#50=IFCBUILDINGELEMENTPROXY('0elem00000000000000001',$,'A',$,$,#40,#60,$,$);\n\
#51=IFCBUILDINGELEMENTPROXY('0elem00000000000000002',$,'B',$,$,#43,{second_shape},$,$);\n\
#60=IFCPRODUCTDEFINITIONSHAPE($,$,(#61));\n\
#61=IFCSHAPEREPRESENTATION(#20,'Body','Tessellation',(#62));\n\
#62=IFCTRIANGULATEDFACESET(#63,$,$,((1,2,3)),$);\n\
#63=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(0.,1.,0.),(0.,0.,1.)));\n\
#70=IFCPRODUCTDEFINITIONSHAPE($,$,(#71));\n\
#71=IFCSHAPEREPRESENTATION(#20,'Body','Tessellation',(#72));\n\
#72=IFCTRIANGULATEDFACESET(#73,$,$,((1,2,3)),$);\n\
#73=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(0.,2.,0.),(0.,0.,3.)));\n\
ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// The `null` paths in a GLB's JSON (none means the document is finite).
fn glb_nulls(glb: &[u8]) -> Vec<String> {
    let (json, _) = parse_glb(glb);
    let mut nulls = Vec::new();
    json_nulls(&json, "$", &mut nulls);
    nulls
}

/// The refusal a non-finite document gets on every from-bytes path.
fn assert_non_finite_refusal(result: Result<impl std::fmt::Debug, ExportError>, path: &str) {
    let err = result.expect_err(&format!("{path}: a non-finite glTF number cannot be exported"));
    assert_eq!(err.code(), "SERIALIZATION_FAILED", "{path}: {err}");
    assert!(err.to_string().contains("32-bit float range"), "{path}: {err}");
}

/// From bytes (#14048; #14098 guarded only from-meshes): elements 9e38 m apart
/// leave the f32 range, as vertices where the model has no offset, as node
/// translations otherwise, and either was written as `null` in a file reported
/// as success. The multi-buffer glTF bakes the same way.
#[test]
fn far_apart_elements_are_refused_from_bytes() {
    let opts = GltfOptions::default();
    for shared in [false, true] {
        let far = far_apart_fixture("3.E38", shared);
        assert_non_finite_refusal(try_export_glb(far.as_bytes(), &opts), &format!("GLB, shared={shared}"));
        // The same layout at an f32-representable spread exports, finite.
        let near = far_apart_fixture("1.E30", shared);
        let (glb, stats) = try_export_glb_with_stats(near.as_bytes(), &opts).expect("in range");
        assert_eq!(stats.meshes, if shared { 1 } else { 2 });
        assert_eq!(glb_nulls(&glb), Vec::<String>::new());
    }
    let far = far_apart_fixture("3.E38", false);
    assert_non_finite_refusal(
        export_gltf_streaming(far.as_bytes(), &opts, usize::MAX, |_| {}),
        "multi-buffer glTF",
    );
}

thread_local! {
    /// The buffer limit on this thread (its test seam): the glTF
    /// 32-bit maximum unless a test lowers it with [`BufferLimit`].
    pub(super) static BUFFER_LIMIT: std::cell::Cell<u64> = const { std::cell::Cell::new(u32::MAX as u64) };
}

/// Lowers the buffer limit for this thread, restoring it on drop.
struct BufferLimit;

impl BufferLimit {
    fn lower_to(bytes: u64) -> Self {
        BUFFER_LIMIT.with(|l| l.set(bytes));
        BufferLimit
    }
}

impl Drop for BufferLimit {
    fn drop(&mut self) {
        BUFFER_LIMIT.with(|l| l.set(u32::MAX as u64));
    }
}

/// A binary part past 4 GiB is `TooLarge`, never a panic or a wrapped offset
/// (#14048). The limit is lowered to 16 bytes so a two-triangle model passes
/// it without allocating 4 GiB.
#[test]
fn bin_past_the_buffer_limit_is_too_large_not_a_panic() {
    let _limit = BufferLimit::lower_to(16);
    let near = far_apart_fixture("10.", false);
    let opts = GltfOptions::default();
    let too_large = |r: Result<(Vec<u8>, GltfStats), ExportError>, path: &str| {
        let err = r.expect_err(&format!("{path}: over the limit"));
        assert!(matches!(err, ExportError::TooLarge { bytes } if bytes > 16), "{path}: {err:?}");
    };
    too_large(
        try_export_glb_with_stats(near.as_bytes(), &opts),
        "from bytes",
    );
    let projected = project_glb_size(near.as_bytes(), &opts);
    assert!(!projected.fits_single_glb && projected.total_bytes > 16, "{projected:?}");
    too_large(triangles_glb(&[[0.5, 0.5, 0.5, 1.0]], &[0., 0., 0.]), "from meshes");
    let streamed = export_gltf_streaming(near.as_bytes(), &opts, usize::MAX, |_| {});
    assert!(matches!(streamed, Err(ExportError::TooLarge { .. })), "multi-buffer: {streamed:?}");
}

/// The same for a textured GLB whose geometry fits but whose embedded image does
/// not (#14048). The limit is set to exactly the geometry runs.
#[cfg(feature = "gltf-textures")]
#[test]
fn embedded_image_past_the_buffer_limit_is_too_large_not_a_panic() {
    let fixture = far_apart_fixture("10.", false);
    let textured = || {
        let mut result = process_geometry(fixture.as_bytes());
        let mesh = &mut result.meshes[0];
        mesh.uvs = Some(vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0]);
        mesh.texture = Some(ifc_lite_processing::MeshTextureData {
            texture_id: 1,
            rgba: Some(Arc::new(vec![5, 7, 11, 255])),
            width: 1,
            height: 1,
            url: None,
            repeat_s: true,
            repeat_t: true,
        });
        result
    };
    let opts = GltfOptions::default().with_textures(true);
    let (glb, _) = route::tests::glb_of(textured(), &opts).expect("textured export");
    let (json, _) = parse_glb(&glb);
    let image_view = json["images"][0]["bufferView"].as_u64().expect("an embedded image") as usize;
    // The runs are 4-byte aligned, so the first image starts right after them.
    let runs = json["bufferViews"][image_view]["byteOffset"].as_u64().expect("image offset");
    let _limit = BufferLimit::lower_to(runs);
    let err = route::tests::glb_of(textured(), &opts).expect_err("the image passes the limit");
    assert!(matches!(err, ExportError::TooLarge { bytes } if bytes > runs), "{err:?}");
}

/// One shape used twice, 9e38 m apart, in a model with an offset (#14048): every
/// stored vertex is finite, and only the node transforms leave the f32 range.
#[test]
fn far_apart_copies_are_refused_by_their_nodes() {
    for quantize in [false, true] {
        let opts = GltfOptions { quantize, ..GltfOptions::default() };
        // The first element stands 2 km from the origin, which gives the model
        // an offset. The far element itself has no vote.
        let first = "#40=IFCLOCALPLACEMENT($,#46);\n#46=IFCAXIS2PLACEMENT3D(#47,$,$);\n#47=IFCCARTESIANPOINT((0.,2000.,0.));";
        let export = |dx: &str| {
            let ifc = far_apart_fixture(dx, true).replace("#40=IFCLOCALPLACEMENT($,#21);", first);
            try_export_glb_with_stats(ifc.as_bytes(), &opts)
        };
        assert_non_finite_refusal(export("3.E38"), &format!("quantize={quantize}"));
        let (glb, stats) = export("1.E30").expect("in range");
        assert_eq!(stats.meshes, 1, "quantize={quantize}: both use one mesh");
        assert_eq!(glb_nulls(&glb), Vec::<String>::new());
    }
}

/// Parts keep the order of the products in the file (#14048), whether they
/// share a shape or not. The model is shape S, shape T, shape S again.
#[test]
fn parts_keep_the_order_of_the_file() {
    let third = "#46=IFCLOCALPLACEMENT($,#47);\n\
#47=IFCAXIS2PLACEMENT3D(#48,$,$);\n\
#48=IFCCARTESIANPOINT((25.,0.,0.));\n\
#52=IFCBUILDINGELEMENTPROXY('0elem00000000000000003',$,'C',$,$,#46,#60,$,$);\n\
#60=IFCPRODUCTDEFINITIONSHAPE";
    let ifc = far_apart_fixture("10.", false).replacen("#60=IFCPRODUCTDEFINITIONSHAPE", third, 1);
    for quantize in [false, true] {
        let opts = GltfOptions {
            quantize,
            include_metadata: true,
            name_by_global_id: true,
            ..GltfOptions::default()
        };
        let (glb, stats) = try_export_glb_with_stats(ifc.as_bytes(), &opts).expect("has geometry");
        let (json, _) = parse_glb(&glb);
        assert_eq!(stats.meshes, 2, "quantize={quantize}: S is stored once");
        let nodes = json["nodes"].as_array().expect("nodes");
        let ids: Vec<u64> = nodes
            .iter()
            .filter(|n| n.get("mesh").is_some())
            .map(|n| n["extras"]["expressId"].as_u64().expect("expressId"))
            .collect();
        assert_eq!(ids, [50, 51, 52], "quantize={quantize}");
        let scene = json["scenes"][0]["nodes"].as_array().expect("scene nodes");
        let names: Vec<&str> = scene
            .iter()
            .map(|i| nodes[i.as_u64().expect("index") as usize]["name"].as_str().expect("named by GlobalId"))
            .collect();
        let guid = |n: u32| format!("0elem0000000000000000{n}");
        assert_eq!(names, [guid(1), guid(2), guid(3)], "quantize={quantize}");
    }
}
