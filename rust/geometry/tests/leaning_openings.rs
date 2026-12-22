// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings that are a box to within a degree but not to within a millimetre.
//!
//! The box tests compare directions, so a door whose head stands 38 mm to the
//! side of its foot passed as a box and was cut as the upright box around it:
//! 1.038 m wide instead of 1 m, 23 litres too much. The same happened to an
//! opening that tapers, and to a box turned a little against its wall. Seen in
//! `841_house_stack_overflow.ifc` (slab #13928, a recess that leans by 3 mm) and
//! `S_Office_Integrated Design Archi.ifc` (slab #496628, a shaft 5 mm wider at
//! one end). Volumes and corners are those of the authored outline.

mod voids_common;

use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::Mesh;
use voids_common::production::{build_void_index_like_production, process_host_like_production};

/// Length, thickness and height of the wall. It starts at the origin.
const WALL: [f64; 3] = [5.0, 0.3, 3.0];
/// The middle of the opening along the wall.
const MIDDLE: f64 = 2.5;

type Outline = [(f64, f64); 4];

/// How the opening's outline is written. A polyline of four points reaches the
/// parametric cut, a composite curve only the classification by mesh.
#[derive(Clone, Copy, Debug)]
enum Curve {
    Polyline,
    Composite,
}

/// The wall with one opening through it. `outline` is in the wall's plane, x
/// along the wall from its middle and z up. `yaw` turns the opening in plan
/// about the centre of the wall, in radians.
fn wall_with_opening(outline: Outline, curve: Curve, yaw: f64) -> String {
    let [length, thickness, height] = WALL;
    let point = |i: usize| format!("{:?},{:?}", outline[i].0, outline[i].1);
    let ring = match curve {
        Curve::Polyline => "#60=IFCPOLYLINE((#61,#62,#63,#64,#61));".to_string(),
        Curve::Composite => (0..4)
            .map(|i| {
                format!(
                    "#{line}=IFCPOLYLINE((#{from},#{to}));\n#{segment}=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#{line});\n",
                    line = 70 + i,
                    from = 61 + i,
                    to = 61 + (i + 1) % 4,
                    segment = 80 + i,
                )
            })
            .collect::<String>()
            + "#60=IFCCOMPOSITECURVE((#80,#81,#82,#83),.F.);",
    };
    let (sin, cos) = yaw.sin_cos();
    format!(
        r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'p',$,$,$,$,(#4),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);
#5=IFCAXIS2PLACEMENT3D(#6,$,$);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCDIRECTION((0.,0.,1.));
#8=IFCDIRECTION((1.,0.,0.));
#9=IFCDIRECTION((0.,-1.,0.));
#10=IFCLOCALPLACEMENT($,#5);
#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,{length:?},{thickness:?});
#21=IFCAXIS2PLACEMENT2D(#22,$);
#22=IFCCARTESIANPOINT(({middle_x:?},{middle_y:?}));
#23=IFCEXTRUDEDAREASOLID(#20,#5,#7,{height:?});
#24=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#23));
#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));
#100=IFCWALL('0000000000000000000002',$,'w',$,$,#10,#25,$,$);
#30=IFCLOCALPLACEMENT(#10,#31);
#31=IFCAXIS2PLACEMENT3D(#32,#7,#33);
#32=IFCCARTESIANPOINT(({MIDDLE:?},{middle_y:?},0.));
#33=IFCDIRECTION(({cos:?},{sin:?},0.));
#61=IFCCARTESIANPOINT(({p0}));
#62=IFCCARTESIANPOINT(({p1}));
#63=IFCCARTESIANPOINT(({p2}));
#64=IFCCARTESIANPOINT(({p3}));
{ring}
#65=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#60);
#66=IFCEXTRUDEDAREASOLID(#65,#67,#7,1.);
#67=IFCAXIS2PLACEMENT3D(#68,#9,#8);
#68=IFCCARTESIANPOINT((0.,0.5,0.));
#90=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#66));
#91=IFCPRODUCTDEFINITIONSHAPE($,$,(#90));
#200=IFCOPENINGELEMENT('0000000000000000000003',$,'o',$,$,#30,#91,$,$);
#300=IFCRELVOIDSELEMENT('0000000000000000000004',$,$,$,#100,#200);
ENDSEC;
END-ISO-10303-21;
"#,
        middle_x = length / 2.0,
        middle_y = thickness / 2.0,
        p0 = point(0),
        p1 = point(1),
        p2 = point(2),
        p3 = point(3),
    )
}

fn cut(outline: Outline, curve: Curve, yaw: f64) -> Mesh {
    let content = wall_with_opening(outline, curve, yaw);
    let voids = build_void_index_like_production(&content);
    process_host_like_production(&content, 100, &voids).expect("the wall meshes")
}

/// What the cut wall is off by: its volume in litres, and in millimetres the
/// farthest an authored corner of the opening, on either face of the wall, lies
/// from a vertex of the mesh.
fn errors(outline: Outline, curve: Curve, yaw: f64) -> (f64, f64) {
    let mesh = cut(outline, curve, yaw);
    let [length, thickness, height] = WALL;
    let area = 0.5
        * (0..4)
            .map(|i| {
                let ((x0, z0), (x1, z1)) = (outline[i], outline[(i + 1) % 4]);
                x0 * z1 - x1 * z0
            })
            .sum::<f64>()
            .abs();
    // Turned in plan, the opening crosses the wall as a parallelogram.
    let expected = length * thickness * height - area * thickness / yaw.cos();
    let farthest = outline
        .iter()
        .flat_map(|&(x, z)| [-0.5, 0.5].map(|side| (x, z, side * thickness)))
        .map(|(x, z, y)| {
            let corner = [MIDDLE + x / yaw.cos() - y * yaw.tan(), thickness / 2.0 + y, z];
            mesh.positions
                .chunks_exact(3)
                .map(|v| (0..3).map(|k| (f64::from(v[k]) - corner[k]).powi(2)).sum::<f64>().sqrt())
                .fold(f64::INFINITY, f64::min)
        })
        .fold(0.0, f64::max);
    ((mesh_volume(&mesh) - expected) * 1.0e3, farthest * 1.0e3)
}

/// An opening `width` wide from `sill` to 2 m above it, whose two head corners
/// are moved along the wall by `left` and `right`.
fn outline(width: f64, sill: f64, left: f64, right: f64) -> Outline {
    let half = width / 2.0;
    [(-half, sill), (half, sill), (half + right, sill + 2.0), (-half + left, sill + 2.0)]
}

#[test]
fn an_opening_that_is_no_box_to_a_millimetre_is_cut_as_drawn() {
    let mut wrong = Vec::new();
    for curve in [Curve::Polyline, Curve::Composite] {
        for sill in [0.0, 0.5] {
            for width in [1.0, 0.2] {
                // 42 mm was always cut as drawn: past both limits in degrees.
                for shift in [0.003, 0.010, 0.018, 0.038, 0.042] {
                    for (kind, left) in [("leans", shift), ("tapers", 0.0)] {
                        let (litres, mm) = errors(outline(width, sill, left, shift), curve, 0.0);
                        if litres.abs() > 0.1 || mm > 0.1 {
                            wrong.push(format!(
                                "{curve:?}, {width} m wide, sill {sill}, {kind} by {shift} m: {litres:+.2} litres, corner {mm:.2} mm off"
                            ));
                        }
                    }
                }
            }
        }
    }
    assert!(wrong.is_empty(), "{} of 80 openings are not cut as drawn:\n{}", wrong.len(), wrong.join("\n"));
}

/// The same limit for a true box that is turned a little against its wall.
#[test]
fn an_opening_turned_against_its_wall_is_cut_as_drawn() {
    let mut wrong = Vec::new();
    for sill in [0.0, 0.5] {
        for degrees in [0.2_f64, 0.5, 0.9] {
            let (litres, mm) = errors(outline(1.0, sill, 0.0, 0.0), Curve::Composite, degrees.to_radians());
            if litres.abs() > 0.1 || mm > 0.1 {
                wrong.push(format!("sill {sill}, turned {degrees} degrees: {litres:+.2} litres, corner {mm:.2} mm off"));
            }
        }
    }
    assert!(wrong.is_empty(), "not cut as drawn:\n{}", wrong.join("\n"));
}

/// Below the limit the box is still cut, and stays within it.
#[test]
fn an_opening_within_half_a_millimetre_of_a_box_stays_within_it() {
    for curve in [Curve::Polyline, Curve::Composite] {
        for sill in [0.0, 0.5] {
            let (litres, mm) = errors(outline(1.0, sill, 0.0005, 0.0005), curve, 0.0);
            assert!(litres.abs() < 0.5 && mm < 1.0, "{curve:?}, sill {sill}: {litres:+.2} litres, corner {mm:.2} mm off");
        }
    }
}
