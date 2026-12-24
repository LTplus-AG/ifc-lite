// SPDX-License-Identifier: MPL-2.0
//! Tests for [`super`] and for the placement [`BakedFrame`] builds from it.

use ifc_lite_geometry::math::{frame, mat4};
use ifc_lite_geometry::InstanceMeta;
use ifc_lite_processing::MeshCoordinateSpace;

use crate::gltf::place::BakedFrame;

const POINTS: [[f64; 3]; 5] =
    [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 2.0, 0.0], [0.5, 0.5, 1.5], [2.0, 0.3, 0.7]];

fn rot_z(deg: f64) -> [f64; 16] {
    let (s, c) = deg.to_radians().sin_cos();
    [c, -s, 0., 0., s, c, 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.]
}

/// Largest distance between a shape placed by the exporter and the same points
/// baked by hand: placement, minus the offset, minus the site's rotation. The
/// reference does not go through the code under test.
fn off(space: MeshCoordinateSpace, rtc: [f64; 3], yaw: Option<f64>, m: [f64; 16]) -> f64 {
    let (s, c) = yaw.unwrap_or(0.0).to_radians().sin_cos();
    // Column-major, as `ProcessingResult::site_transform` stores it.
    #[rustfmt::skip]
    let site = [
        c,      s,      0.0,    0.0,
        -s,     c,      0.0,    0.0,
        0.0,    0.0,    1.0,    0.0,
        rtc[0], rtc[1], rtc[2], 1.0,
    ];
    let meta = InstanceMeta {
        transform: m,
        local_transform: None,
        canonical_transform: None,
        rep_identity: 42,
        instanceable: true,
    };
    let frame_of = BakedFrame::new(space, rtc, yaw.map(|_| &site[..]));
    let node = frame_of.placement(&meta).expect("a node can carry it").matrix;
    let distances = POINTS.iter().map(|&p| {
        let w = mat4::transform_point(&m, p);
        let (dx, dy, dz) = (w[0] - rtc[0], w[1] - rtc[1], w[2] - rtc[2]);
        let truth = frame::zup_to_yup([c * dx + s * dy, -s * dx + c * dy, dz]);
        let got = mat4::transform_point(&node, frame::zup_to_yup(p));
        (0..3).map(|k| (got[k] - truth[k]).abs()).fold(0.0, f64::max)
    });
    distances.fold(0.0, f64::max)
}

#[test]
fn a_shape_lands_where_the_baker_puts_it_in_every_tier() {
    let turned = |t: [f64; 3], deg: f64| mat4::mul(&mat4::translation(t), &rot_z(deg));
    let near = off(MeshCoordinateSpace::RawIfc, [0.0; 3], None, turned([7.0, -3.0, 2.0], 25.0));
    assert!(near < 1e-12, "no offset: {near} m");
    // Offset after placement: subtracting it before would be hundreds of metres out.
    let grid = [155_000.0, 463_000.0, 0.0];
    let far = off(MeshCoordinateSpace::ModelRtc, grid, None, turned([155_060.0, 463_035.0, 5.0], 37.0));
    assert!(far < 1e-9, "national grid: {far} m");
    // #4118: only moved, so any error is the site rotation (3.5 m for 6 m).
    let site = [2_600_000.0, 1_200_000.0, 400.0];
    let moved = mat4::translation([site[0] + 16.0, site[1] + 5.0, site[2] + 1.0]);
    let yawed = off(MeshCoordinateSpace::SiteLocal, site, Some(34.0), moved);
    assert!(yawed < 1e-8, "yawed site: {yawed} m");
}

#[test]
fn compose_world_meta_applies_canonical_then_local_then_transform() {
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
