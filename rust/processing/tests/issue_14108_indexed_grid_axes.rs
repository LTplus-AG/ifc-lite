// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14108: grid axes whose `AxisCurve` is an `IfcIndexedPolyCurve` over an
//! `IfcCartesianPointList2D` (Revit's IFC4 export) were skipped, so the whole
//! grid was missing from the 3D view. The fixture has three such axes and one
//! `IfcPolyline` axis on a turned grid, on a storey at +3 m.

use ifc_lite_processing::extract_symbolic_data;

const GRID: &str = include_str!("fixtures/issue_14108_indexed_grid.ifc");

fn axes(content: &str) -> Vec<(String, [f32; 4], f32)> {
    let data = extract_symbolic_data(content).expect("symbolic extraction must complete");
    data.grid_axes.iter().map(|a| (a.tag.clone(), a.endpoints, a.world_y)).collect()
}

#[test]
fn indexed_and_polyline_axes_land_on_the_placed_grid() {
    // Grid-local (x, y) is world (1 - y, 2 + x); the plan pair is (x, -y).
    let expected = [
        ("A", [1.0, -2.0, 1.0, -12.0]),
        ("B", [-4.0, -2.0, -4.0, -12.0]),
        ("1", [1.0, -2.0, -4.0, -2.0]),
        ("2", [1.0, -12.0, -4.0, -12.0]),
    ];
    let got = axes(GRID);
    assert_eq!(got.len(), expected.len(), "every axis is extracted: {got:?}");
    for ((tag, ends, elevation), (want_tag, want)) in got.iter().zip(expected) {
        assert_eq!(tag, want_tag);
        for (g, w) in ends.iter().zip(want) {
            assert!((g - w).abs() < 1e-4, "axis {tag}: {ends:?} must be {want:?}");
        }
        assert!((elevation - 3.0).abs() < 1e-4, "axis {tag} sits on the storey, got {elevation}");
    }
}

#[test]
fn each_indexed_axis_emits_one_line_and_its_bubbles() {
    let data = extract_symbolic_data(GRID).expect("symbolic extraction must complete");
    let lines = data.polylines.iter().filter(|p| p.ifc_type == "IfcGridAxis").count();
    assert_eq!(lines, 4, "the curve sets must not draw a second copy of each axis");
    assert_eq!(data.texts.len(), 16, "outline and tag at both ends of four axes");
}

#[test]
fn authored_segments_set_the_axis_ends() {
    // Segments run the two points backwards, so the axis does too.
    let reversed = GRID.replace(
        "#51=IFCINDEXEDPOLYCURVE(#50,$,.F.);",
        "#51=IFCINDEXEDPOLYCURVE(#50,(IFCLINEINDEX((2,1))),.F.);",
    );
    let got = axes(&reversed);
    assert_eq!(got[0].0, "A");
    assert_eq!(got[0].1, [1.0, -12.0, 1.0, -2.0]);
}

#[test]
fn an_unreadable_point_list_drops_only_its_axis() {
    for list in ["((0.,0.))", "((0.,0.),(1.E400,0.))"] {
        let broken = GRID.replace("((0.,0.),(10000.,0.))", list);
        assert_ne!(broken, GRID);
        let tags: Vec<String> = axes(&broken).into_iter().map(|a| a.0).collect();
        assert_eq!(tags, ["B", "1", "2"], "{list}");
    }
}

/// `count` rows along axis A of the fixture.
fn rows(count: usize) -> String {
    let row = |i: usize| format!("({:.3},0.)", 10000.0 * i as f64 / (count - 1) as f64);
    format!("({})", (0..count).map(row).collect::<Vec<_>>().join(","))
}

#[test]
fn an_axis_curve_past_the_point_cap_is_refused_and_one_at_the_cap_is_not() {
    let tags = |content: &str| axes(content).into_iter().map(|a| a.0).collect::<Vec<_>>();
    let list = |count| GRID.replace("((0.,0.),(10000.,0.))", &rows(count));
    assert_eq!(axes(&list(4096))[0], axes(GRID)[0], "the same two ends");
    assert_eq!(tags(&list(4097)), ["B", "1", "2"]);

    // A chain of N segments runs through N + 1 points.
    let segments = |count: usize| {
        let chain: Vec<String> = (1..=count)
            .map(|i| format!("IFCLINEINDEX(({i},{}))", i + 1))
            .collect();
        GRID.replace("((0.,0.),(10000.,0.))", &rows(4096)).replace(
            "INDEXEDPOLYCURVE(#50,$",
            &format!("INDEXEDPOLYCURVE(#50,({})", chain.join(",")),
        )
    };
    assert_eq!(tags(&segments(4095)), ["A", "B", "1", "2"]);
    assert_eq!(tags(&segments(4096)), ["B", "1", "2"]);

    let polyline = |count: usize| GRID.replace("((#59,#60))", &format!("(({}#60))", "#59,".repeat(count - 1)));
    assert_eq!(tags(&polyline(4096)), ["A", "B", "1", "2"]);
    assert_eq!(tags(&polyline(4097)), ["A", "B", "1"]);
}

#[test]
fn a_list_row_must_have_the_dimension_its_list_declares() {
    for (from, to) in [("LIST2D(((0.,0.),(10000.,0.)))", "LIST3D(((0.,0.),(10000.,0.)))"),
        ("LIST2D(((0.,0.),(10000.,0.)))", "LIST3D(((0.,0.,0.),(10000.,0.,1.E39)))")] {
        let broken = GRID.replace(from, to);
        assert_ne!(broken, GRID);
        assert_eq!(axes(&broken).len(), 3, "{to}");
    }
}
