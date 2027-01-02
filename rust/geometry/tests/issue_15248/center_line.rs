// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Centre lines that bend, close or cross themselves.

use super::{assert_corners, assert_solid, assert_volume, mm_mesh, outline};
use ifc_lite_geometry::mesh_check::closed_or_hairline;

/// Profile `#30`: `thickness` along the polyline through `points`.
fn polyline(points: &[[i32; 2]], thickness: i32) -> String {
    let mut records = String::new();
    let mut ids = Vec::new();
    for (id, [x, y]) in (200..).zip(points) {
        records += &format!("#{id}=IFCCARTESIANPOINT(({x}.,{y}.));\n");
        ids.push(format!("#{id}"));
    }
    records
        + &format!(
            "#29=IFCPOLYLINE(({}));\n#30=IFCCENTERLINEPROFILEDEF(.AREA.,$,#29,{thickness}.);",
            ids.join(",")
        )
}

/// The solid of `records` has `area` (mm²) and its outline `holes` holes.
fn assert_band(records: &str, area: f64, holes: usize, what: &str) {
    assert_solid(&mm_mesh(records), area, what);
    assert_eq!(outline(records).unwrap().holes.len(), holes, "{what}: holes");
}

#[test]
fn a_bend_gets_a_mitred_corner() {
    // A mitred band is as large as its centre line is long, to either side.
    for (end, what) in [(1000, "left bend"), (-1000, "right bend")] {
        let bend = polyline(&[[0, 0], [1000, 0], [1000, end]], 10);
        assert_band(&bend, 20_000.0, 0, what);
        let (end, side) = (f64::from(end), f64::from(end.signum()) * 5.0);
        let corners = [
            [0.0, side],
            [0.0, -side],
            [1005.0, -side],
            [1005.0, end],
            [995.0, end],
            [995.0, side],
        ];
        assert_corners(&outline(&bend).unwrap(), &corners, what);
    }
}

#[test]
fn a_bend_too_sharp_for_a_mitre_is_cut_off() {
    // The mitre tip of this three degree wedge would lie at x = 1200.
    let wedge = polyline(&[[0, 0], [1000, 0], [0, 50]], 10);
    let profile = outline(&wedge).unwrap();
    let right = profile.outer.iter().map(|p| p.x).fold(0.0, f64::max);
    assert!(right > 1000.0 && right < 1005.0, "outline reaches x = {right}");
    assert_solid(&mm_mesh(&wedge), 19_012.492, "wedge");
}

#[test]
fn a_centre_line_that_crosses_itself_becomes_one_outline() {
    // 4 m of band; the 10 x 10 crossing counts once.
    let crossing = polyline(&[[0, 0], [1000, 0], [1000, 1000], [500, 1000], [500, -500]], 10);
    let profile = outline(&crossing).unwrap();
    let corners = [
        [0.0, -5.0],
        [495.0, -5.0],
        [495.0, -500.0],
        [505.0, -500.0],
        [505.0, -5.0],
        [1005.0, -5.0],
        [1005.0, 1005.0],
        [495.0, 1005.0],
        [495.0, 5.0],
        [0.0, 5.0],
    ];
    assert_corners(&profile, &corners, "crossing");
    assert_eq!(profile.outer.len(), corners.len(), "crossing: corners");
    assert_eq!(profile.holes.len(), 1, "crossing: holes");

    // The hole's corner (505, 5) is in line with the outer corners (495, 5)
    // and (0, 5). Ear clipping joins the hole to the outline there and leaves
    // out corners on a straight line, so a cap may have one edge where the
    // walls have several. That leaves no gap, but edges do not pair one to one.
    let mesh = mm_mesh(&crossing);
    assert!(closed_or_hairline(&mesh), "crossing: not a closed solid");
    assert_volume(&mesh, 39_900.0, "crossing");
}

#[test]
fn a_centre_line_with_bends_closer_than_its_thickness_becomes_one_outline() {
    // The two bends are 20 apart in a band 100 wide.
    let step = polyline(&[[0, 0], [100, 0], [100, 20], [200, 20]], 100);
    assert_band(&step, 22_000.0, 0, "step");
}

#[test]
fn a_centre_line_that_runs_back_over_itself_counts_once() {
    let back = polyline(&[[0, 0], [1000, 0], [0, 0]], 10);
    assert_band(&back, 10_000.0, 0, "there and back");
}

#[test]
fn a_closed_centre_line_becomes_a_ring() {
    let frame = polyline(&[[0, 0], [1000, 0], [1000, 500], [0, 500], [0, 0]], 10);
    assert_band(&frame, 30_000.0, 1, "closed polyline");

    // 36 chords of a circle of radius 500, each 10 thick, mitred.
    let circle = "#20=IFCCARTESIANPOINT((0.,0.));\n#21=IFCAXIS2PLACEMENT2D(#20,$);\n\
                  #22=IFCCIRCLE(#21,500.);\n\
                  #30=IFCCENTERLINEPROFILEDEF(.AREA.,$,#22,10.);";
    let chords = 36.0 * 2.0 * 500.0 * 5_f64.to_radians().sin();
    assert_band(circle, chords * 10.0, 1, "circle");
}

#[test]
fn a_curved_centre_line_becomes_a_curved_band() {
    let arc = "#20=IFCCARTESIANPOINT((0.,0.));\n#21=IFCAXIS2PLACEMENT2D(#20,$);\n\
               #22=IFCCIRCLE(#21,500.);\n#23=IFCCARTESIANPOINT((500.,0.));\n\
               #24=IFCCARTESIANPOINT((-500.,0.));\n\
               #25=IFCTRIMMEDCURVE(#22,(#23),(#24),.T.,.CARTESIAN.);\n\
               #30=IFCCENTERLINEPROFILEDEF(.AREA.,$,#25,10.);";
    let profile = outline(arc).unwrap();
    for p in &profile.outer {
        let radius = p.x.hypot(p.y);
        assert!((490.0..=506.0).contains(&radius), "point {p} is {radius} from the centre");
    }
    let mesh = mm_mesh(arc);
    let half_ring = 5.0 * std::f64::consts::PI * 1e-3;
    let volume = ifc_lite_geometry::mesh_check::signed_volume(&mesh);
    assert!(ifc_lite_geometry::mesh_check::is_watertight(&mesh), "half ring is not closed");
    assert!(
        volume > 0.98 * half_ring && volume <= 1.001 * half_ring,
        "half ring volume {volume}, exact {half_ring}"
    );
}
