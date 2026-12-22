// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_processing::process_geometry;
use nalgebra::Vector3;
use std::collections::HashSet;
use std::fmt::Write;

const BOX: &str = include_str!("fixtures/sliver-corner-box.ifc");

fn triangles(ifc: &str) -> Vec<[Vector3<f64>; 3]> {
    let result = process_geometry(ifc);
    assert_eq!(result.meshes.len(), 1);
    let mesh = &result.meshes[0];
    mesh.indices
        .chunks_exact(3)
        .map(|t| {
            std::array::from_fn(|i| {
                let start = 3 * t[i] as usize;
                Vector3::from_column_slice(&mesh.positions[start..start + 3]).cast::<f64>()
            })
        })
        .collect()
}

#[test]
fn paired_edges_and_real_corner_survive_loop_rotation_14343() {
    let top = ["#105", "#106", "#107", "#108", "#109"];
    let end = ["#102", "#103", "#108", "#107", "#106"];
    for i in 0..5 {
        for j in 0..5 {
            let mut a = top;
            let mut b = end;
            a.rotate_left(i);
            b.rotate_left(j);
            let source = BOX
                .replace(&top.join(","), &a.join(","))
                .replace(&end.join(","), &b.join(","));
            let faces = triangles(&source);
            let mut edges = HashSet::new();
            let mut volume = 0.;
            let mut corner = false;
            let mut subdivision = false;
            for [a, b, c] in &faces {
                assert!((b - a).cross(&(c - a)).norm() > 0.);
                volume += a.dot(&b.cross(c)) / 6.;
                for (u, v) in [(a, b), (b, c), (c, a)] {
                    corner |= (u.x - 3.8).abs() < 1e-6 && u.y == 0. && (u.z - 0.145).abs() < 1e-7;
                    subdivision |= (u.x - 3.8).abs() < 1e-6
                        && (u.y - 7e-7).abs() < 1e-12
                        && (u.z - 0.145).abs() < 1e-7;
                    assert!(edges.insert((u.map(f64::to_bits), v.map(f64::to_bits))));
                }
            }
            let open = edges
                .iter()
                .filter(|(u, v)| !edges.contains(&(*v, *u)))
                .count();
            assert_eq!((faces.len(), open), (14, 0), "rotations {i}, {j}");
            assert!(corner && subdivision);
            assert!((volume - 3.8 * 0.045 * 0.145).abs() < 1e-8, "{volume}");
        }
    }
}

// #14344, reporter's open shell, in millimetres. Keep the neighbouring
// square fixed while varying the fan, so mesh-wide scale cannot explain it.
fn disc(radius: f64) -> String {
    let mut text = BOX
        .split_once("#101=")
        .unwrap()
        .0
        .replace("'Brep',(#129)", "'SurfaceModel',(#18)");
    let mut points = vec![(0., 0.), (10., 0.), (10., 10.), (0., 10.), (15., 5.)];
    for k in 0..256 {
        let angle = std::f64::consts::TAU * k as f64 / 256.;
        points.push((15. + radius * angle.cos(), 5. + radius * angle.sin()));
    }
    for (i, (x, y)) in points.iter().enumerate() {
        writeln!(text, "#{}=IFCCARTESIANPOINT(({x:.9},{y:.9},0.));", 101 + i).unwrap();
    }
    let mut faces = Vec::new();
    let fan = (0..256).map(|k| [105, 106 + k, 106 + (k + 1) % 256]);
    for (i, [a, b, c]) in [[101, 102, 103], [101, 103, 104]]
        .into_iter()
        .chain(fan)
        .enumerate()
    {
        let id = 400 + 3 * i;
        writeln!(text, "#{id}=IFCPOLYLOOP((#{a},#{b},#{c}));").unwrap();
        writeln!(text, "#{}=IFCFACEOUTERBOUND(#{id},.T.);", id + 1).unwrap();
        writeln!(text, "#{}=IFCFACE((#{}));", id + 2, id + 1).unwrap();
        faces.push(format!("#{}", id + 2));
    }
    writeln!(text,"#17=IFCOPENSHELL(({}));\n#18=IFCSHELLBASEDSURFACEMODEL((#17));\nENDSEC;\nEND-ISO-10303-21;",faces.join(",")).unwrap();
    text
}

#[test]
fn disc_and_square_keep_their_area_14344() {
    for r in [12.7, 0.5, 0.05] {
        let faces = triangles(&disc(r));
        assert_eq!(faces.len(), 258, "radius {r}");
        let mut areas: Vec<_> = faces
            .iter()
            .map(|[a, b, c]| (b - a).cross(&(c - a)).norm() * 500_000.)
            .collect();
        areas.sort_by(f64::total_cmp);
        let sector = r * r * (std::f64::consts::TAU / 256.).sin() / 2.;
        assert!(areas[..256]
            .iter()
            .all(|a| (a - sector).abs() < sector * 0.003));
        assert!(areas[256..].iter().all(|a| (a - 50.).abs() < 0.0001));
        assert!((areas.iter().sum::<f64>() - 100. - 256. * sector).abs() < 0.0002);
    }
}
