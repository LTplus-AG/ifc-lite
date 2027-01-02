// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Values that don't fit the section they stand in.

use super::{area, assert_outline, file, outline, symmetric, xy, Corner, Low, Medium};

/// A slope that would close a flange or fill the space between them is no
/// section. The flanges stay parallel, and the record is counted as refused.
#[test]
fn issue_16108_impossible_slopes_are_counted() {
    let i = symmetric(&[
        ([50.0, -50.0], 0.0), ([50.0, -40.0], 0.0), ([5.0, -40.0], 0.0),
        ([5.0, 40.0], 0.0), ([50.0, 40.0], 0.0), ([50.0, 50.0], 0.0),
    ]);
    let u: Vec<Corner> = [
        [-50.0, -50.0], [50.0, -50.0], [50.0, -40.0], [-40.0, -40.0],
        [-40.0, 40.0], [50.0, 40.0], [50.0, 50.0], [-50.0, 50.0],
    ]
    .map(|p| (p, 0.0))
    .to_vec();
    let t: Vec<Corner> = [
        [5.0, -50.0], [5.0, 40.0], [50.0, 40.0], [50.0, 50.0],
        [-50.0, 50.0], [-50.0, 40.0], [-5.0, 40.0], [-5.0, -50.0],
    ]
    .map(|p| (p, 0.0))
    .to_vec();
    // 45 degrees takes 25 or 50 mm off an edge of 10 mm; -60 degrees does the
    // same at the web. Percent grades written as 8 or 14 radians must
    // also leave the beam visible and report the unusable slope.
    for slope in ["0.785398163397448", "-1.0471975511966", "8.", "14."] {
        for (record, corners) in [
            (format!("IFCISHAPEPROFILEDEF(.AREA.,$,$,100.,100.,10.,10.,$,$,{slope})"), &i),
            (format!("IFCUSHAPEPROFILEDEF(.AREA.,$,$,100.,100.,10.,10.,$,$,{slope})"), &u),
            (format!("IFCTSHAPEPROFILEDEF(.AREA.,$,$,100.,100.,10.,10.,$,$,$,$,{slope})"), &t),
            (format!("IFCTSHAPEPROFILEDEF(.AREA.,$,$,100.,100.,10.,10.,$,$,$,{slope},$)"), &t),
        ] {
            let (drawn, refused) = outline(&file("IFC4", "radian", &record), Medium);
            assert_outline(&record, &drawn, corners);
            assert_eq!(refused, [30], "{record}");
        }
    }
}

/// Radii longer than the faces they touch shrink until they share them, so the
/// outline neither crosses itself nor falls back to sharp corners.
#[test]
fn issue_16108_radii_share_a_short_face() {
    // 20 mm of flange face for a root of 20 and an edge of 10.
    let record = "IFCISHAPEPROFILEDEF(.AREA.,$,$,50.,200.,10.,12.,20.,10.,$)";
    let (drawn, refused) = outline(&file("IFC4", "radian", record), Medium);
    assert!(refused.is_empty());
    let points = xy(&drawn.outer);
    // Two thirds of both: the arcs meet on the flange face.
    let meet = [5.0 + 40.0 / 3.0, -88.0];
    let at = points.iter().filter(|p| (p[0] - meet[0]).hypot(p[1] - meet[1]) < 1e-9).count();
    assert_eq!(at, 1, "{points:?}");
    assert_eq!(points.len(), 4 + 4 * 13);
    let lost = |r: f64| r * r * (1.0 - 3.0 * 15_f64.to_radians().sin());
    let expected = 2.0 * 50.0 * 12.0 + 176.0 * 10.0 + 4.0 * (lost(40.0 / 3.0) - lost(20.0 / 3.0));
    assert!((area(&points) - expected).abs() < 1e-6, "{} not {expected}", area(&points));
}

/// IFC2X3 only asks that the radius is at most half the width and depth, which
/// leaves no room for the wall. The bend takes what fits; a short lip gets a
/// smaller bend of its own.
#[test]
fn issue_16108_c_bend_radius_is_limited_to_its_faces() {
    let record = "IFCCSHAPEPROFILEDEF(.AREA.,$,$,100.,40.,5.,15.,20.)";
    let (drawn, _) = outline(&file("IFC2X3", "radian", record), Medium);
    // At the web 40 / 2 - 5 = 15, at a lip 15 - 5 = 10.
    let corners = [
        ([-20.0, -50.0], 20.0), ([20.0, -50.0], 15.0),
        ([20.0, -35.0], 0.0), ([15.0, -35.0], 0.0),
        ([15.0, -45.0], 10.0), ([-15.0, -45.0], 15.0),
        ([-15.0, 45.0], 15.0), ([15.0, 45.0], 10.0),
        ([15.0, 35.0], 0.0), ([20.0, 35.0], 0.0),
        ([20.0, 50.0], 15.0), ([-20.0, 50.0], 20.0),
    ];
    // Where an arc uses up a lip face, its end is the lip's corner.
    let points = xy(&drawn.outer);
    let expected = {
        let cut = |r: f64| r * r * (1.0 - 3.0 * 15_f64.to_radians().sin());
        let sharp = area(&corners.map(|(p, _)| p));
        sharp - 2.0 * (cut(20.0) + cut(15.0)) + 2.0 * (cut(10.0) + cut(15.0))
    };
    assert!((area(&points) - expected).abs() < 1e-6, "{} not {expected}", area(&points));

    // No radius, and any radius below Medium: today's sharp section.
    let sharp = corners.map(|(p, _)| (p, 0.0));
    for (radius, quality) in [("$", Medium), ("0.", Medium), ("20.", Low)] {
        let record = format!("IFCCSHAPEPROFILEDEF(.AREA.,$,$,100.,40.,5.,15.,{radius})");
        let (drawn, _) = outline(&file("IFC4", "radian", &record), quality);
        assert_outline(&record, &drawn, &sharp);
    }
}

/// #16108: the largest thicknesses are at opposite ends. Both flanges
/// together occupy 24 mm at every x, leaving a constant 6 mm gap.
#[test]
fn issue_16108_opposite_tapers_leave_a_gap() {
    let corners = symmetric(&[
        ([50.0, -15.0], 0.0), ([50.0, -8.0], 0.0), ([5.0, 1.0], 0.0),
        ([5.0, 7.0], 0.0), ([50.0, -2.0], 0.0), ([50.0, 15.0], 0.0),
    ]);
    let angle = 0.2_f64.atan();
    let record = format!(
        "IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,100.,30.,10.,12.,$,100.,12.,$,$,{angle:?},$,-{angle:?})"
    );
    super::assert_section("opposite slopes", &file("IFC4", "radian", &record), &corners);
}

/// #16108: reject a web whose sides cross before the root or a flange
/// that extends below the foot. Keep the parallel section in both cases.
#[test]
fn issue_16108_t_slopes_must_leave_a_web_and_stay_within_depth() {
    for (thickness, slopes) in [
        (10, format!("{:?},$", (-0.13_f64).atan())),
        (70, format!("$,{:?}", (-1.4_f64).atan())),
    ] {
        let record = |angles: &str| {
            let shape = format!(
                "IFCTSHAPEPROFILEDEF(.AREA.,$,$,100.,100.,10.,{thickness}.,$,$,$,{angles})"
            );
            file("IFC4", "radian", &shape)
        };
        let (drawn, refused) = outline(&record(&slopes), Medium);
        assert_eq!(refused, [30]);
        assert_eq!(drawn.outer, outline(&record("$,$"), Medium).0.outer);
    }
}

/// #16108: a reverse taper gives the toe or foot more room than the nominal
/// thickness suggests. Check the full arcs against the independent bisectors.
#[test]
fn issue_16108_radii_fit_the_actual_sloping_faces() {
    // The U toe is 15 mm thick. Its radius of 11 reaches about 12.16 mm.
    let u = format!(
        "IFCUSHAPEPROFILEDEF(.AREA.,$,$,100.,100.,10.,10.,$,11.,{:?})",
        (-0.1_f64).atan()
    );
    let corners = [
        ([-50.0, -50.0], 0.0), ([50.0, -50.0], 0.0), ([50.0, -35.0], 11.0),
        ([-40.0, -44.0], 0.0), ([-40.0, 44.0], 0.0), ([50.0, 35.0], 11.0),
        ([50.0, 50.0], 0.0), ([-50.0, 50.0], 0.0),
    ];
    super::assert_section("wide U toes", &file("IFC4", "radian", &u), &corners);

    // At the T foot the web is 15 mm wide, against 10 mm at mid-height.
    let t = format!(
        "IFCTSHAPEPROFILEDEF(.AREA.,$,$,100.,100.,10.,10.,$,$,6.,{:?},$)",
        (-0.05_f64).atan()
    );
    let corners = [
        ([7.5, -50.0], 6.0), ([3.0, 40.0], 0.0), ([50.0, 40.0], 0.0),
        ([50.0, 50.0], 0.0), ([-50.0, 50.0], 0.0), ([-50.0, 40.0], 0.0),
        ([-3.0, 40.0], 0.0), ([-7.5, -50.0], 6.0),
    ];
    super::assert_section("wide T foot", &file("IFC4", "radian", &t), &corners);
}

/// #16108: these sections have enough room for the tangent of a wrapped
/// angle. The angle itself must be checked in radians before taking tan.
#[test]
fn issue_16108_impossible_angles_do_not_wrap() {
    for (unit, angle) in [
        ("radian", "8."), ("radian", "14."), ("radian", "6."),
        ("radian", "-6."), ("radian", "1.E400"),
        ("degree", "90."), ("degree", "-90."), ("degree", "180."),
    ] {
        let record = |slope: &str| {
            let shape = format!("IFCISHAPEPROFILEDEF(.AREA.,$,$,20.,200.,10.,50.,$,$,{slope})");
            file("IFC4", unit, &shape)
        };
        let (drawn, refused) = outline(&record(angle), Medium);
        assert_eq!(refused, [30], "{angle} {unit}");
        assert_eq!(drawn.outer, outline(&record("$"), Medium).0.outer, "{angle} {unit}");
    }

    // One bad angle must discard the other flange's taper too.
    let asymmetric = |slopes: &str| {
        let shape = format!(
            "IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,90.,200.,8.,12.,$,80.,12.,$,$,{slopes})"
        );
        file("IFC4", "radian", &shape)
    };
    let (drawn, refused) = outline(&asymmetric("0.1,$,6."), Medium);
    assert_eq!(refused, [30]);
    assert_eq!(drawn.outer, outline(&asymmetric("$,$,$"), Medium).0.outer);
}

/// #16108: both intersections lie inside the profile dimensions, yet the
/// first web crosses the toe and the second root turns outwards.
#[test]
fn issue_16108_t_slopes_must_keep_the_root_concave() {
    for (dimensions, web, flange) in [
        ("10.,10.,$", -2.0_f64, -3.0_f64),
        ("60.,70.,10.", 0.5, 3.0),
    ] {
        let record = |angles: &str| {
            let shape = format!("IFCTSHAPEPROFILEDEF(.AREA.,$,$,100.,80.,{dimensions},$,$,{angles})");
            file("IFC4", "radian", &shape)
        };
        let angles = format!("{:?},{:?}", web.atan(), flange.atan());
        let (drawn, refused) = outline(&record(&angles), Medium);
        assert_eq!(refused, [30], "{dimensions}");
        assert_eq!(drawn.outer, outline(&record("$,$"), Medium).0.outer, "{dimensions}");
    }
}

/// #16108: the 15 mm toe limits its own arc first. That leaves more than
/// 75 mm along the sloped face, so the entire 10 mm root fillet still fits.
#[test]
fn issue_16108_oversized_toe_preserves_the_root_radius() {
    let record = format!(
        "IFCUSHAPEPROFILEDEF(.AREA.,$,$,100.,100.,10.,10.,10.,1000.,{:?})",
        (-0.1_f64).atan()
    );
    let (drawn, refused) = outline(&file("IFC4", "radian", &record), Medium);
    assert!(refused.is_empty());
    // At the lower root the circle touches x = -40 and the line
    // y = 0.1x - 40. Offset both by 10 mm towards the circle centre.
    let root_y = -43.0 + 10.0 * 1.01_f64.sqrt();
    let toe_radius = 15.0 / (1.01_f64.sqrt() + 0.1);
    for sign in [-1.0, 1.0] {
        for (x, y, r) in [
            (-30.0, sign * root_y, 10.0),
            (50.0 - toe_radius, sign * -50.0, toe_radius),
        ] {
            let on_arc = drawn.outer.iter()
                .filter(|p| ((p.x - x).hypot(p.y - y) - r).abs() < 1e-9)
                .count();
            assert_eq!(on_arc, 7, "arc of radius {r} at ({x}, {y})");
        }
    }
}
