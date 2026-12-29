// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15467: a wall trimmed under a 5 % slope across its thickness, with a bay
//! that overlaps the trim. The union of the two openings was cut as a straight
//! prism over both ends of the slope, so the wall lost its sloped top.

mod voids_common;

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use ifc_lite_testkit::mesh::{open_edges, signed_volume, Key};
use ifc_lite_testkit::step::step_file;
use voids_common::production::{build_void_index_like_production, fold_origin};

const WALL: u32 = 50;
const THICKNESS: f64 = 0.3;

/// An opening between two planes `y`, `x` wide. Its underside has one height
/// at each of the two planes, its top is level.
struct Opening {
    x: [f64; 2],
    y: [f64; 2],
    bottom: [f64; 2],
    top: f64,
}

impl Opening {
    /// The opening as an `IfcFacetedBrep` that voids the wall.
    fn step(&self, id: u32) -> Vec<String> {
        let ([x0, x1], [y0, y1], [z0, z1], top) = (self.x, self.y, self.bottom, self.top);
        let corners = [
            [x0, y0, z0], [x1, y0, z0], [x1, y1, z1], [x0, y1, z1],
            [x0, y0, top], [x1, y0, top], [x1, y1, top], [x0, y1, top],
        ];
        let faces = [[3, 2, 1, 0], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
        let mut lines = Vec::new();
        for (i, [x, y, z]) in (0u32..).zip(corners) {
            lines.push(format!("#{}=IFCCARTESIANPOINT(({x:?},{y:?},{z:?}));", id + 10 + i));
        }
        for (i, face) in (0u32..).zip(faces) {
            let [a, b, c, d] = face.map(|corner| id + 10 + corner);
            let (ring, bound) = (id + 20 + i, id + 30 + i);
            lines.push(format!("#{ring}=IFCPOLYLOOP((#{a},#{b},#{c},#{d}));"));
            lines.push(format!("#{bound}=IFCFACEOUTERBOUND(#{ring},.T.);"));
            lines.push(format!("#{}=IFCFACE((#{bound}));", id + 40 + i));
        }
        let shell = [40, 41, 42, 43, 44, 45].map(|k| format!("#{}", id + k)).join(",");
        let [shell_id, brep, shape, product, rel] = [1, 2, 3, 4, 5].map(|k| id + k);
        lines.extend([
            format!("#{shell_id}=IFCCLOSEDSHELL(({shell}));"),
            format!("#{brep}=IFCFACETEDBREP(#{shell_id});"),
            format!("#{shape}=IFCSHAPEREPRESENTATION(#6,'Body','Brep',(#{brep}));"),
            format!("#{product}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{shape}));"),
            format!("#{id}=IFCOPENINGELEMENT('{id:022}',$,'Opening',$,$,#5,#{product},$,$);"),
            format!("#{rel}=IFCRELVOIDSELEMENT('{rel:022}',$,$,$,#{WALL},#{id});"),
        ]);
        lines
    }
}

/// A 3 x 0.3 x 3 m wall cut by `openings`, in world coordinates (m).
fn cut_wall(openings: &[Opening], local_frame: bool) -> Mesh {
    let mut lines: Vec<String> = [
        "#1=IFCCARTESIANPOINT((0.,0.,0.));",
        "#2=IFCDIRECTION((0.,0.,1.));",
        "#3=IFCDIRECTION((1.,0.,0.));",
        "#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);",
        "#5=IFCLOCALPLACEMENT($,#4);",
        "#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);",
        "#10=IFCCARTESIANPOINT((0.,0.));",
        "#11=IFCCARTESIANPOINT((3.,0.));",
        "#12=IFCCARTESIANPOINT((3.,0.3));",
        "#13=IFCCARTESIANPOINT((0.,0.3));",
        "#19=IFCPOLYLINE((#10,#11,#12,#13,#10));",
        "#20=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#19);",
        "#30=IFCEXTRUDEDAREASOLID(#20,#4,#2,3.);",
        "#31=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#30));",
        "#32=IFCPRODUCTDEFINITIONSHAPE($,$,(#31));",
        "#50=IFCWALL('0000000000000000000050',$,'Host',$,$,#5,#32,$,$);",
    ]
    .map(String::from)
    .to_vec();
    for (id, opening) in (1000u32..).step_by(1000).zip(openings) {
        lines.extend(opening.step(id));
    }
    let content = step_file("IFC4", &lines);
    let voids = build_void_index_like_production(&content);
    assert_eq!(voids.get(&WALL).map(Vec::len), Some(openings.len()));
    let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
    let wall = decoder.decode_by_id(WALL).expect("decode the wall");
    let mut mesh = GeometryRouter::with_scale_and_local_frame(1.0, local_frame)
        .process_element_with_voids(&wall, &mut decoder, &voids)
        .expect("cut the wall");
    fold_origin(&mut mesh);
    assert_eq!(open_edges(&mesh.positions, &mesh.indices, Key::Grid(1.0e-3)), 0, "torn wall, local frame {local_frame}");
    mesh
}

/// The height of the wall on its face at `y`, left and right of the bay.
fn tops(mesh: &Mesh, y: f64) -> [f64; 2] {
    let mut tops = [f64::NEG_INFINITY; 2];
    for &corner in &mesh.indices {
        let p = &mesh.positions[corner as usize * 3..][..3];
        let [px, py, pz] = [p[0], p[1], p[2]].map(f64::from);
        if (py - y).abs() < 1.0e-4 {
            let side = usize::from(px > 1.5);
            tops[side] = tops[side].max(pz);
        }
    }
    tops
}

/// The wall's volume when it is trimmed from `height` (its mean over the
/// thickness) upwards and a 1 m wide bay runs down from there to 1 m.
fn assert_volume(mesh: &Mesh, height: f64, case: &str) {
    let expected = (3.0 * height - (height - 1.0)) * THICKNESS;
    let volume = signed_volume(&mesh.positions, &mesh.indices);
    assert!((volume - expected).abs() < 5.0e-4, "{case}: {volume:.6} m3, authored {expected:.6} m3");
}

/// Both openings run past the wall on every side, so nothing but the cut
/// itself can change the slope.
#[test]
fn a_trim_overlapped_by_a_bay_keeps_its_slope() {
    let slope = |y: f64| 2.0 + 0.05 * y;
    let y = [-0.1, 0.4];
    for falling in [false, true] {
        let height = |y: f64| slope(if falling { THICKNESS - y } else { y });
        let openings = [
            Opening { x: [-0.1, 3.1], y, bottom: y.map(height), top: 3.1 },
            Opening { x: [1.0, 2.0], y, bottom: [1.0; 2], top: 2.5 },
        ];
        for local_frame in [true, false] {
            let case = format!("falling {falling}, local frame {local_frame}");
            let mesh = cut_wall(&openings, local_frame);
            assert_volume(&mesh, 2.0075, &case);
            for y in [0.0, THICKNESS] {
                let (tops, authored) = (tops(&mesh, y), height(y));
                assert!(tops.iter().all(|z| (z - authored).abs() < 1.0e-4), "{case}: tops {tops:?} m at y = {y}, authored {authored}");
            }
        }
    }
}

/// The file of the report: both openings end flush with the wall's faces.
#[test]
fn a_flush_trim_overlapped_by_a_bay_keeps_its_slope() {
    let y = [0.0, THICKNESS];
    let bottom = [2.0, 2.015];
    let openings = [
        Opening { x: [0.0, 3.0], y, bottom, top: 3.0 },
        Opening { x: [1.0, 2.0], y, bottom: [1.0; 2], top: 2.5 },
    ];
    for local_frame in [true, false] {
        let mesh = cut_wall(&openings, local_frame);
        assert_volume(&mesh, 2.0075, &format!("local frame {local_frame}"));
        for (y, authored) in y.into_iter().zip(bottom) {
            let tops = tops(&mesh, y);
            assert!(tops.iter().all(|z| (z - authored).abs() < 1.0e-4), "local frame {local_frame}: tops {tops:?} m at y = {y}, authored {authored}");
        }
    }
}

/// Control: the same two openings without a slope are still cut as one.
#[test]
fn a_level_trim_overlapped_by_a_bay_stays_level() {
    for (x, y, top) in [([-0.1, 3.1], [-0.1, 0.4], 3.1), ([0.0, 3.0], [0.0, THICKNESS], 3.0)] {
        let openings = [
            Opening { x, y, bottom: [2.0; 2], top },
            Opening { x: [1.0, 2.0], y, bottom: [1.0; 2], top: 2.5 },
        ];
        for local_frame in [true, false] {
            let case = format!("y {y:?}, local frame {local_frame}");
            let mesh = cut_wall(&openings, local_frame);
            assert_volume(&mesh, 2.0, &case);
            for y in [0.0, THICKNESS] {
                let tops = tops(&mesh, y);
                assert!(tops.iter().all(|z| (z - 2.0).abs() < 1.0e-4), "{case}: tops {tops:?} m at y = {y}");
            }
        }
    }
}
