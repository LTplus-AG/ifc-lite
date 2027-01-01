// SPDX-License-Identifier: MPL-2.0
//! Tests for `gltf.rs`, split out under the house pattern (AGENTS.md).
//!
//! The module-size ratchet counts non-test lines, so tests that grow with the
//! module live beside it rather than inside it.

use super::*;
// The exporters route through the quality-carrying entry point now, so the
// plain one is named here rather than inherited from the parent module.
use ifc_lite_geometry::Matrix4;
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
    // constant in pack_glb can't pass the test self-consistently.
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

// ── geom_color_key: dedup-key properties (fixture-free) ───────────────
//
// No test elsewhere touches `geom_color_key` directly — every existing
// test exercises it only indirectly through fixture models, where
// near-identical parts happen not to occur. These pin the exact
// properties the flat-remainder dedup depends on: distinct inputs must
// not collapse to the same key, bit-identical inputs must, and the
// length frame written before each attribute run must actually stop
// differently-split buffers from aliasing.

#[test]
fn geom_color_key_distinguishes_one_position_bit() {
    let positions_a = [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    let mut positions_b = positions_a;
    // Flip the least-significant bit of one coordinate: the smallest
    // possible perturbation a real mesh could carry.
    positions_b[0] = f32::from_bits(positions_a[0].to_bits() ^ 1);
    let normals = [0.0f32, 0.0, 1.0];
    let indices = [0u32, 1, 2];
    let color = [1.0f32, 0.0, 0.0, 1.0];
    let key_a = geom_color_key(&positions_a, &normals, &indices, color);
    let key_b = geom_color_key(&positions_b, &normals, &indices, color);
    assert_ne!(key_a, key_b, "a one-bit position difference must not collapse the dedup key");
}

#[test]
fn geom_color_key_distinguishes_color_only() {
    let positions = [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    let normals = [0.0f32, 0.0, 1.0];
    let indices = [0u32, 1, 2];
    let color_a = [1.0f32, 0.0, 0.0, 1.0];
    let color_b = [0.0f32, 1.0, 0.0, 1.0];
    let key_a = geom_color_key(&positions, &normals, &indices, color_a);
    let key_b = geom_color_key(&positions, &normals, &indices, color_b);
    assert_ne!(key_a, key_b, "colour is part of the key: material rides the primitive, not the node");
}

#[test]
fn geom_color_key_distinguishes_normals_only() {
    let positions = [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    let normals_a = [0.0f32, 0.0, 1.0];
    let normals_b = [0.0f32, 0.0, -1.0];
    let indices = [0u32, 1, 2];
    let color = [1.0f32, 0.0, 0.0, 1.0];
    let key_a = geom_color_key(&positions, &normals_a, &indices, color);
    let key_b = geom_color_key(&positions, &normals_b, &indices, color);
    assert_ne!(key_a, key_b, "a normals-only difference must not collapse the dedup key");
}

#[test]
fn geom_color_key_distinguishes_indices_only() {
    let positions = [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    let normals = [0.0f32, 0.0, 1.0];
    let indices_a = [0u32, 1, 2];
    let indices_b = [0u32, 2, 1]; // reversed winding, same vertex set
    let color = [1.0f32, 0.0, 0.0, 1.0];
    let key_a = geom_color_key(&positions, &normals, &indices_a, color);
    let key_b = geom_color_key(&positions, &normals, &indices_b, color);
    assert_ne!(key_a, key_b, "an indices-only difference must not collapse the dedup key");
}

#[test]
fn geom_color_key_is_stable_for_bit_identical_meshes() {
    let positions = [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    let normals = [0.0f32, 0.0, 1.0];
    let indices = [0u32, 1, 2];
    let color = [1.0f32, 0.0, 0.0, 1.0];
    let key_a = geom_color_key(&positions, &normals, &indices, color);
    // Independently constructed but bit-identical buffers, hashed again.
    let positions_b = positions;
    let normals_b = normals;
    let indices_b = indices;
    let key_b = geom_color_key(&positions_b, &normals_b, &indices_b, color);
    assert_eq!(key_a, key_b, "bit-identical meshes must collapse to the same dedup key");
}

#[test]
fn geom_color_key_length_frame_prevents_split_aliasing() {
    // The function writes a `u64` LENGTH before each attribute run,
    // exactly so the byte string hashed for one (normals, indices)
    // split can never equal the byte string hashed for a different
    // split. This constructs the two inputs whose *hashed byte
    // strings* are engineered to coincide if that length frame were
    // dropped: `positions` is identical on both sides, so it's the
    // `normals`/`indices` boundary under test.
    //
    // Side A: normals = [] (0 elements), indices = [1, 0, 777].
    //   Frame-less tail bytes (LE u32/u64): the real indices-length
    //   frame for len=3 is `03 00 00 00 00 00 00 00`, followed by
    //   `01 00 00 00 | 00 00 00 00 | (777 as u32 LE)`.
    // Side B: normals = [bits(3), bits(0)] (2 elements chosen so their
    //   raw bytes equal A's indices-length frame), indices = [777]
    //   (1 element).
    //   Frame-less tail bytes: `03 00 00 00 00 00 00 00` (normals) then
    //   the real indices-length frame for len=1, `01 00 00 00 00 00 00
    //   00`, then `(777 as u32 LE)`.
    //
    // Byte-for-byte these two tails are IDENTICAL once the normals
    // length frame is removed — the indices-length frame from A lands
    // exactly where B's normals payload sits, and each side's own
    // indices-length frame absorbs the other's leftover indices
    // element. With the frame present, the extra 8 bytes it
    // contributes (normals.len() = 0 for A, 2 for B) break that
    // alignment and the keys must differ.
    let positions = [9.0f32];
    let color = [1.0f32, 0.0, 0.0, 1.0];

    let normals_a: [f32; 0] = [];
    let indices_a = [1u32, 0, 777];
    let key_a = geom_color_key(&positions, &normals_a, &indices_a, color);

    let normals_b = [f32::from_bits(3), f32::from_bits(0)];
    let indices_b = [777u32];
    let key_b = geom_color_key(&positions, &normals_b, &indices_b, color);

    assert_ne!(
        key_a, key_b,
        "different (normals, indices) splits engineered to alias without the length \
         frame must still produce different keys with the frame present"
    );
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

/// The container-size math is u64 end-to-end so an oversize model does NOT
/// truncate on wasm32 (32-bit `usize`) — the regression the projection guards.
#[test]
fn glb_container_size_does_not_truncate() {
    // 12 header + 8 json-chunk hdr + padded json + 8 bin-chunk hdr + padded bin.
    // json 10 -> pad to 12; bin 20 already aligned.
    assert_eq!(glb_container_size(10, 20), 12 + 8 + 12 + 8 + 20);
    // A > 4 GiB BIN payload must stay > u32::MAX (not wrap to a small usize).
    let big = 5_000_000_000u64; // > u32::MAX (4_294_967_295)
    let total = glb_container_size(100, big);
    assert_eq!(total, 12 + 8 + 100 + 8 + big, "no truncation, exact u64 sum");
    assert!(total > u32::MAX as u64, "oversize total must exceed 4 GiB, got {total}");
}


/// The shared-index BOUNDED GLB path must emit byte-for-byte the same GLB as
/// the self-indexing one — the injected index equals the one the bounded
/// assembler builds internally, so only the redundant scan is removed.
#[test]
fn bounded_glb_with_index_is_byte_identical() {
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");
    for quantize in [false, true] {
        let opts = GltfOptions { quantize, ..GltfOptions::default() };
        let (plain, ps) = try_export_glb_streaming_bounded(&bytes, &opts).expect("has geometry");
        let idx = Arc::new(crate::build_entity_index(&bytes));
        let (shared, ss) =
            try_export_glb_streaming_bounded_with_index(&bytes, &opts, idx).expect("has geometry");
        assert_eq!(plain, shared, "shared-index bounded GLB must match (quantize={quantize})");
        assert_eq!(ps, ss, "stats must match");
    }
}

/// Writing pass 2 from the meshes pass 1 kept produces the same GLB as meshing
/// the model again, whether the budget holds every mesh, runs out partway, or is
/// too small for the first one.
#[test]
fn single_pass_budget_never_changes_the_bounded_glb() {
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");
    for quantize in [false, true] {
        for include_metadata in [false, true] {
            let opts = |budget| GltfOptions {
                quantize,
                include_metadata,
                ..GltfOptions::default()
            }
            .with_single_pass_budget_bytes(budget);
            let (two_pass, two_stats) =
                try_export_glb_streaming_bounded(&bytes, &opts(0)).expect("has geometry");
            for budget in [1, 64 * 1024, u64::MAX] {
                let (one_pass, one_stats) =
                    try_export_glb_streaming_bounded(&bytes, &opts(budget)).expect("has geometry");
                assert!(
                    two_pass == one_pass,
                    "quantize={quantize} metadata={include_metadata} budget={budget}: GLB differs"
                );
                assert_eq!(two_stats, one_stats);
            }
        }
    }
}

/// Small in-tree models for the single-pass tests: a rotated site and shared
/// mapped items.
fn single_pass_models() -> [&'static [u8]; 2] {
    [
        crate::frame_fixtures::ROTATED_SITE.as_bytes(),
        include_bytes!("../../geometry/tests/fixtures/mapped_instances_synthetic.ifc"),
    ]
}

/// With default options the bounded assembler meshes a model once (#16045): it
/// writes the finished GLB without the file, where a second meshing pass would
/// find no mesh and panic. The bytes match a forced two-pass export.
#[test]
fn default_bounded_export_meshes_the_model_once() {
    for content in single_pass_models() {
        let opts = GltfOptions::default();
        let plan = plan_bounded_glb(content, &opts, None, opts.single_pass_budget_bytes);
        let (one_pass, one_stats) = write_bounded_glb(b"", &opts, None, plan);

        let forced = GltfOptions::default().with_single_pass_budget_bytes(0);
        let (two_pass, two_stats) =
            try_export_glb_streaming_bounded(content, &forced).expect("has geometry");
        assert!(one_pass == two_pass, "single-pass GLB differs from the two-pass one");
        assert_eq!(one_stats, two_stats);
        let (by_default, _) = try_export_glb_streaming_bounded(content, &opts).expect("has geometry");
        assert!(by_default == two_pass, "default GLB differs from the two-pass one");
    }
}

/// Shapes over the budget are dropped and pass 2 meshes again: without the file
/// it finds no mesh.
#[test]
#[should_panic(expected = "GLB streaming pass 2 saw 0 meshes")]
fn a_model_over_the_budget_is_meshed_again() {
    let opts = GltfOptions::default();
    let plan = plan_bounded_glb(single_pass_models()[1], &opts, None, 1);
    write_bounded_glb(b"", &opts, None, plan);
}

/// A budget that runs out at the first shape or partway never changes the GLB (#16045).
#[test]
fn over_budget_bounded_glb_is_byte_identical() {
    for content in single_pass_models() {
        let export = |budget| {
            let opts = GltfOptions::default().with_single_pass_budget_bytes(budget);
            try_export_glb_streaming_bounded(content, &opts).expect("has geometry").0
        };
        let two_pass = export(0);
        for budget in [1, 400, 1000, 2000, 4000] {
            assert!(export(budget) == two_pass, "budget={budget}: GLB differs");
        }
    }
}

/// The three budgets above take the three different routes: a budget that holds
/// every shape keeps them, and one that runs out partway or cannot hold the
/// first shape keeps none.
#[test]
fn single_pass_budget_decides_whether_pass_two_meshes_again() {
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");
    let plan = |budget| plan_bounded_glb(&bytes, &GltfOptions::default(), None, budget);
    assert!(plan(u64::MAX).retained.is_some(), "everything fits");
    assert!(plan(64 * 1024).retained.is_none(), "partway");
    assert!(plan(1).retained.is_none(), "first shape");
    assert!(plan(0).retained.is_none(), "disabled");
}

/// Meshes with the same content key share one kept shape, every mesh that writes
/// bytes finds its shape, and no shape is kept that no writing mesh uses.
#[test]
fn single_pass_keeps_each_written_shape_once() {
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");
    let plan = plan_bounded_glb(&bytes, &GltfOptions::default(), None, u64::MAX);
    let shapes = plan.retained.expect("every shape fits");
    assert!(shapes.len() < plan.metas.len(), "the fixture repeats a shape");
    for meta in plan.metas.iter().filter(|m| m.write.is_some()) {
        let shape = &shapes[&meta.key];
        assert_eq!(shape.indices.len(), meta.nidx as usize);
        assert_eq!(shape.positions.len(), meta.nverts as usize * 3);
    }
    for key in shapes.keys() {
        assert!(plan.metas.iter().any(|m| m.key == *key && m.write.is_some()));
    }
}

/// A repeated key costs nothing, a budget that fits exactly keeps, and the
/// shape that would pass the budget drops everything kept, after which nothing
/// is kept.
#[test]
fn retention_drops_everything_once_the_budget_is_passed() {
    let mut y = crate::frame::YUpScratch::new();
    y.positions = vec![0.0f32; 9];
    y.normals = vec![0.0f32; 9];
    y.indices = vec![0u32; 3];
    let mut shared = Retention::new(u64::MAX);
    shared.keep(1, &y);
    let one = shared.bytes;
    shared.keep(1, &y);
    assert_eq!((shared.kept.as_ref().map(|k| k.len()), shared.bytes), (Some(1), one));

    let mut tight = Retention::new(one);
    tight.keep(1, &y);
    assert!(tight.kept.is_some(), "a budget that fits exactly keeps");
    tight.keep(2, &y);
    assert!(tight.kept.is_none());
    tight.keep(3, &y);
    assert!(tight.kept.is_none());
    assert!(tight.finish(&[]).is_none());

    let mut off = Retention::new(0);
    off.keep(1, &y);
    assert!(off.finish(&[]).is_none(), "a zero budget keeps nothing");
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

/// `project_glb_size` (pass 1 only) must return the EXACT byte size of the GLB
/// the bounded assembler actually produces, plus matching coverage stats and
/// `fits_single_glb = true` for a normal model — so a caller can pick single
/// GLB vs multi-buffer without meshing to completion twice.
#[test]
fn project_glb_size_matches_bounded_output() {
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");
    for quantize in [false, true] {
        let opts = GltfOptions { quantize, ..GltfOptions::default() };
        let proj = project_glb_size(&bytes, &opts);
        let (glb, stats) = try_export_glb_streaming_bounded(&bytes, &opts).expect("has geometry");
        assert_eq!(
            proj.total_bytes as usize,
            glb.len(),
            "projected size must equal the real GLB length (quantize={quantize})"
        );
        assert!(proj.fits_single_glb, "duplex fits a single GLB");
        assert_eq!(proj.stats, stats, "projected stats must match the export");
        // Shared-index projection must agree with the self-indexed one.
        let idx = Arc::new(crate::build_entity_index(&bytes));
        let proj_idx = project_glb_size_with_index(&bytes, &opts, idx);
        assert_eq!(proj_idx.total_bytes, proj.total_bytes);
        assert_eq!(proj_idx.bin_bytes, proj.bin_bytes);
    }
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
    // Every non-root node references a mesh. An element node is one of:
    //   - flat singleton: placement baked into vertices, no transform;
    //   - flat content-hash share: a node TRANSLATION places the shared mesh;
    //   - rep-instanced: a node MATRIX places the shared template.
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
    // than occurrences AND at least one occurrence placed via a node matrix.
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

    // Exactly ONE node carries a translation — the single root. Per-element
    // node.translation (the "all centre aligned" failure mode) is gone.
    let translated: Vec<&Value> =
        nodes.iter().filter(|n| n.get("translation").is_some()).collect();
    assert_eq!(translated.len(), 1, "only the root node is translated");
    let scene_nodes = json["scenes"][0]["nodes"].as_array().unwrap();
    assert_eq!(scene_nodes.len(), 1);
    let root = &nodes[scene_nodes[0].as_u64().unwrap() as usize];
    let root_t = root["translation"].as_array().unwrap();
    let center = [
        root_t[0].as_f64().unwrap(),
        root_t[1].as_f64().unwrap(),
        root_t[2].as_f64().unwrap(),
    ];

    // SELF-CONTAINED placement: the two quads are ~3000 apart in mesh 1's farthest
    // axis. Their baked (translation-dropped) accessor bounds must preserve that
    // separation — i.e. dropping the root translation does NOT collapse them onto
    // each other (which is exactly what per-element node.translation did wrong).
    let accs = json["accessors"].as_array().unwrap();
    let mut bmin = [f64::INFINITY; 3];
    let mut bmax = [f64::NEG_INFINITY; 3];
    for mesh in json["meshes"].as_array().unwrap() {
        let pa = mesh["primitives"][0]["attributes"]["POSITION"].as_u64().unwrap() as usize;
        for k in 0..3 {
            let lo = accs[pa]["min"][k].as_f64().unwrap();
            let hi = accs[pa]["max"][k].as_f64().unwrap();
            if lo < bmin[k] { bmin[k] = lo; }
            if hi > bmax[k] { bmax[k] = hi; }
        }
    }
    assert!(
        (bmax[2] - bmin[2]) > 2999.0,
        "baked geometry retains the ~3000 element separation (no centre-collapse): got {}",
        bmax[2] - bmin[2]
    );

    // World reconstruction: root.translation + baked bounds recover the true AABB
    // (~[0,0,0]..[1001,2001,3000]).
    for k in 0..3 {
        let wmax = center[k] + bmax[k];
        let wmin = center[k] + bmin[k];
        assert!(wmin.abs() < 1.0, "world min ~0 on axis {k}: {wmin}");
        let expect = [1001.0, 2001.0, 3000.0][k];
        assert!((wmax - expect).abs() < 1.0, "world max ~{expect} on axis {k}: {wmax}");
    }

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
    // Instancing groups by HashMap keys (rep colour buckets, material dedup);
    // emission order must be fixed so repeated exports are byte-identical.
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
    // Decisive precision round-trip on a REAL repetitive model: every instanced
    // occurrence must reconstruct its true baked world geometry via
    //   world = root.translation + node.matrix · template_local_vertex
    // matching `process_geometry`'s per-occurrence baked Y-up world (origin +
    // position). This exercises the full chain — rep-identity grouping, the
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
        // Instanced occurrences carry a node matrix; flat ones do not.
        let Some(mv) = node.get("matrix") else { continue };
        let express = node["extras"]["expressId"].as_u64().unwrap() as u32;
        if dup_ids.contains(&express) {
            continue;
        }
        let Some(truth_verts) = truth.get(&express) else { continue };
        let locals = read_positions(node["mesh"].as_u64().unwrap() as usize);
        if locals.len() != truth_verts.len() {
            continue;
        }
        // Column-major 4x4: element (row r, col c) = m[c*4 + r].
        let m: Vec<f64> = mv.as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect();
        for (lv, t) in locals.iter().zip(truth_verts) {
            let (lx, ly, lz) = (lv[0] as f64, lv[1] as f64, lv[2] as f64);
            let world = [
                root_t[0] + m[0] * lx + m[4] * ly + m[8] * lz + m[12],
                root_t[1] + m[1] * lx + m[5] * ly + m[9] * lz + m[13],
                root_t[2] + m[2] * lx + m[6] * ly + m[10] * lz + m[14],
            ];
            for k in 0..3 {
                max_err = max_err.max((world[k] - t[k]).abs());
            }
        }
        checked += 1;
    }
    assert!(checked > 50, "expected many instanced occurrences to verify, got {checked}");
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
fn open_house_color_decodes_to_stable_linear_green() {
    // #15941: IfcOpenHouse_IFC4 #192. One ULP changes the GLB and USD bytes.
    // Keep the input dynamic so the host math library handles the old powf path.
    let rgba = std::hint::black_box([0.24, 0.08, 0.04, 1.0]);
    let linear = crate::color_space::srgba_to_linear(rgba);
    assert_eq!(linear[1].to_bits(), 0x3beb_bf11);
}

#[test]
fn linear_color_rounds_a_16_bit_srgb_swatch_to_the_nearest_f32() {
    // #15941: the shared GLB/USD decoder must preserve this last bit too.
    // The exact power of the f32 inputs is just below the midpoint between
    // 0x3f78_a6ba and 0x3f78_a6bb. A one-ULP tolerance would hide the drift.
    let gray = std::hint::black_box(64_701.0_f32 / 65_535.0);
    let linear = crate::color_space::srgba_to_linear([gray, gray, gray, 1.0]);
    assert_eq!(linear[0].to_bits(), 0x3f78_a6ba);
}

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
/// Both assemblers are covered: this input is under the streaming threshold, so
/// `try_export_glb*` take the in-memory one and `try_export_glb_streaming_bounded*`
/// the two-pass one.
#[test]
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

/// Sum of world triangles: every node instance of a mesh counts its index
/// accessor, so dedup/instancing differences between assemblers cancel out.
fn world_triangles(json: &Value) -> u64 {
    let empty = vec![];
    let nodes = json["nodes"].as_array().unwrap_or(&empty);
    let mut tris = 0u64;
    for node in nodes {
        let Some(mi) = node["mesh"].as_u64() else { continue };
        let prim = &json["meshes"][mi as usize]["primitives"][0];
        let ai = prim["indices"].as_u64().expect("indices accessor") as usize;
        tris += json["accessors"][ai]["count"].as_u64().expect("count") / 3;
    }
    tris
}

#[test]
fn streaming_bounded_is_byte_identical_on_flat_models() {
    // Models with no instanceable groups exercise exactly the code the two
    // assemblers share (flat emission + content dedup); their output must be
    // byte-for-byte identical, JSON and BIN.
    for rel in ["ifcopenshell/1019-column.ifc", "ifcopenshell/1030-sphere.ifc"] {
        let Some(content) = crate::test_support::fixture_opt(rel) else { continue };
        let opts = GltfOptions { include_metadata: true, ..GltfOptions::default() };
        let (in_memory, mem_stats) =
            try_export_glb_from_result(process_geometry(&content), &opts, &[]).expect("has geometry");
        let (streamed, stream_stats) =
            try_export_glb_streaming_bounded(&content, &opts).expect("has geometry");
        assert_eq!(mem_stats.meshes, stream_stats.meshes, "{rel}: mesh stats");
        assert_eq!(in_memory, streamed, "{rel}: bounded assembler must be byte-identical");
    }
}

#[test]
fn streaming_bounded_preserves_world_geometry_on_instanced_model() {
    // duplex has rep-identity groups. Both paths share them now, so both emit
    // one element node per occurrence and the same total placed triangles; what
    // differs is how many meshes those nodes point at, which
    // `streaming_bounded_shares_a_repeated_shape` pins.
    let Some(content) = crate::test_support::fixture_opt("ara3d/duplex.ifc") else { return };
    let opts = GltfOptions::default();
    let (in_memory, _) =
        try_export_glb_from_result(process_geometry(&content), &opts, &[]).expect("has geometry");
    let (streamed, stream_stats) =
        try_export_glb_streaming_bounded(&content, &opts).expect("has geometry");
    assert!(stream_stats.meshes > 0);
    let (mem_json, _) = parse_glb(&in_memory);
    let (str_json, str_bin) = parse_glb(&streamed);
    // One element node per visible mesh occurrence on both paths (+1 root each).
    assert_eq!(
        mem_json["nodes"].as_array().unwrap().len(),
        str_json["nodes"].as_array().unwrap().len(),
        "element node count must match",
    );
    assert_eq!(
        world_triangles(&mem_json),
        world_triangles(&str_json),
        "world triangle count must match",
    );
    // The BIN must be exactly the three runs the JSON declares.
    let declared: u64 = str_json["bufferViews"]
        .as_array()
        .unwrap()
        .iter()
        .map(|bv| bv["byteLength"].as_u64().unwrap())
        .sum();
    // pos/norm are 12-byte and idx 4-byte multiples, so the BIN needs no padding
    // and must be exactly the three declared runs.
    assert_eq!(declared as usize, str_bin.len(), "BIN length matches declared runs");

    // And where the triangles actually are. Everything above this line survives
    // an arbitrary translation of every shared shape: node count, triangle count
    // and BIN length do not move when a placement is wrong. That is the whole
    // mechanism this path adds, so it needs an assertion that can see it.
    let (_, mem_bin) = parse_glb(&in_memory);
    let mem_w = world_totals(&mem_json, &[&mem_bin]);
    let str_w = world_totals(&str_json, &[&str_bin]);
    assert_eq!(mem_w.triangles, str_w.triangles, "placed triangle count");
    // f32 in world coordinates on one path and f32 in the shape's own frame
    // placed by an f64 matrix on the other, so the last bits differ by
    // construction and equality is the wrong test. The tolerance is measured
    // rather than guessed: on duplex the two agree to ~1e-8 on the centroid
    // sums and exactly on the bounds, and the smallest displacement this is
    // meant to catch (one wrongly shared group) moves a centroid sum by
    // 1.4e-3. 1e-6 sits a thousandfold clear of both.
    for k in 0..3 {
        let axis = ["x", "y", "z"][k];
        assert!(
            (mem_w.centroid_sum[k] - str_w.centroid_sum[k]).abs() < 1e-6,
            "centroid sum {axis}: in-memory {} vs bounded {} -- shared shapes are placed differently",
            mem_w.centroid_sum[k],
            str_w.centroid_sum[k],
        );
        assert!(
            (mem_w.min[k] - str_w.min[k]).abs() < 1e-6 && (mem_w.max[k] - str_w.max[k]).abs() < 1e-6,
            "world bounds {axis}: in-memory {:?}..{:?} vs bounded {:?}..{:?}",
            mem_w.min[k],
            mem_w.max[k],
            str_w.min[k],
            str_w.max[k],
        );
    }
}

/// Where a GLB's triangles are, reduced to numbers that do not depend on
/// emission order.
struct WorldTotals {
    triangles: u64,
    min: [f64; 3],
    max: [f64; 3],
    /// Summed triangle centroids. The discriminating one: an AABB only moves if
    /// a displaced shape was on the hull, and a triangle count does not move at
    /// all, but every misplaced triangle shifts this.
    centroid_sum: [f64; 3],
}

/// Walk the node tree, compose each placement, and reduce every triangle.
///
/// The same reduction `examples/world_check.rs` prints, done where a test can
/// assert on it. Deliberately a second copy: an example is a separate crate and
/// reaches only `pub` items, so sharing this would mean putting a test oracle in
/// the public API. Two copies of a reduction is the cheaper of those.
fn world_totals(json: &Value, bufs: &[&[u8]]) -> WorldTotals {
    let empty = vec![];
    let nodes = json["nodes"].as_array().unwrap_or(&empty);
    let ident = {
        let mut m = [0.0; 16];
        m[0] = 1.0;
        m[5] = 1.0;
        m[10] = 1.0;
        m[15] = 1.0;
        m
    };
    let mut t = WorldTotals {
        triangles: 0,
        min: [f64::INFINITY; 3],
        max: [f64::NEG_INFINITY; 3],
        centroid_sum: [0.0; 3],
    };
    let mut stack: Vec<(usize, [f64; 16])> = json["scenes"][0]["nodes"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(|n| (n.as_u64().unwrap() as usize, ident))
        .collect();
    while let Some((ni, parent)) = stack.pop() {
        let node = &nodes[ni];
        let world = mat_mul(&parent, &node_local(node));
        if let Some(children) = node.get("children").and_then(Value::as_array) {
            for c in children {
                stack.push((c.as_u64().unwrap() as usize, world));
            }
        }
        let Some(mi) = node.get("mesh").and_then(Value::as_u64) else { continue };
        let prims = json["meshes"][mi as usize]["primitives"].as_array().unwrap();
        for prim in prims {
            let pacc = prim["attributes"]["POSITION"].as_u64().unwrap() as usize;
            let iacc = prim["indices"].as_u64().unwrap() as usize;
            let pos = decode_positions(json, bufs, pacc);
            // Read indices here rather than through `decode_indices`, whose
            // width cross-check assumes one accessor per bufferView. The
            // bounded path packs every index run into one view at an offset,
            // which is a different layout and not a defect.
            let idx = {
                let acc = &json["accessors"][iacc];
                let bv = &json["bufferViews"][acc["bufferView"].as_u64().unwrap() as usize];
                let bin = bufs[bv["buffer"].as_u64().unwrap_or(0) as usize];
                let base = bv["byteOffset"].as_u64().unwrap_or(0) as usize
                    + acc["byteOffset"].as_u64().unwrap_or(0) as usize;
                let count = acc["count"].as_u64().unwrap() as usize;
                let ct = acc["componentType"].as_u64().unwrap();
                (0..count)
                    .map(|i| match ct {
                        5123 => {
                            let o = base + i * 2;
                            u16::from_le_bytes(bin[o..o + 2].try_into().unwrap()) as u64
                        }
                        5125 => {
                            let o = base + i * 4;
                            u32::from_le_bytes(bin[o..o + 4].try_into().unwrap()) as u64
                        }
                        other => panic!("unexpected index componentType {other}"),
                    })
                    .collect::<Vec<u64>>()
            };
            for tri in idx.chunks_exact(3) {
                let p: Vec<[f64; 3]> =
                    tri.iter().map(|&k| transform_point(&world, pos[k as usize])).collect();
                t.triangles += 1;
                for k in 0..3 {
                    t.centroid_sum[k] += (p[0][k] + p[1][k] + p[2][k]) / 3.0;
                    for v in &p {
                        t.min[k] = t.min[k].min(v[k]);
                        t.max[k] = t.max[k].max(v[k]);
                    }
                }
            }
        }
    }
    t
}

/// The bounded path shares a repeated shape instead of sending it once per
/// occurrence.
///
/// It used to skip this, on the reasoning that grouping "needs every occurrence
/// co-resident". The geometry does; the decision does not, and that is the whole
/// change: grouping reads a representation identity, so what the plan has to
/// carry is that and a placement.
///
/// Pinned as an inequality rather than a count, because the number moves with
/// the fixture. What must hold is that occurrences outnumber meshes at all,
/// which is false for every version that baked each one.
#[test]
fn streaming_bounded_shares_a_repeated_shape() {
    let Some(content) = crate::test_support::fixture_opt("ara3d/duplex.ifc") else { return };
    let opts = GltfOptions::default();
    let (streamed, stats) =
        try_export_glb_streaming_bounded(&content, &opts).expect("has geometry");
    let (json, _) = parse_glb(&streamed);
    let nodes = json["nodes"].as_array().unwrap().len();
    assert!(stats.meshes > 0, "the fixture has geometry");
    assert!(
        stats.meshes < nodes - 1,
        "{} meshes for {} element nodes: nothing was shared",
        stats.meshes,
        nodes - 1,
    );
    // A shared shape is placed by a node matrix, because occurrences of one
    // shape differ by rotation as often as by translation.
    assert!(
        json["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n.get("matrix").is_some()),
        "shared shapes are placed, and not by translation",
    );
}

/// The bounded path shares at least as much as the in-memory one.
///
/// Not necessarily the same amount: both refuse a group that disagrees about
/// vertex count, but the in-memory path also refuses one where any occurrence
/// has no instance side-channel, and this one drops that occurrence and keeps
/// the rest. The world geometry either path produces is pinned by
/// `streaming_bounded_preserves_world_geometry_on_instanced_model`.
///
/// Under `quantize` too (export review finding H4): the bounded path used to
/// skip instancing there, so every repeated shape went out once per
/// occurrence and the BIN was about twice the in-memory path's.
#[test]
fn the_bounded_path_shares_at_least_as_much() {
    let Some(content) = crate::test_support::fixture_opt("ara3d/duplex.ifc") else { return };
    for quantize in [false, true] {
        let opts = GltfOptions { quantize, ..GltfOptions::default() };
        let (_, mem) =
            try_export_glb_from_result(process_geometry(&content), &opts, &[]).expect("has geometry");
        let (_, streamed) =
            try_export_glb_streaming_bounded(&content, &opts).expect("has geometry");
        assert!(
            streamed.meshes <= mem.meshes,
            "quantize={quantize}: in-memory emitted {} meshes, bounded {} — bounded found less sharing",
            mem.meshes,
            streamed.meshes,
        );
        assert!(
            streamed.vertices <= mem.vertices,
            "quantize={quantize}: vertices follow meshes: in-memory {}, bounded {}",
            mem.vertices,
            streamed.vertices,
        );
    }
}

#[test]
fn streaming_bounded_quantized_is_byte_identical_on_flat_models() {
    for rel in ["ifcopenshell/1019-column.ifc", "ifcopenshell/1030-sphere.ifc"] {
        let Some(content) = crate::test_support::fixture_opt(rel) else { continue };
        let opts = GltfOptions {
            quantize: true,
            include_metadata: true,
            ..GltfOptions::default()
        };
        let (in_memory, mem_stats) =
            try_export_glb_from_result(process_geometry(&content), &opts, &[]).expect("has geometry");
        let (streamed, stream_stats) =
            try_export_glb_streaming_bounded(&content, &opts).expect("has geometry");
        assert_eq!(mem_stats.meshes, stream_stats.meshes, "{rel}: mesh stats");
        assert_eq!(in_memory, streamed, "{rel}: quantized bounded must be byte-identical");
    }
}

#[test]
fn streaming_bounded_quantized_preserves_world_geometry_on_instanced_model() {
    let Some(content) = crate::test_support::fixture_opt("ara3d/duplex.ifc") else { return };
    let opts = GltfOptions { quantize: true, ..GltfOptions::default() };
    let (in_memory, _) =
        try_export_glb_from_result(process_geometry(&content), &opts, &[]).expect("has geometry");
    let (streamed, stream_stats) =
        try_export_glb_streaming_bounded(&content, &opts).expect("has geometry");
    assert!(stream_stats.meshes > 0);
    let (mem_json, mem_bin) = parse_glb(&in_memory);
    let (str_json, str_bin) = parse_glb(&streamed);
    // Each occurrence carries exactly one mesh node on both paths (an
    // instanced one nests its dequant child under a placement parent on both),
    // so placed triangles agree.
    assert_eq!(
        world_triangles(&mem_json),
        world_triangles(&str_json),
        "world triangle count must match",
    );
    assert_eq!(
        str_json["extensionsRequired"][0].as_str(),
        Some("KHR_mesh_quantization"),
    );
    // Where the triangles are. The bounded path now shares shapes under
    // `quantize` (H4), so a wrong dequant (an occurrence's own bbox instead of
    // its template's) or a flattened matrix/dequant nesting moves triangles
    // without moving any count above.
    let mem_w = world_totals(&mem_json, &[&mem_bin]);
    let str_w = world_totals(&str_json, &[&str_bin]);
    // Measured on duplex: the two agree to ~1.5e-8 on the centroid sums and
    // exactly on the bounds. 1e-6 is the tolerance the f32 twin above uses.
    assert_eq!(mem_w.triangles, str_w.triangles, "placed triangle count");
    for k in 0..3 {
        let axis = ["x", "y", "z"][k];
        let centroid = (mem_w.centroid_sum[k] - str_w.centroid_sum[k]).abs();
        let bounds = (mem_w.min[k] - str_w.min[k]).abs().max((mem_w.max[k] - str_w.max[k]).abs());
        assert!(centroid < 1e-6, "centroid sum {axis} differs by {centroid:e}: shared shapes are placed differently");
        assert!(bounds < 1e-6, "world bounds {axis} differ by {bounds:e}");
    }
}

// ── glTF quantized index componentType: u16 / u32 threshold (issue #2802) ──
//
// `push_mesh_quantized` (in-memory quantized assembler) and the bounded
// streaming assembler (one site deciding the accessor's declared
// `componentType`, one deciding the byte width the second pass writes) all
// switch on `chunker::indices_fit_u16`. glTF 2.0 §3.7.2.1 forbids an index
// equal to the component type's maximum (65535 is the primitive-restart
// sentinel), so the largest `u16` mesh is 65535 vertices (max index 65534).
// The threshold used to be `nverts <= 65536`, which wrote index 65535 as
// `UNSIGNED_SHORT` and failed glTF-Validator; an off-by-one the other way
// silently truncates index 65536 into a `u16` (wraps to 0).
//
// These pin BOTH sides with a REAL round trip: the primitive's index buffer
// bytes are decoded per the accessor's DECLARED componentType and checked
// against the untruncated original values, not just the type tag.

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

/// Decode a SCALAR index accessor per its DECLARED `componentType` (5123 =
/// `UNSIGNED_SHORT`, 5125 = `UNSIGNED_INT`) -- proves the type tag and the
/// actual byte width written agree, rather than trusting one alone.
fn decode_indices(json: &Value, bin: &[u8], acc_idx: usize) -> Vec<u64> {
    let acc = &json["accessors"][acc_idx];
    let ct = acc["componentType"].as_u64().unwrap();
    let count = acc["count"].as_u64().unwrap() as usize;
    let bv_idx = acc["bufferView"].as_u64().unwrap() as usize;
    let bv = &json["bufferViews"][bv_idx];
    let base = bv["byteOffset"].as_u64().unwrap_or(0) as usize
        + acc["byteOffset"].as_u64().unwrap_or(0) as usize;
    // Cross-check the DECLARED componentType against the bufferView's actual
    // byteLength: a byte-width mismatch between "what pass 1 declared" and
    // "what pass 2 actually wrote" (the two-pass streaming path's two
    // SEPARATE copies of the `small` expression disagreeing) would otherwise
    // go undetected here -- reading a stream of real u32s as u16s still
    // happens to surface the expected values at SOME offset (each u32's low
    // half is its low 16 bits), so a membership check on the decoded values
    // alone is not sufficient evidence.
    let width = match ct {
        5123 => 2u64,
        5125 => 4u64,
        other => panic!("unexpected index componentType {other}"),
    };
    let declared_len = (count as u64 * width).div_ceil(4) * 4;
    let actual_len = bv["byteLength"].as_u64().unwrap();
    assert_eq!(
        actual_len, declared_len,
        "index bufferView byteLength ({actual_len}) doesn't match count*declared-width \
         ({declared_len}) -- the declared componentType disagrees with the bytes actually written"
    );
    (0..count)
        .map(|i| match ct {
            5123 => {
                let o = base + i * 2;
                u16::from_le_bytes(bin[o..o + 2].try_into().unwrap()) as u64
            }
            5125 => {
                let o = base + i * 4;
                u32::from_le_bytes(bin[o..o + 4].try_into().unwrap()) as u64
            }
            other => panic!("unexpected index componentType {other}"),
        })
        .collect()
}

/// The single element's mesh's index accessor id, plus its declared vertex count.
fn index_acc_and_nverts(json: &Value) -> (usize, u64) {
    let prim = &json["meshes"][0]["primitives"][0];
    let idx_acc = prim["indices"].as_u64().expect("indices accessor") as usize;
    let pos_acc = prim["attributes"]["POSITION"].as_u64().expect("position accessor") as usize;
    (idx_acc, json["accessors"][pos_acc]["count"].as_u64().unwrap())
}

/// nverts == u16::MAX (65535): the LARGEST vertex count that may use a `u16`
/// index (max index = 65534, one below the banned 65535 sentinel). Through
/// the IN-MEMORY quantized assembler (`push_mesh_quantized`). Runs
/// unconditionally: the fixture is synthetic STEP text, no downloaded fixture.
#[test]
fn index_u16_boundary_in_memory() {
    let content = faceted_brep_fixture(65535);
    let opts = GltfOptions { quantize: true, ..GltfOptions::default() };
    let (glb, _) = try_export_glb_from_result(process_geometry(content.as_bytes()), &opts, &[])
        .expect("has geometry");
    let (json, bin) = parse_glb(&glb);
    let (idx_acc, nverts) = index_acc_and_nverts(&json);
    assert_eq!(nverts, 65535, "fixture must actually reach the boundary vertex count");
    assert_eq!(
        json["accessors"][idx_acc]["componentType"], 5123,
        "65535 verts must still fit UNSIGNED_SHORT (5123)"
    );
    let idx = decode_indices(&json, &bin, idx_acc);
    assert!(idx.iter().min() == Some(&0), "index 0 must be present: {idx:?}");
    assert!(idx.contains(&65534), "the max index (65534) must round-trip untruncated: {idx:?}");
    assert!(!idx.contains(&65535), "65535 is the UNSIGNED_SHORT restart sentinel: {idx:?}");
}

/// nverts == u16::MAX + 1 (65536): ONE past the boundary -- max index =
/// 65535, which fits a `u16` but is the value glTF 2.0 §3.7.2.1 bans for
/// `UNSIGNED_SHORT`, so the accessor must promote to `UNSIGNED_INT`. Same
/// site as above.
#[test]
fn index_u32_promote_in_memory() {
    let content = faceted_brep_fixture(65536);
    let opts = GltfOptions { quantize: true, ..GltfOptions::default() };
    let (glb, _) = try_export_glb_from_result(process_geometry(content.as_bytes()), &opts, &[])
        .expect("has geometry");
    let (json, bin) = parse_glb(&glb);
    let (idx_acc, nverts) = index_acc_and_nverts(&json);
    assert_eq!(nverts, 65536, "fixture must actually reach one past the boundary");
    assert_eq!(
        json["accessors"][idx_acc]["componentType"], 5125,
        "65536 verts (max index 65535) must promote to UNSIGNED_INT (5125)"
    );
    let idx = decode_indices(&json, &bin, idx_acc);
    assert!(idx.iter().min() == Some(&0), "index 0 must be present: {idx:?}");
    assert!(idx.contains(&65535), "the max index (65535) must survive as a u32: {idx:?}");
}

/// Same boundary through the BOUNDED TWO-PASS streaming assembler: pass 1
/// declares the accessor's `componentType` (`push_mesh_accessors` in
/// gltf/bounded_emit.rs), pass 2 writes the actual index bytes using a
/// SEPARATELY re-evaluated copy of the same expression stashed on
/// `StreamedWrite.quant` (`plan_mesh_writes` in gltf/bounded_emit.rs, consumed
/// in gltf/bounded_write.rs). Both duplicated copies have to agree with pass 1
/// AND with the untruncated value for this to pass.
#[test]
fn index_u16_boundary_streaming_bounded() {
    let content = faceted_brep_fixture(65535);
    let opts = GltfOptions { quantize: true, ..GltfOptions::default() };
    let (glb, _) =
        try_export_glb_streaming_bounded(content.as_bytes(), &opts).expect("has geometry");
    let (json, bin) = parse_glb(&glb);
    let (idx_acc, nverts) = index_acc_and_nverts(&json);
    assert_eq!(nverts, 65535);
    assert_eq!(json["accessors"][idx_acc]["componentType"], 5123);
    let idx = decode_indices(&json, &bin, idx_acc);
    assert!(idx.iter().min() == Some(&0), "index 0 must be present: {idx:?}");
    assert!(idx.contains(&65534), "{idx:?}");
    assert!(!idx.contains(&65535), "65535 is the UNSIGNED_SHORT restart sentinel: {idx:?}");
}

/// See [`index_u16_boundary_streaming_bounded`]; the promote side.
#[test]
fn index_u32_promote_streaming_bounded() {
    let content = faceted_brep_fixture(65536);
    let opts = GltfOptions { quantize: true, ..GltfOptions::default() };
    let (glb, _) =
        try_export_glb_streaming_bounded(content.as_bytes(), &opts).expect("has geometry");
    let (json, bin) = parse_glb(&glb);
    let (idx_acc, nverts) = index_acc_and_nverts(&json);
    assert_eq!(nverts, 65536);
    assert_eq!(json["accessors"][idx_acc]["componentType"], 5125);
    let idx = decode_indices(&json, &bin, idx_acc);
    assert!(idx.iter().min() == Some(&0), "index 0 must be present: {idx:?}");
    assert!(idx.contains(&65535), "{idx:?}");
}

/// The bounded path's plan is per mesh, so its size is the thing that decides
/// whether a very large model fits: 320,688 occurrences at 240 bytes is 77 MB,
/// and it was 400 (128 MB) before the shape identity moved to a side table.
///
/// Pinned because it is easy to lose by accident: a `u128` field aligns the
/// whole struct to 16, so adding one costs every other field's padding too, and
/// nothing else in the type system says so.
///
/// 64-bit only. `Arc<str>` and `Option<String>` are narrower on wasm32, so the
/// number there is a different (also correct) one.
#[test]
#[cfg(target_pointer_width = "64")]
fn the_streamed_mesh_plan_stays_small() {
    assert_eq!(
        std::mem::size_of::<StreamedMeshMeta>(),
        240,
        "the per-mesh plan grew; see the rep side table in gltf/bounded_plan.rs collect_pass1"
    );
}

/// Two occurrences of one representation on a GEOREFERENCED model, the second
/// rotated 90 degrees about Z relative to the first.
///
/// `build_gltf` passes `rtc = [0,0,0]` to the collator, so the `rel` the #3666
/// reconstruction check sees is PRE-RTC, while the baked positions it compares
/// against are POST-RTC (and Y-up). The residual left by that mismatch is
/// `(R_rel - I) * rtc` — zero for a translated-only sibling, but hundreds of
/// kilometres for a rotated one at national-grid magnitude. A `baked_basis` of
/// `S_YUP` alone does not account for it, so the check rejected every rotated
/// group on a georeferenced model and the geometry fell back to flat (no
/// instancing at all). The basis has to be `S_YUP · T(-rtc_zup)`, which is
/// exactly the conjugation the shipped node matrix applies.
#[test]
fn a_georeferenced_rotated_sibling_still_instances() {
    use ifc_lite_geometry::Vector3;

    let rtc = [2_600_000.0f64, 1_200_000.0, 400.0];
    // Canonical tetra in source coords (>= 3 vertices, so `view_ok` passes).
    const CANON: [f64; 12] = [0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 3.0, 0.0, 0.0, 0.0, 1.5];
    let indices: Vec<u32> = vec![0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3];

    // Two PRE-RTC world placements at georeferenced magnitude; B is rotated 90
    // degrees about Z, which is what makes `(R_rel - I) * rtc` non-zero.
    let place = |offset: [f64; 3], rot: f64| {
        Matrix4::new_translation(&Vector3::new(
            rtc[0] + offset[0],
            rtc[1] + offset[1],
            rtc[2] + offset[2],
        )) * Matrix4::from_euler_angles(0.0, 0.0, rot)
    };
    let m_a = place([10.0, 5.0, 1.0], 0.0);
    let m_b = place([-6.0, 4.0, 2.0], std::f64::consts::FRAC_PI_2);

    let row_major = |m: &Matrix4<f64>| {
        let mut out = [0.0f64; 16];
        for r in 0..4 {
            for c in 0..4 {
                out[r * 4 + c] = m[(r, c)];
            }
        }
        out
    };
    // Bake exactly like the pipeline: world = M * canon, minus the RTC offset,
    // then Z-up -> Y-up (`(x, y, z) -> (x, z, -y)`, what `frame::to_yup_in_place`
    // applies to every visible mesh BEFORE `build_gltf` sees it).
    let bake_yup = |m: &Matrix4<f64>| {
        let mut out = Vec::with_capacity(CANON.len());
        for v in CANON.chunks_exact(3) {
            let w = [
                m[(0, 0)] * v[0] + m[(0, 1)] * v[1] + m[(0, 2)] * v[2] + m[(0, 3)],
                m[(1, 0)] * v[0] + m[(1, 1)] * v[1] + m[(1, 2)] * v[2] + m[(1, 3)],
                m[(2, 0)] * v[0] + m[(2, 1)] * v[1] + m[(2, 2)] * v[2] + m[(2, 3)],
            ];
            let (x, y, z) = (w[0] - rtc[0], w[1] - rtc[1], w[2] - rtc[2]);
            out.push(x as f32);
            out.push(z as f32);
            out.push(-y as f32);
        }
        out
    };
    let pos_a = bake_yup(&m_a);
    let pos_b = bake_yup(&m_b);
    let normals = vec![0.0f32; CANON.len()];

    let meta = |m: &Matrix4<f64>| InstanceMeta {
        transform: row_major(m),
        local_transform: None,
        canonical_transform: None,
        rep_identity: 90_909,
        instanceable: true,
    };
    let (meta_a, meta_b) = (meta(&m_a), meta(&m_b));
    fn view<'a>(
        id: u32,
        positions: &'a [f32],
        normals: &'a [f32],
        indices: &'a [u32],
        im: &'a InstanceMeta,
    ) -> MeshView<'a> {
        MeshView {
            express_id: id,
            ifc_type: "IfcWall",
            global_id: None,
            positions,
            normals,
            indices,
            color: [0.5, 0.5, 0.5, 1.0],
            origin: [0.0, 0.0, 0.0],
            instance: Some(im),
            appearance: None,
            finish: None,
        }
    }
    let views = vec![
        view(1, &pos_a, &normals, &indices, &meta_a),
        view(2, &pos_b, &normals, &indices, &meta_b),
    ];

    let mut ch = Chunker::new(12, usize::MAX, None);
    let (gltf, _stats) =
        build_gltf(&views, false, None, true, false, MeshCoordinateSpace::ModelRtc, rtc, None, false, &mut ch);

    assert_eq!(
        gltf.meshes.len(),
        1,
        "a rotated sibling on a georeferenced model must still share ONE template mesh"
    );
    let placed: Vec<[f32; 16]> = gltf.nodes.iter().filter_map(|n| n.matrix).collect();
    assert_eq!(placed.len(), 2, "both occurrences placed by a node matrix");

    // Placement check that does not need `scene_center`: the DIFFERENCE between
    // the two occurrence nodes applied to the shared template geometry must equal
    // the difference between the two occurrences' own baked Y-up vertices.
    let apply = |m: &[f32; 16], p: [f64; 3]| {
        // glTF node matrices are column-major.
        [
            m[0] as f64 * p[0] + m[4] as f64 * p[1] + m[8] as f64 * p[2] + m[12] as f64,
            m[1] as f64 * p[0] + m[5] as f64 * p[1] + m[9] as f64 * p[2] + m[13] as f64,
            m[2] as f64 * p[0] + m[6] as f64 * p[1] + m[10] as f64 * p[2] + m[14] as f64,
        ]
    };
    for v in 0..pos_a.len() / 3 {
        let p = [pos_a[v * 3] as f64, pos_a[v * 3 + 1] as f64, pos_a[v * 3 + 2] as f64];
        let d0 = apply(&placed[0], p);
        let d1 = apply(&placed[1], p);
        for k in 0..3 {
            let expected = (pos_b[v * 3 + k] - pos_a[v * 3 + k]) as f64;
            let got = d1[k] - d0[k];
            assert!(
                (got - expected).abs() < 1e-3,
                "occurrence node placement off by {} on axis {k}",
                got - expected
            );
        }
    }
}

/// A rep group holding two exact-tier occurrences and one RIGID-tier member.
///
/// The collator decides the rigid-tier exemption per member, so it hands back
/// one template whose occurrences are mixed. The exporter decided it per GROUP
/// (`.any()`), so a single rigid member sent the whole group to the flat path
/// and the two exact occurrences lost their shared mesh. The two now agree:
/// the exact members instance, the rigid one is flattened on its own.
#[test]
fn a_mixed_group_instances_its_exact_members_and_flattens_the_rigid_one() {
    use ifc_lite_geometry::Vector3;

    const CANON: [f64; 12] = [0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 3.0, 0.0, 0.0, 0.0, 1.5];
    let indices: Vec<u32> = vec![0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3];
    let row_major = |m: &Matrix4<f64>| {
        let mut out = [0.0f64; 16];
        for r in 0..4 {
            for c in 0..4 {
                out[r * 4 + c] = m[(r, c)];
            }
        }
        out
    };
    // Baked Y-up positions, exactly as `to_yup_in_place` leaves them.
    let bake_yup = |m: &Matrix4<f64>, canon: &[f64]| {
        let mut out = Vec::with_capacity(canon.len());
        for v in canon.chunks_exact(3) {
            let w = [
                m[(0, 0)] * v[0] + m[(0, 1)] * v[1] + m[(0, 2)] * v[2] + m[(0, 3)],
                m[(1, 0)] * v[0] + m[(1, 1)] * v[1] + m[(1, 2)] * v[2] + m[(1, 3)],
                m[(2, 0)] * v[0] + m[(2, 1)] * v[1] + m[(2, 2)] * v[2] + m[(2, 3)],
            ];
            out.push(w[0] as f32);
            out.push(w[2] as f32);
            out.push(-w[1] as f32);
        }
        out
    };
    let m_a = Matrix4::new_translation(&Vector3::new(10.0, 5.0, 1.0));
    let m_b = Matrix4::new_translation(&Vector3::new(-6.0, 4.0, 2.0));
    let m_r = Matrix4::new_translation(&Vector3::new(20.0, -8.0, 3.0));
    let exact_meta = |m: &Matrix4<f64>| InstanceMeta {
        transform: row_major(m),
        local_transform: None,
        canonical_transform: None,
        rep_identity: 71_717,
        instanceable: true,
    };
    // The rigid member: congruent, NOT bit-identical, so it carries a
    // `canonical_transform` and a different raw vertex count (5, not 4).
    let rigid_canon: [f64; 15] =
        [0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 3.0, 0.0, 0.0, 0.0, 1.5, 1.0, 1.0, 1.0];
    let rigid_meta = InstanceMeta {
        transform: row_major(&m_r),
        local_transform: None,
        canonical_transform: Some(row_major(&Matrix4::identity())),
        rep_identity: 71_717,
        instanceable: true,
    };
    let (pos_a, pos_b) = (bake_yup(&m_a, &CANON), bake_yup(&m_b, &CANON));
    let pos_r = bake_yup(&m_r, &rigid_canon);
    let (norm4, norm5) = (vec![0.0f32; 12], vec![0.0f32; 15]);
    let rigid_indices: Vec<u32> = vec![0, 1, 2, 0, 1, 3, 0, 2, 4, 1, 2, 4];
    let (meta_a, meta_b) = (exact_meta(&m_a), exact_meta(&m_b));
    fn view<'a>(
        id: u32,
        p: &'a [f32],
        n: &'a [f32],
        i: &'a [u32],
        im: &'a InstanceMeta,
    ) -> MeshView<'a> {
        MeshView {
            express_id: id,
            ifc_type: "IfcWall",
            global_id: None,
            positions: p,
            normals: n,
            indices: i,
            color: [0.5, 0.5, 0.5, 1.0],
            origin: [0.0, 0.0, 0.0],
            instance: Some(im),
            appearance: None,
            finish: None,
        }
    }
    let views = vec![
        view(1, &pos_a, &norm4, &indices, &meta_a),
        view(2, &pos_b, &norm4, &indices, &meta_b),
        view(3, &pos_r, &norm5, &rigid_indices, &rigid_meta),
    ];

    let mut ch = Chunker::new(12, usize::MAX, None);
    let (gltf, _stats) =
        build_gltf(&views, false, None, true, false, MeshCoordinateSpace::RawIfc, [0.0, 0.0, 0.0], None, false, &mut ch);

    assert_eq!(
        gltf.meshes.len(),
        2,
        "one shared template mesh for the exact pair, one flat mesh for the rigid member"
    );
    assert_eq!(
        gltf.nodes.iter().filter(|n| n.matrix.is_some()).count(),
        2,
        "both exact occurrences are placed by a node matrix"
    );
    assert_eq!(
        gltf.nodes.iter().filter(|n| n.mesh.is_some()).count(),
        3,
        "all three occurrences are still drawn"
    );
}

/// The #3666 gap between the two GLB assemblers is reported at the seam, not
/// only in a comment inside the bounded one.
///
/// The in-memory path verifies every exact-tier pairing by reconstruction, so a
/// `rep_identity` collision falls back to flat. The bounded path holds a plan
/// and no geometry, so it cannot run that check and ships every group it shares
/// on the vertex/index-count guard alone - which a same-shaped colliding pair
/// passes. A caller choosing between the two paths can now read that off
/// `GltfStats` instead of the source.
#[test]
fn the_bounded_path_reports_the_groups_it_could_not_verify() {
    let Some(content) = crate::test_support::fixture_opt("ara3d/duplex.ifc") else { return };
    let opts = GltfOptions::default();
    let (_, mem_stats) =
        try_export_glb_from_result(process_geometry(&content), &opts, &[]).expect("has geometry");
    // Catches a fixture that is PRESENT but yields no geometry, which would make
    // both counts trivially 0 and the assertions below vacuous. It does not close
    // the skip above -- that `return` has already happened -- and it is not meant
    // to: the house convention for a missing fixture is the skip, closed in CI by
    // `IFC_LITE_REQUIRE_FIXTURES=1`, which makes `fixture_opt` panic instead (see
    // `test_support`). Every other duplex test here relies on the same thing.
    assert!(mem_stats.meshes > 0, "fixture present but produced no geometry");
    let (_, stream_stats) =
        try_export_glb_streaming_bounded(&content, &opts).expect("has geometry");
    assert_eq!(
        mem_stats.unverified_instance_groups, 0,
        "the in-memory path verifies every group it instances"
    );
    assert!(
        stream_stats.unverified_instance_groups > 0,
        "duplex has shared rep groups, and the bounded path instances them unverified"
    );
    // The assertion is on the direction, not the number: duplex's group count
    // moves with the model and the collator. The exact figure is pinned on the
    // synthetic fixture below, where it is a property of the fixture instead.
}

/// Four occurrences of ONE `IfcRepresentationMap` in TWO colours: the shape the
/// bounded path's bucket key (identity, colour) splits and its `GltfStats`
/// field does not. Colour comes from the material chain, which is per PRODUCT,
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

/// `unverified_instance_groups` counts REP IDENTITIES, not the bucket key the
/// bounded path groups on.
///
/// That key is `(rep_identity, colour)`, because a glTF material rides the mesh
/// primitive rather than the node — so this fixture's ONE representation map in
/// TWO colours is two buckets. Reporting 2 would name the same unverified hash
/// twice and contradict the field's own doc comment. Only a fixture that splits
/// a single identity across colours can tell the two counts apart; duplex, the
/// other side of this pair, happens to hold one colour per identity and reports
/// the same number either way.
#[test]
fn the_bounded_path_counts_identities_not_colour_buckets() {
    let opts = GltfOptions::default();
    let content = ONE_IDENTITY_TWO_COLOURS.as_bytes();
    // The fixture only discriminates if it really is one shape in two colours.
    let mut colors: Vec<[u32; 4]> = process_geometry(content)
        .meshes
        .iter()
        .map(|m| m.color.map(|c| c.to_bits()))
        .collect();
    colors.sort_unstable();
    colors.dedup();
    assert_eq!(colors.len(), 2, "fixture must hold two distinct colours");

    let (_, stats) = try_export_glb_streaming_bounded(content, &opts).expect("has geometry");
    assert_eq!(
        stats.unverified_instance_groups, 1,
        "four occurrences of one representation map are ONE unverified identity, \
         whatever the colours split them into"
    );
}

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

/// #4118 part B: two occurrences of one representation on a `site_local` model
/// whose `IfcSite` placement carries a 34 degree yaw — the reporter's own case.
///
/// The baker applies `Rᵀ` to every position AFTER `InstanceMeta` was captured
/// (`convert_mesh_to_site_local`), so a `rel` built from `InstanceMeta` alone
/// reconstructs `rel · Rᵀp` where the baked vertices are `Rᵀ · rel · p`. For the
/// two siblings here that residual is `(I − Rᵀ)·d` with `|d| = 6 m`, about 3.5 m
/// — thousands of times over the collator's tolerance — so the group was
/// rejected and the shape shipped twice. The fix is a basis, not a looser
/// bound: `baked_basis_yup` folds `Rᵀ` in alongside the RTC and Y-up terms.
///
/// Ground truth is each occurrence's OWN baked vertices, which the instanced
/// path never reads, so this cannot pass by sharing the fix's blind spot.
#[test]
fn a_yawed_site_still_instances_its_repeated_shape() {
    use ifc_lite_geometry::Vector3;

    // 34 degree yaw about Z plus a site translation; in the site_local tier the
    // RTC offset IS that translation (`processor/mod.rs`'s tier selection).
    let yaw = 34f64.to_radians();
    let (c, s) = (yaw.cos(), yaw.sin());
    let rtc = [2_600_000.0f64, 1_200_000.0, 400.0];
    #[rustfmt::skip]
    let site_zup: Vec<f64> = vec![
        c,      s,      0.0,    0.0,
        -s,     c,      0.0,    0.0,
        0.0,    0.0,    1.0,    0.0,
        rtc[0], rtc[1], rtc[2], 1.0,
    ];

    const CANON: [f64; 12] = [0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 3.0, 0.0, 0.0, 0.0, 1.5];
    let indices: Vec<u32> = vec![0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3];

    // Two PRE-RTC world placements six metres apart, differing by a PURE
    // translation. That is the case the old code was most wrong about: with no
    // relative rotation the RTC conjugation alone leaves zero residual, so the
    // 3.5 m this test exercises is entirely the missing `Rᵀ`.
    let place = |offset: [f64; 3]| {
        Matrix4::new_translation(&Vector3::new(
            rtc[0] + offset[0],
            rtc[1] + offset[1],
            rtc[2] + offset[2],
        ))
    };
    let m_a = place([10.0, 5.0, 1.0]);
    let m_b = place([16.0, 5.0, 1.0]);

    let row_major = |m: &Matrix4<f64>| {
        let mut out = [0.0f64; 16];
        for r in 0..4 {
            for col in 0..4 {
                out[r * 4 + col] = m[(r, col)];
            }
        }
        out
    };
    // Bake exactly like the site_local pipeline: world = M * canon, minus the
    // RTC offset (the router), then the site placement's INVERSE rotation
    // (`convert_mesh_to_site_local`), then Z-up -> Y-up (`frame::to_yup_in_place`,
    // which runs before `build_gltf` sees a view).
    let bake_yup = |m: &Matrix4<f64>| {
        let mut out = Vec::with_capacity(CANON.len());
        for v in CANON.chunks_exact(3) {
            let w = [
                m[(0, 0)] * v[0] + m[(0, 1)] * v[1] + m[(0, 2)] * v[2] + m[(0, 3)] - rtc[0],
                m[(1, 0)] * v[0] + m[(1, 1)] * v[1] + m[(1, 2)] * v[2] + m[(1, 3)] - rtc[1],
                m[(2, 0)] * v[0] + m[(2, 1)] * v[1] + m[(2, 2)] * v[2] + m[(2, 3)] - rtc[2],
            ];
            // Rᵀ, the same product `apply_inverse_rotation_in_place` forms from
            // the COLUMNS of the column-major site matrix.
            let (x, y, z) = (c * w[0] + s * w[1], -s * w[0] + c * w[1], w[2]);
            out.push(x as f32);
            out.push(z as f32);
            out.push(-y as f32);
        }
        out
    };
    let pos_a = bake_yup(&m_a);
    let pos_b = bake_yup(&m_b);
    let normals = vec![0.0f32; CANON.len()];

    let meta = |m: &Matrix4<f64>| InstanceMeta {
        transform: row_major(m),
        local_transform: None,
        canonical_transform: None,
        rep_identity: 41_180,
        instanceable: true,
    };
    let (meta_a, meta_b) = (meta(&m_a), meta(&m_b));

    fn mesh_view<'a>(
        id: u32,
        positions: &'a [f32],
        normals: &'a [f32],
        indices: &'a [u32],
        im: Option<&'a InstanceMeta>,
    ) -> MeshView<'a> {
        MeshView {
            express_id: id,
            ifc_type: "IfcBeam",
            global_id: None,
            positions,
            normals,
            indices,
            color: [0.5, 0.5, 0.5, 1.0],
            origin: [0.0, 0.0, 0.0],
            instance: im,
            appearance: None,
            finish: None,
        }
    }

    // Ground truth: the SAME fixture exported with instancing off. `instance:
    // None` is exactly what the pipeline handed the exporter for a yawed site
    // before this fix, so this is also the pre-#4118 output.
    let flat_views = vec![
        mesh_view(1, &pos_a, &normals, &indices, None),
        mesh_view(2, &pos_b, &normals, &indices, None),
    ];
    let mut flat_ch = Chunker::new(12, usize::MAX, None);
    let (flat_gltf, _) = build_gltf(
        &flat_views, false, None, true, false, MeshCoordinateSpace::SiteLocal, rtc, Some(&site_zup), false,
        &mut flat_ch,
    );
    assert_eq!(
        flat_gltf.meshes.len(),
        2,
        "the instancing-off reference must keep one mesh per occurrence"
    );

    let views = vec![
        mesh_view(1, &pos_a, &normals, &indices, Some(&meta_a)),
        mesh_view(2, &pos_b, &normals, &indices, Some(&meta_b)),
    ];
    let mut ch = Chunker::new(12, usize::MAX, None);
    let (gltf, _stats) = build_gltf(
        &views, false, None, true, false, MeshCoordinateSpace::SiteLocal, rtc, Some(&site_zup), false,
        &mut ch,
    );

    assert_eq!(
        gltf.meshes.len(),
        1,
        "a repeated shape under a YAWED site must share ONE template mesh; got {} \
         meshes, i.e. the group was rejected and nothing collated",
        gltf.meshes.len()
    );
    let placed: Vec<[f32; 16]> = gltf.nodes.iter().filter_map(|n| n.matrix).collect();
    assert_eq!(placed.len(), 2, "both occurrences placed by a node matrix");

    // Reconstruct each occurrence from (template geometry, node matrix) and
    // compare against its own baked vertices. `scene_center` cancels out of the
    // DIFFERENCE between the two nodes, which is what makes this independent of
    // the centring the exporter chose.
    let apply = |m: &[f32; 16], p: [f64; 3]| {
        // glTF node matrices are column-major.
        [
            m[0] as f64 * p[0] + m[4] as f64 * p[1] + m[8] as f64 * p[2] + m[12] as f64,
            m[1] as f64 * p[0] + m[5] as f64 * p[1] + m[9] as f64 * p[2] + m[13] as f64,
            m[2] as f64 * p[0] + m[6] as f64 * p[1] + m[10] as f64 * p[2] + m[14] as f64,
        ]
    };
    for v in 0..pos_a.len() / 3 {
        let p = [pos_a[v * 3] as f64, pos_a[v * 3 + 1] as f64, pos_a[v * 3 + 2] as f64];
        let d0 = apply(&placed[0], p);
        let d1 = apply(&placed[1], p);
        for k in 0..3 {
            let expected = (pos_b[v * 3 + k] - pos_a[v * 3 + k]) as f64;
            let got = d1[k] - d0[k];
            assert!(
                (got - expected).abs() < 1e-3,
                "occurrence node placement off by {} m on axis {k} (vertex {v}) \
                 under a 34 degree site yaw",
                got - expected
            );
        }
    }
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
    let plain = try_export_glb(ifc.as_bytes(), &opts).expect("export in-memory GLB");
    let bounded = try_export_glb_streaming_bounded(ifc.as_bytes(), &opts)
        .expect("export bounded GLB").0;
    let streamed = export_gltf_streaming(ifc.as_bytes(), &opts, usize::MAX, |_| {})
        .expect("export multi-buffer glTF");
    let streamed: Value = serde_json::from_slice(&streamed).expect("parse streamed glTF");
    for document in [parse_glb(&plain).0, parse_glb(&bounded).0, streamed] {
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

#[test]
fn glb_preserves_adjacent_swatches_and_the_opaque_boundary_in_both_orders() {
    let gray = |v: f32, a| [v / 255., v / 255., v / 255., a];
    let colors = [gray(199., 1.), gray(200., 1.), gray(200., 0.996)];
    for order in [[0, 1, 2], [2, 1, 0]] {
        let (glb, stats) = triangles_glb(&order.map(|i| colors[i]), &[0.; 9]).expect("three triangles");
        let (doc, _) = parse_glb(&glb);
        assert_eq!(stats.materials, 3);
        assert_eq!(doc["meshes"].as_array().unwrap().len(), 3);
        for (mesh, i) in doc["meshes"].as_array().unwrap().iter().zip(order) {
            let id = mesh["primitives"][0]["material"].as_u64().unwrap() as usize;
            let material = &doc["materials"][id];
            let actual = &material["pbrMetallicRoughness"]["baseColorFactor"];
            let expected = crate::color_space::srgba_to_linear(colors[i]);
            for (c, value) in expected.iter().enumerate() {
                assert!((actual[c].as_f64().unwrap() - f64::from(*value)).abs() < 1e-6);
            }
            assert_eq!(material["alphaMode"] == "BLEND", colors[i][3] < 1.);
        }
    }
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
        let m = make_material(color, crate::material_key::MaterialKey::new(color, None), true, false);
        assert_eq!(m.pbr.base_color_factor[3], 1.0, "alpha {alpha}");
        assert!(m.alpha_mode.is_none(), "alpha {alpha} must not be BLEND");
    }
}

/// A GLB over the header's 32-bit `length` is a typed `TooLarge`, not a panic.
/// The runs repeat one 1 MiB slice, so the 4 GiB total costs 1 MiB of memory,
/// and the refusal must come before the container is allocated.
#[test]
fn glb_over_four_gib_is_too_large_not_a_panic() {
    let chunk = vec![0u8; 1 << 20];
    let runs: Vec<&[u8]> = vec![&chunk[..]; 4097];
    let out = pack_glb(b"{}", &runs);
    let expected_total = 12 + 8 + 4 + 8 + 4097u64 * (1 << 20);
    assert_eq!(
        format!("{out:?}"),
        format!("{:?}", Err::<(), _>(ExportError::TooLarge { bytes: expected_total })),
    );
}

/// The geometry gate refuses index blocks the glTF writer cannot emit validly:
/// a partial triangle (`count` not divisible by 3) and an index naming a vertex
/// the mesh does not have (§3.7.2.1). Both used to pass `view_ok`.
#[test]
fn view_ok_refuses_partial_triangles_and_out_of_range_indices() {
    let positions = [0f32, 0., 0., 1., 0., 0., 0., 1., 0.];
    let normals = [0f32, 0., 1., 0., 0., 1., 0., 0., 1.];
    let view = |indices: &'static [u32]| MeshView {
        express_id: 1,
        ifc_type: "IfcWall",
        global_id: None,
        positions: &positions,
        normals: &normals,
        indices,
        color: [1.0; 4],
        origin: [0.0; 3],
        instance: None,
        appearance: None,
        finish: None,
    };
    assert!(build::view_ok(&view(&[0, 1, 2])), "a whole in-range triangle is fine");
    assert!(!build::view_ok(&view(&[0, 1, 2, 0])), "4 indices is not whole triangles");
    assert!(!build::view_ok(&view(&[0, 1, 3])), "index 3 names a vertex a 3-vertex mesh lacks");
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

/// The refusal a non-finite document gets on every from-bytes path, naming
/// the part that overflowed.
fn assert_non_finite_refusal(result: Result<impl std::fmt::Debug, ExportError>, part: &str, path: &str) {
    let err = result.expect_err(&format!("{path}: a non-finite glTF number cannot be exported"));
    assert_eq!(err.code(), "SERIALIZATION_FAILED", "{path}: {err}");
    assert!(err.to_string().contains(part), "{path}: expected `{part}` in: {err}");
}

/// From bytes, in memory (#14048; #14098 guarded only from-meshes): two
/// non-identical elements 9e38 m apart bake (f64 -> f32) to infinite
/// positions, and the POSITION `min`/`max` were written as `null` in a GLB
/// reported as success. The multi-buffer glTF bakes the same way.
#[test]
fn far_apart_elements_are_refused_from_bytes() {
    let far = far_apart_fixture("3.E38", false);
    let index = || Arc::new(crate::build_entity_index(far.as_bytes()));
    let opts = GltfOptions::default();
    assert_non_finite_refusal(
        try_export_glb_with_stats_with_index(far.as_bytes(), &opts, index()),
        "accessor bounds",
        "in-memory GLB",
    );
    assert_non_finite_refusal(
        export_gltf_streaming(far.as_bytes(), &opts, usize::MAX, |_| {}),
        "accessor bounds",
        "multi-buffer glTF",
    );
    // The same layout at an f32-representable spread exports, finite.
    let near = far_apart_fixture("1.E30", false);
    let (glb, stats) = try_export_glb_with_stats_with_index(
        near.as_bytes(),
        &opts,
        Arc::new(crate::build_entity_index(near.as_bytes())),
    )
    .expect("in range");
    assert_eq!(stats.meshes, 2);
    assert_eq!(glb_nulls(&glb), Vec::<String>::new());
}

/// The bounded single-GLB assembler (#14048): a non-identical pair 9e38 m
/// apart gave `null` accessor bounds, and a pair sharing one shape is
/// instanced, so its occurrence matrices overflowed to `null` in
/// `nodes[].matrix`, the path #14098 left unguarded. Both are refused after
/// pass 1.
#[test]
fn far_apart_elements_are_refused_on_the_bounded_path() {
    let opts = GltfOptions::default();
    let distinct = far_apart_fixture("3.E38", false);
    assert_non_finite_refusal(
        try_export_glb_streaming_bounded(distinct.as_bytes(), &opts),
        "accessor bounds",
        "bounded, distinct shapes",
    );
    let shared = far_apart_fixture("3.E38", true);
    assert_non_finite_refusal(
        try_export_glb_streaming_bounded(shared.as_bytes(), &opts),
        "node transforms",
        "bounded, shared shape",
    );
    // In range, the shared pair is one mesh placed twice by finite matrices.
    let near = far_apart_fixture("1.E30", true);
    let (glb, _) = try_export_glb_streaming_bounded(near.as_bytes(), &opts).expect("in range");
    let (json, _) = parse_glb(&glb);
    assert_eq!(json["meshes"].as_array().map(Vec::len), Some(1), "the shared shape instances");
    assert_eq!(glb_nulls(&glb), Vec::<String>::new());
}

thread_local! {
    /// The chunker's buffer limit on this thread (its test seam): the glTF
    /// 32-bit maximum unless a test lowers it with [`BufferLimit`].
    pub(super) static BUFFER_LIMIT: std::cell::Cell<u64> = const { std::cell::Cell::new(u32::MAX as u64) };
}

/// Lowers the chunker's buffer limit for this thread, restoring it on drop.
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

/// `Chunker::flush` asserted a BIN past 4 GiB, and the in-memory callers
/// flush before `pack_glb` checks, so a native in-memory export that large
/// panicked instead of returning `TooLarge` (#14048; #14098 checked only
/// `pack_glb`). The limit is lowered to 16 bytes so a two-triangle model
/// passes it without allocating 4 GiB.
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
        try_export_glb_with_stats_with_index(
            near.as_bytes(),
            &opts,
            Arc::new(crate::build_entity_index(near.as_bytes())),
        ),
        "in-memory from bytes",
    );
    too_large(triangles_glb(&[[0.5, 0.5, 0.5, 1.0]], &[0., 0., 0.]), "from meshes");
    let streamed = export_gltf_streaming(near.as_bytes(), &opts, usize::MAX, |_| {});
    assert!(matches!(streamed, Err(ExportError::TooLarge { .. })), "multi-buffer: {streamed:?}");
}

/// `Chunker::embed_image` asserted the same 4 GiB bound after the flush, so
/// a textured in-memory GLB whose geometry fits but whose embedded image does
/// not panicked too (#14048). The limit is set to exactly the geometry runs.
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
    let (glb, _) = try_export_glb_from_result(textured(), &opts, &[]).expect("textured export");
    let (json, _) = parse_glb(&glb);
    let image_view = json["images"][0]["bufferView"].as_u64().expect("an embedded image") as usize;
    // The runs are 4-byte aligned, so the first image starts right after them.
    let runs = json["bufferViews"][image_view]["byteOffset"].as_u64().expect("image offset");
    let _limit = BufferLimit::lower_to(runs);
    let err = try_export_glb_from_result(textured(), &opts, &[]).expect_err("the image passes the limit");
    assert!(matches!(err, ExportError::TooLarge { bytes } if bytes > runs), "{err:?}");
}

/// The in-memory twin of the shared pair in
/// `far_apart_elements_are_refused_on_the_bounded_path` (#14048): the pair
/// passes the #3666 reconstruction check in f64, so it IS instanced and its
/// matrices overflow in the f32 cast. The in-range control proves the route.
#[test]
fn far_apart_instanced_elements_are_refused_in_memory() {
    for quantize in [false, true] {
        let opts = GltfOptions {
            quantize,
            ..GltfOptions::default()
        };
        // The first element stands 2 km from the origin. That gives the model an
        // offset, and with one a far mesh is stored near its own origin: finite,
        // as the check needs it. The far element itself has no vote.
        let first = "#40=IFCLOCALPLACEMENT($,#46);\n#46=IFCAXIS2PLACEMENT3D(#47,$,$);\n#47=IFCCARTESIANPOINT((0.,2000.,0.));";
        let in_memory = |ifc: &str| {
            let ifc = ifc.replace("#40=IFCLOCALPLACEMENT($,#21);", first);
            let index = Arc::new(crate::build_entity_index(ifc.as_bytes()));
            try_export_glb_with_stats_with_index(ifc.as_bytes(), &opts, index)
        };
        assert_non_finite_refusal(
            in_memory(&far_apart_fixture("3.E38", true)),
            "node transforms",
            &format!("in-memory, shared shape, quantize={quantize}"),
        );
        let (glb, stats) = in_memory(&far_apart_fixture("1.E30", true)).expect("in range");
        let (json, _) = parse_glb(&glb);
        let nodes = json["nodes"].as_array().expect("nodes");
        assert_eq!(
            stats.meshes, 1,
            "quantize={quantize}: the shared shape instances"
        );
        assert_eq!(
            nodes.iter().filter(|n| n.get("matrix").is_some()).count(),
            2
        );
        assert_eq!(glb_nulls(&glb), Vec::<String>::new());
    }
}

/// The two single-GLB assemblers order parts differently, on purpose (#14048;
/// see `gltf/build_emit.rs`): in memory, flat parts precede instanced ones;
/// bounded, parts keep mesh-stream order. Each order is fixed, and the placed
/// geometry is the same. The model is shape S, shape T, shape S again, so the
/// two orders cannot coincide.
#[test]
fn emission_order_is_fixed_per_assembler_and_places_the_same_geometry() {
    let third = "#46=IFCLOCALPLACEMENT($,#47);\n\
#47=IFCAXIS2PLACEMENT3D(#48,$,$);\n\
#48=IFCCARTESIANPOINT((25.,0.,0.));\n\
#52=IFCBUILDINGELEMENTPROXY('0elem00000000000000003',$,'C',$,$,#46,#60,$,$);\n\
#60=IFCPRODUCTDEFINITIONSHAPE";
    let ifc = far_apart_fixture("10.", false).replacen("#60=IFCPRODUCTDEFINITIONSHAPE", third, 1);
    let part_ids = |json: &Value| -> Vec<u64> {
        let nodes = json["nodes"].as_array().expect("nodes");
        let parts = nodes.iter().filter(|n| n.get("mesh").is_some());
        parts
            .map(|n| n["extras"]["expressId"].as_u64().expect("expressId"))
            .collect()
    };
    let element_names = |json: &Value| -> Vec<String> {
        let scene = json["scenes"][0]["nodes"].as_array().expect("scene nodes");
        let names = scene
            .iter()
            .map(|i| &json["nodes"][i.as_u64().expect("index") as usize]["name"]);
        names
            .map(|n| n.as_str().expect("named by GlobalId").to_owned())
            .collect()
    };
    let guid = |n: u32| format!("0elem0000000000000000{n}");
    for quantize in [false, true] {
        let opts = GltfOptions {
            quantize,
            include_metadata: true,
            name_by_global_id: true,
            ..GltfOptions::default()
        };
        let in_memory = || {
            let index = Arc::new(crate::build_entity_index(ifc.as_bytes()));
            try_export_glb_with_stats_with_index(ifc.as_bytes(), &opts, index)
                .expect("in memory")
                .0
        };
        let bounded = || {
            try_export_glb_streaming_bounded(ifc.as_bytes(), &opts)
                .expect("bounded")
                .0
        };
        let (mem, streamed) = (in_memory(), bounded());
        assert_eq!(
            mem,
            in_memory(),
            "quantize={quantize}: in-memory bytes repeat"
        );
        assert_eq!(
            streamed,
            bounded(),
            "quantize={quantize}: bounded bytes repeat"
        );

        let ((mem_json, mem_bin), (str_json, str_bin)) = (parse_glb(&mem), parse_glb(&streamed));
        assert_eq!(
            part_ids(&mem_json),
            [51, 50, 52],
            "quantize={quantize}: flat, then instanced"
        );
        assert_eq!(
            part_ids(&str_json),
            [50, 51, 52],
            "quantize={quantize}: stream order"
        );
        assert_eq!(element_names(&mem_json), [guid(2), guid(1), guid(3)]);
        assert_eq!(element_names(&str_json), [guid(1), guid(2), guid(3)]);

        let mem_w = world_totals(&mem_json, &[&mem_bin]);
        let str_w = world_totals(&str_json, &[&str_bin]);
        assert_eq!(
            (mem_w.triangles, str_w.triangles),
            (3, 3),
            "quantize={quantize}"
        );
        for k in 0..3 {
            for (a, b) in [
                (mem_w.min[k], str_w.min[k]),
                (mem_w.max[k], str_w.max[k]),
                (mem_w.centroid_sum[k], str_w.centroid_sum[k]),
            ] {
                assert!(
                    (a - b).abs() < 1e-6,
                    "quantize={quantize} axis {k}: in-memory {a} vs bounded {b}"
                );
            }
        }
    }
}
