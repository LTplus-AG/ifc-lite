// SPDX-License-Identifier: MPL-2.0
//! #15566 and #15568. Exercise the public CPU mesh and the records consumed
//! by GPU tessellation from the same STEP geometry, including the closing strip.
use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{
    mesh_check::is_watertight, GeometryRouter, GpuParametricWriter, Mesh, TessellationQuality,
    Vector3,
};
use std::f64::consts::TAU;

const DISK: u32 = 2;
const REVOLVED: u32 = 3;
const SURFACE: u32 = 4;

fn word(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}

fn sweep(solid: &str, gpu_kind: Option<u32>) -> (Mesh, Vec<u8>) {
    sweep_with_units(solid, gpu_kind, "")
}

fn sweep_with_units(solid: &str, gpu_kind: Option<u32>, units: &str) -> (Mesh, Vec<u8>) {
    let source = format!(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('circle.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCLOCALPLACEMENT($,#4);
#6=IFCCARTESIANPOINT((0.,100.,0.));
#7=IFCAXIS2PLACEMENT3D(#6,#2,#3);
#8=IFCCIRCLE(#7,10.);
#9=IFCAXIS2PLACEMENT3D(#6,#12,#3);
#10=IFCCIRCLE(#9,10.);
#11=IFCAXIS1PLACEMENT(#1,#12);
#12=IFCDIRECTION((0.,1.,0.));
#13=IFCPLANE(#4);
#14=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,2.);
#15=IFCCARTESIANPOINT((10.,0.));
#16=IFCAXIS2PLACEMENT2D(#15,$);
#17=IFCRECTANGLEPROFILEDEF(.AREA.,$,#16,1.,1.);
#18=IFCELLIPSE(#7,10.,6.);
{units}#20={solid};
#21=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#20));
#22=IFCPRODUCTDEFINITIONSHAPE($,$,(#21));
#23=IFCBUILDINGELEMENTPROXY('0011',$,'Sweep',$,$,#5,#22,$);
ENDSEC;
END-ISO-10303-21;"
    );
    let mut decoder = EntityDecoder::new(&source);
    let router = GeometryRouter::with_scale_and_quality(1.0, TessellationQuality::Medium);
    let item = decoder.decode_by_id(20).unwrap();
    let mesh = router
        .process_representation_item(&item, &mut decoder)
        .unwrap();
    assert!(is_watertight(&mesh), "{solid}");
    assert!(mesh.normals.iter().all(|v| v.is_finite()));
    let Some(kind) = gpu_kind else {
        return (mesh, Vec::new());
    };

    let product = decoder.decode_by_id(23).unwrap();
    let mut writer = GpuParametricWriter::new();
    assert!(
        router.try_extract_gpu_parametric_element(
            &product,
            &mut decoder,
            &|_| [1.0; 4],
            &|_| false,
            &mut writer
        ),
        "GPU sweep rejected for {solid}"
    );
    assert_eq!(writer.item_count(), 1);
    let bytes = writer.into_bytes();
    // IFGP v1 header, then a single item with no material extensions.
    assert_eq!(&bytes[..4], b"IFGP");
    assert_eq!(word(&bytes, 4), 1);
    assert_eq!(word(&bytes, 12), kind);
    assert_eq!(word(&bytes, 132) as usize, bytes.len() - 136);
    (mesh, bytes[136..].to_vec())
}

fn vertex(mesh: &Mesh, index: usize) -> Vector3<f64> {
    Vector3::from_column_slice(&mesh.positions[3 * index..3 * index + 3]).map(f64::from)
}

fn radial_cap_triangles(mesh: &Mesh, angle: f64) -> usize {
    let (sin, cos) = angle.sin_cos();
    mesh.indices
        .chunks_exact(3)
        .filter(|face| {
            face.iter().all(|&i| {
                let p = vertex(mesh, i as usize);
                p.x * cos - p.z * sin > 0.0 && (p.x * sin + p.z * cos).abs() < 0.00001
            })
        })
        .count()
}

#[test]
fn near_full_turns_keep_their_radial_caps_and_signed_angle() {
    for angle in [
        358.2_f64.to_radians(),
        359_f64.to_radians(),
        -359_f64.to_radians(),
        TAU - 0.0001,
    ] {
        let (mesh, payload) = sweep(
            &format!("IFCREVOLVEDAREASOLID(#17,#4,#11,{angle:.16})"),
            Some(REVOLVED),
        );
        assert_eq!(word(&payload, 24), (angle as f32).to_bits());
        assert_eq!(word(&payload, 32), 0);
        assert_eq!(radial_cap_triangles(&mesh, 0.0), 2);
        assert_eq!(radial_cap_triangles(&mesh, angle), 2);
        assert_eq!(mesh.indices.len() / 3, 24 * 8 + 4);
    }
}

#[test]
fn a_full_turn_including_numeric_roundoff_still_wraps() {
    // 6.28318 is a full turn authored to six significant digits in radians.
    for angle in [TAU, TAU - 1e-10, 6.28318] {
        let (mesh, payload) = sweep(
            &format!("IFCREVOLVEDAREASOLID(#17,#4,#11,{angle})"),
            Some(REVOLVED),
        );
        assert_eq!(word(&payload, 32), 1);
        assert_eq!(radial_cap_triangles(&mesh, 0.0), 0);
        assert_eq!(mesh.indices.len() / 3, 24 * 8);
    }
}

// #15566. Exercise the project's actual conversion factor on both paths.
// Checking the angle in the payload also catches a silently ignored unit.
fn converted_revolution(authored: &str, name: &str, factor: &str) -> (Mesh, Vec<u8>, f64) {
    let units = format!(
        "#30=IFCPROJECT('0001projectaaaaaaaaaaa',$,'P',$,$,$,$,(#31),#32);
#31=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#32=IFCUNITASSIGNMENT((#33,#34));
#33=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#34=IFCCONVERSIONBASEDUNIT(#35,.PLANEANGLEUNIT.,'{name}',#36);
#35=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);
#36=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE({factor}),#37);
#37=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
"
    );
    let (mesh, payload) = sweep_with_units(
        &format!("IFCREVOLVEDAREASOLID(#17,#4,#11,{authored})"),
        Some(REVOLVED),
        &units,
    );
    let radians = authored.parse::<f64>().unwrap() * factor.parse::<f64>().unwrap();
    assert_eq!(word(&payload, 24), (radians as f32).to_bits());
    (mesh, payload, radians)
}

#[test]
fn rounded_plane_angle_factors_still_close_authored_turns() {
    for (angle, unit, factor) in [
        ("360.", "DEGREE", "1.745E-2"),
        ("360.", "DEGREE", "0.017453"),
        ("360.", "DEGREE", "0.01745329"),
        ("359.9999", "DEGREE", "1.745E-2"),
        ("400.", "GON", "0.0157"),
        ("628.318", "CUSTOM", "0.01"),
    ] {
        let (mesh, payload, _) = converted_revolution(angle, unit, factor);
        assert_eq!(word(&payload, 32), 1, "{angle} {unit}, factor {factor}");
        assert_eq!(radial_cap_triangles(&mesh, 0.0), 0);
        assert_eq!(mesh.indices.len() / 3, 24 * 8);
    }
}

#[test]
fn partial_turns_keep_both_caps_at_the_declared_scale() {
    for (angle, unit, factor) in [
        ("359.", "DEGREE", "1.745E-2"),
        ("359.", "DEGREE", "0.017453292519943295"),
        ("359.999", "DEGREE", "1.745E-2"),
        ("399.", "GON", "0.0157"),
        // Just outside the degree recognition band. Its 360 units fall short.
        ("360.", "CUSTOM", "0.01743"),
    ] {
        let (mesh, payload, radians) = converted_revolution(angle, unit, factor);
        assert_eq!(word(&payload, 32), 0, "{angle} {unit}, factor {factor}");
        assert_eq!(radial_cap_triangles(&mesh, 0.0), 2);
        assert_eq!(radial_cap_triangles(&mesh, radians), 2);
        assert_eq!(mesh.indices.len() / 3, 24 * 8 + 4);
    }
}

// Positions, U and V are three consecutive arrays of f32 triples. Check
// every section plane against the analytic tangent, including the seam.
fn periodic_frames(payload: &[u8], start: usize, n: usize, normal: Vector3<f64>) {
    assert_eq!(payload.len(), start + 36 * n);
    let triple = |i: usize| {
        let lane = |k: usize| f64::from(f32::from_bits(word(payload, start + 12 * i + k)));
        Vector3::new(lane(0), lane(4), lane(8))
    };
    let center = Vector3::new(0.0, 100.0, 0.0);
    let step = TAU / n as f64;
    for i in 0..n {
        let next = (i + 1) % n;
        let radial = (triple(i) - center) / 10.0;
        assert!((radial.norm() - 1.0).abs() < 0.00001);
        assert!(((triple(next) - triple(i)).norm() - 20.0 * (step / 2.0).sin()).abs() < 0.00002);
        let u = triple(n + i);
        let v = triple(2 * n + i);
        assert!((u.cross(&v) - normal.cross(&radial)).norm() < 0.00001);
        // A planar frame cannot pick up a roll jump when the strip wraps.
        assert!(u.dot(&triple(n + next)) >= step.cos() - 0.00001);
        assert!(v.dot(&triple(2 * n + next)) >= step.cos() - 0.00001);
    }
}

#[test]
fn circular_rods_and_bores_close_once_in_their_own_plane() {
    for (curve, normal) in [(8, Vector3::z()), (10, Vector3::y())] {
        for (inner, walls) in [("$", 1_usize), ("0.5", 2)] {
            for bounds in ["$,$", "0.,6.283185307179586"] {
                let (mesh, payload) = sweep(
                    &format!("IFCSWEPTDISKSOLID(#{curve},1.,{inner},{bounds})"),
                    Some(DISK),
                );
                assert_eq!(word(&payload, 8), 24);
                assert_eq!(word(&payload, 12), 3);
                assert_eq!(word(&payload, 16), 24);
                periodic_frames(&payload, 20, 24, normal);
                assert_eq!(mesh.positions.len() / 3, 24 * 24 * walls);
                assert_eq!(mesh.indices.len() / 3, 2 * 24 * 24 * walls);
                let center = Vector3::new(10.0, 100.0, 0.0);
                let tangent = normal.cross(&Vector3::x());
                for j in 0..24 {
                    let offset = vertex(&mesh, j) - center;
                    assert!(offset.dot(&tangent).abs() < 0.00001);
                    assert!((offset.norm() - 1.0).abs() < 0.00001);
                }
            }
        }
    }
}

#[test]
fn both_area_sweeps_wrap_without_losing_the_reference_roll() {
    let (surface, payload) = sweep(
        "IFCSURFACECURVESWEPTAREASOLID(#14,#4,#8,$,$,#13)",
        Some(SURFACE),
    );
    assert_eq!(word(&payload, 0), 3);
    assert_eq!(word(&payload, 4), 4);
    assert_eq!(word(&payload, 8), 0);
    assert_eq!(word(&payload, 12), 24);
    periodic_frames(&payload, 16 + 4 * 8, 24, Vector3::z());

    // The fixed-reference variant currently uses CPU tessellation.
    let (fixed, _) = sweep(
        "IFCFIXEDREFERENCESWEPTAREASOLID(#14,#4,#8,0.,6.283185307179586,#2)",
        None,
    );
    for mesh in [&surface, &fixed] {
        assert_eq!(mesh.positions.len() / 3, 24 * 4);
        assert_eq!(mesh.indices.len() / 3, 24 * 8);
        for i in 0..4 {
            let p = vertex(mesh, i);
            assert!((p.z.abs() - 0.5).abs() < 0.00001);
            assert!((p.y - 100.0).abs() < 0.00001);
            assert!(((p.x - 10.0).abs() - 1.0).abs() < 0.00001);
        }
    }
}

#[test]
fn partial_circle_directrices_still_emit_both_caps() {
    let (disk, payload) = sweep(
        "IFCSWEPTDISKSOLID(#8,1.,$,0.,6.265732014659643)",
        Some(DISK),
    );
    assert_eq!(word(&payload, 12), 2);
    let n = word(&payload, 16) as usize;
    assert!(n > 2);
    assert_eq!(disk.positions.len() / 3, n * 24 + 2);
    assert_eq!(disk.indices.len() / 3, (n - 1) * 48 + 48);

    let (area, payload) = sweep(
        "IFCSURFACECURVESWEPTAREASOLID(#14,#4,#8,0.,1.5707963267948966,#13)",
        Some(SURFACE),
    );
    assert_eq!(word(&payload, 0), 2);
    let n = word(&payload, 12) as usize;
    assert!(n > 2);
    assert_eq!(area.indices.len() / 3, (n - 1) * 8 + 4);
}

// #15567 supplies the same closed samples for omitted ellipse trims. The
// explicit range exercises a complete ellipse even on the original sampler.
#[test]
fn a_full_ellipse_closes_with_cyclic_tangents_on_both_sweep_plans() {
    let (disk, disk_record) = sweep(
        "IFCSWEPTDISKSOLID(#18,1.,$,0.,6.283185307179586)",
        Some(DISK),
    );
    let (area, surface_record) = sweep(
        "IFCSURFACECURVESWEPTAREASOLID(#14,#4,#18,0.,6.283185307179586,#13)",
        Some(SURFACE),
    );
    assert_eq!(word(&disk_record, 12), 3);
    assert_eq!(word(&surface_record, 0), 3);
    let n = word(&disk_record, 16) as usize;
    assert!(n >= 4);
    assert_eq!(word(&surface_record, 12) as usize, n);
    for (mesh, width) in [(&disk, 24), (&area, 4)] {
        assert_eq!(mesh.positions.len() / 3, n * width);
        assert_eq!(mesh.indices.len() / 3, 2 * n * width);
        // At every parameter u the tangent is (-10 sin u, 6 cos u, 0).
        for i in 0..n {
            let (sin, cos) = (TAU * i as f64 / n as f64).sin_cos();
            let center = Vector3::new(10.0 * cos, 100.0 + 6.0 * sin, 0.0);
            let tangent = Vector3::new(-10.0 * sin, 6.0 * cos, 0.0).normalize();
            for j in 0..width {
                let offset = vertex(mesh, i * width + j) - center;
                assert!(offset.dot(&tangent).abs() < 0.00001);
            }
        }
    }
}
