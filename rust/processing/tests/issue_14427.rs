// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A small part of an element must survive openings that do not reach it
//! (#14427). The host is a 4000 x 200 x 3000 mm box; the small part is a
//! 1 mm radius 256-gon disc, closed prism, or thin fan 500 mm beside it in
//! the same representation item.

use ifc_lite_geometry::cut_cache_set_enabled_override;
use ifc_lite_processing::process_geometry;
use nalgebra::Vector3;
use std::collections::HashMap;
use std::f64::consts::{PI, TAU};
use std::fmt::Write;
use std::sync::Mutex;

const N: usize = 256;
const SOLID: f64 = 2.0 * (4000.0 * 200.0 + 4000.0 * 3000.0 + 200.0 * 3000.0);
static CACHE_SWITCH: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy)]
enum OpeningSpec {
    None,
    /// Axis-aligned 1000 x 300 x 1000 mm cutter starting at x = `start` mm.
    Aligned { start: f64 },
    /// Axis-aligned 1000 x 300 x 1000 mm cutter with lower corner at (0.8, 0.8) mm.
    CornerMiss,
    /// 1000 x 1000 x 300 mm box turned 45 degrees in XZ with x = z = centre.
    Rotated { centre: f64 },
}

fn model(radius: f64, closed: bool, opening: OpeningSpec, host_offset_x: f64) -> String {
    with_part(opening, host_offset_x, |points, faces| {
        let base = points.len();
        let depths: &[f64] = if closed { &[0.0, 1.0] } else { &[0.0] };
        for &y in depths {
            points.push([0.0, y, 0.0]);
            for k in 0..N {
                let a = TAU * k as f64 / N as f64;
                points.push([radius * a.cos(), y, radius * a.sin()]);
            }
        }
        let rim = |ring: usize, k: usize| base + ring * (N + 1) + 1 + k % N;
        for k in 0..N {
            faces.push(vec![base, rim(0, k), rim(0, k + 1)]);
            if closed {
                faces.push(vec![base + N + 1, rim(1, k + 1), rim(1, k)]);
                faces.push(vec![rim(0, k), rim(1, k), rim(1, k + 1), rim(0, k + 1)]);
            }
        }
    })
}

fn with_part(
    opening: OpeningSpec,
    host_offset_x: f64,
    add_part: impl FnOnce(&mut Vec<[f64; 3]>, &mut Vec<Vec<usize>>),
) -> String {
    let mut text = format!(
        "ISO-10303-21;\n\
HEADER;\n\
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n\
FILE_NAME('issue_14427.ifc','2026-12-30T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\n\
ENDSEC;\n\
DATA;\n\
#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
#2=IFCDIRECTION((0.,0.,1.));\n\
#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);\n\
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
#7=IFCUNITASSIGNMENT((#6));\n\
#8=IFCPROJECT('0SmallPartProject00001',$,'Project',$,$,$,$,(#5),#7);\n\
#9=IFCCARTESIANPOINT(({host_offset_x:.6},0.,0.));\n\
#10=IFCAXIS2PLACEMENT3D(#9,#2,#3);\n\
#11=IFCLOCALPLACEMENT($,#4);\n\
#12=IFCLOCALPLACEMENT(#11,#10);\n\
#13=IFCSHAPEREPRESENTATION(#5,'Body','SurfaceModel',(#18));\n\
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\n\
#15=IFCBUILDINGELEMENTPROXY('0SmallPartHost00000001',$,'Host with disc',$,$,#12,#14,$,$);\n"
    );
    let mut points: Vec<[f64; 3]> = Vec::new();
    for z in [-1500.0, 1500.0] {
        for [x, y] in [[500.0, 0.0], [4500.0, 0.0], [4500.0, 200.0], [500.0, 200.0]] {
            points.push([x, y, z]);
        }
    }
    let mut faces: Vec<Vec<usize>> = vec![
        vec![0, 3, 2, 1],
        vec![4, 5, 6, 7],
        vec![0, 1, 5, 4],
        vec![1, 2, 6, 5],
        vec![2, 3, 7, 6],
        vec![3, 0, 4, 7],
    ];
    add_part(&mut points, &mut faces);
    for (i, [x, y, z]) in points.iter().enumerate() {
        writeln!(
            text,
            "#{}=IFCCARTESIANPOINT(({x:.9},{y:.9},{z:.9}));",
            1000 + i
        )
        .unwrap();
    }
    let mut refs = Vec::with_capacity(faces.len());
    for (i, face) in faces.iter().enumerate() {
        let id = 5000 + 3 * i;
        let ring: Vec<String> = face.iter().map(|p| format!("#{}", 1000 + p)).collect();
        writeln!(text, "#{id}=IFCPOLYLOOP(({}));", ring.join(",")).unwrap();
        writeln!(text, "#{}=IFCFACEOUTERBOUND(#{id},.T.);", id + 1).unwrap();
        writeln!(text, "#{}=IFCFACE((#{}));", id + 2, id + 1).unwrap();
        refs.push(format!("#{}", id + 2));
    }
    writeln!(text, "#17=IFCOPENSHELL(({}));", refs.join(",")).unwrap();
    writeln!(text, "#18=IFCSHELLBASEDSURFACEMODEL((#17));").unwrap();
    match opening {
        OpeningSpec::None => {}
        OpeningSpec::Aligned { .. } | OpeningSpec::CornerMiss => {
            let (x, z) = if let OpeningSpec::Aligned { start } = opening {
                (start + 500.0, 0.0)
            } else {
                (500.8, 500.8)
            };
            writeln!(
                text,
                "#20=IFCCARTESIANPOINT(({x:.6},-50.,{z:.6}));\n\
#21=IFCDIRECTION((0.,1.,0.));\n\
#22=IFCAXIS2PLACEMENT3D(#20,#21,#3);\n\
#23=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1000.,1000.);\n\
#24=IFCEXTRUDEDAREASOLID(#23,#22,#2,300.);\n\
#25=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#24));\n\
#26=IFCPRODUCTDEFINITIONSHAPE($,$,(#25));\n\
#27=IFCOPENINGELEMENT('0SmallPartOpening00001',$,'Opening',$,$,#12,#26,$,.OPENING.);\n\
#28=IFCRELVOIDSELEMENT('0SmallPartVoids0000001',$,$,$,#15,#27);"
            )
            .unwrap();
        }
        OpeningSpec::Rotated { centre } => {
            let s = std::f64::consts::FRAC_1_SQRT_2;
            writeln!(
                text,
                "#20=IFCCARTESIANPOINT(({centre:.9},-50.,{centre:.9}));\n\
#21=IFCDIRECTION((0.,1.,0.));\n\
#29=IFCDIRECTION(({s:.12},0.,{s:.12}));\n\
#22=IFCAXIS2PLACEMENT3D(#20,#21,#29);\n\
#23=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1000.,1000.);\n\
#24=IFCEXTRUDEDAREASOLID(#23,#22,#2,300.);\n\
#25=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#24));\n\
#26=IFCPRODUCTDEFINITIONSHAPE($,$,(#25));\n\
#27=IFCOPENINGELEMENT('0SmallPartOpening00001',$,'RotatedOpening',$,$,#12,#26,$,.OPENING.);\n\
#28=IFCRELVOIDSELEMENT('0SmallPartVoids0000001',$,$,$,#15,#27);"
            )
            .unwrap();
        }
    }
    text.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    text
}

#[derive(Debug)]
struct Measured {
    /// Small part: triangles, area (mm^2), box (mm) and exact unpaired edges.
    faces: usize,
    area: f64,
    min: Vector3<f64>,
    max: Vector3<f64>,
    open: usize,
    /// Host box: area (mm^2) and exact unpaired edges.
    host: f64,
    host_open: usize,
}

fn unpaired(triangles: &[[Vector3<f64>; 3]]) -> usize {
    let key = |v: &Vector3<f64>| [v.x, v.y, v.z].map(|c| (c + 0.0).to_bits());
    let mut uses: HashMap<([u64; 3], [u64; 3]), i32> = HashMap::new();
    for tri in triangles {
        for (a, b) in [(&tri[0], &tri[1]), (&tri[1], &tri[2]), (&tri[2], &tri[0])] {
            let (ka, kb) = (key(a), key(b));
            if ka == kb {
                continue;
            }
            if ka < kb {
                *uses.entry((ka, kb)).or_default() += 1;
            } else {
                *uses.entry((kb, ka)).or_default() -= 1;
            }
        }
    }
    uses.values().filter(|&&net| net != 0).count()
}

fn measure(ifc: &str, host_offset_x: f64) -> Measured {
    let result = process_geometry(ifc);
    let mesh = result
        .meshes
        .iter()
        .find(|m| m.express_id == 15)
        .expect("host element #15 must produce a mesh");
    let split_x = host_offset_x + 250.0;
    let point = |idx: u32| -> Vector3<f64> {
        let base = idx as usize * 3;
        Vector3::new(
            (mesh.origin[0] + f64::from(mesh.positions[base])) * 1000.0,
            (mesh.origin[1] + f64::from(mesh.positions[base + 1])) * 1000.0,
            (mesh.origin[2] + f64::from(mesh.positions[base + 2])) * 1000.0,
        )
    };
    let mut part_tris = Vec::new();
    let mut host_tris = Vec::new();
    let mut area = 0.0;
    let mut host = 0.0;
    let mut min = Vector3::new(f64::INFINITY, f64::INFINITY, f64::INFINITY);
    let mut max = Vector3::new(f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for tri in mesh.indices.chunks_exact(3) {
        let pts = [point(tri[0]), point(tri[1]), point(tri[2])];
        let tri_area = 0.5 * (pts[1] - pts[0]).cross(&(pts[2] - pts[0])).norm();
        let mean_x = (pts[0].x + pts[1].x + pts[2].x) / 3.0;
        if mean_x < split_x {
            area += tri_area;
            for p in &pts {
                min = min.inf(p);
                max = max.sup(p);
            }
            part_tris.push(pts);
        } else {
            host += tri_area;
            host_tris.push(pts);
        }
    }
    Measured {
        faces: part_tris.len(),
        area,
        min,
        max,
        open: unpaired(&part_tris),
        host,
        host_open: unpaired(&host_tris),
    }
}

fn close(actual: f64, expected: f64, tolerance: f64) -> bool {
    (actual - expected).abs() <= expected * tolerance
}

/// An untouched 1 mm radius 256-gon disc (open) or 1 mm deep prism (closed)
/// keeps its exact face count, area, bounding box, and edge pairing across
/// missed, boundary-touching, and near-miss openings, while the box is cut
/// watertightly.
#[test]
fn a_small_part_no_opening_reaches_is_retained_14427() {
    let radius = 1.0;
    let mut failures = Vec::new();
    for closed in [false, true] {
        let uncut = measure(&model(radius, closed, OpeningSpec::None, 0.0), 0.0);
        let expected = if closed { (4 * N, 0) } else { (N, N) };
        assert_eq!(
            (uncut.faces, uncut.open),
            expected,
            "uncut control, closed={closed}"
        );
        assert!(close(uncut.host, SOLID, 1e-5), "uncut control: {uncut:?}");
        for (name, start, host) in [
            ("cuts the box only", 2000.0, SOLID - 2.0e6 + 8.0e5),
            ("reaches nothing", 8000.0, SOLID),
            ("touches the part", radius, SOLID - 1600.0 * (500.0 + radius)),
            (
                "just misses the part",
                radius + 0.05,
                SOLID - 1600.0 * (500.05 + radius),
            ),
        ] {
            let cut = measure(
                &model(radius, closed, OpeningSpec::Aligned { start }, 0.0),
                0.0,
            );
            let mut wrong = Vec::new();
            if !close(cut.area, uncut.area, 0.001) {
                wrong.push(format!("area {:.6} of {:.6} mm^2", cut.area, uncut.area));
            }
            if cut.faces == 0
                || (cut.min - uncut.min)
                    .amax()
                    .max((cut.max - uncut.max).amax())
                    > 1e-3
            {
                wrong.push(format!("box {:?} to {:?}", cut.min, cut.max));
            }
            if (cut.faces, cut.open) != expected {
                wrong.push(format!(
                    "(faces, unpaired) {:?} not {expected:?}",
                    (cut.faces, cut.open)
                ));
            }
            if !close(cut.host, host, 1e-5) {
                wrong.push(format!("host {:.1} of {host:.1} mm^2", cut.host));
            }
            if closed && cut.host_open != 0 {
                wrong.push(format!("cut box left {} unpaired edges", cut.host_open));
            }
            if !wrong.is_empty() {
                failures.push(format!("closed={closed} {name}: {}", wrong.join("; ")));
            }
        }
    }
    assert!(failures.is_empty(), "\n{}", failures.join("\n"));
}

/// An opening that penetrates a small part (radius 5 mm, 256-gon rim edge
/// ~123 µm) must still cut it accurately — both well inside (`d = 1.5 mm`) and
/// shallowly (`d = 4.75 mm`).
#[test]
fn a_part_the_opening_reaches_is_cut_14427() {
    for d in [1.5, 4.75] {
        for closed in [false, true] {
            check_reached(d, closed);
        }
    }
}

fn check_reached(d: f64, closed: bool) {
    let radius = 5.0;
    let half_angle = (d / radius).acos();
    let half_chord = (radius * radius - d * d).sqrt();
    let cap = PI * radius * radius - (radius * radius * half_angle - d * half_chord);
    let cut = measure(
        &model(radius, closed, OpeningSpec::Aligned { start: d }, 0.0),
        0.0,
    );
    let expected = if closed {
        2.0 * cap + 2.0 * radius * (PI - half_angle) + 2.0 * half_chord
    } else {
        cap
    };
    assert!(
        close(cut.area, expected, 0.01),
        "d={d} closed={closed}: {cut:?}, expected {expected:.4} mm^2"
    );
    assert!(
        (cut.min.x + radius).abs() < 0.11 && (cut.max.x - d).abs() < 0.11,
        "d={d} closed={closed}: {cut:?}"
    );
    assert!(
        close(cut.host, SOLID - 1600.0 * (500.0 + d), 1e-5),
        "d={d} closed={closed}: {cut:?}"
    );
}

/// A rotated opening whose world AABB encloses the 1 mm radius disc while its
/// actual solid misses the disc still preserves the disc and cuts the box.
#[test]
fn a_small_part_beside_a_rotated_opening_whose_aabb_overlaps_is_retained_14427() {
    let radius = 1.0;
    for closed in [false, true] {
        let uncut = measure(&model(radius, closed, OpeningSpec::None, 0.0), 0.0);
        let cut = measure(
            &model(radius, closed, OpeningSpec::Rotated { centre: 500.0 }, 0.0),
            0.0,
        );
        let expected = if closed { (4 * N, 0) } else { (N, N) };
        assert_eq!(
            (cut.faces, cut.open),
            expected,
            "rotated miss, closed={closed}: {cut:?}"
        );
        assert!(
            close(cut.area, uncut.area, 0.001),
            "rotated miss area, closed={closed}: {cut:?}"
        );
        assert!(
            (cut.host - SOLID).abs() > 1.0e5,
            "rotated opening must still cut the host box, closed={closed}: {cut:?}"
        );
    }
}

/// The lower corner (0.8, 0.8) mm of the aligned box lies inside the disc's
/// inset bounds but sqrt(2)*0.8 - 1 > 0.131 mm outside the actual rim.
/// The rotated box's nearest edge passes through that same corner.
#[test]
fn an_opening_clipping_only_the_corner_of_the_part_bounds_misses_14427() {
    let centre = 0.8 + 500.0 * std::f64::consts::FRAC_1_SQRT_2;
    for closed in [false, true] {
        let uncut = measure(&model(1.0, closed, OpeningSpec::None, 0.0), 0.0);
        for opening in [OpeningSpec::CornerMiss, OpeningSpec::Rotated { centre }] {
            let cut = measure(&model(1.0, closed, opening, 0.0), 0.0);
            let expected = if closed { (4 * N, 0) } else { (N, N) };
            assert_eq!((cut.faces, cut.open), expected, "corner miss: {cut:?}");
            assert!(close(cut.area, uncut.area, 0.001), "corner miss: {cut:?}");
            assert!(
                (cut.min - uncut.min).norm() < 0.001 && (cut.max - uncut.max).norm() < 0.001
            );
            assert!(
                (cut.host - SOLID).abs() > 1.0e5,
                "box still needs cutting: {cut:?}"
            );
            assert_eq!(cut.host_open, 0, "corner cut opened the box: {cut:?}");
        }
    }
}

/// With no surface crossing, the opening still consumes an enclosed component.
#[test]
fn an_opening_engulfing_the_small_part_still_cuts_it_14427() {
    for opening in [
        OpeningSpec::Aligned { start: -2.0 },
        OpeningSpec::Rotated { centre: 200.0 },
    ] {
        let cut = measure(&model(1.0, true, opening, 0.0), 0.0);
        assert_eq!(cut.faces, 0, "engulfed prism survived: {cut:?}");
        assert!(
            (cut.host - SOLID).abs() > 1.0e5,
            "box still needs cutting: {cut:?}"
        );
    }
}

/// Two nested positive-area ears share a seam with the opposite face.
/// A cut elsewhere on the host must leave that seam paired.
fn thin_fan(h: f64, opening: OpeningSpec) -> Measured {
    let text = with_part(opening, 0.0, |points, faces| {
        let [a, b, m, c, x, t] = std::array::from_fn(|i| points.len() + i);
        points.extend([
            [0.0, 0.0, 0.0],
            [0.1, 0.0, 0.014],
            [0.2, 0.0, 0.012],
            [0.4, 0.0, 0.0],
            [0.2, 0.0, -h],
            [0.2, 0.0, h],
        ]);
        faces.extend([
            vec![a, c, m],
            vec![a, m, b],
            vec![c, a, x],
            vec![a, b, t],
            vec![b, m, t],
            vec![m, c, t],
        ]);
    });
    measure(&text, 0.0)
}

#[test]
fn a_missed_thin_fan_keeps_its_paired_seam_14427() {
    // Both 5.33% (h=0.15) and 4.71% (h=0.17) exceed the 0.1% component threshold.
    for h in [0.15, 0.17] {
        for opening in [OpeningSpec::None, OpeningSpec::Aligned { start: 2000.0 }] {
            let fan = thin_fan(h, opening);
            assert_eq!((fan.faces, fan.open), (6, 4), "h={h}: {fan:?}");
            assert!(close(fan.area, 0.4 * h, 1e-4), "h={h}: {fan:?}");
            let removed = if matches!(opening, OpeningSpec::None) {
                0.0
            } else {
                1.2e6
            };
            assert!(close(fan.host, SOLID - removed, 1e-5), "host: {fan:?}");
            assert_eq!(fan.host_open, 0, "host: {fan:?}");
        }
    }
}

/// Placed 700 m from the origin, an untouched small part matches the uncut
/// element (both with and without the cut cache), and repeated runs are
/// bit-deterministic.
#[test]
fn a_small_part_far_from_origin_and_determinism_14427() {
    let _guard = CACHE_SWITCH.lock().unwrap_or_else(|e| e.into_inner());
    let offset_mm = 700_000.0;
    let uncut_far = measure(&model(1.0, true, OpeningSpec::None, offset_mm), offset_mm);
    for cache in [false, true] {
        cut_cache_set_enabled_override(Some(cache));
        let cut_far = measure(
            &model(1.0, true, OpeningSpec::Aligned { start: 2000.0 }, offset_mm),
            offset_mm,
        );
        cut_cache_set_enabled_override(None);
        assert_eq!(
            cut_far.faces, uncut_far.faces,
            "far face count cache={cache}: {cut_far:?}"
        );
        assert_eq!(
            cut_far.open, uncut_far.open,
            "far open edges cache={cache}: {cut_far:?}"
        );
        assert!(
            close(cut_far.area, uncut_far.area, 0.001),
            "far area cache={cache}: {cut_far:?} vs {uncut_far:?}"
        );
        assert!(
            close(cut_far.host, SOLID - 2.0e6 + 8.0e5, 1e-5),
            "far host box cache={cache}: {cut_far:?}"
        );
    }

    let ifc = model(1.0, true, OpeningSpec::Aligned { start: 2000.0 }, 0.0);
    let first = process_geometry(&ifc);
    let second = process_geometry(&ifc);
    let m1 = first.meshes.iter().find(|m| m.express_id == 15).unwrap();
    let m2 = second.meshes.iter().find(|m| m.express_id == 15).unwrap();
    assert_eq!(m1.positions, m2.positions, "positions must be deterministic");
    assert_eq!(m1.normals, m2.normals, "normals must be deterministic");
    assert_eq!(m1.indices, m2.indices, "indices must be deterministic");
}

/// A closed 25 x 25 mm x 10 µm plate has thin sides below 0.1% of its total
/// area (0.080%). Without closure preservation, operand cleanup drops all 8
/// side triangles even when the opening is 2 m away. Verify missed vs unvoided
/// parity (12 faces, 0 unpaired edges, matching area) and a reached control.
#[test]
fn a_25mm_subgrid_closed_plate_beside_opening_matches_unvoided_14427() {
    let plate_model = |opening: OpeningSpec| {
        with_part(opening, 0.0, |points, faces| {
            let base = points.len();
            for z in [0.0, 0.01] {
                for [x, y] in [[-25.0, 0.0], [0.0, 0.0], [0.0, 25.0], [-25.0, 25.0]] {
                    points.push([x, y, z]);
                }
            }
            faces.extend([
                vec![base, base + 3, base + 2, base + 1],
                vec![base + 4, base + 5, base + 6, base + 7],
                vec![base, base + 1, base + 5, base + 4],
                vec![base + 1, base + 2, base + 6, base + 5],
                vec![base + 2, base + 3, base + 7, base + 6],
                vec![base + 3, base, base + 4, base + 7],
            ]);
        })
    };

    let expected_area = 2.0 * 25.0 * 25.0 + 4.0 * 25.0 * 0.01;
    let uncut = measure(&plate_model(OpeningSpec::None), 0.0);
    assert_eq!((uncut.faces, uncut.open), (12, 0), "uncut control: {uncut:?}");
    assert!(close(uncut.area, expected_area, 1e-4), "uncut area: {uncut:?}");

    let missed = measure(&plate_model(OpeningSpec::Aligned { start: 2000.0 }), 0.0);
    assert_eq!((missed.faces, missed.open), (12, 0), "missed plate: {missed:?}");
    assert!(
        close(missed.area, uncut.area, 1e-4),
        "missed plate area {} vs uncut {}",
        missed.area,
        uncut.area
    );
    assert!(close(missed.host, SOLID - 1.2e6, 1e-5), "missed host: {missed:?}");
    assert_eq!(missed.host_open, 0, "missed host open: {missed:?}");

    let reached = measure(&plate_model(OpeningSpec::Aligned { start: -500.0 }), 0.0);
    assert_eq!(reached.faces, 0, "engulfed 25 mm plate must be cut: {reached:?}");
}

/// An oblique-rotated wall whose profile contains an exact-collinear midpoint
/// must repair its cap sliver in the object frame rather than deferring
/// `BooleanOperand` across placement rounding.
#[test]
fn an_oblique_wall_with_collinear_cap_sliver_stays_closed_14427() {
    let wall_ifc = |with_midpoint: bool| -> String {
        let poly = if with_midpoint {
            "(#30,#31,#32,#33,#34,#30)"
        } else {
            "(#30,#32,#33,#34,#30)"
        };
        format!(
            "ISO-10303-21;\n\
HEADER;\n\
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n\
FILE_NAME('issue_14427_oblique_wall.ifc','2026-12-31T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\n\
ENDSEC;\n\
DATA;\n\
#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
#2=IFCDIRECTION((0.,0.,1.));\n\
#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);\n\
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#7=IFCUNITASSIGNMENT((#6));\n\
#8=IFCPROJECT('0ObliqueWallProj000001',$,'Project',$,$,$,$,(#5),#7);\n\
#9=IFCCARTESIANPOINT((-26.1446378018272,30.5031367163607,7.));\n\
#10=IFCDIRECTION((-0.146004792454267,-0.989283882705256,0.));\n\
#11=IFCAXIS2PLACEMENT3D(#9,#2,#10);\n\
#12=IFCLOCALPLACEMENT($,#11);\n\
#30=IFCCARTESIANPOINT((0.,-0.15));\n\
#31=IFCCARTESIANPOINT((8.9363178633063,-0.15));\n\
#32=IFCCARTESIANPOINT((9.23631874472233,-0.15));\n\
#33=IFCCARTESIANPOINT((9.23704596572832,0.15));\n\
#34=IFCCARTESIANPOINT((0.,0.15));\n\
#35=IFCPOLYLINE({poly});\n\
#36=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#35);\n\
#37=IFCEXTRUDEDAREASOLID(#36,#4,#2,5.9);\n\
#13=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#37));\n\
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\n\
#15=IFCWALLSTANDARDCASE('0ObliqueWallHost000001',$,'Wall',$,$,#12,#14,$,$);\n\
#20=IFCCARTESIANPOINT((2.775,-1.0,1.5675));\n\
#21=IFCDIRECTION((0.,1.,0.));\n\
#22=IFCAXIS2PLACEMENT3D(#20,#21,#3);\n\
#23=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.95,3.135);\n\
#24=IFCEXTRUDEDAREASOLID(#23,#22,#2,2.0);\n\
#25=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#24));\n\
#26=IFCPRODUCTDEFINITIONSHAPE($,$,(#25));\n\
#27=IFCOPENINGELEMENT('0ObliqueWallOpen000001',$,'Opening',$,$,#12,#26,$,.OPENING.);\n\
#28=IFCRELVOIDSELEMENT('0ObliqueWallVoid000001',$,$,$,#15,#27);\n\
ENDSEC;\n\
END-ISO-10303-21;\n"
        )
    };
    let inspect = |with_midpoint: bool| -> (usize, usize, f64) {
        let res = process_geometry(&wall_ifc(with_midpoint));
        let mesh = res
            .meshes
            .iter()
            .find(|m| m.express_id == 15)
            .expect("wall #15 must produce a mesh");
        let pt = |idx: u32| -> Vector3<f64> {
            let b = idx as usize * 3;
            Vector3::new(
                mesh.origin[0] + f64::from(mesh.positions[b]),
                mesh.origin[1] + f64::from(mesh.positions[b + 1]),
                mesh.origin[2] + f64::from(mesh.positions[b + 2]),
            )
        };
        let mut tris = Vec::with_capacity(mesh.indices.len() / 3);
        let mut area = 0.0;
        for t in mesh.indices.chunks_exact(3) {
            let pts = [pt(t[0]), pt(t[1]), pt(t[2])];
            area += 0.5 * (pts[1] - pts[0]).cross(&(pts[2] - pts[0])).norm();
            tris.push(pts);
        }
        (tris.len(), unpaired(&tris), area)
    };
    let (ctrl_tris, ctrl_open, ctrl_area) = inspect(false);
    let (col_tris, col_open, col_area) = inspect(true);
    assert_eq!(ctrl_open, 0, "4-vertex oblique wall control must stay closed");
    assert_eq!(col_open, 0, "5-vertex collinear oblique wall must stay closed");
    assert!(col_tris > 16 && ctrl_tris > 16, "doorway must cut the wall");
    assert!(
        close(col_area, ctrl_area, 1e-4),
        "collinear wall area {col_area} vs 4-vertex control {ctrl_area}"
    );
}
