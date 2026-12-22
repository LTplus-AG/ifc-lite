// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A small part of an element must survive openings that do not reach it
//! (#14427). The host is a 4000 x 200 x 3000 mm box. The part is a 256-gon
//! fan (open), or a 1 mm deep closed prism, 500 mm beside it in the same
//! representation item. It sits at the origin, where f32 resolves its rim.

use ifc_lite_processing::process_geometry;
use nalgebra::Vector3;
use std::collections::HashMap;
use std::f64::consts::{PI, TAU};
use std::fmt::Write;
use std::sync::Mutex;

const BOX: &str = include_str!("fixtures/sliver-corner-box.ifc");
const N: usize = 256;
const SOLID: f64 = 2. * (4000. * 200. + 4000. * 3000. + 200. * 3000.);

/// `opening` is the x at which a 1000 x 300 x 1000 mm cutter starts, in mm.
/// It passes through the full depth of the box and of the part.
fn model(radius: f64, closed: bool, opening: Option<f64>) -> String {
    let mut text = BOX
        .split_once("#101=")
        .unwrap()
        .0
        .replace("'Brep',(#129)", "'SurfaceModel',(#18)");
    let mut points: Vec<[f64; 3]> = Vec::new();
    for z in [-1500., 1500.] {
        for [x, y] in [[500., 0.], [4500., 0.], [4500., 200.], [500., 200.]] {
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
    let base = points.len();
    let depths: &[f64] = if closed { &[0., 1.] } else { &[0.] };
    for &y in depths {
        points.push([0., y, 0.]);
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
    for (i, [x, y, z]) in points.iter().enumerate() {
        writeln!(
            text,
            "#{}=IFCCARTESIANPOINT(({x:.9},{y:.9},{z:.9}));",
            1000 + i
        )
        .unwrap();
    }
    let mut refs = Vec::new();
    for (i, face) in faces.iter().enumerate() {
        let id = 5000 + 3 * i;
        let ring: Vec<_> = face.iter().map(|p| format!("#{}", 1000 + p)).collect();
        writeln!(text, "#{id}=IFCPOLYLOOP(({}));", ring.join(",")).unwrap();
        writeln!(text, "#{}=IFCFACEOUTERBOUND(#{id},.T.);", id + 1).unwrap();
        writeln!(text, "#{}=IFCFACE((#{}));", id + 2, id + 1).unwrap();
        refs.push(format!("#{}", id + 2));
    }
    writeln!(text, "#17=IFCOPENSHELL(({}));", refs.join(",")).unwrap();
    writeln!(text, "#18=IFCSHELLBASEDSURFACEMODEL((#17));").unwrap();
    if let Some(start) = opening {
        writeln!(
            text,
            "#20=IFCCARTESIANPOINT(({:.6},-50.,0.));
#21=IFCDIRECTION((0.,1.,0.));
#22=IFCAXIS2PLACEMENT3D(#20,#21,#3);
#23=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1000.,1000.);
#24=IFCEXTRUDEDAREASOLID(#23,#22,#2,300.);
#25=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#24));
#26=IFCPRODUCTDEFINITIONSHAPE($,$,(#25));
#27=IFCOPENINGELEMENT('0SmallPartOpening00001',$,'Opening',$,$,#12,#26,$,.OPENING.);
#28=IFCRELVOIDSELEMENT('0SmallPartVoids0000001',$,$,$,#15,#27);",
            start + 500.
        )
        .unwrap();
    }
    text.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    text
}

#[derive(Debug)]
struct Measured {
    /// The small part: triangles, area (mm²), box (mm) and unpaired edges.
    faces: usize,
    area: f64,
    min: Vector3<f64>,
    max: Vector3<f64>,
    open: usize,
    /// The box: area (mm²) and unpaired edges.
    host: f64,
    host_open: usize,
    /// Openings cut by the prism route. Always 0 without `observability`.
    prism: u64,
}

/// Directed edges without an opposite, by exact position.
fn unpaired(triangles: &[[Vector3<f64>; 3]]) -> usize {
    let key = |v: &Vector3<f64>| [v.x, v.y, v.z].map(|c| (c + 0.).to_bits());
    let mut uses: HashMap<_, i32> = HashMap::new();
    for t in triangles {
        for i in 0..3 {
            let (a, b) = (key(&t[i]), key(&t[(i + 1) % 3]));
            *uses.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
        }
    }
    uses.values().map(|n| n.unsigned_abs() as usize).sum()
}

fn measure(ifc: &str) -> Measured {
    // The prism counters are process-global.
    static SERIAL: Mutex<()> = Mutex::new(());
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let _ = ifc_lite_geometry::take_prism_stats();
    let (mut part, mut host) = (Vec::new(), Vec::new());
    // The opening is emitted as a mesh of its own. Only the element counts.
    for mesh in process_geometry(ifc)
        .meshes
        .iter()
        .filter(|m| m.express_id == 15)
    {
        for t in mesh.indices.chunks_exact(3) {
            let p: [Vector3<f64>; 3] = std::array::from_fn(|i| {
                let s = 3 * t[i] as usize;
                Vector3::from_fn(|k, _| mesh.origin[k] + mesh.positions[s + k] as f64) * 1e3
            });
            let side = if p.iter().all(|v| v.x < 250.) {
                &mut part
            } else {
                &mut host
            };
            side.push(p);
        }
    }
    let area = |triangles: &[[Vector3<f64>; 3]]| -> f64 {
        triangles
            .iter()
            .map(|p| (p[1] - p[0]).cross(&(p[2] - p[0])).norm() / 2.)
            .sum()
    };
    let corners = || part.iter().flatten();
    Measured {
        faces: part.len(),
        area: area(&part),
        min: corners().fold(Vector3::repeat(f64::INFINITY), |m, v| m.inf(v)),
        max: corners().fold(Vector3::repeat(f64::NEG_INFINITY), |m, v| m.sup(v)),
        open: unpaired(&part),
        host: area(&host),
        host_open: unpaired(&host),
        prism: ifc_lite_geometry::take_prism_stats().1,
    }
}

fn close(actual: f64, expected: f64, tolerance: f64) -> bool {
    (actual - expected).abs() <= expected * tolerance
}

/// An untouched part passes through whole, so besides its area, box and
/// closedness its face count is exact here too.
#[test]
fn a_small_part_no_opening_reaches_is_retained_14427() {
    let mut failures = Vec::new();
    for radius in [0.5, 1.] {
        for closed in [false, true] {
            let uncut = measure(&model(radius, closed, None));
            println!("r={radius} closed={closed} uncut: {uncut:?}");
            let expected = if closed { (4 * N, 0) } else { (N, N) };
            assert_eq!(
                (uncut.faces, uncut.open),
                expected,
                "uncut control, r={radius}"
            );
            assert!(close(uncut.host, SOLID, 1e-5), "uncut control: {uncut:?}");
            for (name, start, host) in [
                ("cuts the box only", 2000., SOLID - 2e6 + 8e5),
                ("reaches nothing", 8000., SOLID),
                // The cutter's side plane passes through one rim vertex. It
                // notches the box's near end by 500 mm plus the radius.
                ("touches the part", radius, SOLID - 1600. * (500. + radius)),
                // 50 µm short of the rim.
                (
                    "just misses the part",
                    radius + 0.05,
                    SOLID - 1600. * (500.05 + radius),
                ),
            ] {
                let cut = measure(&model(radius, closed, Some(start)));
                println!("r={radius} closed={closed} {name}: {cut:?}");
                if closed && cut.host_open > uncut.host_open {
                    println!("  box left with {} unpaired edges", cut.host_open);
                }
                if cfg!(feature = "observability") && closed && name == "cuts the box only" {
                    assert_eq!(cut.prism, 1, "this case must exercise the prism route");
                }
                let mut wrong = Vec::new();
                if !close(cut.area, uncut.area, 0.001) {
                    wrong.push(format!("area {:.6} of {:.6} mm²", cut.area, uncut.area));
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
                    wrong.push(format!("host {:.1} of {host:.1} mm²", cut.host));
                }
                if !wrong.is_empty() {
                    failures.push(format!(
                        "r={radius} closed={closed} {name}: {}",
                        wrong.join("; ")
                    ));
                }
            }
        }
    }
    assert!(failures.is_empty(), "\n{}", failures.join("\n"));
}

/// The opening removes the part of the polygon beyond x = `d`: well into it,
/// and only 0.25 mm. A cut may merge or split faces and move a vertex within
/// its 0.1 mm cell, so only the area and the extent are checked.
#[test]
fn a_part_the_opening_reaches_is_cut_14427() {
    for d in [1.5, 4.75] {
        for closed in [false, true] {
            check_reached(d, closed);
        }
    }
}

fn check_reached(d: f64, closed: bool) {
    let radius = 5.;
    let half_angle = f64::acos(d / radius);
    let half_chord = f64::sqrt(radius * radius - d * d);
    let cap = PI * radius * radius - (radius * radius * half_angle - d * half_chord);
    let cut = measure(&model(radius, closed, Some(d)));
    println!("reached, d={d} closed={closed}: {cut:?}");
    let expected = if closed {
        // Two caps, the remaining rim and the new section, 1 mm deep.
        2. * cap + 2. * radius * (PI - half_angle) + 2. * half_chord
    } else {
        cap
    };
    assert!(
        close(cut.area, expected, 0.01),
        "d={d} closed={closed}: {cut:?}, expected {expected:.4} mm²"
    );
    assert!(
        (cut.min.x + radius).abs() < 0.11 && (cut.max.x - d).abs() < 0.11,
        "d={d} closed={closed}: {cut:?}"
    );
    assert!(
        close(cut.host, SOLID - 1600. * (500. + d), 1e-5),
        "d={d} closed={closed}: {cut:?}"
    );
}
