// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A small part beside an opening must be closed far from the origin too
//! (#14427): f32 flattens its faces where the element is placed, after a cut
//! in a root frame, and where the cut cache moves one element's cut onto an
//! equal one. Three equal elements, so that the cache takes them.

use ifc_lite_geometry::cut_cache_set_enabled_override;
use ifc_lite_processing::process_geometry;
use nalgebra::Vector3;
use std::collections::HashMap;
use std::f64::consts::TAU;
use std::fmt::Write;
use std::sync::Mutex;

/// The cache switch is process-global.
static SWITCH: Mutex<()> = Mutex::new(());
const BOX: &str = include_str!("fixtures/sliver-corner-box.ifc");

/// A closed prism as points and faces: `ring` in the xz plane, extruded by
/// `depth` along y, its caps fans about their middle, in mm.
fn prism(ring: &[[f64; 2]], depth: f64) -> (Vec<[f64; 3]>, Vec<Vec<usize>>) {
    let n = ring.len();
    let middle = [0, 1].map(|k| ring.iter().map(|p| p[k]).sum::<f64>() / n as f64);
    let mut points = Vec::new();
    for y in [0., depth] {
        points.push([middle[0], y, middle[1]]);
        points.extend(ring.iter().map(|[x, z]| [*x, y, *z]));
    }
    let at = |cap: usize, k: usize| cap * (n + 1) + 1 + k % n;
    let mut faces = Vec::new();
    for k in 0..n {
        faces.push(vec![0, at(0, k), at(0, k + 1)]);
        faces.push(vec![n + 1, at(1, k + 1), at(1, k)]);
        faces.push(vec![at(0, k), at(1, k), at(1, k + 1), at(0, k + 1)]);
    }
    (points, faces)
}

/// Three equal elements, each a wall with an opening and the small part beside
/// it, placed at `places` (mm).
fn model(radius: f64, site: bool, root: [f64; 3], places: [[f64; 3]; 3]) -> String {
    let mut text = BOX.split_once("#11=").unwrap().0.to_string();
    writeln!(text, "#80=IFCCARTESIANPOINT(({:?},{:?},{:?}));\n#81=IFCAXIS2PLACEMENT3D(#80,#2,#3);\n#82=IFCLOCALPLACEMENT($,#81);", root[0], root[1], root[2]).unwrap();
    if site {
        text += "#83=IFCSITE('0SmallPartSite00000001',$,'S',$,$,#82,$,$,.ELEMENT.,$,$,$,$,$);\n";
    }
    for (k, [x, y, z]) in places.into_iter().enumerate() {
        let n = |i: usize| 10_000 * (k + 1) + i;
        let mut faces = Vec::new();
        let mut next = 100;
        let round: Vec<_> = (0..256)
            .map(|k| TAU * f64::from(k) / 256.)
            .map(|a| [radius * a.cos(), radius * a.sin()])
            .collect();
        let wall = [
            [500., -1500.],
            [4500., -1500.],
            [4500., 1500.],
            [500., 1500.],
        ];
        for (points, rings) in [prism(&wall, 200.), prism(&round, 1.)] {
            let first = next;
            for [x, y, z] in &points {
                writeln!(text, "#{}=IFCCARTESIANPOINT(({x:?},{y:?},{z:?}));", n(next)).unwrap();
                next += 1;
            }
            for ring in rings {
                let ring: Vec<_> = ring.iter().map(|p| format!("#{}", n(first + p))).collect();
                writeln!(text, "#{}=IFCPOLYLOOP(({}));", n(next), ring.join(",")).unwrap();
                writeln!(
                    text,
                    "#{}=IFCFACEOUTERBOUND(#{},.T.);",
                    n(next + 1),
                    n(next)
                )
                .unwrap();
                writeln!(text, "#{}=IFCFACE((#{}));", n(next + 2), n(next + 1)).unwrap();
                faces.push(format!("#{}", n(next + 2)));
                next += 3;
            }
        }
        write!(
            text,
            "#{}=IFCCARTESIANPOINT(({x:?},{y:?},{z:?}));
#{}=IFCAXIS2PLACEMENT3D(#{},#2,#3);
#{}=IFCLOCALPLACEMENT(#82,#{});
#{}=IFCOPENSHELL(({}));
#{}=IFCSHELLBASEDSURFACEMODEL((#{}));
#{}=IFCSHAPEREPRESENTATION(#5,'Body','SurfaceModel',(#{}));
#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));
#{}=IFCWALL('0SmallPartWall{k:09}',$,'W',$,$,#{},#{},$,$);
#{}=IFCCARTESIANPOINT((2500.,-50.,0.));
#{}=IFCDIRECTION((0.,1.,0.));
#{}=IFCAXIS2PLACEMENT3D(#{},#{},#3);
#{}=IFCLOCALPLACEMENT(#{},#{});
#{}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1000.,1000.);
#{}=IFCEXTRUDEDAREASOLID(#{},$,#2,300.);
#{}=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#{}));
#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));
#{}=IFCOPENINGELEMENT('0SmallPartOpen{k:09}',$,'O',$,$,#{},#{},$,.OPENING.);
#{}=IFCRELVOIDSELEMENT('0SmallPartVoid{k:09}',$,$,$,#{},#{});
",
            n(1),
            n(2),
            n(1),
            n(3),
            n(2),
            n(4),
            faces.join(","),
            n(5),
            n(4),
            n(6),
            n(5),
            n(7),
            n(6),
            n(8),
            n(3),
            n(7),
            n(10),
            n(11),
            n(12),
            n(10),
            n(11),
            n(13),
            n(3),
            n(12),
            n(14),
            n(15),
            n(14),
            n(16),
            n(15),
            n(17),
            n(16),
            n(18),
            n(13),
            n(17),
            n(19),
            n(8),
            n(18),
        )
        .unwrap();
    }
    text + "ENDSEC;\nEND-ISO-10303-21;\n"
}

#[derive(Debug, PartialEq)]
struct Part {
    /// In mm².
    area: f64,
    /// Directed edges without an opposite, by exact position.
    open: usize,
    /// Triangles with all three points on one line.
    flat: usize,
}

/// The small part of each of the three elements.
fn small_parts(ifc: &str, cache: bool) -> [Part; 3] {
    cut_cache_set_enabled_override(Some(cache));
    let meshes = process_geometry(ifc).meshes;
    cut_cache_set_enabled_override(None);
    [1, 2, 3].map(|k| {
        let mut uses: HashMap<_, i32> = HashMap::new();
        let (mut area, mut flat) = (0., 0);
        for mesh in meshes.iter().filter(|m| m.express_id == 10_000 * k + 8) {
            let at = |i: u32| {
                [0, 1, 2].map(|c| mesh.origin[c] + f64::from(mesh.positions[3 * i as usize + c]))
            };
            // The wall is 500 mm to one side of the part.
            let left = (0..mesh.positions.len() as u32 / 3)
                .map(|i| at(i)[0])
                .fold(f64::INFINITY, f64::min);
            for t in mesh.indices.chunks_exact(3) {
                let p = [at(t[0]), at(t[1]), at(t[2])];
                if p.iter().any(|v| v[0] > left + 0.25) {
                    continue;
                }
                let [u, v] = [1, 2].map(|i| Vector3::from(p[i]) - Vector3::from(p[0]));
                let across = u.cross(&v).norm();
                area += across / 2. * 1e6;
                flat += usize::from(across == 0.);
                let key = p.map(|v| v.map(|c| (c + 0.).to_bits()));
                for i in 0..3 {
                    let (a, b) = (key[i], key[(i + 1) % 3]);
                    *uses.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
                }
            }
        }
        Part {
            area,
            flat,
            open: uses.values().map(|n| n.unsigned_abs() as usize).sum(),
        }
    })
}

/// The part is closed and has no flat face wherever its element stands: moved
/// by its own placement, a site or another root, from the cut cache and
/// without it. Its area is the authored one, up to f32 rounding: at 700 m that
/// is 61 µm, on a part as small as 0.4 mm.
#[test]
fn a_small_part_is_closed_far_from_the_origin_14427() {
    let _switch = SWITCH.lock().unwrap_or_else(|e| e.into_inner());
    let mut wrong = Vec::new();
    for radius in [0.2, 0.5, 1.] {
        let authored = TAU * radius * (radius + 1.);
        for (site, root) in [
            (false, [0.; 3]),
            (false, [600e3, 0., 700e3]),
            (true, [600e3, 0., 700e3]),
            (true, [100e3, 200e3, 150e3]),
        ] {
            for far in [
                [0., 5e3, 0.],
                [600e3, 0., 0.],
                [600e3, 0., 600e3],
                [300e3, 1., 250e3],
            ] {
                let ifc = model(radius, site, root, [[0.; 3], [10e3, 5e3, 0.], far]);
                for cache in [false, true] {
                    let parts = small_parts(&ifc, cache);
                    let right = |part: &Part| {
                        (part.open, part.flat) == (0, 0)
                            && (0.9..1.4).contains(&(part.area / authored))
                    };
                    if !parts.iter().all(right) {
                        wrong.push(format!(
                            "r={radius} site={site} root={root:?} far={far:?} cache={cache}: {parts:?}, authored {authored:.3}"
                        ));
                    }
                }
            }
        }
    }
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}
