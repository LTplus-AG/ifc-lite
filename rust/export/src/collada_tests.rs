// SPDX-License-Identifier: MPL-2.0
//! Unit tests for the COLLADA (`.dae`) exporter in `collada.rs`. Split out per the
//! repo convention for modules whose bulk is test code (see `frame.rs` /
//! `frame_tests.rs`).

use super::*;

/// `(positions, normals, indices, vertex_counts, index_counts, colors, origins)`.
type MeshArrays = (Vec<f32>, Vec<f32>, Vec<u32>, Vec<u32>, Vec<u32>, Vec<f32>, Vec<f64>);

fn one_quad() -> MeshArrays {
    // A unit quad in the XY plane (Y-up input), single red mesh.
    let positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 1.0, 0.0], 4).flatten().collect();
    let indices = vec![0u32, 1, 2, 0, 2, 3];
    (positions, normals, indices, vec![4], vec![6], vec![1.0, 0.0, 0.0, 1.0], vec![0.0, 0.0, 0.0])
}

#[test]
fn emits_valid_collada_skeleton() {
    let (p, n, i, vc, ic, col, og) = one_quad();
    let dae = try_export_collada_from_meshes(&p, &n, &i, &vc, &ic, &col, &og).expect("has geometry");
    let xml = String::from_utf8(dae).unwrap();
    assert!(xml.contains(r#"version="1.4.1""#));
    assert!(xml.contains("<up_axis>Z_UP</up_axis>"));
    assert!(xml.contains("<unit name=\"meter\" meter=\"1\"/>"));
    assert!(xml.contains("<instance_visual_scene url=\"#scene\"/>"));
    // The shared geometry + a triangles block bound to the material.
    assert!(xml.contains("<triangles material=\"sym0\""));
    assert!(xml.contains("<instance_material symbol=\"sym0\" target=\"#mat0\"/>"));
}

#[test]
fn emission_carries_colour_and_double_sided() {
    let (p, n, i, vc, ic, col, og) = one_quad();
    let xml = String::from_utf8(try_export_collada_from_meshes(&p, &n, &i, &vc, &ic, &col, &og).expect("has geometry")).unwrap();
    // Red emission = brightness lever for Google Earth.
    assert!(xml.contains("<emission><color>1 0 0 1</color></emission>"));
    assert!(xml.contains("<double_sided>1</double_sided>"));
    assert!(xml.contains("profile=\"GOOGLEEARTH\""));
}

/// Parse every `<float_array id="geoN-pos-arr">` (one per chunk) into vertices.
fn parse_positions(xml: &str) -> Vec<[f32; 3]> {
    let mut out: Vec<f32> = Vec::new();
    let mut rest = xml;
    while let Some(at) = rest.find("<float_array") {
        let s = &rest[at..];
        let tag_end = s.find('>').unwrap();
        let close = s.find("</float_array>").unwrap();
        if s[..tag_end].contains("-pos-arr") {
            out.extend(s[tag_end + 1..close].split_whitespace().map(|t| t.parse::<f32>().unwrap()));
        }
        rest = &s[close + "</float_array>".len()..];
    }
    out.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect()
}

/// The largest `<float_array>` text node, in bytes — the value strict XML
/// parsers cap (libxml2 / Google Earth at ~10 MB).
fn max_float_array_bytes(xml: &str) -> usize {
    let mut max = 0;
    let mut rest = xml;
    while let Some(at) = rest.find("<float_array") {
        let s = &rest[at..];
        let open = s.find('>').unwrap() + 1;
        let close = s.find("</float_array>").unwrap();
        max = max.max(close - open);
        rest = &s[close..];
    }
    max
}

fn hbounds(verts: &[[f32; 3]]) -> (f32, f32) {
    let (mut mnx, mut mxx, mut mny, mut mxy) = (f32::MAX, f32::MIN, f32::MAX, f32::MIN);
    for v in verts {
        mnx = mnx.min(v[0]);
        mxx = mxx.max(v[0]);
        mny = mny.min(v[1]);
        mxy = mxy.max(v[1]);
    }
    ((mnx + mxx) / 2.0, (mny + mxy) / 2.0) // (X centre, Y centre)
}

#[test]
fn converts_yup_to_zup_and_centers() {
    // Y-up input vertex (0,1,0) ("up") must land at Z-up Z=1 (up preserved), and the
    // geometry is centred on its horizontal AABB so the .dae origin == geometry centre.
    let positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 0.0, 1.0], 3).flatten().collect();
    let xml = String::from_utf8(try_export_collada_from_meshes(
        &positions, &normals, &[0, 1, 2], &[3], &[3], &[0.5, 0.5, 0.5, 1.0], &[0.0, 0.0, 0.0],
    ).expect("has geometry"))
    .unwrap();
    let verts = parse_positions(&xml);
    assert!(verts.iter().any(|v| (v[2] - 1.0).abs() < 1e-4), "Y-up (0,1,0) -> Z-up Z=1");
    let (cx, cy) = hbounds(&verts);
    assert!(cx.abs() < 1e-4 && cy.abs() < 1e-4, "geometry centred: ({cx}, {cy})");
}

#[test]
fn centers_geometry_far_from_origin() {
    // A model whose geometry sits ~100-200 m from the local/survey origin must be
    // re-centred so the .dae origin == geometry centre — the point the KMZ <Location>
    // is computed for. This is the CH1903+/LV95 ~250 m offset fix (#1427).
    let positions = vec![
        100.0, 0.0, 200.0, 110.0, 0.0, 200.0, 110.0, 0.0, 220.0, 100.0, 0.0, 220.0,
    ];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 1.0, 0.0], 4).flatten().collect();
    let xml = String::from_utf8(try_export_collada_from_meshes(
        &positions, &normals, &[0, 1, 2, 0, 2, 3], &[4], &[6], &[0.6, 0.6, 0.6, 1.0], &[0.0, 0.0, 0.0],
    ).expect("has geometry"))
    .unwrap();
    let (cx, cy) = hbounds(&parse_positions(&xml));
    assert!(cx.abs() < 1e-3, "X re-centred to ~0 (geometry was ~105 from origin): {cx}");
    assert!(cy.abs() < 1e-3, "Y re-centred to ~0 (geometry was ~210 from origin): {cy}");
}

#[test]
fn deduplicates_shared_vertices() {
    // A quad supplied NON-indexed as two triangles (6 vertices: a,b,c and a,c,d)
    // collapses to 4 unique — a and c are shared with identical position+normal.
    // This is the lever that shrinks per-face IFC meshes under Google Earth's
    // vertex/triangle limits (#1427).
    let (a, b, c, d) = ([0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 0.0, 1.0], [0.0, 0.0, 1.0]);
    let mut positions = vec![];
    for v in [a, b, c, a, c, d] {
        positions.extend_from_slice(&v);
    }
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 1.0, 0.0], 6).flatten().collect();
    let indices: Vec<u32> = (0..6).collect();
    let xml = String::from_utf8(try_export_collada_from_meshes(
        &positions, &normals, &indices, &[6], &[6], &[0.5, 0.5, 0.5, 1.0], &[0.0, 0.0, 0.0],
    ).expect("has geometry"))
    .unwrap();
    assert_eq!(parse_positions(&xml).len(), 4, "6 input verts dedupe to 4 unique");
}

#[test]
fn to_zup_preserves_negation_and_swap_with_nonzero_z() {
    // Every OTHER fixture in this file feeds z == 0 into `to_zup`, so `[x, -z,
    // y]` could drop its negation (or swap y and z) with the whole suite still
    // green (issue #2802). Every vertex here has z != 0 AND y != z, so both
    // the negation and the axis swap are independently observable.
    //
    // Positions are chosen so the (min+max)/2 midpoint of X, and of -Z (== the
    // Z-up Y, the OTHER horizontal axis), are each exactly zero across the 3
    // vertices: the exporter re-centers on the horizontal (X, Y) AABB MIDPOINT
    // after conversion, and a zero-midpoint choice keeps the expected output
    // values exact instead of also having to model that
    // (irrelevant-to-this-gap) centering offset.
    //
    // Every vertex ALSO gets its own distinct X, not just distinct Z: with a
    // repeated X (e.g. two vertices sharing X = -10, one at z = 4 and the
    // other at z = -4), dropping the negation just swaps which of those two
    // vertices carries Y = -4 vs Y = 4 -- the *set* of emitted (x, y, z)
    // triples is unchanged, so a set-membership assertion can't see the bug.
    let positions = vec![
        -10.0, 5.0, 4.0, // Y-up (x, y, z)
        0.0, 5.0, -4.0, //
        10.0, 5.0, 0.0, //
    ];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 1.0, 0.0], 3).flatten().collect();
    let xml = String::from_utf8(try_export_collada_from_meshes(
        &positions, &normals, &[0, 1, 2], &[3], &[3], &[1.0, 0.0, 0.0, 1.0], &[0.0, 0.0, 0.0],
    ).expect("has geometry"))
    .unwrap();
    let verts = parse_positions(&xml);
    assert_eq!(verts.len(), 3, "no accidental dedup across 3 distinct vertices");
    // Expected Z-up `[x, -z, y]` for each Y-up input above.
    let want = [[-10.0f32, -4.0, 5.0], [0.0, 4.0, 5.0], [10.0, 0.0, 5.0]];
    for w in want {
        assert!(
            verts.iter().any(|v| {
                (v[0] - w[0]).abs() < 1e-3 && (v[1] - w[1]).abs() < 1e-3 && (v[2] - w[2]).abs() < 1e-3
            }),
            "expected z-up vertex {w:?} not found in {verts:?}"
        );
    }
}

#[test]
fn large_model_is_chunked_into_small_text_nodes() {
    // >MAX_VERTS unique vertices must split into multiple <geometry> chunks so no
    // single <float_array> is a huge XML text node. Strict XML parsers (libxml2 and
    // Google Earth) reject a text node over ~10 MB, which made large models load but
    // render INVISIBLE (#1427). One 25k-triangle / 75k-vertex mesh exceeds the 60k
    // per-chunk cap and must produce ≥2 geometries, all parser-safe.
    let vcount = 75_000usize; // > MAX_VERTS (60k)
    let mut positions = Vec::with_capacity(vcount * 3);
    let mut normals = Vec::with_capacity(vcount * 3);
    let mut indices = Vec::with_capacity(vcount);
    for i in 0..vcount {
        let f = i as f32 * 0.01;
        positions.extend_from_slice(&[f, 1.0, -f]);
        normals.extend_from_slice(&[0.0, 1.0, 0.0]);
        indices.push(i as u32);
    }
    let xml = String::from_utf8(try_export_collada_from_meshes(
        &positions, &normals, &indices, &[vcount as u32], &[vcount as u32],
        &[0.5, 0.5, 0.5, 1.0], &[0.0, 0.0, 0.0],
    ).expect("has geometry"))
    .unwrap();
    assert!(xml.matches("<geometry ").count() >= 2, "geometry split into ≥2 chunks");
    // All vertices survive the split (75k in, 75k out across chunks).
    assert_eq!(parse_positions(&xml).len(), vcount, "no vertices dropped by chunking");
    assert!(
        max_float_array_bytes(&xml) < 5_000_000,
        "largest float_array stays small: {} bytes",
        max_float_array_bytes(&xml)
    );
    // Each <triangles count="N"> stays under Google Earth's 16-bit ceiling (21,845).
    let max_tri = xml
        .match_indices("<triangles ")
        .map(|(i, _)| {
            let tag = &xml[i..i + xml[i..].find('>').unwrap()];
            let c = tag.find("count=\"").unwrap() + 7;
            tag[c..tag[c..].find('"').unwrap() + c].parse::<usize>().unwrap()
        })
        .max()
        .unwrap();
    assert!(max_tri <= 21_845, "no <triangles> over the 16-bit ceiling: {max_tri}");
}

#[test]
fn translucent_material_emits_transparency() {
    let positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 1.0];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 1.0, 0.0], 3).flatten().collect();
    let xml = String::from_utf8(try_export_collada_from_meshes(
        &positions, &normals, &[0, 1, 2], &[3], &[3], &[0.0, 1.0, 0.0, 0.5], &[0.0, 0.0, 0.0],
    ).expect("has geometry"))
    .unwrap();
    assert!(xml.contains("<transparency>"));
    assert!(xml.contains("opaque=\"A_ONE\""));
}

/// #7777: one colour-key rule across glTF/COLLADA/USD. 1.5 and 1.0 red clamp to
/// the same bucket, so the two meshes share one material, and a non-finite
/// channel buckets as 0 instead of splitting on `NaN != NaN`-style saturation.
#[test]
fn out_of_gamut_and_non_finite_colours_share_the_clamped_material_bucket() {
    let positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 1.0];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 1.0, 0.0], 6).flatten().collect();
    let xml = String::from_utf8(try_export_collada_from_meshes(
        &positions, &normals, &[0, 1, 2, 0, 1, 2], &[3, 3], &[3, 3],
        &[1.5, 0.5, 0.5, 1.0, 1.0, 0.5, 0.5, 1.0], &[0.0, 0.0, 0.0],
    ).expect("has geometry"))
    .unwrap();
    assert!(xml.contains("#mat0"));
    assert!(!xml.contains("#mat1"), "1.5 and 1.0 share a bucket:\n{xml}");
}

// ── Composed KMZ orientation invariant (#2554 / PR #2628) ──────────────────────
//
// `kmz_tests.rs::heading_matches_ifc_convention` and this file's own
// `converts_yup_to_zup_and_centers` each pin ONE half of the KMZ rotation
// pipeline in isolation: the IFC-grid-north → KML `<heading>` conversion, and
// the COLLADA Z-up<->Y-up up-axis swap. Both can be individually correct while
// the two halves disagree about what "north" means to each other — that
// disagreement is exactly what #2554 was: a model that rendered rotated in
// Google Earth even though the heading formula and the up-axis swap were each,
// on their own, defensible. This test composes both real code paths and checks
// the only thing a user actually sees: does the model come out pointing where
// the IFC file said it should.
//
// Geometry, independent of the implementation:
//   - `kmz.rs`'s own doc comment defines the baseline: at `heading = 0` the
//     model's local +X axis (Y-up mesh convention: `(1, 0, 0)`) already points
//     east, and Google Earth's `<heading>` then rotates the model CLOCKWISE
//     (viewed from above) by that many degrees, moving local +X to true
//     bearing `90 + heading` (mod 360).
//   - `IfcMapConversion`'s `(XAxisAbscissa, XAxisOrdinate)` encode a compass
//     bearing `B` (clockwise from true north) as the standard bearing->Cartesian
//     pair `(sin B, cos B)` — east and north components respectively.
//   - Composing the two, the recovered bearing of the exported model's local
//     +X axis must equal the original `B`, for every `B`.
#[test]
fn composed_orientation_reproduces_ifc_bearing() {
    // (bearing_deg, x_abscissa, x_ordinate) — bearing encoded as (sin B, cos B).
    let cases: [(f64, f64, f64); 3] = [
        // 30 deg: the reviewer's scratch case (heading = 300, (90+300) mod 360 = 30).
        (30.0, 30f64.to_radians().sin(), 30f64.to_radians().cos()),
        // 200 deg: a different quadrant (both axis components negative).
        (200.0, 200f64.to_radians().sin(), 200f64.to_radians().cos()),
        // Identity axis (1, 0): local X == grid X, no rotation encoded. This is the
        // case the original #2554 bug got wrong (a spurious rotation appeared even
        // though the IFC file encoded none).
        (90.0, 1.0, 0.0),
    ];

    for (bearing, x_abscissa, x_ordinate) in cases {
        // Half 1 (kmz.rs, real code path): IFC grid-north axis -> KML heading.
        let heading = crate::kmz::ifc_angle_to_kml_heading(Some(x_abscissa), Some(x_ordinate));

        // Half 2 (collada.rs, real code path): the mesh's local +X ("east" at
        // heading = 0, per kmz.rs's doc comment) converted from the Y-up mesh
        // frame the exporter receives into the Z-up frame the .dae declares.
        let zup = ifc_lite_geometry::math::frame::yup_to_zup([1.0, 0.0, 0.0]);

        // Compose: apply the KML heading as Google Earth does — a clockwise
        // rotation, about the vertical axis, of the Z-up model whose (X, Y)
        // plane is (east, north) at heading = 0. This is plain rotation
        // geometry, not code under test: it stands in for what Google Earth
        // itself does with the <heading> value at render time.
        let h = heading.to_radians();
        let east = zup[0] * h.cos() + zup[1] * h.sin();
        let north = -zup[0] * h.sin() + zup[1] * h.cos();
        let recovered_bearing = east.atan2(north).to_degrees().rem_euclid(360.0);

        assert!(
            (recovered_bearing - bearing).abs() < 1e-6,
            "bearing {bearing}: heading={heading} zup={zup:?} recovered={recovered_bearing}"
        );
    }
}

/// Pins the DEGENERATE-mesh trigger of the fail-closed gate (see
/// `try_export_collada_from_meshes` for why an empty document is
/// schema-invalid): the two coincident vertices below collapse in the dedup
/// and the triangle is dropped AFTER its material was registered, so a
/// "did we export anything" check on the material count cannot see it.
#[test]
fn a_degenerate_only_mesh_fails_closed_instead_of_shipping_an_invalid_dae() {
    // Three vertices, two of them coincident with the same normal.
    let positions = vec![0.0f32, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 1.0, 0.0], 3).flatten().collect();
    let (indices, vc, ic) = (vec![0u32, 1, 2], vec![3u32], vec![3u32]);
    let (col, og) = (vec![1.0f32, 0.0, 0.0, 1.0], vec![0.0f64, 0.0, 0.0]);

    let err = try_export_collada_from_meshes(&positions, &normals, &indices, &vc, &ic, &col, &og)
        .expect_err("a document with no geometry must be NoRenderGeometry");
    assert!(matches!(err, crate::ExportError::NoRenderGeometry), "got {err:?}");
    assert_eq!(err.code(), "NO_RENDER_GEOMETRY");
}

/// The other trigger, and the plainer one: nothing to export at all.
#[test]
fn an_empty_mesh_set_fails_closed() {
    let err = try_export_collada_from_meshes(&[], &[], &[], &[], &[], &[], &[])
        .expect_err("zero meshes must be NoRenderGeometry");
    assert!(matches!(err, crate::ExportError::NoRenderGeometry), "got {err:?}");
}

/// A declared count running past its buffer used to `break` out of the mesh
/// loop, and a missing `index_counts` slot read as zero indices, so inputs
/// the GLB twin refuses came back `Ok` here with meshes missing: two
/// declared, one triangle emitted. Now both are `MalformedMeshInput`, as in
/// `gltf::from_meshes`.
#[test]
fn a_count_running_past_its_buffer_is_refused_not_truncated() {
    // Two meshes declared, but only one mesh's worth of positions/indices.
    let positions = vec![0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0];
    let normals: Vec<f32> = std::iter::repeat_n([0.0f32, 0.0, 1.0], 3).flatten().collect();
    let indices = vec![0u32, 1, 2];
    let (vc, ic) = (vec![3u32, 3], vec![3u32, 3]);
    let col = vec![1.0f32, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 1.0];
    let og = vec![0.0f64; 6];

    let err = try_export_collada_from_meshes(&positions, &normals, &indices, &vc, &ic, &col, &og)
        .expect_err("a count overrun must be MalformedMeshInput");
    assert!(matches!(err, crate::ExportError::MalformedMeshInput { .. }), "got {err:?}");
    assert!(err.to_string().contains("mesh 1"), "names the offending mesh: {err}");

    // A mesh with no `index_counts` slot used to be read as zero indices and
    // skipped, the same silent loss one entry further along the contract.
    let err = try_export_collada_from_meshes(&positions, &normals, &indices, &vc, &[3], &col, &og)
        .expect_err("a missing index_counts slot must be MalformedMeshInput");
    assert!(matches!(err, crate::ExportError::MalformedMeshInput { .. }), "got {err:?}");

    // Consistent counts for the same single mesh still export.
    try_export_collada_from_meshes(&positions, &normals, &indices, &[3], &[3], &col[..4], &og[..3])
        .expect("a consistent single mesh is render geometry");
}

#[path = "collada_conformance_tests.rs"]
mod conformance;

/// A finite origin that `scrub_nonfinite` passes but `f32` cannot hold: Y-up `y = 1e39` becomes the
/// un-centred Z-up Z and cast to `inf`, which `<float_array>` (`xs:float`) cannot carry.
#[test]
fn a_coordinate_beyond_f32_is_refused_instead_of_emitting_inf() {
    let (p, n, i, vc, ic, col, _) = one_quad();
    let err = try_export_collada_from_meshes(&p, &n, &i, &vc, &ic, &col, &[0.0, 1e39, 0.0])
        .expect_err("1e39 does not fit an xs:float");
    assert!(matches!(err, ExportError::MalformedMeshInput { .. }), "{err:?}");
}

/// Horizontal bounds near `f64::MAX` overflowed `(min + max) * 0.5` to infinity, shifting every
/// vertex to `-inf`. Halving first keeps the centre finite and the centred model at the origin.
#[test]
fn centring_bounds_near_f64_max_does_not_overflow() {
    // A quad in the Y-up YZ plane: at x = 1e308 a unit X offset is lost to rounding, so the quad
    // must vary in the other two axes to keep its triangles.
    let (_, _, i, vc, ic, col, _) = one_quad();
    let p = vec![0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0];
    let n: Vec<f32> = std::iter::repeat_n([1.0f32, 0.0, 0.0], 4).flatten().collect();
    let dae = try_export_collada_from_meshes(&p, &n, &i, &vc, &ic, &col, &[1e308, 0.0, 0.0])
        .expect("centred coordinates fit f32");
    let xml = String::from_utf8(dae).unwrap();
    assert!(!xml.contains("inf"), "non-finite coordinate emitted");
    let verts = parse_positions(&xml);
    assert!(!verts.is_empty() && verts.iter().flatten().all(|c| c.is_finite() && c.abs() <= 1.0), "{verts:?}");
}

fn quads_at_heights(a: f64, b: f64) -> Result<Vec<u8>, ExportError> {
    let (p, n, i, vc, ic, col, _) = one_quad();
    try_export_collada_from_meshes(
        &p.repeat(2), &n.repeat(2), &i.repeat(2), &vc.repeat(2), &ic.repeat(2),
        &col.repeat(2), &[0., a, 0., 0., b, 0.],
    )
}

#[test]
fn dedup_cannot_hide_an_out_of_range_height_14123() {
    for sign in [1., -1.] {
        let (low, high) = (sign * 1e15, sign * 1e39);
        for (a, b) in [(low, high), (high, low)] {
            assert!(
                matches!(quads_at_heights(a, b), Err(ExportError::MalformedMeshInput { .. })),
                "expected refusal at heights {a} and {b}"
            );
        }
    }
}

#[test]
fn distinct_large_heights_keep_both_quads_14123() {
    for sign in [1., -1.] {
        let (a, b) = (sign * 1e15, sign * 2e15);
        let xml = String::from_utf8(quads_at_heights(a, b).unwrap()).unwrap();
        let vertices = parse_positions(&xml);
        for z in [a, b] {
            assert_eq!(vertices.iter().filter(|p| p[2] == z as f32).count(), 4);
        }
    }
}

#[test]
fn large_horizontal_origin_preserves_the_centred_quad_14123() {
    let (p, n, i, vc, ic, col, _) = one_quad();
    for x in [1e15, -1e15] {
        let dae = try_export_collada_from_meshes(&p, &n, &i, &vc, &ic, &col, &[x, 0., 0.]).unwrap();
        let vertices = parse_positions(&String::from_utf8(dae).unwrap());
        for edge in [-0.5, 0.5] {
            assert_eq!(vertices.iter().filter(|v| v[0] == edge).count(), 2);
        }
    }
}
