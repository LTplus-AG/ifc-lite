// SPDX-License-Identifier: MPL-2.0
//! #16102: an `IfcSectionedSolidHorizontal` whose sections reach beyond its
//! `IfcPolyline`. One kind is drawn as far as the line goes: the element's only
//! shape, the same rectangle twice, a line of two points. Every other one stays
//! left out. Each model goes through a full production load at every level.

#[path = "issue_16102/model.rs"]
mod model;

use model::{
    assert_drawn, assert_refused, beam, beam_in, between, changed, circle, closed_profile, lengths, load, meshes_of,
    overrun, with, LEVELS, SQUARE,
};

const FULL: (u32, u64) = (100_000, 110_000);

#[test]
fn a_straight_line_is_drawn_as_far_as_it_goes() {
    let straight = [[0.; 3], [100., 0., 0.]];
    assert_drawn(&beam(&straight, &[0., 110.]), 200., FULL, "past the end");
    assert_drawn(&beam(&straight, &[-10., 50.]), 100., (50_000, 60_000), "before the start");
    assert_drawn(&beam(&straight, &[-10., 110.]), 200., (100_000, 120_000), "past both ends");
    assert_drawn(&beam(&straight, &[110., 0.]), 200., FULL, "written backwards");
}

fn corners(source: &str) -> Vec<[f32; 3]> {
    let result = load(source, LEVELS[2]);
    let meshes = meshes_of(&result, 25);
    assert_eq!(meshes.len(), 1);
    assert_eq!(meshes[0].origin, [0.; 3]);
    let mut corners: Vec<[f32; 3]> = meshes[0].positions.chunks_exact(3).map(|p| [p[0], p[1], p[2]]).collect();
    corners.sort_by(|a, b| a.partial_cmp(b).unwrap());
    corners.dedup();
    corners
}

/// The same beam with its last section at the end of the line goes through the
/// sweep, as on main. Both put every corner at the same place, within one f32 step
/// of each coordinate, in plan, on a slope, and in millimetres.
#[test]
fn the_corners_are_those_of_a_beam_that_ends_on_its_line() {
    let step = |v: f32| f32::from_bits(v.abs().to_bits() + 1) - v.abs();
    let near = |a: &[f32; 3], b: &[f32; 3]| (0..3).all(|k| (a[k] - b[k]).abs() <= step(a[k]).max(step(b[k])));
    for (run, length) in [([60., 25., 0.], 65.), ([24., 32., 9.], 41.), ([24., 32., -9.], 41.), ([48., 64., 60.], 100.)] {
        let start = [13., 57., -9.];
        let line = [start, std::array::from_fn(|k| start[k] + run[k])];
        for unit in [1., 1000.] {
            let case = format!("run {run:?}, {unit} units per metre");
            let past = beam_in(unit, &line, &[0., length + 3.]);
            let (ours, whole) = (corners(&past), corners(&beam_in(unit, &line, &[0., length])));
            assert_eq!((ours.len(), whole.len()), (8, 8), "{case}");
            assert!(ours.iter().all(|a| whole.iter().any(|b| near(a, b))), "{case}: {ours:?} {whole:?}");
            assert!(whole.iter().all(|a| ours.iter().any(|b| near(a, b))), "{case}: {ours:?} {whole:?}");
            // An upright section: the volume is the section times the length in plan.
            let plan = f64::hypot(run[0], run[1]);
            assert_drawn(&past, 2. * plan, ((length * 1000.) as u32, (length * 1000.) as u64 + 3000), &case);
            let whole = load(&beam_in(unit, &line, &[0., length]), LEVELS[2]);
            let mesh = meshes_of(&whole, 25)[0];
            let volume = ifc_lite_testkit::mesh::signed_volume(&mesh.positions, &mesh.indices);
            assert!((volume - 2. * plan).abs() < 1e-3 * plan, "{case}: the whole beam, {volume} m3");
            assert!(lengths(&whole).is_empty(), "{case}: on its line, so not this rule's");
        }
    }
}

/// An upright section on a line steeper than 45 degrees lies more along it than across it.
/// Exactly 45 is allowed, up and down.
#[test]
fn a_line_steeper_than_its_section_allows_is_refused() {
    for rise in [1., -1.] {
        assert_drawn(&beam(&[[0.; 3], [1., 0., rise]], &[0., 2.]), 2., (1414, 2000), "exactly 45 degrees");
        assert_refused(&beam(&[[0.; 3], [1., 0., 1.001 * rise]], &[0., 2.]), "a little more");
    }
    assert_refused(&beam(&[[1.; 3], [31., 41., 121.]], &[0., 135.]), "a fall of 240 %");
}

/// Left out, the beam was reported every time. So it is when it is drawn, however little
/// is missing. The first two are ordinary numbers: 12.494 m along and 0.158 m up is
/// 0.00100040 mm short of 12.495 m, and the second line 0.00000098 mm short of 15.346 m.
#[test]
fn a_last_decimal_past_the_end_is_reported() {
    for unit in [1., 1000.] {
        for (end, station, report) in [
            ([12.494, 0., 0.158], 12.495, (12_494, 12_495)),
            ([15.3459, 0., 0.0554], 15.4, (15_345, 15_400)),
            ([12.345_678, 0., 0.], 12.345_679, (12_345, 12_346)),
        ] {
            let source = beam_in(unit, &[[0.; 3], end], &[0., station]);
            assert_drawn(&source, 2. * end[0], report, &format!("{end:?} to {station}, {unit} units per metre"));
        }
    }
}

/// The drawn length is rounded down and the authored one up, so they always differ.
/// Nothing is allowed for what f64 is off by: in metres 21.001 - 20 is a little more
/// than 1.001, and reads as 1002 mm.
#[test]
fn the_reported_lengths_always_differ() {
    for unit in [1., 1000.] {
        let case = format!("{unit} units per metre");
        let to = |end: f64, station: f64| beam_in(unit, &[[0.; 3], [end, 0., 0.]], &[20., station]);
        assert_drawn(&to(21., 21.0005), 2., (1000, 1001), &format!("half a millimetre authored, {case}"));
        assert_drawn(&to(21., 21.001), 2., (1000, if unit == 1. { 1002 } else { 1001 }), &format!("a whole one authored, {case}"));
        assert_drawn(&to(21.0005, 21.5), 2.001, (1000, 1500), &format!("half a millimetre drawn, {case}"));
        assert_drawn(&to(21.001, 21.5), 2.002, (1001, 1500), &format!("a whole one drawn, {case}"));
        // The line is 3 nm short of 40.0005 m. Both lengths once read 40001.
        let sloping = beam_in(unit, &[[0.; 3], [40., 0., 0.2]], &[0., 40.001]);
        assert_drawn(&sloping, 80., (40_000, 40_001), &format!("a fall of 0.5 %, {case}"));
    }
}

/// Only a line of two points is straight without a further test. The sweep looks at
/// the direction every 12.8 m and misses the first bend.
#[test]
fn a_line_of_more_than_two_points_is_refused() {
    let detour = [[0., 0., 0.], [1., 0., 0.], [4., 4., 0.], [7., 0., 0.], [100., 0., 0.]];
    assert_refused(&beam(&detour, &[0., 105.]), "between the probes, metres");
    assert_refused(&beam_in(1000., &detour, &[0., 105.]), "between the probes, millimetres");
    let corner = [[0., 0., 0.], [100., 0., 0.], [100., 100., 0.]];
    assert_refused(&beam(&corner, &[0., 210.]), "seen by the sweep");
    assert_refused(&beam(&corner, &[-10., 100.]), "a bend at the last station");
    assert_refused(&beam(&[[0., 0., 0.], [50., 0., 0.], [100., 0., 5.]], &[0., 110.]), "in height");
    assert_refused(&beam(&[[0., 0., 0.], [100., 0., 0.], [50., 0., 0.]], &[0., 160.]), "back on itself");
    assert_refused(&beam(&[[0.; 3], [40., 0., 0.], [100., 0., 0.]], &[0., 110.]), "a point on the straight line");
}

/// From 128 m an f32 step is as coarse as the cutting grid, and the extruder builds
/// where the file puts the solid. The section reaches 1 m to each side.
#[test]
fn a_beam_is_drawn_only_within_128_m_of_its_own_zero() {
    for unit in [1., 1000.] {
        for (near, far) in [
            ([[27.9, 0., 0.], [127.9, 0., 0.]], [[28.1, 0., 0.], [128.1, 0., 0.]]),
            ([[-27.9, 0., 0.], [-127.9, 0., 0.]], [[-28.1, 0., 0.], [-128.1, 0., 0.]]),
            ([[0., 126.9, 0.], [100., 126.9, 0.]], [[0., 127.1, 0.], [100., 127.1, 0.]]),
            ([[0., 0., -127.4], [100., 0., -127.4]], [[0., 0., -127.6], [100., 0., -127.6]]),
        ] {
            assert_drawn(&beam_in(unit, &near, &[0., 110.]), 200., FULL, &format!("{near:?}, {unit} units per metre"));
            assert_refused(&beam_in(unit, &far, &[0., 110.]), &format!("{far:?}, {unit} units per metre"));
        }
    }
}

/// [`beam_in`] 100 m long with the section `corners`, in metres.
fn of_section(unit: f64, corners: [[f64; 2]; 4]) -> String {
    let source = beam_in(unit, &[[0.; 3], [100., 0., 0.]], &[0., 110.]);
    let section = closed_profile(80, &corners.map(|corner| corner.map(|v| v * unit)));
    changed(&with(&source, &section), "#3,(#10,#10)", "#3,(#80,#80)")
}

/// 10 mm is our number, not one of IFC.
#[test]
fn a_side_or_a_length_below_10_mm_is_refused() {
    for unit in [1., 1000.] {
        let sides = |x: f64, y: f64| of_section(unit, SQUARE.map(|[across, up]| [across / 2. * x, up * y]));
        assert_drawn(&sides(0.01, 1.), 1., FULL, "10 mm wide");
        assert_drawn(&sides(2., 0.01), 2., FULL, "10 mm high");
        assert_refused(&sides(0.0099, 1.), "9.9 mm wide");
        assert_refused(&sides(2., 0.0099), "9.9 mm high");
        let long = |length: f64| beam_in(unit, &[[0.; 3], [length, 0., 0.]], &[0., 0.2]);
        assert_drawn(&long(0.01), 0.02, (10, 200), "10 mm long");
        assert_refused(&long(0.0099), "9.9 mm long");
    }
}

/// The corners of one section, listed from each of the four and in both directions, all
/// get the same answer.
#[test]
fn a_rectangle_is_one_from_every_corner() {
    for (case, corners, drawn) in [
        ("a rectangle", [[0., 0.], [1., 0.], [1., 1.], [0., 1.]], true),
        ("turned by 30 degrees", [[0., 0.], [0.866_025_403_8, 0.5], [0.366_025_403_8, 1.366_025_403_8], [-0.5, 0.866_025_403_8]], true),
        ("leaning by 0.0005 mm", [[1., 0.], [2., 0.], [2.000_000_5, 1.], [1.000_000_5, 1.]], true),
        ("leaning by 0.002 mm", [[1., 0.], [2., 0.], [2.000_002, 1.], [1.000_002, 1.]], false),
        ("0.002 mm wider at the top", [[0., 0.], [1., 0.], [1.000_002, 1.], [0., 1.]], false),
        ("0.09 mm wider at the top, and leaning", [[1., 0.], [2., 0.], [2.000_18, 1.], [1.000_09, 1.]], false),
        ("10 mm wide, 9.91 mm at the top", [[0., 0.], [0.01, 0.], [0.009_91, 1.], [0., 1.]], false),
    ] {
        for start in 0..8 {
            let mut corners = corners;
            corners.rotate_left(start % 4);
            if start >= 4 {
                corners.reverse();
            }
            for unit in [1., 1000.] {
                let case = format!("{case}, order {start}, {unit} units per metre");
                if drawn {
                    assert_drawn(&of_section(unit, corners), 100., FULL, &case);
                } else {
                    assert_refused(&of_section(unit, corners), &case);
                }
            }
        }
    }
}

/// A section may be listed twice. Only a rectangle counts, and only if both are equal.
#[test]
fn a_listed_section_is_the_same_rectangle_twice() {
    let twice = |first: &[[f64; 2]], second: &[[f64; 2]]| between(80, 90, &(closed_profile(80, first) + &closed_profile(90, second)));
    assert_drawn(&twice(&SQUARE, &SQUARE), 200., FULL, "listed twice");
    let narrower = [[-1., -0.5], [0.999, -0.5], [0.999, 0.5], [-1., 0.5]];
    assert_drawn(&twice(&narrower, &narrower), 199.9, FULL, "1 mm narrower, both");
    assert_refused(&twice(&SQUARE, &narrower), "1 mm narrower at the end");
    for (case, outline) in [
        ("leaning by 1 mm", vec![[-1., -0.5], [1., -0.5], [1.001, 0.5], [-0.999, 0.5]]),
        ("one corner 1 mm further in", vec![[-1., -0.5], [1., -0.5], [0.999, 0.5], [-1., 0.5]]),
        ("crossed", vec![[-1., -0.5], [1., 0.5], [1., -0.5], [-1., 0.5]]),
        ("a triangle", vec![[0., 0.], [1., 1.], [0.5, 0.5004]]),
        ("a point on an edge", vec![[-1., -0.5], [0., -0.5], [1., -0.5], [1., 0.5], [-1., 0.5]]),
        ("64 corners", circle(64)),
    ] {
        assert_refused(&twice(&outline, &outline), case);
    }
}

/// An f32 holds every half metre at 5,000 km.
#[test]
fn ends_that_f32_moves_are_refused() {
    for length in [0.375, 0.125] {
        assert_refused(&beam(&[[5e6, 0., 0.], [5e6 + length, 0., 0.]], &[0., 0.4]), "5,000 km out");
        let near = beam(&[[0.; 3], [length, 0., 0.]], &[0., 0.4]);
        assert_drawn(&near, 2. * length, ((length * 1000.) as u32, 400), "near zero");
    }
}

#[test]
fn a_solid_without_length_on_its_line_is_refused() {
    for stations in [[-0.000_000_05, 0.], [-10., -5.], [105., 110.], [-10., 0.], [100., 110.]] {
        assert_refused(&beam(&[[0.; 3], [100., 0., 0.]], &stations), &format!("{stations:?}"));
    }
}

/// The element's 110 m box as a second representation or item: an extrusion along +X.
fn box_110(profile: &str) -> String {
    with(&overrun(), &format!("\
        #70=IFCDIRECTION((1.,0.,0.));\n\
        #71=IFCDIRECTION((0.,1.,0.));\n\
        #72=IFCAXIS2PLACEMENT3D(#1,#70,#71);\n\
        #73=IFCDIRECTION((0.,0.,1.));\n\
        #74=IFCEXTRUDEDAREASOLID({profile},#72,#73,110.);\n\
        #75=IFCSHAPEREPRESENTATION(#21,'Body-FallBack','SweptSolid',(#74));"))
}

/// A complete second shape is drawn instead, as on main. One that does not read
/// keeps the solid refused, and so does a second item.
#[test]
fn an_element_with_another_shape_is_drawn_as_before() {
    let tier = |profile: &str| changed(&box_110(profile), "$,$,(#23)", "$,$,(#23,#75)");
    let item = changed(&box_110("#10"), "'AdvancedSweptSolid',(#15)", "'AdvancedSweptSolid',(#74,#15)");
    for level in LEVELS {
        for (case, source, drawn) in [("tier", tier("#10"), true), ("broken tier", tier("#999"), false), ("item", item.clone(), true)] {
            let result = load(&source, level);
            let volume: f64 = meshes_of(&result, 25).iter()
                .map(|m| ifc_lite_testkit::mesh::signed_volume(&m.positions, &m.indices)).sum();
            let want = if drawn { 220. } else { 0. };
            assert!((volume - want).abs() < 0.2, "{case}, {level:?}: {volume} m3, not {want}");
            assert!(lengths(&result).is_empty(), "{case}, {level:?}");
        }
    }
}

/// A representation that is no body says nothing about the solid. One that could be
/// another body does.
#[test]
fn only_representations_that_are_no_body_may_stand_beside_it() {
    for (name, drawn) in [("Axis", true), ("FootPrint", true), ("Box", true),
        ("Footprint", true), ("AXIS", true), ("Reference", false), ("Profile", false)] {
        let records = format!("#75=IFCSHAPEREPRESENTATION(#21,'{name}','Curve3D',(#3));");
        let source = changed(&with(&overrun(), &records), "$,$,(#23)", "$,$,(#75,#23)");
        if drawn {
            assert_drawn(&source, 200., FULL, name);
        } else {
            assert_refused(&source, name);
        }
    }
}

/// Occurrences share the mesh of a mapped solid, but not its report.
#[test]
fn a_mapped_solid_is_refused() {
    let records = "\
        #26=IFCSHAPEREPRESENTATION(#21,'Body','AdvancedSweptSolid',(#15));\n\
        #27=IFCREPRESENTATIONMAP(#20,#26);\n\
        #57=IFCMAPPEDITEM(#27,#58);\n\
        #58=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,$,$);";
    let body = "#23=IFCSHAPEREPRESENTATION(#21,'Body','AdvancedSweptSolid',(#15));";
    let source = changed(&overrun(), body, "#23=IFCSHAPEREPRESENTATION(#21,'Body','MappedRepresentation',(#57));");
    assert_refused(&with(&source, records), "through a mapping");
}

/// A hole that is shorter than the file says is no better than a missing one.
#[test]
fn an_opening_is_never_shortened() {
    let wall = with(&overrun(), "\
        #50=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,300.,4.);\n\
        #51=IFCDIRECTION((0.,0.,1.));\n\
        #52=IFCEXTRUDEDAREASOLID(#50,#20,#51,3.);\n\
        #53=IFCSHAPEREPRESENTATION(#21,'Body','SweptSolid',(#52));\n\
        #54=IFCPRODUCTDEFINITIONSHAPE($,$,(#53));\n\
        #55=IFCWALL('wall-around-opening---',$,'Wall',$,$,#22,#54,$,$);\n\
        #58=IFCRELVOIDSELEMENT('voids-----------------',$,$,$,#55,#25);");
    let source = changed(&wall, "#25=IFCBEAM('beam-with-solid-------',$,'Beam',$,$,#22,#24,$,$)",
        "#25=IFCOPENINGELEMENT('beam-with-solid-------',$,'Opening',$,$,#22,#24,$,$)");
    for level in LEVELS {
        assert!(lengths(&load(&source, level)).is_empty(), "{level:?}");
    }
}

/// A section may be written twice. It counts as the same only if every value is.
#[test]
fn two_records_are_one_section_only_if_all_their_values_are_equal() {
    let two = |second: &str| between(80, 90, &(closed_profile(80, &SQUARE) + second));
    let same = closed_profile(90, &SQUARE);
    assert_drawn(&two(&same), 200., FULL, "every value");
    assert_drawn(&two(&changed(&same, "(1.0,0.5)", "(1,0.50)")), 200., FULL, "1 and 0.50");
    for (case, second) in [
        ("1e-9 m wider", changed(&same, "(1.0,0.5)", "(1.000000001,0.5)")),
        ("1e-9 m further", changed(&same, "((0.,0.))", "((0.000000001,0.))")),
        ("the same rectangle in another record", "#90=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);".into()),
    ] {
        assert_refused(&two(&second), case);
    }
    let moved = changed(&same, "((0.,0.))", "((0.5,0.))");
    assert_refused(&between(90, 90, &moved), "both moved by 0.5 m");
    let cycle = changed(&same, "(.AREA.,$,#900000,", "(.AREA.,$,#90,");
    assert_refused(&between(90, 90, &cycle), "a profile that refers to itself");
}

/// IFC 4.3.2.0 `NoLongitudinalOffsets` forbids the first. The second turns the sweep.
#[test]
fn positions_that_differ_beyond_their_station_are_refused() {
    let along = overrun().replace(",$,$,$,#3)", ",$,$,2.,#3)");
    assert_refused(&along, "both sections 2 m along the line");
    let aside = changed(&overrun(), "(IFCLENGTHMEASURE(110.0),$,$,$,", "(IFCLENGTHMEASURE(110.0),0.1,$,$,");
    assert_refused(&aside, "the last section 0.1 m to the side");
    let three = beam(&[[0.; 3], [100., 0., 0.]], &[0., 50., 110.]);
    assert_refused(&three, "three stations");
}
