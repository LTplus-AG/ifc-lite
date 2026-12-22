// SPDX-License-Identifier: MPL-2.0
//! Bounded surfaces as body items and as face surfaces: normals, extents,
//! angle units, trim cycles, loop density, orientation and boundary budgets.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{GeometryRouter, Mesh, Point3, Vector3};
use std::f64::consts::{FRAC_PI_2, FRAC_PI_4, PI, TAU};

const PROBES: &str = include_str!(
    "../../../tools/ifcopenshell_reference/spec_probes/representation_surfaces.ifc"
);
const CYLINDER: &str = "#95=IFCCYLINDRICALSURFACE(#94,1.);";
const TRIM: &str = "#96=IFCRECTANGULARTRIMMEDSURFACE(#95,0.,0.,1.5707963267948966,2.,.T.,.T.);";
const ITEM: &str = "#97=IFCSHAPEREPRESENTATION(#4,'Body','Surface3D',(#96));";
const DEGREE: f64 = PI / 180.0;
/// The trimmed bases sit on placement #94, at x = 14.
const ORIGIN: [f64; 3] = [14.0, 0.0, 0.0];

fn try_mesh(source: &str, id: u32, angle_scale: f64) -> Option<Mesh> {
    let mut decoder = EntityDecoder::new(source);
    decoder.seed_unit_scales(1.0, angle_scale);
    let entity = decoder.decode_by_id(id).unwrap();
    GeometryRouter::new()
        .process_element(&entity, &mut decoder)
        .ok()
        .filter(|mesh| !mesh.indices.is_empty())
}

fn mesh(source: &str, id: u32, angle_scale: f64) -> Mesh {
    try_mesh(source, id, angle_scale).unwrap_or_else(|| panic!("product #{id} has no mesh"))
}

fn triangles(mesh: &Mesh) -> impl Iterator<Item = [Point3<f64>; 3]> + '_ {
    let point = |i: u32| {
        let i = i as usize * 3;
        Point3::new(
            f64::from(mesh.positions[i]),
            f64::from(mesh.positions[i + 1]),
            f64::from(mesh.positions[i + 2]),
        )
    };
    mesh.indices
        .chunks_exact(3)
        .map(move |t| [point(t[0]), point(t[1]), point(t[2])])
}

fn area(mesh: &Mesh) -> f64 {
    triangles(mesh)
        .map(|[a, b, c]| (b - a).cross(&(c - a)).norm() * 0.5)
        .sum()
}

fn bbox(mesh: &Mesh) -> [[f64; 3]; 2] {
    mesh.positions.chunks_exact(3).fold(
        [[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]],
        |[low, high], p| {
            [
                std::array::from_fn(|k| low[k].min(f64::from(p[k]))),
                std::array::from_fn(|k| high[k].max(f64::from(p[k]))),
            ]
        },
    )
}

/// The area-weighted mean sign of each triangle's normal against `outward`
/// at its centroid: 1 when the whole sheet faces outward, -1 when it faces in.
fn facing(mesh: &Mesh, outward: &dyn Fn(Point3<f64>) -> Vector3<f64>) -> f64 {
    let (mut along, mut total) = (0.0, 0.0);
    for [a, b, c] in triangles(mesh) {
        let normal = (b - a).cross(&(c - a));
        let centroid = Point3::from((a.coords + b.coords + c.coords) / 3.0);
        total += normal.norm();
        along += normal.norm() * normal.dot(&outward(centroid)).signum();
    }
    along / total
}

fn local(p: Point3<f64>) -> Vector3<f64> {
    p - Point3::from(ORIGIN)
}

fn radial(p: Point3<f64>) -> Vector3<f64> {
    let p = local(p);
    Vector3::new(p.x, p.y, 0.0)
}

fn torus_outward(p: Point3<f64>) -> Vector3<f64> {
    local(p) - radial(p).normalize() * 2.0
}

fn cone_outward(p: Point3<f64>) -> Vector3<f64> {
    let (sin, cos) = (PI / 6.0).sin_cos();
    radial(p).normalize() * cos - Vector3::z() * sin
}

/// The probe with basis #95 and trim #96 replaced, and `extra` entities.
fn trimmed(basis: &str, extra: &str, trim: [f64; 4], senses: [bool; 2]) -> String {
    let sense = |forward| if forward { ".T." } else { ".F." };
    let [u1, v1, u2, v2] = trim;
    PROBES.replace(CYLINDER, &format!("#95={basis};{extra}")).replace(
        TRIM,
        &format!(
            "#96=IFCRECTANGULARTRIMMEDSURFACE(#95,{u1:?},{v1:?},{u2:?},{v2:?},{},{});",
            sense(senses[0]),
            sense(senses[1])
        ),
    )
}

fn assert_near(actual: [[f64; 3]; 2], expected: [[f64; 3]; 2], tolerance: f64, what: &str) {
    for k in 0..2 {
        for axis in 0..3 {
            assert!(
                (actual[k][axis] - expected[k][axis]).abs() <= tolerance,
                "{what}: bbox {actual:?}, expected {expected:?}"
            );
        }
    }
}

struct BodyCase {
    name: &'static str,
    basis: &'static str,
    /// The basis spelled with plane angles in degrees, for an angular basis.
    basis_in_degrees: Option<&'static str>,
    extra: &'static str,
    /// U1, V1, U2, V2 in radians where the axis is angular.
    trim: [f64; 4],
    /// Which of U and V are angles.
    angular: [bool; 2],
    area: f64,
    bbox: [[f64; 3]; 2],
    outward: fn(Point3<f64>) -> Vector3<f64>,
}

fn body_cases() -> Vec<BodyCase> {
    const POLYLINE_EXTRUSION: &str = "#205=IFCCARTESIANPOINT((0.,0.));#206=IFCCARTESIANPOINT((4.,0.));
         #208=IFCPOLYLINE((#205,#206));#209=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#208);
         #210=IFCDIRECTION((0.,0.,1.));";
    const CIRCLE_EXTRUSION: &str = "#205=IFCCARTESIANPOINT((0.,0.));#206=IFCAXIS2PLACEMENT2D(#205,$);
         #208=IFCCIRCLE(#206,1.);#209=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#208);
         #210=IFCDIRECTION((0.,0.,1.));";
    const REVOLUTION: &str = "#205=IFCCARTESIANPOINT((1.,0.));#206=IFCCARTESIANPOINT((1.,4.));
         #208=IFCPOLYLINE((#205,#206));#209=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#208);
         #210=IFCAXIS1PLACEMENT(#207,#211);#207=IFCCARTESIANPOINT((0.,0.,0.));#211=IFCDIRECTION((0.,1.,0.));";
    const BSPLINE_NET: &str = "#200=IFCCARTESIANPOINT((0.,0.,0.));#201=IFCCARTESIANPOINT((0.,4.,0.));
         #202=IFCCARTESIANPOINT((4.,0.,0.));#203=IFCCARTESIANPOINT((4.,4.,0.));";
    let sqrt3 = 3.0_f64.sqrt();
    vec![
        BodyCase {
            name: "cylinder",
            basis: "IFCCYLINDRICALSURFACE(#94,1.)",
            basis_in_degrees: Some("IFCCYLINDRICALSURFACE(#94,1.)"),
            extra: "",
            trim: [0.0, 0.0, FRAC_PI_2, 2.0],
            angular: [true, false],
            area: PI,
            bbox: [[14.0, 0.0, 0.0], [15.0, 1.0, 2.0]],
            outward: radial,
        },
        BodyCase {
            name: "sphere",
            basis: "IFCSPHERICALSURFACE(#94,1.)",
            basis_in_degrees: Some("IFCSPHERICALSURFACE(#94,1.)"),
            extra: "",
            trim: [0.0, 0.0, FRAC_PI_2, FRAC_PI_2],
            angular: [true, true],
            area: FRAC_PI_2,
            bbox: [[14.0, 0.0, 0.0], [15.0, 1.0, 1.0]],
            outward: local,
        },
        BodyCase {
            name: "torus",
            basis: "IFCTOROIDALSURFACE(#94,2.,0.5)",
            basis_in_degrees: Some("IFCTOROIDALSURFACE(#94,2.,0.5)"),
            extra: "",
            trim: [0.0, 0.0, FRAC_PI_2, FRAC_PI_2],
            angular: [true, true],
            area: FRAC_PI_4 * (PI + 0.5),
            bbox: [[14.0, 0.0, 0.0], [16.5, 2.5, 0.5]],
            outward: torus_outward,
        },
        BodyCase {
            name: "cone",
            basis: "IFCCONICALSURFACE(#94,1.,0.5235987755982988)",
            basis_in_degrees: Some("IFCCONICALSURFACE(#94,1.,30.)"),
            extra: "",
            trim: [0.0, 0.0, FRAC_PI_2, 2.0],
            angular: [true, false],
            area: 1.5 * PI,
            bbox: [[14.0, 0.0, 0.0], [16.0, 2.0, sqrt3]],
            outward: cone_outward,
        },
        BodyCase {
            name: "circle extrusion",
            basis: "IFCSURFACEOFLINEAREXTRUSION(#209,#94,#210,4.)",
            basis_in_degrees: Some("IFCSURFACEOFLINEAREXTRUSION(#209,#94,#210,4.)"),
            extra: CIRCLE_EXTRUSION,
            trim: [0.0, 0.0, FRAC_PI_2, 0.5],
            angular: [true, false],
            area: PI,
            bbox: [[14.0, 0.0, 0.0], [15.0, 1.0, 2.0]],
            outward: radial,
        },
        BodyCase {
            name: "polyline extrusion",
            basis: "IFCSURFACEOFLINEAREXTRUSION(#209,#94,#210,4.)",
            basis_in_degrees: None,
            extra: POLYLINE_EXTRUSION,
            trim: [0.25, 0.25, 0.75, 0.75],
            angular: [false, false],
            area: 4.0,
            bbox: [[15.0, 0.0, 1.0], [17.0, 0.0, 3.0]],
            outward: |_| -Vector3::y(),
        },
        BodyCase {
            name: "revolution",
            basis: "IFCSURFACEOFREVOLUTION(#209,#94,#210)",
            basis_in_degrees: Some("IFCSURFACEOFREVOLUTION(#209,#94,#210)"),
            extra: REVOLUTION,
            trim: [0.0, 0.25, FRAC_PI_2, 0.75],
            angular: [true, false],
            area: PI,
            bbox: [[14.0, 1.0, -1.0], [15.0, 3.0, 0.0]],
            outward: |p| {
                let p = local(p);
                Vector3::new(p.x, 0.0, p.z)
            },
        },
        BodyCase {
            name: "B-spline",
            basis: "IFCBSPLINESURFACEWITHKNOTS(1,1,((#200,#201),(#202,#203)),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(2.,6.),(3.,7.),.UNSPECIFIED.)",
            basis_in_degrees: None,
            extra: BSPLINE_NET,
            trim: [3.0, 4.0, 5.0, 6.0],
            angular: [false, false],
            area: 4.0,
            bbox: [[1.0, 1.0, 0.0], [3.0, 3.0, 0.0]],
            outward: |_| Vector3::z(),
        },
    ]
}

#[test]
fn rectangular_trims_face_their_surface_normal_within_their_extent() {
    for case in body_cases() {
        let degrees = case.basis_in_degrees.map(|basis| {
            let trim = std::array::from_fn(|k| {
                let angular = case.angular[k % 2];
                case.trim[k] / if angular { DEGREE } else { 1.0 }
            });
            (basis, trim, DEGREE)
        });
        for (basis, trim, scale) in std::iter::once((case.basis, case.trim, 1.0)).chain(degrees) {
            let [u1, v1, u2, v2] = trim;
            // Usense .F. runs U the other way: the trimmed surface's normal
            // turns, its extent does not.
            for (trim, senses, sign) in [
                ([u1, v1, u2, v2], [true, true], 1.0),
                ([u2, v1, u1, v2], [false, true], -1.0),
                ([u2, v2, u1, v1], [false, false], 1.0),
            ] {
                let what = format!("{} {senses:?} angle scale {scale}", case.name);
                let mesh = mesh(&trimmed(basis, case.extra, trim, senses), 102, scale);
                let actual = area(&mesh);
                assert!(
                    (actual - case.area).abs() <= 0.005 * case.area,
                    "{what}: area {actual}, expected {}",
                    case.area
                );
                assert_near(bbox(&mesh), case.bbox, 1e-4, &what);
                let facing = facing(&mesh, &case.outward);
                assert!((facing - sign).abs() < 1e-9, "{what}: facing {facing}");
            }
        }
    }
}

#[test]
fn periodic_trims_past_one_turn_take_the_equivalent_angle() {
    // IFC4.3 IfcRectangularTrimmedSurface: on a circular parameter
    // 370 degrees is equivalent to 10 degrees.
    let cylinder = "IFCCYLINDRICALSURFACE(#94,1.)";
    let quarter = mesh(&trimmed(cylinder, "", [0.0, 0.0, TAU + FRAC_PI_2, 2.0], [true, true]), 102, 1.0);
    assert!((area(&quarter) - PI).abs() < 0.005, "area {}", area(&quarter));
    assert_near(bbox(&quarter), [[14.0, 0.0, 0.0], [15.0, 1.0, 2.0]], 1e-4, "0..2.5 pi");

    let ten = mesh(&trimmed(cylinder, "", [0.0, 0.0, 370.0, 2.0], [true, true]), 102, DEGREE);
    assert!((area(&ten) - 20.0 * DEGREE).abs() < 1e-4, "area {}", area(&ten));

    // Against the sense, from 0 back round to -2.5 pi: the quarter below the x axis.
    let back = mesh(&trimmed(cylinder, "", [0.0, 0.0, -TAU - FRAC_PI_2, 2.0], [false, true]), 102, 1.0);
    assert!((area(&back) - PI).abs() < 0.005, "area {}", area(&back));
    assert_near(bbox(&back), [[14.0, -1.0, 0.0], [15.0, 0.0, 2.0]], 1e-4, "0..-2.5 pi");

    let torus = "IFCTOROIDALSURFACE(#94,2.,0.5)";
    let ring = mesh(&trimmed(torus, "", [0.0, 0.0, FRAC_PI_2, 2.5 * PI], [true, true]), 102, 1.0);
    let expected = FRAC_PI_4 * (PI + 0.5);
    assert!((area(&ring) - expected).abs() < 0.005, "torus area {}", area(&ring));
}

#[test]
fn trims_written_to_rounding_reach_a_full_turn_and_the_poles() {
    // A turn or a pole written to six or eight significant digits, in
    // radians or through an eight-digit degree factor, is the exact turn or
    // pole: not a sliver past a whole turn, not a latitude off the sphere.
    const DEGREE_8: f64 = 0.017453293;
    let cylinder = "IFCCYLINDRICALSURFACE(#94,1.)";
    let full = 2.0 * TAU;
    for (trim, scale) in [([0.0, 0.0, 6.2831854, 2.0], 1.0), ([0.0, 0.0, 360.0, 2.0], DEGREE_8)] {
        let mesh = mesh(&trimmed(cylinder, "", trim, [true, true]), 102, scale);
        assert!((area(&mesh) - full).abs() < 0.005 * full, "cylinder {trim:?}: area {}", area(&mesh));
        assert_near(bbox(&mesh), [[13.0, -1.0, 0.0], [15.0, 1.0, 2.0]], 1e-4, "full turn");
    }
    let sphere = "IFCSPHERICALSURFACE(#94,1.)";
    for (trim, scale) in [([0.0, -1.570797, 1.570796, 1.570797], 1.0), ([0.0, -90.0, 90.0, 90.0], DEGREE_8)] {
        let mesh = mesh(&trimmed(sphere, "", trim, [true, true]), 102, scale);
        assert!((area(&mesh) - PI).abs() < 0.005 * PI, "sphere {trim:?}: area {}", area(&mesh));
        assert_near(bbox(&mesh), [[14.0, 0.0, -1.0], [15.0, 1.0, 1.0]], 1e-4, "pole to pole");
    }
}

/// A face on trimmed surface #96 whose outer loop runs `n` segments along each
/// side of the basis parameter rectangle `uv`, counter-clockwise in the basis
/// parameters, with `holes` of the same kind; `point` maps parameters into
/// the basis placement's frame.
fn face_source(
    trimmed_source: &str,
    point: &dyn Fn(f64, f64) -> [f64; 3],
    uv: [[f64; 2]; 2],
    holes: &[[[f64; 2]; 2]],
    n: usize,
    same_sense: bool,
    loop_forward: bool,
) -> String {
    let mut entities = String::new();
    let mut next = 10_000;
    let mut bounds = Vec::new();
    let mut ring = |[[u0, u1], [v0, v1]]: [[f64; 2]; 2], outer: bool| {
        let corners = [(u0, v0), (u1, v0), (u1, v1), (u0, v1), (u0, v0)];
        let mut ids = Vec::new();
        for side in corners.windows(2) {
            let ((a, b), (c, d)) = (side[0], side[1]);
            for k in 0..n {
                let t = k as f64 / n as f64;
                let [x, y, z] = point(a + (c - a) * t, b + (d - b) * t);
                let [x, y, z] = [x + ORIGIN[0], y + ORIGIN[1], z + ORIGIN[2]];
                entities += &format!("#{next}=IFCCARTESIANPOINT(({x:?},{y:?},{z:?}));");
                ids.push(format!("#{next}"));
                next += 1;
            }
        }
        if !outer {
            ids.reverse();
        }
        let kind = if outer { "IFCFACEOUTERBOUND" } else { "IFCFACEBOUND" };
        let sense = if loop_forward { ".T." } else { ".F." };
        entities += &format!(
            "#{next}=IFCPOLYLOOP(({}));#{}={kind}(#{next},{sense});",
            ids.join(","),
            next + 1
        );
        bounds.push(format!("#{}", next + 1));
        next += 2;
    };
    ring(uv, true);
    for hole in holes {
        ring(*hole, false);
    }
    let same_sense = if same_sense { ".T." } else { ".F." };
    trimmed_source.replace(
        ITEM,
        &format!(
            "#97=IFCSHAPEREPRESENTATION(#4,'Body','Surface3D',(#992));{entities}
             #990=IFCFACESURFACE(({}),#96,{same_sense});
             #991=IFCCONNECTEDFACESET((#990));
             #992=IFCFACEBASEDSURFACEMODEL((#991));",
            bounds.join(",")
        ),
    )
}

fn cylinder_point(u: f64, v: f64) -> [f64; 3] {
    [u.cos(), u.sin(), v]
}

#[test]
fn faces_on_trimmed_elementary_surfaces_follow_same_sense_and_trim_senses() {
    struct FaceCase {
        name: &'static str,
        basis: &'static str,
        point: fn(f64, f64) -> [f64; 3],
        uv: [[f64; 2]; 2],
        area: f64,
        outward: fn(Point3<f64>) -> Vector3<f64>,
    }
    let cases = [
        FaceCase {
            name: "cylinder",
            basis: "IFCCYLINDRICALSURFACE(#94,1.)",
            point: cylinder_point,
            uv: [[0.0, FRAC_PI_2], [0.0, 1.0]],
            area: FRAC_PI_2,
            outward: radial,
        },
        FaceCase {
            name: "sphere",
            basis: "IFCSPHERICALSURFACE(#94,1.)",
            point: |u, v| [v.cos() * u.cos(), v.cos() * u.sin(), v.sin()],
            uv: [[0.0, FRAC_PI_2], [0.0, FRAC_PI_4]],
            area: FRAC_PI_2 * FRAC_PI_4.sin(),
            outward: local,
        },
        FaceCase {
            name: "torus",
            basis: "IFCTOROIDALSURFACE(#94,2.,0.5)",
            point: |u, v| {
                let r = 2.0 + 0.5 * v.cos();
                [r * u.cos(), r * u.sin(), 0.5 * v.sin()]
            },
            uv: [[0.0, FRAC_PI_2], [0.0, FRAC_PI_2]],
            area: FRAC_PI_4 * (PI + 0.5),
            outward: torus_outward,
        },
        FaceCase {
            name: "cone",
            basis: "IFCCONICALSURFACE(#94,1.,0.5235987755982988)",
            point: |u, v| {
                let (sin, cos) = (PI / 6.0).sin_cos();
                let r = 1.0 + v * sin;
                [r * u.cos(), r * u.sin(), v * cos]
            },
            uv: [[0.0, FRAC_PI_2], [0.0, 1.0]],
            area: FRAC_PI_2 * 1.25,
            outward: cone_outward,
        },
    ];
    for case in cases {
        let [[u0, u1], [v0, v1]] = case.uv;
        for senses in [[true, true], [false, true], [true, false], [false, false]] {
            let [u1, u2] = if senses[0] { [u0, u1] } else { [u1, u0] };
            let [v1, v2] = if senses[1] { [v0, v1] } else { [v1, v0] };
            let source = trimmed(case.basis, "", [u1, v1, u2, v2], senses);
            for same_sense in [true, false] {
                // The face normal is the trimmed surface's when SameSense, and
                // the trimmed surface's is the basis's unless exactly one
                // trim sense runs against it. The loop's own winding does not
                // turn the sheet.
                let expected = if same_sense { 1.0 } else { -1.0 } * if senses[0] == senses[1] { 1.0 } else { -1.0 };
                for loop_forward in [true, false] {
                    let source = face_source(&source, &case.point, case.uv, &[], 8, same_sense, loop_forward);
                    let what = format!("{} trim {senses:?} SameSense {same_sense} loop {loop_forward}", case.name);
                    let mesh = mesh(&source, 102, 1.0);
                    let actual = area(&mesh);
                    assert!((actual - case.area).abs() <= 0.005 * case.area, "{what}: area {actual}");
                    let facing = facing(&mesh, &case.outward);
                    assert!((facing - expected).abs() < 1e-9, "{what}: facing {facing}");
                }
            }
        }
    }
}

#[test]
fn face_loops_of_any_density_mesh_like_the_patch_they_bound() {
    let source = trimmed("IFCCYLINDRICALSURFACE(#94,1.)", "", [0.0, 0.0, FRAC_PI_2, 1.0], [true, true]);
    let item = mesh(&source, 102, 1.0);
    let uv = [[0.0, FRAC_PI_2], [0.0, 1.0]];
    // A finer loop over the same rectangle is the same sheet, sampled on the
    // same grid as the rectangular trim itself.
    for n in [1, 4, 8, 64, 256] {
        let face = mesh(&face_source(&source, &cylinder_point, uv, &[], n, true, true), 102, 1.0);
        assert_eq!(face.indices.len(), item.indices.len(), "{n} segments per side");
        assert!((area(&face) - area(&item)).abs() < 1e-9, "{n} segments per side");
    }
    // With a hole the loops are triangulated and refined only along the
    // angle: the straight axis keeps the loops' own spacing.
    let hole = [[0.5, 1.0], [0.25, 0.75]];
    for n in [1, 4, 64] {
        let face = mesh(&face_source(&source, &cylinder_point, uv, &[hole], n, true, true), 102, 1.0);
        let expected = FRAC_PI_2 - 0.25;
        assert!((area(&face) - expected).abs() < 0.005, "{n} segments: area {}", area(&face));
        let triangles = face.indices.len() / 3;
        assert!(triangles <= 2048, "{n} segments: {triangles} triangles");
        assert!((facing(&face, &radial) - 1.0).abs() < 1e-9, "{n} segments faces inward");
    }
}

#[test]
fn face_with_no_outer_bound_takes_its_largest_bound_as_the_outer() {
    // IFC lets a face give every loop as a plain IfcFaceBound; the loop
    // enclosing the most area is its outer boundary, the others its holes.
    let source = trimmed("IFCCYLINDRICALSURFACE(#94,1.)", "", [0.0, 0.0, FRAC_PI_2, 1.0], [true, true]);
    let hole = [[0.5, 1.0], [0.25, 0.75]];
    let face = face_source(&source, &cylinder_point, [[0.0, FRAC_PI_2], [0.0, 1.0]], &[hole], 8, true, true)
        .replace("IFCFACEOUTERBOUND", "IFCFACEBOUND");
    let face = mesh(&face, 102, 1.0);
    let expected = FRAC_PI_2 - 0.25;
    assert!((area(&face) - expected).abs() < 0.005, "area {}", area(&face));
    assert!((facing(&face, &radial) - 1.0).abs() < 1e-9, "faces inward");
}

#[test]
fn face_wrapping_past_half_a_turn_ranks_its_bounds_by_parameter_area() {
    // Every loop is a plain IfcFaceBound on a 300 degree cylinder face. Measured
    // in 3D the hole would enclose more area than the outer loop, whose chord
    // shrinks as it wraps; measured on the surface the outer loop is larger.
    let span = 5.0 * std::f64::consts::PI / 3.0;
    let source = trimmed("IFCCYLINDRICALSURFACE(#94,1.)", "", [0.0, 0.0, span, 1.0], [true, true]);
    let middle = 150f64.to_radians();
    let hole = [[middle - 0.6, middle + 0.6], [0.05, 0.95]];
    let face = face_source(&source, &cylinder_point, [[0.0, span], [0.0, 1.0]], &[hole], 32, true, true)
        .replace("IFCFACEOUTERBOUND", "IFCFACEBOUND");
    let face = mesh(&face, 102, 1.0);
    let expected = span - 1.2 * 0.9;
    assert!((area(&face) - expected).abs() < 0.03, "area {}, expected {expected}", area(&face));
    assert!((facing(&face, &radial) - 1.0).abs() < 1e-9, "faces inward");
}

const PLANE: &str = "#86=IFCCURVEBOUNDEDPLANE(#79,#85,());";

#[test]
fn curve_bounded_plane_faces_its_basis_normal_whichever_way_its_boundaries_run() {
    let up = |_| Vector3::z();
    let clockwise = PROBES.replace(
        "#85=IFCPOLYLINE((#80,#81,#82,#83,#84));",
        "#85=IFCPOLYLINE((#80,#83,#82,#81,#84));",
    );
    for source in [PROBES.to_owned(), clockwise] {
        for hole in ["#200,#201,#202,#203,#200", "#200,#203,#202,#201,#200"] {
            let source = source.replace(
                PLANE,
                &format!(
                    "#86=IFCCURVEBOUNDEDPLANE(#79,#85,(#204));
                     #200=IFCCARTESIANPOINT((0.25,0.25));#201=IFCCARTESIANPOINT((0.25,0.75));
                     #202=IFCCARTESIANPOINT((0.75,0.75));#203=IFCCARTESIANPOINT((0.75,0.25));
                     #204=IFCPOLYLINE(({hole}));"
                ),
            );
            let mesh = mesh(&source, 92, 1.0);
            assert!((area(&mesh) - 0.75).abs() < 1e-9, "area {}", area(&mesh));
            assert!((facing(&mesh, &up) - 1.0).abs() < 1e-9, "faces down");
        }
    }
}

#[test]
fn curve_bounded_plane_refuses_holes_outside_and_boundaries_off_the_plane() {
    let outside = PROBES.replace(
        PLANE,
        "#86=IFCCURVEBOUNDEDPLANE(#79,#85,(#204));
         #200=IFCCARTESIANPOINT((2.,2.));#201=IFCCARTESIANPOINT((2.,3.));
         #202=IFCCARTESIANPOINT((3.,3.));#203=IFCCARTESIANPOINT((3.,2.));
         #204=IFCPOLYLINE((#200,#201,#202,#203,#200));",
    );
    assert!(try_mesh(&outside, 92, 1.0).is_none(), "hole outside the outer boundary");
    let touching = outside
        .replace("((2.,2.))", "((0.5,0.))")
        .replace("((2.,3.))", "((0.5,0.5))")
        .replace("((3.,3.))", "((1.,0.5))")
        .replace("((3.,2.))", "((1.,0.))");
    let mesh = mesh(&touching, 92, 1.0);
    assert!((area(&mesh) - 0.75).abs() < 1e-9, "touching hole: area {}", area(&mesh));

    let lifted = PROBES.replace(
        "#81=IFCCARTESIANPOINT((1.0,0.0));",
        "#81=IFCCARTESIANPOINT((1.0,0.0,0.5));",
    );
    let lifted = lifted
        .replace("#80=IFCCARTESIANPOINT((0.0,0.0));", "#80=IFCCARTESIANPOINT((0.0,0.0,0.0));")
        .replace("#82=IFCCARTESIANPOINT((1.0,1.0));", "#82=IFCCARTESIANPOINT((1.0,1.0,0.0));")
        .replace("#83=IFCCARTESIANPOINT((0.0,1.0));", "#83=IFCCARTESIANPOINT((0.0,1.0,0.0));")
        .replace("#84=IFCCARTESIANPOINT((0.0,0.0));", "#84=IFCCARTESIANPOINT((0.0,0.0,0.0));");
    assert!(try_mesh(&lifted, 92, 1.0).is_none(), "boundary off the plane");
}

#[test]
fn curve_bounded_plane_boundaries_share_one_point_budget() {
    // Authored vertices past the budget are thinned in one stride, not dropped.
    let mut comb = String::from("(0.,0.),(20000.,0.),(20000.,1.)");
    for k in 1..20_000 {
        comb += &format!(",({}.,{})", 20_000 - k, if k % 2 == 1 { "6." } else { "1." });
    }
    comb += ",(0.,1.),(0.,0.)";
    let source = PROBES.replace(
        PLANE,
        &format!(
            "#86=IFCCURVEBOUNDEDPLANE(#79,#301,());
             #300=IFCCARTESIANPOINTLIST2D(({comb}),$);
             #301=IFCINDEXEDPOLYCURVE(#300,$,.F.);"
        ),
    );
    let thinned = mesh(&source, 92, 1.0);
    assert!(thinned.positions.len() / 3 <= 16_384, "{} comb points", thinned.positions.len() / 3);
    let [low, high] = bbox(&thinned);
    assert!(low[0] == 10.0 && high[0] == 20_010.0 && low[1] == 0.0, "comb extent {low:?} {high:?}");

    // Circles past the budget are sampled coarser, every one alike.
    let (mut holes, mut ids) = (String::new(), Vec::new());
    for k in 0..600 {
        let (x, y) = (0.1 + 0.8 * (k % 30) as f64 / 29.0, 0.1 + 0.8 * (k / 30) as f64 / 19.0);
        let id = 5000 + 3 * k;
        holes += &format!(
            "#{id}=IFCCARTESIANPOINT(({x:?},{y:?}));#{}=IFCAXIS2PLACEMENT2D(#{id},$);#{}=IFCCIRCLE(#{},0.005);",
            id + 1,
            id + 2,
            id + 1
        );
        ids.push(format!("#{}", id + 2));
    }
    let source = PROBES.replace(
        PLANE,
        &format!("#86=IFCCURVEBOUNDEDPLANE(#79,#85,({}));{holes}", ids.join(",")),
    );
    let mesh = mesh(&source, 92, 1.0);
    let vertices = mesh.positions.len() / 3;
    assert!(vertices <= 16_384, "{vertices} boundary points");
    let expected = 1.0 - 600.0 * PI * 0.005 * 0.005;
    assert!((area(&mesh) - expected).abs() < 0.002, "area {}", area(&mesh));
}

#[test]
fn curve_bounded_surface_on_a_bent_revolution_follows_each_profile_segment() {
    // A quarter turn of the profile (1,0)-(1,1)-(2,2) about the y axis: a
    // cylinder band, then a cone band, less a hole on the cylinder band. The
    // sheet is not split along the profile, but breaks at its middle vertex.
    let polyline = |id: u32, points: &[(f64, f64)]| {
        let mut out = String::new();
        let ids: Vec<_> = (0..points.len()).map(|k| format!("#{}", id + 1 + k as u32)).collect();
        for (k, (u, v)) in points.iter().enumerate() {
            out += &format!("#{}=IFCCARTESIANPOINT(({u:?},{v:?}));", id + 1 + k as u32);
        }
        out + &format!("#{id}=IFCPOLYLINE(({}));", ids.join(","))
    };
    let boundary = |id: u32, kind: &str, points: &[(f64, f64)]| {
        polyline(id + 10, points)
            + &format!(
                "#{}=IFCDEFINITIONALREPRESENTATION(#4,$,$,(#{}));#{}=IFCPCURVE(#95,#{});
                 #{}=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#{});#{id}={kind}((#{}),.F.);",
                id + 1, id + 10, id + 2, id + 1, id + 3, id + 2, id + 3
            )
    };
    let outer = [(0.0, 0.0), (FRAC_PI_2, 0.0), (FRAC_PI_2, 2.0), (0.0, 2.0), (0.0, 0.0)];
    let hole = [(0.5, 0.25), (0.5, 0.5), (1.0, 0.5), (1.0, 0.25), (0.5, 0.25)];
    let source = PROBES
        .replace(
            CYLINDER,
            "#95=IFCSURFACEOFREVOLUTION(#3009,#94,#3010);
             #3001=IFCCARTESIANPOINT((1.,0.));#3002=IFCCARTESIANPOINT((1.,1.));#3003=IFCCARTESIANPOINT((2.,2.));
             #3008=IFCPOLYLINE((#3001,#3002,#3003));#3009=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#3008);
             #3010=IFCAXIS1PLACEMENT(#3007,#3011);#3007=IFCCARTESIANPOINT((0.,0.,0.));#3011=IFCDIRECTION((0.,1.,0.));",
        )
        .replace(
            PLANE,
            &format!(
                "#86=IFCCURVEBOUNDEDSURFACE(#95,(#4000,#4100),.F.);{}{}",
                boundary(4000, "IFCOUTERBOUNDARYCURVE", &outer),
                boundary(4100, "IFCBOUNDARYCURVE", &hole)
            ),
        );
    let mesh = mesh(&source, 92, 1.0);
    let expected = FRAC_PI_2 + 3.0 * 2.0_f64.sqrt() * PI / 4.0 - 0.125;
    assert!((area(&mesh) - expected).abs() < 0.01, "area {}, expected {expected}", area(&mesh));
}

#[test]
fn half_turn_faces_on_a_full_turn_trim_stay_on_their_own_half() {
    // Each half's seam vertex lies half a turn from the trim's middle, pi.
    let source = trimmed("IFCCYLINDRICALSURFACE(#94,1.)", "", [0.0, 0.0, TAU, 1.0], [true, true]);
    for (uv, side) in [([0.0, PI], 1.0_f64), ([PI, TAU], -1.0)] {
        let face = mesh(&face_source(&source, &cylinder_point, [uv, [0.0, 1.0]], &[], 12, true, true), 102, 1.0);
        assert!((area(&face) - PI).abs() < 0.01, "{uv:?}: area {}", area(&face));
        assert!((facing(&face, &radial) - 1.0).abs() < 1e-9, "{uv:?} faces inward");
        assert_near(bbox(&face), [[13.0, side.min(0.0), 0.0], [15.0, side.max(0.0), 1.0]], 1e-4, "half turn");
    }
}

#[test]
fn curve_bounded_surface_on_a_long_zigzag_extrusion_keeps_every_profile_corner() {
    // A 101-point zigzag profile extruded along z, bounded by a triangle in
    // its parameter space whose base runs the whole profile. Each edge must
    // be cut at every profile vertex it crosses within the pass limit; taking
    // the first crossed vertex each pass reached only 32 of 99 (CodeRabbit
    // review).
    let mut profile = String::new();
    let mut ids = Vec::new();
    for k in 0..=100u32 {
        profile += &format!("#{}=IFCCARTESIANPOINT(({:?},{:?}));", 5000 + k, k as f64, (k % 2) as f64);
        ids.push(format!("#{}", 5000 + k));
    }
    let source = PROBES
        .replace(
            CYLINDER,
            &format!(
                "#95=IFCSURFACEOFLINEAREXTRUSION(#209,#94,#210,4.);{profile}
                 #208=IFCPOLYLINE(({}));#209=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#208);
                 #210=IFCDIRECTION((0.,0.,1.));",
                ids.join(",")
            ),
        )
        .replace(
            PLANE,
            "#86=IFCCURVEBOUNDEDSURFACE(#95,(#4000),.F.);
             #4011=IFCCARTESIANPOINT((0.,0.));#4012=IFCCARTESIANPOINT((100.,0.));
             #4013=IFCCARTESIANPOINT((50.,1.));#4014=IFCCARTESIANPOINT((0.,0.));
             #4010=IFCPOLYLINE((#4011,#4012,#4013,#4014));#4002=IFCPCURVE(#95,#4010);
             #4003=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#4002);#4000=IFCOUTERBOUNDARYCURVE((#4003),.F.);",
        );
    let mesh = mesh(&source, 92, 1.0);
    let missing: Vec<u32> = (0..=100u32)
        .filter(|&k| {
            let corner = Point3::new(ORIGIN[0] + k as f64, (k % 2) as f64, 0.0);
            !mesh.positions.chunks_exact(3).any(|p| {
                (Point3::new(p[0] as f64, p[1] as f64, p[2] as f64) - corner).norm() < 1e-4
            })
        })
        .collect();
    assert!(missing.is_empty(), "profile corners missing from the mesh: {missing:?}");
}

#[test]
fn span_evaluation_requires_more_controls_than_the_degree_on_each_axis() {
    for (u, v) in [(3, 1), (2, 1), (1, 2), (1, 3), (1, 1)] {
        let source = format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((0.,1.,0.));
             #3=IFCCARTESIANPOINT((1.,0.,0.));#4=IFCCARTESIANPOINT((1.,1.,1.));
             #10=IFCBSPLINESURFACEWITHKNOTS({u},{v},((#1,#2),(#3,#4)),.UNSPECIFIED.,.F.,.F.,.F.,({0},{0}),({1},{1}),(0.,1.),(0.,1.),.UNSPECIFIED.);
             #11=IFCRECTANGULARTRIMMEDSURFACE(#10,0.,0.,1.,1.,.T.,.T.);",
            u + 1,
            v + 1
        );
        let mut decoder = EntityDecoder::new(&source);
        let item = decoder.decode_by_id(11).unwrap();
        let result = GeometryRouter::new().process_representation_item(&item, &mut decoder);
        if (u, v) == (1, 1) {
            assert!(!result.unwrap().indices.is_empty());
        } else {
            assert!(result.is_err(), "accepted undersized net for degrees ({u}, {v})");
        }
    }
}

#[test]
fn undersized_bspline_net_preserves_dense_planar_and_inversion_fallback() {
    for (u, v) in [(3, 1), (2, 1), (1, 2), (1, 3), (1, 1)] {
        let curved_source = format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((0.,1.,0.));
             #3=IFCCARTESIANPOINT((1.,0.,0.));#4=IFCCARTESIANPOINT((1.,1.,1.));
             #5=IFCCARTESIANPOINT((0.25,0.25,0.0625));#6=IFCCARTESIANPOINT((0.75,0.25,0.1875));
             #7=IFCCARTESIANPOINT((0.75,0.75,0.5625));#8=IFCCARTESIANPOINT((0.25,0.75,0.1875));
             #10=IFCBSPLINESURFACEWITHKNOTS({u},{v},((#1,#2),(#3,#4)),.UNSPECIFIED.,.F.,.F.,.F.,({0},{0}),({1},{1}),(0.,1.),(0.,1.),.UNSPECIFIED.);
             #21=IFCPOLYLOOP((#5,#6,#7,#8));#22=IFCFACEOUTERBOUND(#21,.T.);
             #23=IFCADVANCEDFACE((#22),#10,.T.);#24=IFCOPENSHELL((#23));#30=IFCSHELLBASEDSURFACEMODEL((#24));
             #25=IFCADVANCEDFACE((),#10,.T.);#26=IFCOPENSHELL((#25));#31=IFCSHELLBASEDSURFACEMODEL((#26));",
            u + 1,
            v + 1
        );
        let mut decoder = EntityDecoder::new(&curved_source);
        let router = GeometryRouter::new();
        let dense = router.process_representation_item(&decoder.decode_by_id(10).unwrap(), &mut decoder).unwrap();
        assert!(!dense.indices.is_empty(), "dense surface empty for degrees ({u}, {v})");
        let bounded = router.process_representation_item(&decoder.decode_by_id(30).unwrap(), &mut decoder).unwrap();
        let untrimmed = router.process_representation_item(&decoder.decode_by_id(31).unwrap(), &mut decoder).unwrap();
        assert!(!bounded.indices.is_empty(), "curved face empty for degrees ({u}, {v})");
        if (u, v) == (1, 1) {
            assert!(area(&bounded) < area(&untrimmed) * 0.5, "valid (1, 1) curved face was not trimmed");
        } else {
            assert_eq!(bounded.positions, untrimmed.positions, "undersized ({u}, {v}) fallback diverged in positions");
            assert_eq!(bounded.indices, untrimmed.indices, "undersized ({u}, {v}) fallback diverged in indices");
        }

        let planar_source = format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((0.,1.,0.));
             #3=IFCCARTESIANPOINT((1.,0.,0.));#4=IFCCARTESIANPOINT((1.,1.,0.));
             #10=IFCBSPLINESURFACEWITHKNOTS({u},{v},((#1,#2),(#3,#4)),.UNSPECIFIED.,.F.,.F.,.F.,({0},{0}),({1},{1}),(0.,1.),(0.,1.),.UNSPECIFIED.);
             #21=IFCPOLYLOOP((#1,#3,#2));#22=IFCFACEOUTERBOUND(#21,.T.);
             #23=IFCADVANCEDFACE((#22),#10,.T.);#24=IFCOPENSHELL((#23));#30=IFCSHELLBASEDSURFACEMODEL((#24));",
            u + 1,
            v + 1
        );
        let mut planar_decoder = EntityDecoder::new(&planar_source);
        let planar = router
            .process_representation_item(&planar_decoder.decode_by_id(30).unwrap(), &mut planar_decoder)
            .unwrap();
        assert!(
            (area(&planar) - 0.5).abs() < 1e-5,
            "planar B-spline face trim lost for degrees ({u}, {v}): area {}",
            area(&planar)
        );
    }
}
