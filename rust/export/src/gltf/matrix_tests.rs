// SPDX-License-Identifier: MPL-2.0
//! Tests for [`super`], split out to keep the module under the size ratchet.
//!
//! Included by `matrix.rs` with `#[path]`, which is the house pattern for a
//! module whose bulk is `#[cfg(test)]`.

use ifc_lite_processing::MeshCoordinateSpace;
#[test]
fn occurrence_matrix_reconstructs_rotated_instance_under_national_grid_rtc() {
    // A ROTATED occurrence at NATIONAL-GRID coordinates: the node matrix is built
    // from the same InstanceMeta the baker would carry; reconstructing the
    // occurrence from the template's baked-local geometry must land on the
    // occurrence's own baked geometry to sub-millimetre, even though the relative
    // transform's absolute terms are ~1e5 m. (A pre-RTC `rel` applied to post-RTC
    // geometry — the bug — misplaces this by ~(R-I)·rtc, i.e. hundreds of metres.)
    use ifc_lite_geometry::InstanceMeta;

    // Row-major helpers.
    let translate = |t: [f64; 3]| -> [f64; 16] {
        [1., 0., 0., t[0], 0., 1., 0., t[1], 0., 0., 1., t[2], 0., 0., 0., 1.]
    };
    // Rotation about Z (Z-up): (x,y) rotate, z fixed.
    let rot_z = |deg: f64| -> [f64; 16] {
        let (s, c) = (deg.to_radians().sin(), deg.to_radians().cos());
        [c, -s, 0., 0., s, c, 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.]
    };
    let apply = |m: &[f64; 16], p: [f64; 3]| -> [f64; 3] {
        [
            m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
            m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
            m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
        ]
    };

    // Placements (Z-up, pre-RTC): template upright, occurrence rotated 37° about Z.
    let m_ref = ifc_lite_geometry::math::mat4::mul(&translate([10., 20., 5.]), &rot_z(0.0));
    let m_k = ifc_lite_geometry::math::mat4::mul(&translate([60., 35., 5.]), &rot_z(37.0));
    // National-grid RTC the baker subtracts (e.g. Dutch RD-ish easting/northing).
    let rtc = [155_000.0_f64, 463_000.0, 0.0];

    // Canonical (rep-local) geometry — a few non-degenerate points.
    let canonical = [
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 2.0, 0.0],
        [0.5, 0.5, 1.5],
        [2.0, 0.3, 0.7],
    ];
    // Baked = placement·canonical - rtc, in Z-up.
    let bake = |m: &[f64; 16]| -> Vec<[f64; 3]> {
        canonical
            .iter()
            .map(|&x| {
                let w = apply(m, x);
                [w[0] - rtc[0], w[1] - rtc[1], w[2] - rtc[2]]
            })
            .collect()
    };
    let tmpl_baked = bake(&m_ref);
    let occ_baked = bake(&m_k);

    // Template origin = centroid of its baked geometry; local = baked - origin.
    let n = canonical.len() as f64;
    let origin_z = {
        let mut o = [0.0; 3];
        for p in &tmpl_baked {
            for k in 0..3 {
                o[k] += p[k] / n;
            }
        }
        o
    };
    // Convert template origin + local, and the occurrence's baked truth, to Y-up.
    let origin_yup = ifc_lite_geometry::math::frame::zup_to_yup(origin_z);
    let tmpl_local_yup: Vec<[f64; 3]> = tmpl_baked
        .iter()
        .map(|p| ifc_lite_geometry::math::frame::zup_to_yup([p[0] - origin_z[0], p[1] - origin_z[1], p[2] - origin_z[2]]))
        .collect();
    let occ_world_yup: Vec<[f64; 3]> = occ_baked.iter().map(|p| ifc_lite_geometry::math::frame::zup_to_yup(*p)).collect();

    // scene_center = centre of the combined baked Y-up AABB.
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for p in tmpl_baked.iter().chain(occ_baked.iter()) {
        let y = ifc_lite_geometry::math::frame::zup_to_yup(*p);
        for k in 0..3 {
            lo[k] = lo[k].min(y[k]);
            hi[k] = hi[k].max(y[k]);
        }
    }
    let scene_center = [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5, (lo[2] + hi[2]) * 0.5];

    let meta = |transform: [f64; 16]| InstanceMeta {
        transform,
        local_transform: None,
        canonical_transform: None,
        rep_identity: 42,
        instanceable: true,
    };
    let m_ref_inv = super::affine_inverse(&super::compose_world_meta(&meta(m_ref)))
        .expect("template placement invertible");
    let node = super::occurrence_node_matrix(
        &meta(m_k),
        &m_ref_inv,
        MeshCoordinateSpace::ModelRtc,
        rtc,
        None,
        origin_yup,
        scene_center,
    );

    // Reconstruct: world = scene_center(root) + node(col-major) · template_local.
    let mut max_err = 0.0f64;
    for (lv, truth) in tmpl_local_yup.iter().zip(&occ_world_yup) {
        let (x, y, z) = (lv[0], lv[1], lv[2]);
        let world = [
            scene_center[0] + node[0] as f64 * x + node[4] as f64 * y + node[8] as f64 * z + node[12] as f64,
            scene_center[1] + node[1] as f64 * x + node[5] as f64 * y + node[9] as f64 * z + node[13] as f64,
            scene_center[2] + node[2] as f64 * x + node[6] as f64 * y + node[10] as f64 * z + node[14] as f64,
        ];
        for k in 0..3 {
            max_err = max_err.max((world[k] - truth[k]).abs());
        }
    }
    assert!(
        max_err < 1e-3,
        "rotated instance under national-grid RTC mis-reconstructed by {max_err} m"
    );
}

/// #4118: the same reconstruction under a `site_local` model whose site
/// placement carries a 34 degree yaw, against a brute-force reference built by
/// baking each occurrence independently.
///
/// The sibling here is a PURE translation, which is the case that isolates the
/// new factor: with no relative rotation the RTC conjugation contributes
/// nothing, so any error is entirely the missing `Rᵀ`. It is `(I − Rᵀ)·d` —
/// about 3.5 m for the 6 m offset used below, three orders of magnitude past
/// the bound.
#[test]
fn occurrence_matrix_reconstructs_a_translated_sibling_under_a_yawed_site() {
    use ifc_lite_geometry::InstanceMeta;

    let translate = |t: [f64; 3]| -> [f64; 16] {
        [1., 0., 0., t[0], 0., 1., 0., t[1], 0., 0., 1., t[2], 0., 0., 0., 1.]
    };
    let apply = |m: &[f64; 16], p: [f64; 3]| -> [f64; 3] {
        [
            m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
            m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
            m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
        ]
    };

    let yaw = 34f64.to_radians();
    let (c, s) = (yaw.cos(), yaw.sin());
    // The site_local tier's RTC offset IS the site translation.
    let rtc = [2_600_000.0f64, 1_200_000.0, 400.0];
    // Column-major, as `ProcessingResult::site_transform` stores it.
    #[rustfmt::skip]
    let site_zup: Vec<f64> = vec![
        c,      s,      0.0,    0.0,
        -s,     c,      0.0,    0.0,
        0.0,    0.0,    1.0,    0.0,
        rtc[0], rtc[1], rtc[2], 1.0,
    ];

    let m_ref = translate([rtc[0] + 10.0, rtc[1] + 5.0, rtc[2] + 1.0]);
    let m_k = translate([rtc[0] + 16.0, rtc[1] + 5.0, rtc[2] + 1.0]);

    let canonical = [
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 2.0, 0.0],
        [0.5, 0.5, 1.5],
        [2.0, 0.3, 0.7],
    ];
    // Brute force: placement·canonical, minus rtc, then Rᵀ — the exact sequence
    // the router plus `convert_mesh_to_site_local` perform, written out here so
    // the reference does not go through the code under test.
    let bake = |m: &[f64; 16]| -> Vec<[f64; 3]> {
        canonical
            .iter()
            .map(|&x| {
                let w = apply(m, x);
                let (dx, dy, dz) = (w[0] - rtc[0], w[1] - rtc[1], w[2] - rtc[2]);
                [c * dx + s * dy, -s * dx + c * dy, dz]
            })
            .collect()
    };
    let tmpl_baked = bake(&m_ref);
    let occ_baked = bake(&m_k);

    let n = canonical.len() as f64;
    let origin_z = {
        let mut o = [0.0; 3];
        for p in &tmpl_baked {
            for k in 0..3 {
                o[k] += p[k] / n;
            }
        }
        o
    };
    let origin_yup = ifc_lite_geometry::math::frame::zup_to_yup(origin_z);
    let tmpl_local_yup: Vec<[f64; 3]> = tmpl_baked
        .iter()
        .map(|p| ifc_lite_geometry::math::frame::zup_to_yup([p[0] - origin_z[0], p[1] - origin_z[1], p[2] - origin_z[2]]))
        .collect();
    let occ_world_yup: Vec<[f64; 3]> = occ_baked.iter().map(|p| ifc_lite_geometry::math::frame::zup_to_yup(*p)).collect();

    let meta = |transform: [f64; 16]| InstanceMeta {
        transform,
        local_transform: None,
        canonical_transform: None,
        rep_identity: 4118,
        instanceable: true,
    };
    let m_ref_inv = super::affine_inverse(&super::compose_world_meta(&meta(m_ref)))
        .expect("template placement invertible");
    // scene_center is left at zero: it cancels between the node and the root,
    // and this test compares against un-centred baked truth.
    let node = super::occurrence_node_matrix(
        &meta(m_k),
        &m_ref_inv,
        MeshCoordinateSpace::SiteLocal,
        rtc,
        Some(&site_zup),
        origin_yup,
        [0.0; 3],
    );

    let mut max_err = 0.0f64;
    for (lv, truth) in tmpl_local_yup.iter().zip(&occ_world_yup) {
        let (x, y, z) = (lv[0], lv[1], lv[2]);
        let world = [
            node[0] as f64 * x + node[4] as f64 * y + node[8] as f64 * z + node[12] as f64,
            node[1] as f64 * x + node[5] as f64 * y + node[9] as f64 * z + node[13] as f64,
            node[2] as f64 * x + node[6] as f64 * y + node[10] as f64 * z + node[14] as f64,
        ];
        for k in 0..3 {
            max_err = max_err.max((world[k] - truth[k]).abs());
        }
    }
    assert!(
        max_err < 1e-3,
        "a translated sibling under a 34 degree site yaw is mis-placed by {max_err} m"
    );
}

#[test]
fn affine_inverse_rejects_singular_placement() {
    // Zero scale on X collapses the upper 3x3, so there is no affine inverse and the
    // caller must fall back to the flat (non-instanced) path.
    let m = [
        0.0, 0.0, 0.0, 5.0, //
        0.0, 1.0, 0.0, 0.0, //
        0.0, 0.0, 1.0, 0.0, //
        0.0, 0.0, 0.0, 1.0,
    ];
    assert!(super::affine_inverse(&m).is_none());
}

#[test]
fn compose_world_meta_applies_canonical_then_local_then_transform() {
    use ifc_lite_geometry::InstanceMeta;
    // Non-commuting factors so the ORDER is observable: canonical shifts +x, local
    // rotates 90° about z, transform shifts +x again. A point at the origin must go
    // origin -(canonical)-> (1,0,0) -(local rot)-> (0,1,0) -(transform)-> (10,1,0).
    let rot_z90 = [
        0.0, -1.0, 0.0, 0.0, //
        1.0, 0.0, 0.0, 0.0, //
        0.0, 0.0, 1.0, 0.0, //
        0.0, 0.0, 0.0, 1.0,
    ];
    let translate = |t: [f64; 3]| {
        [
            1.0, 0.0, 0.0, t[0], //
            0.0, 1.0, 0.0, t[1], //
            0.0, 0.0, 1.0, t[2], //
            0.0, 0.0, 0.0, 1.0,
        ]
    };
    let meta = InstanceMeta {
        transform: translate([10.0, 0.0, 0.0]),
        local_transform: Some(rot_z90),
        canonical_transform: Some(translate([1.0, 0.0, 0.0])),
        rep_identity: 1,
        instanceable: true,
    };
    let m = super::compose_world_meta(&meta);
    // Row-major apply to the origin: the translation column is (m[3], m[7], m[11]).
    let world = [m[3], m[7], m[11]];
    let want = [10.0, 1.0, 0.0];
    for k in 0..3 {
        assert!((world[k] - want[k]).abs() < 1e-9, "axis {k}: {} != {}", world[k], want[k]);
    }
}

#[test]
fn zero_rtc_places_non_identity_occurrence() {
    use ifc_lite_geometry::InstanceMeta;
    // With rtc = 0 (the baker subtracted no offset) the conjugation is a no-op, but the
    // node must STILL place a NON-identity occurrence correctly. Reconstructing the
    // template's local geometry through the node has to land on the occurrence's own
    // Y-up world geometry — this catches translation / rotation / matrix-layout errors
    // an identity-in/identity-out check cannot.
    let rot_z = |deg: f64| -> [f64; 16] {
        let (s, c) = (deg.to_radians().sin(), deg.to_radians().cos());
        [c, -s, 0., 0., s, c, 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.]
    };
    let translate = |t: [f64; 3]| {
        [1., 0., 0., t[0], 0., 1., 0., t[1], 0., 0., 1., t[2], 0., 0., 0., 1.]
    };
    let apply = |m: &[f64; 16], p: [f64; 3]| {
        [
            m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
            m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
            m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
        ]
    };
    let meta = |transform: [f64; 16]| InstanceMeta {
        transform,
        local_transform: None,
        canonical_transform: None,
        rep_identity: 3,
        instanceable: true,
    };

    // Template at identity placement (baked geometry = canonical, origin 0); occurrence
    // rotated 25° about Z and translated. rtc / origin / scene_center all zero.
    let m_ref = super::compose_world_meta(&meta(ifc_lite_geometry::math::mat4::IDENTITY));
    let m_ref_inv = super::affine_inverse(&m_ref).expect("identity invertible");
    let m_k = super::compose_world_meta(&meta(
        ifc_lite_geometry::math::mat4::mul(&translate([7.0, -3.0, 2.0]), &rot_z(25.0)),
    ));
    let node = super::occurrence_node_matrix(
        &meta(m_k),
        &m_ref_inv,
        MeshCoordinateSpace::RawIfc,
        [0.0; 3],
        None,
        [0.0; 3],
        [0.0; 3],
    );

    let canonical = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.3, 0.4, 0.5]];
    let mut max_err = 0.0f64;
    for &p in &canonical {
        // Template local (Y-up): identity template at origin 0, so just the Y-up point.
        let lv = ifc_lite_geometry::math::frame::zup_to_yup(p);
        // Truth: the occurrence's own baked (rtc = 0) geometry, in Y-up.
        let truth = ifc_lite_geometry::math::frame::zup_to_yup(apply(&m_k, p));
        let world = [
            node[0] as f64 * lv[0] + node[4] as f64 * lv[1] + node[8] as f64 * lv[2] + node[12] as f64,
            node[1] as f64 * lv[0] + node[5] as f64 * lv[1] + node[9] as f64 * lv[2] + node[13] as f64,
            node[2] as f64 * lv[0] + node[6] as f64 * lv[1] + node[10] as f64 * lv[2] + node[14] as f64,
        ];
        for k in 0..3 {
            max_err = max_err.max((world[k] - truth[k]).abs());
        }
    }
    // The node matrix is downcast to f32, so the bound is f32 precision, not f64.
    assert!(max_err < 1e-4, "zero-rtc non-identity occurrence mis-placed by {max_err}");
}

/// #4611: the baked basis is decided by the coordinate-space TAG, not by
/// whether a site placement happens to be at hand.
///
/// `baked_basis_yup` used to infer the tier from `site_zup.is_some()`. That
/// read the right answer only because `site_restore` filtered the placement by
/// the very same tag one call up, so the tier rule was written twice, once as
/// an enum comparison and once as an `Option` test, with nothing tying them
/// together. Either could have moved alone. The site rotation folded into this
/// basis is worth metres of occurrence placement under a yawed site (#4118), so
/// "which tier is this" is not a question to answer twice.
///
/// Mutation: restore the inference (`site_zup.map_or(RawIfc, |_| SiteLocal)`)
/// inside `baked_basis_yup` while keeping the parameter, and the first
/// assertion fails - a `model_rtc` model is handed the site-local basis.
#[test]
fn baked_basis_reads_the_coordinate_space_tag_not_the_site_placement() {
    let yaw = 34f64.to_radians();
    let (c, s) = (yaw.cos(), yaw.sin());
    let rtc = [2_600_000.0f64, 1_200_000.0, 400.0];
    // Column-major, as `ProcessingResult::site_transform` stores it: a real
    // yaw, so folding it in or not is a visible difference rather than a
    // rounding one.
    #[rustfmt::skip]
    let site_zup: Vec<f64> = vec![
        c,      s,      0.0,    0.0,
        -s,     c,      0.0,    0.0,
        0.0,    0.0,    1.0,    0.0,
        rtc[0], rtc[1], rtc[2], 1.0,
    ];

    // `model_rtc` removed no rotation, whatever placement the file authored.
    assert_eq!(
        super::baked_basis_yup(MeshCoordinateSpace::ModelRtc, rtc, Some(&site_zup)),
        super::baked_basis_yup(MeshCoordinateSpace::ModelRtc, rtc, None),
        "a model_rtc model must get the no-rotation basis even with a site placement in hand"
    );
    assert_eq!(
        super::baked_basis_yup(MeshCoordinateSpace::RawIfc, rtc, Some(&site_zup)),
        super::baked_basis_yup(MeshCoordinateSpace::RawIfc, rtc, None),
        "a raw_ifc model must get the no-rotation basis even with a site placement in hand"
    );
    // And the tier that DID remove one still gets it: an assertion that only
    // said "ignore the placement" would also pass if the rotation were never
    // folded in at all, which is the #4118 regression.
    assert_ne!(
        super::baked_basis_yup(MeshCoordinateSpace::SiteLocal, rtc, Some(&site_zup)),
        super::baked_basis_yup(MeshCoordinateSpace::ModelRtc, rtc, Some(&site_zup)),
        "site_local must fold the site rotation in; the two tiers cannot share a basis"
    );
}

#[test]
fn issue_7772_x2_a_non_finite_placement_is_refused_not_inverted_to_nan() {
    // EXPORT-GEOM-3: `abs(NaN) < eps` is false, so a NaN placement used to
    // return `Some(NaN)` and ship NaN node matrices. It must be refused so the
    // caller falls back to flat, exactly like a singular placement.
    for bad in [f64::NAN, f64::INFINITY] {
        let mut m = [0.0f64; 16];
        m[0] = 1.0;
        m[5] = bad;
        m[10] = 1.0;
        m[15] = 1.0;
        assert!(super::affine_inverse(&m).is_none(), "{bad} placement must be refused");
        // A non-finite TRANSLATION leaves det finite; it must be refused too,
        // not inverted to a NaN node matrix.
        let mut t = [0.0f64; 16];
        (t[0], t[5], t[10], t[15], t[3]) = (1.0, 1.0, 1.0, 1.0, bad);
        assert!(super::affine_inverse(&t).is_none(), "{bad} translation must be refused");
    }
}

#[test]
fn issue_7772_x2_det_between_1e24_and_1e18_is_singular_in_export_too() {
    // One threshold everywhere (D22): 1e-18.
    let m = [
        1e-7, 0.0, 0.0, 0.0, //
        0.0, 1e-7, 0.0, 0.0, //
        0.0, 0.0, 1e-7, 0.0, //
        0.0, 0.0, 0.0, 1.0,
    ];
    assert!(super::affine_inverse(&m).is_none(), "det 1e-21 is below 1e-18");
}

/// #14048: `to_col_major_f32` casts without a check, so the assemblers rely on
/// a bad placement staying visible in the node matrix, where
/// `schema::non_finite_part` refuses the document. Each entry of the placement
/// is poisoned in turn: a cast that saturated or zeroed one would ship a
/// misplaced part as success.
#[test]
fn issue_14048_a_placement_outside_f32_stays_visible_in_the_node_matrix() {
    let node = |m_k: [f64; 16]| {
        super::occurrence_node_matrix_composed(
            m_k,
            &ifc_lite_geometry::math::mat4::IDENTITY,
            MeshCoordinateSpace::ModelRtc,
            [155_000.0, 463_000.0, 0.0],
            None,
            [1.0, 2.0, 3.0],
            [4.0, 5.0, 6.0],
        )
    };
    let finite = |m: [f32; 16]| m.iter().all(|v| v.is_finite());
    let at = |entry: usize, value: f64| {
        let mut m = ifc_lite_geometry::math::mat4::IDENTITY;
        m[entry] = value;
        m
    };
    for entry in 0..16 {
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert!(
                !finite(node(at(entry, bad))),
                "{bad} at entry {entry} was masked"
            );
        }
    }
    // Row-major translation column: finite in f64, on either side of `f32::MAX`.
    for entry in [3, 7, 11] {
        assert!(
            finite(node(at(entry, 3.4e38))),
            "3.4e38 at entry {entry} fits f32"
        );
        for far in [3.5e38, -3.5e38] {
            assert!(
                !finite(node(at(entry, far))),
                "{far} at entry {entry} was masked"
            );
        }
    }
}
