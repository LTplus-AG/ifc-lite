// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14671. Check both hosts before and after their actual openings. The
//! profile seam and the Boolean patch are already open before subtraction.

#[path = "corpus/rtc_frame.rs"]
mod census_rtc;

use ifc_lite_core::{EntityDecoder, IfcSchema};
use ifc_lite_geometry::math::v3;
use ifc_lite_geometry::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{
    local_frame_set_enabled_override, void_index_from_content, Point2, ProfileProcessor,
    TessellationQuality,
};

// Segment two is reversed. The repeated starting point is a single join, but the
// short step inside segment one is authored independently of either join.
fn outline(join_x: &str, end: &str) -> Vec<Point2<f64>> {
    outline_from("0.", join_x, end)
}

fn outline_from(previous_x: &str, join_x: &str, end: &str) -> Vec<Point2<f64>> {
    let content = format!(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('join.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,1.));
#2=IFCCARTESIANPOINT((0.,0.25));
#3=IFCCARTESIANPOINT((0.,0.24999999999996));
#4=IFCCARTESIANPOINT(({previous_x},0.));
#5=IFCCARTESIANPOINT(({join_x},0.));
#6=IFCCARTESIANPOINT((2.,0.));
#7=IFCCARTESIANPOINT((2.,1.));
#8=IFCCARTESIANPOINT(({end}));
#11=IFCPOLYLINE((#1,#2,#3,#4));
#12=IFCPOLYLINE((#8,#7,#6,#5,#5));
#21=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#11);
#22=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.F.,#12);
#30=IFCCOMPOSITECURVE((#21,#22),.F.);
#31=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#30);
ENDSEC;
END-ISO-10303-21;"
    );
    let mut decoder = EntityDecoder::new(&content);
    let profile = decoder.decode_by_id(31).unwrap();
    ProfileProcessor::new(IfcSchema::new())
        .process(&profile, &mut decoder, TessellationQuality::Medium)
        .unwrap()
        .outer
}

#[test]
fn reversed_join_and_closing_seam_share_vertices_only_below_the_side_wall_floor() {
    let _lock = SETTINGS.lock().unwrap_or_else(|poison| poison.into_inner());
    let ring = outline("4.E-14", "4.E-14,1.");
    assert_eq!(ring, outline("0.", "0.,1."));
    assert_eq!(ring.len(), 7);
    assert!(ring[1].y > ring[2].y);
    assert_eq!(ring[3], Point2::origin());
    assert_eq!(ring.first(), ring.last());

    let separated = outline("2.E-10", "2.E-10,1.");
    assert_eq!(separated.len(), 8);
    assert_eq!(separated[4], Point2::new(2e-10, 0.));
    assert_eq!(separated[7], Point2::new(2e-10, 1.));

    // Already the same f32 corner, as on ISSUE_129 #12381.
    let shared = outline("0.", "0.,1.00000000000004");
    assert!(shared[6].y > shared[0].y);
    assert_eq!(shared[6].y as f32, shared[0].y as f32);

    let interior = outline_from("1.", "1.00000000000004", "0.,1.");
    assert_eq!(interior.len(), 8);
    assert!(interior[4].x > interior[3].x);
    assert_eq!(interior[4].x as f32, interior[3].x as f32);
}

struct Reset;
impl Drop for Reset {
    fn drop(&mut self) {
        local_frame_set_enabled_override(None);
        #[cfg(feature = "triangulation-alt")]
        ifc_lite_geometry::set_alt_triangulator(false);
    }
}

// These switches are global. Keep the two fixtures serialized even in
// a parallel test run, and report a failure in each independently.
static SETTINGS: std::sync::Mutex<()> = std::sync::Mutex::new(());

// Two unit cubes separated by 1/4096 m. Only the placement differs.
// At z=1 both facing rings round to 1000 mm. A lift of 3/8192 m
// puts them on opposite sides of the 1000.5 mm rounding boundary.
#[test]
fn only_the_retriangulated_boolean_loses_its_instance_14671() {
    check_boolean_instances("#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));");
}

#[test]
fn mapped_boolean_repairs_only_the_coincident_occurrence_14671() {
    check_boolean_instances(
        "
#30=IFCREPRESENTATIONMAP(#2,#12);
#31=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);
#32=IFCMAPPEDITEM(#30,#31);
#33=IFCSHAPEREPRESENTATION(#4,'Body','MappedRepresentation',(#32));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#33));
",
    );
}

fn check_boolean_instances(shape: &str) {
    let _lock = SETTINGS.lock().unwrap_or_else(|poison| poison.into_inner());
    let _reset = Reset;
    local_frame_set_enabled_override(Some(false));
    let content = format!(
        "
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,0.00001,#2,$);
#5=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);
#6=IFCDIRECTION((0.,0.,1.));
#7=IFCEXTRUDEDAREASOLID(#5,#2,#6,1.);
#8=IFCCARTESIANPOINT((0.,0.,1.000244140625));
#9=IFCAXIS2PLACEMENT3D(#8,$,$);
#10=IFCEXTRUDEDAREASOLID(#5,#9,#6,1.);
#11=IFCBOOLEANRESULT(.UNION.,#7,#10);
#12=IFCSHAPEREPRESENTATION(#4,'Body','CSG',(#11));
{shape}
#14=IFCCARTESIANPOINT((0.,0.,0.0003662109375));
#15=IFCAXIS2PLACEMENT3D(#14,$,$);
#16=IFCLOCALPLACEMENT($,#15);
#20=IFCWALL('0000000000000000000020',$,'Coincident',$,$,#3,#13,$,$);
#21=IFCWALL('0000000000000000000021',$,'Separate',$,$,#16,#13,$,$);
",
    );
    let mut decoder = EntityDecoder::new(&content);
    let router = ifc_lite_geometry::GeometryRouter::new();
    let board = decoder.decode_by_id(20).unwrap();
    let lifted = decoder.decode_by_id(21).unwrap();
    let coarse = |mesh: &ifc_lite_geometry::Mesh| {
        EdgeLedger::build(mesh, VertexKey::GridMul(1e3), Degenerate::SkipTriangle)
    };

    // The face-order path exposes the stamped occurrence before any repair.
    router.set_preserve_triangle_order(true);
    let original = router.process_element(&board, &mut decoder).unwrap();
    let identity = original.instance_meta.as_ref().unwrap().rep_identity;
    assert!(coarse(&original).multiplicity_defects().over_used >= 4);
    router.set_preserve_triangle_order(false);

    let repaired = router.process_element(&board, &mut decoder).unwrap();
    assert!(repaired.triangle_count() > original.triangle_count());
    assert!(repaired.instance_meta.is_none());
    let unchanged = router.process_element(&lifted, &mut decoder).unwrap();
    assert_eq!(unchanged.triangle_count(), original.triangle_count());
    assert_eq!(
        unchanged.instance_meta.as_ref().unwrap().rep_identity,
        identity
    );
    for mesh in [&repaired, &unchanged] {
        assert!((signed_volume(mesh) - 2.0).abs() < 0.00001);
        for (key, policy) in [
            (VertexKey::BitsZeroFolded, Degenerate::Reject),
            (VertexKey::GridMul(1e4), Degenerate::SkipTriangle),
            (VertexKey::GridMul(1e3), Degenerate::SkipTriangle),
        ] {
            let ledger = EdgeLedger::build(mesh, key, policy);
            assert!(!ledger.is_empty() && ledger.strictly_paired(), "{key:?}");
        }
    }
}

fn both_triangulators(check: fn(bool)) {
    let _lock = SETTINGS.lock().unwrap_or_else(|poison| poison.into_inner());
    let _reset = Reset;
    for alt in [false, true] {
        #[cfg(feature = "triangulation-alt")]
        ifc_lite_geometry::set_alt_triangulator(alt);
        #[cfg(not(feature = "triangulation-alt"))]
        if alt {
            continue;
        }
        check(alt);
    }
}

#[test]
fn wall_57084_stays_closed_through_the_opening() {
    both_triangulators(wall_57084);
}

#[test]
fn office_92642_stays_closed_through_the_opening() {
    let _lock = SETTINGS.lock().unwrap_or_else(|poison| poison.into_inner());
    let _reset = Reset;
    #[cfg(feature = "triangulation-alt")]
    ifc_lite_geometry::set_alt_triangulator(false);
    office_92642(false);
}

// Run independently so a default-diagonal failure cannot prevent the
// alternate diagonal from reaching the two frame checks (#14671).
#[cfg(feature = "triangulation-alt")]
#[test]
fn office_92642_alternate_diagonal_stays_paired_in_both_frames() {
    let _lock = SETTINGS.lock().unwrap_or_else(|poison| poison.into_inner());
    let _reset = Reset;
    ifc_lite_geometry::set_alt_triangulator(true);
    office_92642(true);
}

fn wall_57084(alt: bool) {
    let Some(content) = ifc_lite_testkit::fixture_text(
        "ara3d/ISSUE_129_N1540_17_EXE_MOD_448200_02_09_11SMC_IGC_V17.ifc",
    ) else {
        eprintln!("Skipping #57084, run pnpm fixtures");
        return;
    };
    let frame = census_rtc::ModelFrame::new(&content);
    let voids = void_index_from_content(&content, &mut frame.decoder());
    assert_eq!(voids[&57084], [57107]);
    for local in [false, true] {
        local_frame_set_enabled_override(Some(local));
        let [before, after] = [false, true].map(|cut| {
            let mut decoder = frame.decoder();
            let wall = decoder.decode_by_id(57084).unwrap();
            let router = frame.router(&mut decoder);
            let mesh = if cut {
                router.process_element_with_voids(&wall, &mut decoder, &voids)
            } else {
                router.process_element(&wall, &mut decoder)
            }.unwrap();
            let volume = signed_volume(&mesh);
            assert!(volume > 0.0, "alt={alt} local={local} cut={cut} signed volume={volume}");
            for (key, policy) in [
                (VertexKey::BitsZeroFolded, Degenerate::Reject),
                (VertexKey::GridMul(1e4), Degenerate::SkipTriangle),
            ] {
                let ledger = EdgeLedger::build(&mesh, key, policy);
                eprintln!(
                    "#57084 alt={alt} local={local} cut={cut} {key:?} triangles={} open={} volume={volume}",
                    mesh.indices.len() / 3, ledger.unbalanced().count()
                );
                assert!(!ledger.is_empty() && ledger.strictly_paired());
            }
            // Area checks both skins and the reveals independently of volume.
            // #57064 has a circular end. Compute its section by integrating
            // the left arc x = cx - sqrt(r² - (y - cy)²) between y = ±0.1.
            let expected = wall_area() + if cut { 4.0 * 0.65 * 0.2 - 2.0 * 0.65 * 0.65 } else { 0.0 };
            let area: f64 = mesh.indices.as_chunks::<3>().0.iter().map(|tri| {
                let [a, b, c] = tri.map(|i| mesh.positions.as_chunks::<3>().0[i as usize].map(f64::from));
                0.5 * v3::norm(v3::tri_normal(a, b, c))
            }).sum();
            // Allow 1 dm² for tessellation of the arc and f32 placement.
            assert!((area - expected).abs() < 0.01, "#57084 {cut} area {area} vs {expected}");
            volume
        });
        // #57093 cuts 650 mm square through 200 mm of wall. Allow 1 litre
        // for coordinate and kernel rounding over the entire wall surface.
        assert!((after - 7.7196).abs() < 0.001, "retained {after}");
        assert!(
            (before - after - 0.65 * 0.65 * 0.2).abs() < 0.001,
            "{before} -> {after}"
        );
    }
}

fn wall_area() -> f64 {
    let (width, cx, cy, radius) = (6.73664869530552, 18.3366947095982, 1.62500069737429, 18.4);
    let integral = |y: f64| {
        let z = y - cy;
        0.5 * (z * (radius * radius - z * z).sqrt() + radius * radius * (z / radius).asin())
    };
    let section = (width - cx) * 0.2 + integral(0.1) - integral(-0.1);
    let arc = radius * (275.379381172273_f64 - 274.754154771344).to_radians();
    let perimeter = 2.0 * width - 0.0177326048812133 + 0.2 + arc;
    2.0 * section + 5.8 * perimeter
}

// The door reaches the layer through the wall aggregate. A closed mesh
// obtained by skipping the opening or dropping the thin board is a failure.
fn office_92642(alt: bool) {
    let Some(content) = ifc_lite_testkit::fixture_text("ara3d/S_Office_Integrated Design Archi.ifc") else {
        eprintln!("Skipping #92642, run pnpm fixtures");
        return;
    };
    let frame = census_rtc::ModelFrame::new(&content);
    let voids = void_index_from_content(&content, &mut frame.decoder());
    assert!(voids[&92642].contains(&94698));
    for local in [false, true] {
        local_frame_set_enabled_override(Some(local));
        let [before, after] = [false, true].map(|cut| {
            let mut decoder = frame.decoder();
            let board = decoder.decode_by_id(92642).unwrap();
            let router = frame.router(&mut decoder);
            let mesh = if cut {
                router.process_element_with_voids(&board, &mut decoder, &voids)
            } else {
                router.process_element(&board, &mut decoder)
            }.unwrap();
            let volume = signed_volume(&mesh);
            assert!(volume > 0.0, "alt={alt} local={local} cut={cut} signed volume={volume}");
            for (key, policy) in [
                (VertexKey::BitsZeroFolded, Degenerate::Reject),
                (VertexKey::GridMul(1e4), Degenerate::SkipTriangle),
            ] {
                let ledger = EdgeLedger::build(&mesh, key, policy);
                // A diagonal used twice each way has zero net boundary.
                let open = ledger.unbalanced().count();
                let paired = ledger.strictly_paired();
                let over = ledger.multiplicity_defects().over_used;
                let reading = format!(
                    "#92642 alt={alt} local={local} cut={cut} {key:?} triangles={} open={open} over={over} paired={paired} volume={volume}",
                    mesh.triangle_count()
                );
                eprintln!("{reading}");
                if !paired {
                    dump_incidence(&mesh, key);
                }
                assert!(!ledger.is_empty() && open == 0 && over == 0 && paired, "{reading}");
            }
            let coarse = EdgeLedger::build(&mesh, VertexKey::GridMul(1e3), Degenerate::SkipTriangle);
            eprintln!(
                "#92642 alt={alt} local={local} cut={cut} 1mm open={} over={}",
                coarse.unbalanced().count(), coarse.multiplicity_defects().over_used
            );
            if !coarse.strictly_paired() {
                eprintln!("board origin={:?} restored={:?} instanced={}", mesh.origin, mesh.restored_needles, mesh.instance_meta.is_some());
                for (i, tri) in mesh.indices.as_chunks::<3>().0.iter().enumerate() {
                    let points = tri.map(|v| mesh.positions.as_chunks::<3>().0[v as usize]);
                    let normals = tri.map(|v| mesh.normals.as_chunks::<3>().0.get(v as usize));
                    eprintln!("face {i} indices={tri:?} points={points:?} normals={normals:?}");
                }
            }
            assert!(!coarse.is_empty() && coarse.strictly_paired(), "#92642 1 mm alt={alt} local={local} cut={cut}");
            if !local && !cut {
                assert!(mesh.instance_meta.is_none(), "repaired #92642 still shares its template");
            }
            if cut {
                if local {
                    assert_ne!(mesh.origin, [0.; 3], "lost local placement on #92642");
                }
                assert!(mesh.triangle_count() >= 67, "lost surface on #92642");
            }
            volume
        });
        // A 15 mm board with a 900 x 2100 mm door (#94682). Account for
        // the slight taper and for rounding across the full 3.75 m span.
        assert!((before - 0.1455).abs() < 0.0005, "before {before}");
        assert!((before - after - 0.9 * 2.1 * 0.015).abs() < 0.0005, "{before} -> {after}");
    }

    // Additional world-frame report, already repaired independently.
    if !alt {
        local_frame_set_enabled_override(Some(false));
        let mut decoder = frame.decoder();
        let board = decoder.decode_by_id(953100).unwrap();
        let mesh = frame.router(&mut decoder)
            .process_element_with_voids(&board, &mut decoder, &voids).unwrap();
        for key in [VertexKey::BitsZeroFolded, VertexKey::GridMul(1e5)] {
            let edges = EdgeLedger::build(&mesh, key, Degenerate::SkipTriangle);
            assert!(!edges.is_empty() && edges.strictly_paired(), "#953100 {key:?}");
        }
        let volume = signed_volume(&mesh);
        assert!(volume > 0.0 && (volume - 0.087432).abs() < 0.0005);
    }
}

// Keep the actual incident faces if an exact or fine-grid assertion
// stops the test before it can reach the millimetre diagnostics.
fn dump_incidence(mesh: &ifc_lite_geometry::Mesh, key: VertexKey) {
    let points = mesh.positions.as_chunks::<3>().0;
    let mut uses = std::collections::BTreeMap::<_, Vec<_>>::new();
    for (i, t) in mesh.indices.as_chunks::<3>().0.iter().enumerate() {
        let [a, b, c] = t.map(|v| key.point(points[v as usize]).unwrap());
        if a == b || b == c || c == a {
            continue;
        }
        for (u, v) in [(a, b), (b, c), (c, a)] {
            uses.entry((u.min(v), u.max(v)))
                .or_default()
                .push((i, u < v));
        }
    }
    eprintln!(
        "origin={:?} restored={:?}",
        mesh.origin, mesh.restored_needles
    );
    for (edge, faces) in uses {
        if faces.len() == 2 && faces[0].1 != faces[1].1 {
            continue;
        }
        eprintln!("edge={edge:?}");
        for (i, forward) in faces {
            let tri = mesh.indices.as_chunks::<3>().0[i];
            eprintln!(
                "face {i} forward={forward} points={:?}",
                tri.map(|v| points[v as usize])
            );
        }
    }
}

struct RealHostCheck<'a> {
    path: &'a str,
    id: u32,
    expected_voids: &'a [u32],
    expected_vol: f64,
    vol_tol: f64,
    min_tris: usize,
    checks: &'a [(VertexKey, Degenerate)],
}

fn check_14671_real_host(spec: &RealHostCheck<'_>, alt: bool) {
    let Some(content) = ifc_lite_testkit::fixture_text(spec.path) else {
        eprintln!("Skipping #{}, run pnpm fixtures", spec.id);
        return;
    };
    let frame = census_rtc::ModelFrame::new(&content);
    let voids = void_index_from_content(&content, &mut frame.decoder());
    assert_eq!(
        voids.get(&spec.id).map(Vec::as_slice),
        Some(spec.expected_voids),
        "#{} voids",
        spec.id
    );
    for local in [false, true] {
        local_frame_set_enabled_override(Some(local));
        let mut decoder = frame.decoder();
        let element = decoder.decode_by_id(spec.id).unwrap();
        let mesh = frame
            .router(&mut decoder)
            .process_element_with_voids(&element, &mut decoder, &voids)
            .unwrap();
        assert_eq!(
            mesh.origin != [0.0; 3],
            local,
            "#{} alt={alt} local={local} origin={:?}",
            spec.id,
            mesh.origin
        );
        let volume = signed_volume(&mesh);
        assert!(
            volume > 0.0 && (volume - spec.expected_vol).abs() < spec.vol_tol,
            "#{} alt={alt} local={local} volume={volume} expected={}",
            spec.id,
            spec.expected_vol
        );
        assert!(
            mesh.triangle_count() >= spec.min_tris,
            "#{} alt={alt} local={local} triangles={} < {}",
            spec.id,
            mesh.triangle_count(),
            spec.min_tris
        );
        for &(key, policy) in spec.checks {
            let edges = EdgeLedger::build(&mesh, key, policy);
            let open = edges.unbalanced().count();
            let over = edges.multiplicity_defects().over_used;
            let paired = !edges.is_empty() && edges.strictly_paired();
            eprintln!(
                "#{} alt={alt} local={local} {key:?} triangles={} open={open} over={over} rejected={} paired={paired} volume={volume}",
                spec.id,
                mesh.triangle_count(),
                edges.rejected()
            );
            assert!(
                paired && open == 0 && over == 0,
                "#{} alt={alt} local={local} {key:?} open={open} over={over} rejected={}",
                spec.id,
                edges.rejected()
            );
        }
    }
}

// #14671: real-file closure in both frames and triangulators for dental #1757.
#[test]
fn dental_1757_stays_closed_in_both_frames_14671() {
    both_triangulators(|alt| {
        check_14671_real_host(
            &RealHostCheck {
                path: "ara3d/dental_clinic.ifc",
                id: 1757,
                expected_voids: &[3385],
                expected_vol: 7.054892,
                vol_tol: 0.001,
                min_tris: 20,
                checks: &[
                    (VertexKey::BitsZeroFolded, Degenerate::Reject),
                    (VertexKey::GridMul(1e4), Degenerate::SkipTriangle),
                ],
            },
            alt,
        );
    });
}

// #14671: real-file closure in both frames and triangulators for dental #1673.
#[test]
fn dental_1673_stays_closed_in_both_frames_14671() {
    both_triangulators(|alt| {
        check_14671_real_host(
            &RealHostCheck {
                path: "ara3d/dental_clinic.ifc",
                id: 1673,
                expected_voids: &[3372],
                expected_vol: 7.054892,
                vol_tol: 0.001,
                min_tris: 20,
                checks: &[
                    (VertexKey::BitsZeroFolded, Degenerate::Reject),
                    (VertexKey::GridMul(1e4), Degenerate::SkipTriangle),
                ],
            },
            alt,
        );
    });
}

// #14671 comment: real-file closure in both frames and triangulators for S_Office #953100.
#[test]
fn board_953100_stays_closed_in_both_frames_14671() {
    both_triangulators(|alt| {
        check_14671_real_host(
            &RealHostCheck {
                path: "ara3d/S_Office_Integrated Design Archi.ifc",
                id: 953100,
                expected_voids: &[955202, 955237],
                expected_vol: 0.087432,
                vol_tol: 0.0005,
                min_tris: 129,
                checks: &[
                    (VertexKey::BitsZeroFolded, Degenerate::SkipTriangle),
                    (VertexKey::GridMul(1e5), Degenerate::SkipTriangle),
                    (VertexKey::GridMul(1e4), Degenerate::SkipTriangle),
                ],
            },
            alt,
        );
    });
}
