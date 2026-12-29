// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14855: a recess turned by up to 0.057° against its extruded wall was cut
//! parallel to the wall. The wall is 4 x 0.2 x 3 m. The recess is 50 mm deep in
//! the middle and turned about its own centre, which lies on the wall's face.
//! Further down, recesses that end on the wall's faces and leave a skin of
//! about a millimetre to each other or to the far face.

mod voids_common;

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{GeometryRouter, Mesh, RouterConfig};
use voids_common::production::build_void_index_like_production;

const DEPTH: f64 = 0.05;
const MIDDLE: f64 = 2.0;
/// Over the 0.10 mm of #14843, under the smallest error asserted here.
const ALLOWED: f64 = 1.5e-4;

/// A box `width` wide, 1 m high and `length` long, turned about its own centre
/// at (2, `y`, 1.5).
#[derive(Clone, Copy)]
struct Recess {
    width: f64,
    y: f64,
    length: f64,
    degrees: f64,
}

fn model(recesses: &[Recess]) -> String {
    let mut text = String::from(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0SlightTurn00000000001',$,'P',$,$,$,$,(#10),#7);\n#7=IFCUNITASSIGNMENT((#8));\n\
         #8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);\n\
         #11=IFCAXIS2PLACEMENT3D(#12,$,$);\n#12=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);\n\
         #14=IFCDIRECTION((0.,0.,1.));\n#23=IFCLOCALPLACEMENT($,#11);\n\
         #60=IFCCARTESIANPOINT((2.,0.1));\n#61=IFCAXIS2PLACEMENT2D(#60,$);\n\
         #62=IFCRECTANGLEPROFILEDEF(.AREA.,$,#61,4.,0.2);\n#63=IFCEXTRUDEDAREASOLID(#62,#11,#14,3.);\n\
         #50=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#63));\n#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));\n\
         #100=IFCWALL('0SlightTurn00000000002',$,'Wall',$,$,#23,#51,$,$);\n\
         #120=IFCCARTESIANPOINT((0.,0.));\n#121=IFCAXIS2PLACEMENT2D(#120,$);\n",
    );
    for (n, recess) in recesses.iter().enumerate() {
        let (sin, cos) = recess.degrees.to_radians().sin_cos();
        // The extrusion starts half its length before the centre and runs along (-sin, cos).
        let half = recess.length / 2.0;
        text += &format!(
            "#{id}0=IFCCARTESIANPOINT(({x:?},{y:?},1.5));\n#{id}1=IFCDIRECTION(({across:?},{cos:?},0.));\n\
             #{id}2=IFCDIRECTION(({cos:?},{sin:?},0.));\n#{id}3=IFCAXIS2PLACEMENT3D(#{id}0,#{id}1,#{id}2);\n\
             #{id}4=IFCLOCALPLACEMENT(#23,#{id}3);\n\
             #{id}5=IFCRECTANGLEPROFILEDEF(.AREA.,$,#121,{width:?},1.);\n\
             #{id}6=IFCEXTRUDEDAREASOLID(#{id}5,#11,#14,{length:?});\n\
             #{id}7=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#{id}6));\n\
             #{id}8=IFCPRODUCTDEFINITIONSHAPE($,$,(#{id}7));\n\
             #{id}9=IFCOPENINGELEMENT('0SlightTurn0000000{id}0',$,'Recess',$,$,#{id}4,#{id}8,$,.RECESS.);\n\
             #1{id}9=IFCRELVOIDSELEMENT('0SlightTurn0000001{id}0',$,$,$,#100,#{id}9);\n",
            id = 200 + n, x = MIDDLE + half * sin, y = recess.y - half * cos, across = -sin,
            width = recess.width, length = recess.length,
        );
    }
    text + "ENDSEC;\nEND-ISO-10303-21;\n"
}

/// The same wall as twelve triangles, which no parametric cut can take.
fn triangulated(content: &str) -> String {
    let points = [(0, 0), (4, 0), (4, 1), (0, 1)].map(|(x, y)| format!("({x}.,{:?}", f64::from(y) * 0.2));
    let ring = |z: &str| points.iter().map(|p| format!("{p},{z})")).collect::<Vec<_>>().join(",");
    let set = format!(
        "#62=IFCCARTESIANPOINTLIST3D(({},{}));\n#63=IFCTRIANGULATEDFACESET(#62,$,.T.,((1,3,2),(1,4,3),(5,6,7),(5,7,8),\
         (1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,4,8),(3,8,7),(4,1,5),(4,5,8)),$);",
        ring("0."), ring("3.")
    );
    let (head, rest) = content.split_once("#62=").expect("the profile");
    let (_, rest) = rest.split_once("#14,3.);").expect("the extrusion");
    format!("{head}{set}{rest}").replacen("'SweptSolid',(#63)", "'Tessellation',(#63)", 1)
}

fn cut(content: &str, local_frame: bool) -> Mesh {
    let voids = build_void_index_like_production(content);
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let host = decoder.decode_by_id(100).unwrap();
    let router =
        GeometryRouter::from_config(RouterConfig { local_frame: Some(local_frame), ..RouterConfig::default() });
    router.process_element_with_voids(&host, &mut decoder, &voids).expect("the wall meshes")
}

/// `(x, depth)` of every corner on the recess floor.
fn floor(mesh: &Mesh) -> Vec<(f64, f64)> {
    mesh.positions
        .chunks_exact(3)
        .map(|p| (mesh.origin[0] + f64::from(p[0]), mesh.origin[1] + f64::from(p[1])))
        .filter(|(_, y)| (0.03..0.07).contains(y))
        .collect()
}

#[test]
fn the_floor_follows_a_slight_turn_of_the_recess() {
    let mut failures = Vec::new();
    for width in [1.0, 3.0] {
        for turn in [0.0, 0.02, 0.03, 0.05, 0.057, 0.058, 0.1] {
            for degrees in if turn == 0.0 { vec![0.0] } else { vec![turn, -turn] } {
                for local_frame in [false, true] {
                    let floor = floor(&cut(&model(&[Recess { width, y: 0.0, length: 2.0 * DEPTH, degrees }]), local_frame));
                    let (sin, cos) = f64::to_radians(degrees).sin_cos();
                    let depth = |x: f64| DEPTH / cos + (x - MIDDLE) * sin / cos;
                    let ends = [-0.5, 0.5].map(|side| MIDDLE + side * width);
                    let reached = ends.iter().all(|end| floor.iter().any(|(x, _)| (x - end).abs() < 1.0e-3));
                    let worst = floor.iter().map(|&(x, y)| y - depth(x)).fold(0.0, |a: f64, b| {
                        if b.abs() > a.abs() { b } else { a }
                    });
                    let line = format!(
                        "{width} m turned {degrees}°, local_frame={local_frame}: floor off by {:+.3} mm, both ends {reached}",
                        worst * 1.0e3
                    );
                    if !reached || worst.abs() > ALLOWED {
                        failures.push(line);
                    }
                }
            }
        }
    }
    assert!(failures.is_empty(), "{} cuts:\n{}", failures.len(), failures.join("\n"));
}

/// How much wall a line across it meets at (x, z), more than 10 mm behind each
/// face that a recess starts from. A recess that ends on the face with a turn
/// leaves up to 1.2 mm in front of one half of itself, if it isn't moved out.
fn thickness(mesh: &Mesh, x: f64, z: f64, behind: f64) -> f64 {
    between(mesh, x, z, 0.01, behind)
}

/// The same between two planes across the wall.
fn between(mesh: &Mesh, x: f64, z: f64, front: f64, back: f64) -> f64 {
    let corner = |i: u32| {
        let at = i as usize * 3;
        std::array::from_fn::<f64, 3, _>(|k| mesh.origin[k] + f64::from(mesh.positions[at + k]))
    };
    let mut met = 0.0;
    for t in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [corner(t[0]), corner(t[1]), corner(t[2])];
        let side = |p: [f64; 3], q: [f64; 3]| (q[0] - p[0]) * (z - p[2]) - (q[2] - p[2]) * (x - p[0]);
        let [u, v, w] = [side(b, c), side(c, a), side(a, b)];
        if (u > 0.0 && v > 0.0 && w > 0.0) || (u < 0.0 && v < 0.0 && w < 0.0) {
            // A face with its front to +y turns clockwise in x and z.
            met -= u.signum() * ((u * a[1] + v * b[1] + w * c[1]) / (u + v + w)).clamp(front, back);
        }
    }
    met
}

/// For a three-metre recess near the far face,
/// `skin` is what the file leaves of the wall at a distance from the middle.
fn assert_skin(name: &str, recesses: &[Recess], skin: impl Fn(f64) -> f64) {
    let mut failures = Vec::new();
    for order in [0, 1] {
        for local_frame in [false, true] {
            let swept = model(recesses);
            let mesh = cut(&if order == 1 { triangulated(&swept) } else { swept }, local_frame);
            let open = EdgeLedger::build(&mesh, VertexKey::GridMul(1.0e3), Degenerate::SkipTriangle).unbalanced().count();
            if open != 0 {
                failures.push(format!("{name}, triangulated={order}, local_frame={local_frame}: {open} open edges"));
            }
            let behind = 0.2;
            for from_middle in [-1.43, -1.01, -0.52, 0.03, 0.51, 0.72, 1.02, 1.44] {
                let (left, wanted) = (thickness(&mesh, MIDDLE + from_middle, 1.47, behind), skin(from_middle));
                if (left - wanted).abs() > ALLOWED {
                    failures.push(format!(
                        "{name}, triangulated={order}, local_frame={local_frame}, {from_middle:+} m: {:.3} mm left of {:.3}",
                        left * 1.0e3, wanted * 1.0e3
                    ));
                }
            }
        }
    }
    assert!(failures.is_empty(), "{} wrong:\n{}", failures.len(), failures.join("\n"));
}

/// #14855: reversing the turn swaps the breakout end. The parallel
/// control must retain wall across the entire width.
#[test]
fn breakout_tracks_both_signs_of_a_twentieth_degree() {
    let depth = 0.1992;
    for degrees in [-0.05_f64, 0.0, 0.05] {
        let turn = degrees.to_radians();
        for from in [0.0, -0.05] {
            let opening = recess((from + depth) / 2.0, depth - from, turn);
            // Intersect the rotated far plane with a ray at wall offset x.
            let middle = opening.y + opening.length / (2.0 * turn.cos());
            assert_skin(&format!("{degrees}° from {from}"), &[opening], |x| {
                (0.2 - middle - x * turn.tan()).max(0.0)
            });
        }
    }
}

/// #14855: identical floor depths alone cannot establish which strategy ran.
#[test]
fn only_the_parallel_three_metre_recess_uses_param_rect() {
    use ifc_lite_geometry::rect_fast::take_param_fires;
    const CHILD: &str = "IFC_LITE_TEST_PARAM_14855";
    // The counter is process-wide. Isolate this test from concurrent cuts.
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "only_the_parallel_three_metre_recess_uses_param_rect"])
            .env(CHILD, "1")
            .env_remove("IFC_LITE_RECT_FAST")
            .env_remove("IFC_LITE_RECT_PARAM")
            .env("IFC_LITE_CUT_CACHE", "off")
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success() && stdout.contains("1 passed; 0 failed"),
            "{stdout}\n{}", String::from_utf8_lossy(&output.stderr)
        );
        return;
    }
    for local_frame in [false, true] {
        for degrees in [-0.05, 0.0, 0.05] {
            let content = model(&[Recess { width: 3.0, y: 0.0, length: 2.0 * DEPTH, degrees }]);
            let _ = take_param_fires();
            let mesh = cut(&content, local_frame);
            let fires = take_param_fires();
            assert!(!floor(&mesh).is_empty(), "{degrees}°: missing floor");
            assert_eq!(fires, u64::from(degrees == 0.0), "{degrees}°, local_frame={local_frame}");
        }
    }
}

fn recess(y: f64, length: f64, turn: f64) -> Recess {
    Recess { width: 3.0, y, length, degrees: turn.to_degrees() }
}
