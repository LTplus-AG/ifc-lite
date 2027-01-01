// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for #15901: a swept-disk directrix whose consecutive
//! pieces miss each other by rounding (sub-millimetre gaps on a composite
//! curve or polyline) must not tear, open edges, or collapse its cross-section.

use std::collections::HashMap;

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::{GeometryRouter, Mesh};

/// Mesh an `IfcSweptDiskSolid` #54 made of `lines`, in millimetres.
fn mesh_disk(lines: &str) -> Mesh {
    let content = format!(
        r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('swept_disk_rounding_gaps.ifc','2026-12-30T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#2=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#5=IFCUNITASSIGNMENT((#1,#2));
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCDIRECTION((0.,0.,1.));
#12=IFCDIRECTION((1.,0.,0.));
#13=IFCAXIS2PLACEMENT3D(#10,#11,#12);
#15=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#13,$);
#16=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#15,$,.MODEL_VIEW.,$);
#20=IFCPROJECT('0000000000000000000001',$,'SweptDiskRoundingGaps',$,$,$,$,(#15),#5);
#30=IFCLOCALPLACEMENT($,#13);
{lines}
#55=IFCSHAPEREPRESENTATION(#16,'Body','AdvancedSweptSolid',(#54));
#56=IFCPRODUCTDEFINITIONSHAPE($,$,(#55));
#60=IFCREINFORCINGBAR('0000000000000000000002',$,'Bar',$,$,#30,#56,$,$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
"#
    );
    let index = ifc_lite_core::build_entity_index(&content);
    let mut decoder = EntityDecoder::with_index(&content, index);
    let router = GeometryRouter::with_units(&content, &mut decoder);
    let bar = decoder.decode_by_id(60).expect("decode the bar");
    router.process_element(&bar, &mut decoder).expect("mesh the bar")
}

/// A 20 mm bar: 500 mm, a quarter bend of 40 mm radius, 500 mm. The straight
/// legs stay put and the bend sits `gap` mm above their plane.
fn bent_bar(gap: f64) -> Mesh {
    mesh_disk(&format!(
        r#"#40=IFCCARTESIANPOINT((500.,0.,0.));
#41=IFCPOLYLINE((#10,#40));
#42=IFCCARTESIANPOINT((500.,40.,{gap:?}));
#43=IFCDIRECTION((0.,-1.,0.));
#44=IFCAXIS2PLACEMENT3D(#42,#11,#43);
#45=IFCCIRCLE(#44,40.);
#46=IFCTRIMMEDCURVE(#45,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(1.5707963267948966)),.T.,.PARAMETER.);
#47=IFCCARTESIANPOINT((540.,40.,0.));
#48=IFCCARTESIANPOINT((540.,540.,0.));
#49=IFCPOLYLINE((#47,#48));
#50=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#41);
#51=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#46);
#52=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#49);
#53=IFCCOMPOSITECURVE((#50,#51,#52),.F.);
#54=IFCSWEPTDISKSOLID(#53,10.,$,0.,3.5707963267948966);"#
    ))
}

/// A disk of `radius` mm along the straight legs between `stations`, in mm.
fn disk_along(radius: f64, stations: &[[f64; 2]]) -> Mesh {
    let mut lines = String::new();
    let mut ids = Vec::new();
    for (i, [x, y]) in stations.iter().enumerate() {
        lines += &format!("#{}=IFCCARTESIANPOINT(({x:?},{y:?},0.));\n", 70 + i);
        ids.push(format!("#{}", 70 + i));
    }
    lines += &format!(
        "#53=IFCPOLYLINE(({}));\n#54=IFCSWEPTDISKSOLID(#53,{radius:?},$,$,$);",
        ids.join(",")
    );
    mesh_disk(&lines)
}

fn straight_disk(stations: &[f64]) -> Mesh {
    let stations: Vec<_> = stations.iter().map(|&x| [x, 0.0]).collect();
    disk_along(500.0, &stations)
}

/// Every directed edge is paired with its reverse and no triangle is degenerate.
fn assert_closed_shell(mesh: &Mesh, label: &str) {
    let norm_bits = |v: f32| if v == 0.0 { 0.0_f32.to_bits() } else { v.to_bits() };
    let key = |i: u32| {
        let b = i as usize * 3;
        (
            norm_bits(mesh.positions[b]),
            norm_bits(mesh.positions[b + 1]),
            norm_bits(mesh.positions[b + 2]),
        )
    };
    let mut edges: HashMap<_, i64> = HashMap::new();
    for t in mesh.indices.chunks_exact(3) {
        let k = [key(t[0]), key(t[1]), key(t[2])];
        for (u, v) in [(0usize, 1usize), (1, 2), (2, 0)] {
            assert_ne!(k[u], k[v], "{label}: degenerate triangle");
            *edges.entry((k[u], k[v])).or_insert(0) += 1;
            *edges.entry((k[v], k[u])).or_insert(0) -= 1;
        }
    }
    let open = edges.values().filter(|&&c| c != 0).count() / 2;
    assert_eq!(open, 0, "{label}: {open} open/unpaired edges");
}

#[test]
fn composite_directrix_rounding_gaps_mesh_closed_and_untorn() {
    let exact = bent_bar(0.0);
    let volume = mesh_volume(&exact);
    assert_closed_shell(&exact, "exact bent bar");
    for gap in [1e-5, 1e-4, 1e-3, 1e-2] {
        let bar = bent_bar(gap);
        assert_closed_shell(&bar, &format!("gap {gap} mm"));
        assert_eq!(bar.triangle_count(), exact.triangle_count(), "gap of {gap} mm");
        assert!((mesh_volume(&bar) / volume - 1.0).abs() < 2e-3, "gap of {gap} mm");
    }
}

#[test]
fn straight_disk_wider_than_its_legs_keeps_full_length() {
    let whole = mesh_volume(&straight_disk(&[0.0, 19.0]));
    for stations in [
        &[0.0, 11.0, 19.0][..],
        &[0.0, 8.0, 19.0],
        &[0.0, 5.0, 11.0, 14.0, 19.0],
    ] {
        let disk = straight_disk(stations);
        assert_closed_shell(&disk, &format!("{stations:?}"));
        let volume = mesh_volume(&disk);
        assert!((volume / whole - 1.0).abs() < 1e-3, "{stations:?}: {volume} against {whole}");
    }
    let thin = mesh_volume(&straight_disk(&[0.0, 4.0, 8.0]));
    assert!((thin / whole - 8.0 / 19.0).abs() < 1e-3, "{thin} against {whole}");
    // Slightly perturbed interior point on a wide thin disk also keeps its end.
    let jittered = mesh_volume(&disk_along(500.0, &[[0.0, 0.0], [11.0, 0.001], [19.0, 0.0]]));
    assert!((jittered / whole - 1.0).abs() < 1e-3, "{jittered} against {whole}");
}

#[test]
fn stations_close_to_a_sharp_corner_do_not_narrow_the_bar() {
    let corner = [[0.0, 0.0], [100.0, 0.0], [100.0, 100.0]];
    for stations in [
        &[[0.0, 0.0], [99.9, 0.0], [100.0, 0.0], [100.0, 0.3], [100.0, 100.0]][..],
        &[[0.0, 0.0], [100.0, 0.0], [100.0, 1e-3], [100.001, 100.0]],
    ] {
        assert_meshed_alike(stations, &corner);
    }
}

#[test]
fn a_gap_at_one_corner_leaves_a_fine_bend_at_another_alone() {
    let bend = [[100.0, 0.0], [102.0, 0.1], [104.0, 0.41], [106.0, 1.13], [106.2, 1.208]];
    let from = |start: &[[f64; 2]]| [start, &bend].concat();
    assert_meshed_alike(
        &from(&[[0.0, -100.0], [0.0, -0.005], [-0.005, 0.0]]),
        &from(&[[0.0, -100.0], [0.0, 0.0]]),
    );
}

#[test]
fn a_gap_where_a_closed_directrix_starts_is_closed_too() {
    let square = [[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0], [0.0, 0.0]];
    for stations in [
        &[[0.0, 0.004], [0.004, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0], [0.0, 0.004]][..],
        &[[0.004, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0], [0.0, 0.004], [0.004, 0.0]],
    ] {
        assert_meshed_alike(stations, &square);
    }
}

#[test]
fn a_short_end_beyond_a_gap_leaves_a_straight_disk_whole() {
    assert_meshed_whole(
        &[[-20.0, 0.0], [0.0, 0.0], [0.0, 0.004], [0.12, 0.0]],
        &[[-20.0, 0.0], [0.12, 0.0]],
    );
}

#[test]
fn a_gap_before_or_between_bends_is_closed() {
    let bend = |gap: f64| {
        let mut stations = vec![[-100.0, 0.0], [0.0, 0.0]];
        stations.extend((u32::from(gap == 0.0)..=96).map(|i| {
            let turn = f64::from(i) * std::f64::consts::FRAC_PI_2 / 96.0;
            [30.0 * turn.sin(), gap + 30.0 * (1.0 - turn.cos())]
        }));
        stations.push([30.0, 130.0 + gap]);
        stations
    };
    assert_meshed_whole(&bend(0.004), &bend(0.0));

    let hairpin = |bend: f64, pieces: u32, gap: f64| {
        let at = |i: u32| {
            let turn = f64::from(i) * std::f64::consts::FRAC_PI_2 / f64::from(pieces);
            [bend * turn.sin(), bend * (1.0 - turn.cos())]
        };
        let mut stations = vec![[-100.0, 0.0]];
        stations.extend((0..=pieces).map(at));
        stations.extend((pieces + u32::from(gap == 0.0)..=2 * pieces).map(|i| {
            let [x, y] = at(i);
            [x + gap, y]
        }));
        stations.push([gap - 100.0, 2.0 * bend]);
        stations
    };
    for (r, pieces, gap) in [(15.0, 24, 0.01), (30.0, 96, 0.004), (30.0, 24, 1e-4)] {
        assert_meshed_whole(&hairpin(r, pieces, gap), &hairpin(r, pieces, 0.0));
    }
}

#[test]
fn straight_pieces_with_gaps_collapse_cleanly() {
    let turned = [[0.0, 0.0], [50.0, 0.0], [85.0, 0.0], [85.0, 100.0]];
    let gap = 0.004;
    let stepped = [
        [0.0, 0.0],
        [50.0, 0.0],
        [50.0, gap],
        [80.0, gap],
        [80.0, 2.0 * gap],
        [85.0, 2.0 * gap],
        [85.0, 100.0 + 2.0 * gap],
    ];
    let aside = [[0.0, 0.0], [50.0, 0.0], [50.0, gap], [80.0, 0.0], [85.0, 0.0], [85.0, 100.0]];
    let loop_of = |bar: &[[f64; 2]]| {
        let top = bar.last().unwrap()[1];
        [bar, &[[0.0, top], [0.0, 0.0]]].concat()
    };
    for bar in [&stepped[..], &aside] {
        assert_meshed_alike(bar, &turned);
        assert_meshed_alike(&loop_of(bar), &loop_of(&turned));
    }
    assert_meshed_alike(
        &[[0.0, 0.0], [100.0, 0.0], [100.0, 0.001], [120.0, 0.001], [20.0, 30.0]],
        &[[0.0, 0.0], [120.0, 0.0], [20.0, 30.0]],
    );
}

#[test]
fn a_corner_beside_a_gap_stays_and_off_straight_points_go() {
    for (points, plain) in [
        (
            &[[-500.0, 0.0], [-8.0, 0.0], [-7.996, 0.008], [0.0, 0.0], [0.0, 500.0]][..],
            &[[-500.0, 0.0], [0.0, 0.0], [0.0, 500.0]][..],
        ),
        (
            &[[-500.0, 0.0], [-2.0, 0.0], [-2.0, 0.004], [0.0, 0.0], [0.0, 500.0]],
            &[[-500.0, 0.0], [0.0, 0.0], [0.0, 500.0]],
        ),
        (
            &[[-500.0, 0.0], [0.0, 0.0], [-0.008, 0.003], [0.086, 0.003], [0.095, 0.003], [0.095, 500.0]],
            &[[-500.0, 0.0], [0.095, 0.0], [0.095, 500.0]],
        ),
        (
            &[[0.0, 0.0], [500.0, 0.0], [500.005, 0.0], [1000.0, 0.0], [2000.0, 0.9]],
            &[[0.0, 0.0], [1000.0, 0.0], [2000.0, 0.9]],
        ),
    ] {
        let back = |bar: &[[f64; 2]]| bar.iter().rev().copied().collect::<Vec<_>>();
        assert_meshed_alike(points, plain);
        assert_meshed_alike(&back(points), &back(plain));
    }
}

#[test]
fn slight_corners_beside_gaps_are_kept() {
    let crank = [[-200.0, 0.0], [-0.2, 0.0], [-0.003, 0.0], [0.003, 0.0], [200.0, 12.0], [400.0, 12.0]];
    let straight = disk_along(10.0, &[crank[0], crank[5]]);
    assert!(disk_along(10.0, &crank).triangle_count() > straight.triangle_count());

    let plain = [[-107.0, -23.8], [-7.0, -0.8], [0.0, 0.0], [100.0, 0.0]];
    let gaps = [
        [0.043, 0.0], [0.031, 0.0], [0.173, 0.0], [0.165, 0.0],
        [0.22, 0.004], [0.22, 0.001], [0.395, 0.0], [0.385, 0.0],
    ];
    assert_meshed_alike(&[&plain[..3], &gaps[..], &plain[3..]].concat(), &plain);
}

#[test]
fn gaps_in_fine_bends_and_opposite_side_offsets_leave_bar_whole() {
    let path = |halfway: &[[f64; 2]]| {
        let bend = |i: u32| {
            let turn = f64::from(i) * std::f64::consts::PI / 360.0;
            [16.0 * turn.sin(), 16.0 * (1.0 - turn.cos())]
        };
        let middle = halfway.iter().map(|off| [bend(90)[0] + off[0], bend(90)[1] + off[1]]);
        let points = [[-6.0, 0.0]].into_iter().chain((0..90).map(bend)).chain(middle);
        points.chain((91..=180).map(bend)).chain([[16.0, 22.0]]).collect::<Vec<_>>()
    };
    let plain = path(&[[0.0, 0.0]]);
    for ends in [
        [[0.0, 0.0], [-0.004, 0.0016]],
        [[-0.004, 0.0016], [0.0, 0.0]],
        [[-0.0045, 0.0017], [-0.004, 0.0026]],
    ] {
        let gapped = path(&ends);
        let back = |bar: &[[f64; 2]]| bar.iter().rev().copied().collect::<Vec<_>>();
        assert_meshed_to_size(&gapped, &plain);
        assert_meshed_to_size(&back(&gapped), &back(&plain));
    }

    let wide = |off: f64| {
        let bend = move |i: u32| {
            let turn = f64::from(i) * std::f64::consts::PI / 400.0;
            let ends = match i {
                60 => vec![off, 0.9 * off],
                61 => vec![-off, -0.9 * off],
                _ => vec![0.0],
            };
            ends.into_iter().map(move |o| [(25.0 + o) * turn.sin(), 25.0 - (25.0 + o) * turn.cos()])
        };
        let points = [[-9.0, 0.0]].into_iter().chain((0..=200).flat_map(bend));
        points.chain([[25.0, 34.0]]).collect::<Vec<_>>()
    };
    for off in [0.009, -0.009] {
        assert_meshed_to_size(&wide(off), &wide(0.0));
    }

    assert_meshed_to_size(
        &[[-100.0, 0.0], [-2.0, -0.0095], [-2.0, -0.0085], [0.0, 0.0085], [0.0, 0.0095], [0.0, 100.0]],
        &[[-100.0, 0.0], [0.0, 0.0], [0.0, 100.0]],
    );
}

#[test]
fn consecutive_gaps_within_three_gap_widths_are_closed() {
    // Adjacent micro-legs whose length ratio is < 3x (where a ratio-gated gap
    // detector leaves the joint torn).
    for (stations, plain) in [
        (
            &[[-30.0, 0.0], [0.0, 0.0], [0.002, 0.003], [0.001, 0.007], [0.0, 30.0]][..],
            &[[-30.0, 0.0], [0.0, 0.0], [0.0, 30.0]][..],
        ),
        (
            &[[-30.0, 0.0], [-0.006, 0.0005], [0.0, 0.0], [0.0, 0.004], [0.0, 30.0]],
            &[[-30.0, 0.0], [0.0, 0.0], [0.0, 30.0]],
        ),
        (
            &[[-30.0, 0.0], [-0.001, 0.0015], [0.0005, -0.0003], [0.0, 0.02], [0.0, 30.0]],
            &[[-30.0, 0.0], [0.0, 0.0], [0.0, 30.0]],
        ),
        (
            &[[-30.0, 0.0], [-0.052, 0.0], [-0.034, 0.001], [-0.029, 0.0], [0.0, 0.0], [30.0, 0.0]],
            &[[-30.0, 0.0], [30.0, 0.0]],
        ),
    ] {
        assert_meshed_to_size(stations, plain);
    }
}

#[test]
fn many_gaps_in_a_row_in_tight_bends_stay_full_width() {
    for (bend_radius, steps) in [(12.5, 120u32), (15.0, 198u32)] {
        let path = |gaps: &[(u32, [[f64; 2]; 2])]| {
            let bend = |i: u32| {
                let turn = f64::from(i) * std::f64::consts::FRAC_PI_2 / f64::from(steps);
                [bend_radius * turn.sin(), bend_radius * (1.0 - turn.cos())]
            };
            let ends = |i: u32| {
                let offs = gaps
                    .iter()
                    .find(|gap| gap.0 == i)
                    .map_or_else(|| vec![[0.0, 0.0]], |gap| gap.1.to_vec());
                offs.into_iter().map(move |off| [bend(i)[0] + off[0], bend(i)[1] + off[1]])
            };
            let points = [[-12.0, 0.0]].into_iter().chain((0..=steps).flat_map(ends));
            points.chain([[bend_radius, bend_radius + 12.0]]).collect::<Vec<_>>()
        };
        let plain = path(&[]);
        let run: Vec<_> = (0..5u32)
            .map(|k| {
                let off = 0.0005 + 0.0008 * f64::from(k);
                (10 + k, [[0.0, off], [0.0, off + 0.001]])
            })
            .collect();
        let gapped = path(&run);
        let back = |bar: &[[f64; 2]]| bar.iter().rev().copied().collect::<Vec<_>>();
        assert_meshed_to_size(&gapped, &plain);
        assert_meshed_to_size(&back(&gapped), &back(&plain));
    }
}

#[test]
fn uneven_loop_with_acute_corner_and_gap_does_not_worsen() {
    // Closed loop with an acute ~155 degree corner at (200, 0) and a rounding
    // gap on the opposite side; closing the gap must not narrow the acute corner.
    let plain = [
        [0.0, 0.0],
        [200.0, 0.0],
        [20.0, 84.0],
        [0.0, 84.0],
        [0.0, 0.0],
    ];
    let gapped = [
        [0.0, 0.0],
        [200.0, 0.0],
        [20.0, 84.0],
        [0.004, 84.0],
        [0.0, 83.996],
        [0.0, 0.0],
    ];
    let expected = disk_along(10.0, &plain);
    let actual = disk_along(10.0, &gapped);
    assert_closed_shell(&actual, "uneven acute loop");
    assert_eq!(actual.triangle_count(), expected.triangle_count());
    let w_expected = narrowest(&expected, &plain);
    let w_actual = narrowest(&actual, &plain);
    assert!(w_actual >= 0.99 * w_expected, "{w_actual} against {w_expected}");
}

#[test]
fn remaining_edge_cases_from_issue_15901() {
    // Short leg left a hair too short by a gap recovers full room.
    let plain = [[0.0, 100.0], [0.0, 0.0], [100.0, 0.0], [100.0, 100.0]];
    let stations = [[0.0, 100.0], [0.0, 0.0], [10.0, 0.0], [100.0, 0.001], [100.0, 0.0], [100.0, 100.0]];
    let [disk, whole] = [&stations[..], &plain[..]].map(|path| disk_along(10.0, path));
    assert!(narrowest(&disk, &plain) > 0.999 * narrowest(&whole, &plain));

    // Closed loop ending just past its start keeps its first corner.
    let closed_loop = [
        [0.0, 0.0],
        [300.0, 0.0],
        [300.0, 100.0],
        [0.0, 100.0],
        [0.0, 0.0199999998],
        [0.0, -0.0000000004],
    ];
    let disk = disk_along(10.0, &closed_loop);
    let lowest = disk
        .positions
        .chunks_exact(3)
        .filter(|v| v[0] < 0.1)
        .map(|v| v[1])
        .fold(f32::INFINITY, f32::min);
    assert!(lowest < -0.0099999, "{lowest}");

    // Gap narrower than its ends are off leaves a corner whole.
    let bent: &[[f64; 2]] = &[[-100.0, 0.0], [0.0, 0.0], [0.0, 100.0]];
    for points in [
        &[[-100.0, 0.0], [-5.0, 0.0], [0.0, 0.001], [0.0, 0.0012], [0.0, 100.0]][..],
        &[[-100.0, 0.0], [-5.0, 0.001], [-5.0, 0.0012], [0.0, 0.0], [0.0, 100.0]],
        &[[-100.0, 0.0], [-0.3, 0.0], [0.0, 0.003], [0.0, 0.0032], [0.0, 100.0]],
        &[[-100.0, 0.0], [-2.0, 0.0], [-1.5, 0.0], [-1.0, 0.0], [-0.5, 0.0], [0.0, -0.002], [0.0, 0.002], [0.0, 100.0]],
    ] {
        let back = |bar: &[[f64; 2]]| bar.iter().rev().copied().collect::<Vec<_>>();
        assert_meshed_whole(points, bent);
        assert_meshed_whole(&back(points), &back(bent));
    }

    // Densely drawn bend keeps its shape when the path ends in a kink.
    let mut bend = vec![[-100.0, 0.0]];
    bend.extend((0..=300).map(|i| {
        let turn = f64::from(i) * std::f64::consts::FRAC_PI_2 / 300.0;
        [40.0 * turn.sin(), 40.0 * (1.0 - turn.cos())]
    }));
    bend.push([40.0, 140.0]);
    let base_vol = mesh_volume(&disk_along(10.0, &bend));
    bend.push([40.0000051, 140.005]);
    let kinked = disk_along(10.0, &bend);
    assert_closed_shell(&kinked, "kinked dense bend");
    let kinked_vol = mesh_volume(&kinked);
    assert!((kinked_vol / base_vol - 1.0).abs() < 5e-3, "{kinked_vol} against {base_vol}");
}

#[test]
fn gap_threshold_checks_raw_steps_with_exact_norm() {
    let corner = [[-100.0, 0.0], [0.0, 0.0], [0.0, 100.0]];
    // After deduping the 5e-10 step (0,0)->(3e-10,4e-10), the retained step is
    // 0.02000000024 >= 0.02, while the raw step is 0.01999999974 < 0.02:
    // gap repair must still fire and close the corner cleanly.
    let sub_dedupe_then_gap = [
        [-100.0, 0.0],
        [0.0, 0.0],
        [3e-10, 4e-10],
        [0.012, 0.0160000003],
        [0.012, 100.0],
    ];
    assert_meshed_alike(&sub_dedupe_then_gap, &corner);

    // (0,0)->(0.012,0.016) has exact Euclidean norm 0.02 == MAX_GAP * 10,
    // even though 0.012^2 + 0.016^2 rounds 1 ULP below 0.02^2 in f64:
    // an exact-threshold clean leg must NOT trigger gap repair.
    let exact_threshold = [[-100.0, 0.0], [0.0, 0.0], [0.012, 0.016], [0.012, 100.0]];
    let exact_mesh = disk_along(10.0, &exact_threshold);
    let corner_mesh = disk_along(10.0, &corner);
    assert!(
        exact_mesh.triangle_count() > corner_mesh.triangle_count(),
        "exact 0.02 leg unexpectedly triggered gap repair ({} vs {} triangles)",
        exact_mesh.triangle_count(),
        corner_mesh.triangle_count()
    );
}

fn assert_meshed_alike(stations: &[[f64; 2]], plain: &[[f64; 2]]) {
    let (disk, expected) = (disk_along(10.0, stations), disk_along(10.0, plain));
    assert_eq!(disk.triangle_count(), expected.triangle_count(), "{stations:?}");
    check_meshed_to_size(&disk, &expected, stations, plain);
}

fn assert_meshed_whole(stations: &[[f64; 2]], plain: &[[f64; 2]]) {
    let (disk, expected) = (disk_along(10.0, stations), disk_along(10.0, plain));
    assert!(disk.triangle_count() <= expected.triangle_count(), "{stations:?}");
    check_meshed_to_size(&disk, &expected, stations, plain);
}

fn assert_meshed_to_size(stations: &[[f64; 2]], plain: &[[f64; 2]]) {
    let (disk, expected) = (disk_along(10.0, stations), disk_along(10.0, plain));
    check_meshed_to_size(&disk, &expected, stations, plain);
}

fn check_meshed_to_size(disk: &Mesh, expected: &Mesh, stations: &[[f64; 2]], plain: &[[f64; 2]]) {
    assert_closed_shell(disk, &format!("{stations:?}"));
    assert!((mesh_volume(disk) / mesh_volume(expected) - 1.0).abs() < 2e-3, "{stations:?}");
    let [width, whole] = [disk, expected].map(|mesh| narrowest(mesh, plain));
    assert!(width > 0.95 * whole.min(10.0), "{width} wide against {whole}: {stations:?}");
}

/// How close the wall comes to the path in mm, away from the ends of the path.
fn narrowest(disk: &Mesh, path: &[[f64; 2]]) -> f64 {
    let from_path = |vertex: &[f32]| {
        let [x, y, z] = [vertex[0], vertex[1], vertex[2]].map(|v| f64::from(v) * 1000.0);
        let legs = path.windows(2).enumerate().map(|(i, leg)| {
            let ([ax, ay], [bx, by]) = (leg[0], leg[1]);
            let (dx, dy) = (bx - ax, by - ay);
            let along = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy);
            let (on, end) = (along.clamp(0.0, 1.0), 0.1 / dx.hypot(dy));
            let past_end = (i == 0 && along <= end) || (i + 2 == path.len() && along >= 1.0 - end);
            ((x - ax - on * dx).hypot(y - ay - on * dy).hypot(z), past_end)
        });
        legs.min_by(|a, b| a.0.total_cmp(&b.0)).unwrap()
    };
    let wall = disk.positions.chunks_exact(3).map(from_path);
    wall.filter(|(_, past_end)| !past_end)
        .map(|(away, _)| away)
        .fold(f64::INFINITY, f64::min)
}
