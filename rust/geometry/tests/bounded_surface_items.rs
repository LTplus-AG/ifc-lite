// SPDX-License-Identifier: MPL-2.0

use ifc_lite_geometry::{GeometryRouter, Mesh, Point3};
use ifc_lite_core::EntityDecoder;

const PROBES: &str = include_str!(
    "../../../tools/ifcopenshell_reference/spec_probes/representation_surfaces.ifc"
);

fn element_mesh(source: &str, id: u32, angle_scale: f64) -> Mesh {
    let mut decoder = EntityDecoder::new(source);
    decoder.seed_unit_scales(1.0, angle_scale);
    let entity = decoder.decode_by_id(id).unwrap();
    GeometryRouter::new()
        .process_element(&entity, &mut decoder)
        .unwrap_or_else(|error| panic!("product #{id}: {error}"))
}

fn area(mesh: &Mesh) -> f64 {
    mesh.indices
        .chunks_exact(3)
        .map(|triangle| {
            let point = |i: usize| {
                let index = triangle[i] as usize * 3;
                Point3::new(
                    f64::from(mesh.positions[index]),
                    f64::from(mesh.positions[index + 1]),
                    f64::from(mesh.positions[index + 2]),
                )
            };
            (point(1) - point(0)).cross(&(point(2) - point(0))).norm() * 0.5
        })
        .sum()
}

#[test]
fn curve_bounded_plane_body_uses_basis_frame_and_keeps_holes() {
    let mesh = element_mesh(PROBES, 92, 1.0);
    assert!(
        (area(&mesh) - 1.0).abs() < 1e-6,
        "square area {}",
        area(&mesh)
    );

    let source = PROBES.replace(
        "#86=IFCCURVEBOUNDEDPLANE(#79,#85,());",
        "#86=IFCCURVEBOUNDEDPLANE(#79,#85,(#204));
         #200=IFCCARTESIANPOINT((0.25,0.25));
         #201=IFCCARTESIANPOINT((0.25,0.75));
         #202=IFCCARTESIANPOINT((0.75,0.75));
         #203=IFCCARTESIANPOINT((0.75,0.25));
         #204=IFCPOLYLINE((#200,#201,#202,#203,#200));",
    );
    let mesh = element_mesh(&source, 92, 1.0);
    assert!((area(&mesh) - 0.75).abs() < 1e-6);
    assert!(mesh
        .positions
        .chunks_exact(3)
        .all(|p| (p[0] - 10.0).abs() <= 1.0));
}

#[test]
fn rectangular_cylinder_body_uses_angle_units_and_cyclic_trim_sense() {
    use std::f64::consts::PI;
    let mesh = element_mesh(PROBES, 102, 1.0);
    assert!(
        (area(&mesh) - PI).abs() < 0.005,
        "quarter cylinder area {}",
        area(&mesh)
    );

    let source = PROBES.replace(
        "0.,0.,1.5707963267948966,2.,.T.,.T.",
        "45.,0.,315.,2.,.F.,.T.",
    );
    let mesh = element_mesh(&source, 102, PI / 180.0);
    assert!(
        (area(&mesh) - PI).abs() < 0.005,
        "seam-crossing cylinder area {}",
        area(&mesh)
    );
    assert!(mesh.positions.chunks_exact(3).all(|p| p[0] >= 14.7));
}

#[test]
fn rectangular_trim_evaluates_each_basis_in_its_own_parameter_domain() {
    use std::f64::consts::PI;
    let bases = [
        ("IFCPLANE(#94)", "0.,2.,3.,0.,.T.,.F.", "", 6.0),
        ("IFCSPHERICALSURFACE(#94,1.)", "0.,0.,1.5707963267948966,1.5707963267948966,.T.,.T.", "", PI / 2.0),
        ("IFCTOROIDALSURFACE(#94,2.,0.5)", "0.,0.,1.5707963267948966,1.5707963267948966,.T.,.T.", "", PI / 4.0 * (PI + 0.5)),
        ("IFCCONICALSURFACE(#94,1.,0.5235987755982988)", "0.,0.,1.5707963267948966,2.,.T.,.T.", "", 1.5 * PI),
        ("IFCSURFACEOFLINEAREXTRUSION(#209,#94,#210,4.)", "0.25,0.25,0.75,0.75,.T.,.T.",
            "#205=IFCCARTESIANPOINT((0.,0.));#206=IFCCARTESIANPOINT((4.,0.));
             #208=IFCPOLYLINE((#205,#206));#209=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#208);
             #210=IFCDIRECTION((0.,0.,1.));", 4.0),
        ("IFCSURFACEOFREVOLUTION(#209,#94,#210)", "0.,0.25,1.5707963267948966,0.75,.T.,.T.",
            "#205=IFCCARTESIANPOINT((1.,0.));#206=IFCCARTESIANPOINT((1.,4.));
             #208=IFCPOLYLINE((#205,#206));#209=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#208);
             #210=IFCAXIS1PLACEMENT(#207,#211);#207=IFCCARTESIANPOINT((0.,0.,0.));#211=IFCDIRECTION((0.,1.,0.));", PI),
        ("IFCBSPLINESURFACEWITHKNOTS(1,1,((#200,#201),(#202,#203)),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(2.,6.),(3.,7.),.UNSPECIFIED.)",
            "3.,6.,5.,4.,.T.,.F.", "#200=IFCCARTESIANPOINT((0.,0.,0.));#201=IFCCARTESIANPOINT((0.,4.,0.));
              #202=IFCCARTESIANPOINT((4.,0.,0.));#203=IFCCARTESIANPOINT((4.,4.,0.));", 4.0),
    ];
    for (basis, trim, extra, expected) in bases {
        let source = PROBES
            .replace(
                "#95=IFCCYLINDRICALSURFACE(#94,1.);",
                &format!("#95={basis};{extra}"),
            )
            .replace(
                "#96=IFCRECTANGULARTRIMMEDSURFACE(#95,0.,0.,1.5707963267948966,2.,.T.,.T.);",
                &format!("#96=IFCRECTANGULARTRIMMEDSURFACE(#95,{trim});"),
            );
        let actual = area(&element_mesh(&source, 102, 1.0));
        assert!(
            (actual - expected).abs() < 0.005,
            "{basis}: area {actual}, expected {expected}"
        );
    }
}

#[test]
fn curve_bounded_surface_evaluates_pcurves_and_implicit_outer() {
    let explicit = PROBES.replace(
        "#86=IFCCURVEBOUNDEDPLANE(#79,#85,());",
        "#86=IFCCURVEBOUNDEDSURFACE(#79,(#213),.F.);
         #210=IFCDEFINITIONALREPRESENTATION(#4,$,$,(#85));
         #211=IFCPCURVE(#79,#210);
         #212=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#211);
         #213=IFCOUTERBOUNDARYCURVE((#212),.F.);",
    );
    assert!((area(&element_mesh(&explicit, 92, 1.0)) - 1.0).abs() < 1e-6);

    let implicit = explicit
        .replace(
            "IFCCURVEBOUNDEDSURFACE(#79,(#213),.F.)",
            "IFCCURVEBOUNDEDSURFACE(#214,(#213),.T.)",
        )
        .replace("IFCPCURVE(#79,#210)", "IFCPCURVE(#214,#210)")
        .replace(
            "#213=IFCOUTERBOUNDARYCURVE((#212),.F.);",
            "#213=IFCBOUNDARYCURVE((#212),.F.);
             #214=IFCRECTANGULARTRIMMEDSURFACE(#79,-0.5,-0.5,1.5,1.5,.T.,.T.);",
        );
    assert!((area(&element_mesh(&implicit, 92, 1.0)) - 3.0).abs() < 1e-6);
}

/// IFC4 and IFC4.3 type `IfcPcurve.ReferenceCurve` as the 2D curve itself,
/// not a representation wrapping it (#11971 review): a p-curve on the
/// closed polyline directly bounds the same unit square.
#[test]
fn curve_bounded_surface_reads_a_pcurve_on_a_direct_curve() {
    let direct = PROBES.replace(
        "#86=IFCCURVEBOUNDEDPLANE(#79,#85,());",
        "#86=IFCCURVEBOUNDEDSURFACE(#79,(#213),.F.);
         #211=IFCPCURVE(#79,#85);
         #212=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#211);
         #213=IFCOUTERBOUNDARYCURVE((#212),.F.);",
    );
    assert!((area(&element_mesh(&direct, 92, 1.0)) - 1.0).abs() < 1e-6);
}

#[test]
fn bounded_basis_faces_keep_their_topological_extent_in_surface_models() {
    let source = PROBES.replace(
        "#97=IFCSHAPEREPRESENTATION(#4,'Body','Surface3D',(#96));",
        "#97=IFCSHAPEREPRESENTATION(#4,'Body','Surface3D',(#210));
         #200=IFCCARTESIANPOINT((15.,0.,0.));
         #201=IFCCARTESIANPOINT((14.,1.,0.));
         #202=IFCCARTESIANPOINT((14.,1.,1.));
         #203=IFCCARTESIANPOINT((15.,0.,1.));
         #204=IFCPOLYLOOP((#200,#201,#202,#203));
         #205=IFCFACEOUTERBOUND(#204,.T.);
         #206=IFCFACESURFACE((#205),#96,.T.);
         #207=IFCCONNECTEDFACESET((#206));
         #208=IFCOPENSHELL((#206));
         #209=IFCSHELLBASEDSURFACEMODEL((#208));
         #210=IFCFACEBASEDSURFACEMODEL((#207));",
    );
    // The topology takes half the basis height and follows the cylinder
    // instead of the flat chord between its four corners.
    for item in [206, 209, 210] {
        let source = source.replace(
            ",'Surface3D',(#210));",
            &format!(",'Surface3D',(#{item}));"),
        );
        let actual = area(&element_mesh(&source, 102, 1.0));
        assert!(
            (actual - std::f64::consts::FRAC_PI_2).abs() < 0.005,
            "item #{item}: {actual}"
        );
    }
}

#[test]
fn bounded_basis_faces_on_other_surfaces_mesh_as_faces_on_the_basis() {
    // A quarter turn of a unit circle about (x, 0) from `start` radians, up
    // the height 0 to 1 and back, as a face loop of points on the cylinder.
    let face = |basis: &str, extra: &str, x: f64, start: f64| {
        let mut points = String::new();
        let mut ids = Vec::new();
        for (row, z) in [(0, 0.0), (1, 1.0)] {
            for step in 0..=8 {
                let k = if row == 0 { step } else { 8 - step };
                let angle = start + std::f64::consts::FRAC_PI_2 * k as f64 / 8.0;
                let id = 300 + ids.len();
                points += &format!(
                    "#{id}=IFCCARTESIANPOINT(({:?},{:?},{z:?}));",
                    x + angle.cos(),
                    angle.sin()
                );
                ids.push(format!("#{id}"));
            }
        }
        PROBES
            .replace(
                "#95=IFCCYLINDRICALSURFACE(#94,1.);",
                &format!("#95={basis};{extra}"),
            )
            .replace(
                "#97=IFCSHAPEREPRESENTATION(#4,'Body','Surface3D',(#96));",
                &format!(
                    "#97=IFCSHAPEREPRESENTATION(#4,'Body','Surface3D',(#227));
                     {points}
                     #224=IFCPOLYLOOP(({}));
                     #225=IFCFACEOUTERBOUND(#224,.T.);
                     #226=IFCFACESURFACE((#225),#96,.T.);
                     #227=IFCFACEBASEDSURFACEMODEL((#228));
                     #228=IFCCONNECTEDFACESET((#226));",
                    ids.join(",")
                ),
            )
    };
    // Quarter cylinders of radius 1 and height 1: pi/2 on the surface.
    let cases = [
        (
            "IFCRATIONALBSPLINESURFACEWITHKNOTS(2,1,((#200,#201),(#202,#203),(#204,#205)),.UNSPECIFIED.,.F.,.F.,.F.,(3,3),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.,((1.,1.),(0.7071067811865476,0.7071067811865476),(1.,1.)))",
            "#200=IFCCARTESIANPOINT((1.,0.,0.));#201=IFCCARTESIANPOINT((1.,0.,1.));
             #202=IFCCARTESIANPOINT((1.,1.,0.));#203=IFCCARTESIANPOINT((1.,1.,1.));
             #204=IFCCARTESIANPOINT((0.,1.,0.));#205=IFCCARTESIANPOINT((0.,1.,1.));",
            0.0,
            0.0,
        ),
        (
            "IFCSURFACEOFLINEAREXTRUSION(#209,#94,#210,4.)",
            "#205=IFCCARTESIANPOINT((0.,0.));#206=IFCAXIS2PLACEMENT2D(#205,$);
             #208=IFCCIRCLE(#206,1.);#209=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#208);
             #210=IFCDIRECTION((0.,0.,1.));",
            14.0,
            std::f64::consts::FRAC_PI_4,
        ),
    ];
    for (basis, extra, x, start) in cases {
        let actual = area(&element_mesh(&face(basis, extra, x, start), 102, 1.0));
        assert!(
            (actual - std::f64::consts::FRAC_PI_2).abs() < 0.01,
            "{basis}: area {actual}"
        );
    }
}

#[test]
fn bounded_plane_rebases_at_large_placement_before_narrowing() {
    let source = PROBES.replace("(10.0,0.0,0.0)", "(90000000.0,0.0,0.0)");
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(92).unwrap();
    let mut router = GeometryRouter::new();
    router.set_rtc_offset((90000000.0, 0.0, 0.0));
    let mesh = router.process_element(&entity, &mut decoder).unwrap();
    assert!(
        (area(&mesh) - 1.0).abs() < 1e-6,
        "area after RTC: {}",
        area(&mesh)
    );
}

/// A revolution placed at the origin whose generator and axis sit a
/// thousand kilometres out: the RTC probe read the placement's location,
/// (0, 0, 0), so the trimmed surface was not rebased before narrowing to
/// f32 and its 0.01 radius collapsed (#11971 review). The probe now
/// reads the generator's first point on the surface.
#[test]
fn far_revolution_on_an_identity_placement_rebases_before_narrowing() {
    let source = PROBES
        .replace(
            "#95=IFCCYLINDRICALSURFACE(#94,1.);",
            "#95=IFCSURFACEOFREVOLUTION(#3009,#3006,#3010);
             #3001=IFCCARTESIANPOINT((1000000.01,0.));#3002=IFCCARTESIANPOINT((1000000.01,1.));
             #3008=IFCPOLYLINE((#3001,#3002));#3009=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#3008);
             #3005=IFCCARTESIANPOINT((0.,0.,0.));#3006=IFCAXIS2PLACEMENT3D(#3005,$,$);
             #3010=IFCAXIS1PLACEMENT(#3007,#3011);#3007=IFCCARTESIANPOINT((1000000.,0.,0.));#3011=IFCDIRECTION((0.,1.,0.));",
        )
        .replace(
            "#96=IFCRECTANGULARTRIMMEDSURFACE(#95,0.,0.,1.5707963267948966,2.,.T.,.T.);",
            "#96=IFCRECTANGULARTRIMMEDSURFACE(#95,0.,0.,1.5707963267948966,1.,.T.,.T.);",
        );
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(102).unwrap();
    let mut router = GeometryRouter::new();
    router.set_rtc_offset((1000000.0, 0.0, 0.0));
    let mesh = router.process_element(&entity, &mut decoder).unwrap();
    // A quarter turn of radius 0.01, one unit long.
    let expected = std::f64::consts::FRAC_PI_2 * 0.01;
    assert!((area(&mesh) - expected).abs() < 1e-4, "area after RTC: {}, expected {expected}", area(&mesh));
}

/// The same far quarter turn with an IfcLine generator, which the mesher
/// reads but the vertex sampler does not: the probe fell back to the
/// identity placement and the 0.01 radius collapsed (#11971 review).
#[test]
fn far_revolution_with_a_line_generator_rebases_before_narrowing() {
    let source = PROBES
        .replace(
            "#95=IFCCYLINDRICALSURFACE(#94,1.);",
            "#95=IFCSURFACEOFREVOLUTION(#3009,#3006,#3010);
             #3001=IFCCARTESIANPOINT((1000000.01,0.));#3014=IFCDIRECTION((0.,1.));#3013=IFCVECTOR(#3014,1.);
             #3008=IFCLINE(#3001,#3013);#3009=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#3008);
             #3005=IFCCARTESIANPOINT((0.,0.,0.));#3006=IFCAXIS2PLACEMENT3D(#3005,$,$);
             #3010=IFCAXIS1PLACEMENT(#3007,#3011);#3007=IFCCARTESIANPOINT((1000000.,0.,0.));#3011=IFCDIRECTION((0.,1.,0.));",
        )
        .replace(
            "#96=IFCRECTANGULARTRIMMEDSURFACE(#95,0.,0.,1.5707963267948966,2.,.T.,.T.);",
            "#96=IFCRECTANGULARTRIMMEDSURFACE(#95,0.,0.,1.5707963267948966,1.,.T.,.T.);",
        );
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(102).unwrap();
    let mut router = GeometryRouter::new();
    router.set_rtc_offset((1000000.0, 0.0, 0.0));
    let mesh = router.process_element(&entity, &mut decoder).unwrap();
    let expected = std::f64::consts::FRAC_PI_2 * 0.01;
    assert!((area(&mesh) - expected).abs() < 1e-4, "area after RTC: {}, expected {expected}", area(&mesh));
}
