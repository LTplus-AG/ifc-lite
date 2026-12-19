// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! PDF vector preparation and fill planning through the public API (#14048):
//! the fidelity sentence names every omission kind, closed dashes whose ends
//! meet on the seam are reported before planning, and the bottom paint is not
//! charged for an occlusion union nothing reads.

use ifc_lite_processing::appearance::{
    plan_pdf_fill_annotation, AnnotationPlaneFrame, PdfFillAnnotationRequest,
};
use ifc_lite_processing::pdf_vector::{
    prepare_pdf_vector_page, PdfVectorOperation, PdfVectorOperator as Op, PdfVectorPage,
    PdfVectorPaint, PreparedPdfVectorPage,
};

const IFC: &str = "ISO-10303-21;HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('pdf.ifc','2026-12-19T00:00:00',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#11=IFCLOCALPLACEMENT($,#5);
#40=IFCBUILDINGSTOREY('0Storey0000000000000000',$,'Level',$,$,#11,$,$,.ELEMENT.,0.);
ENDSEC;END-ISO-10303-21;";

fn page(version: Option<&str>, ops: Vec<Op>) -> PdfVectorPage {
    PdfVectorPage {
        pdf_sha256: "a".repeat(64),
        decoder_version: "6.3.289".into(),
        pdf_format_version: version.map(str::to_owned),
        page_number: 1,
        view_box: [0., 0., 8., 8.],
        user_unit: 1.,
        intrinsic_rotation: 0,
        model_metres_from_pdf: [1., 0., 0., 1., 0., 0.],
        calibration_key: "calibration-v1".into(),
        tolerance_metres: 0.0001,
        operations: ops
            .into_iter()
            .enumerate()
            .map(|(i, operation)| PdfVectorOperation {
                ordinal: i as u32,
                operation,
            })
            .collect(),
    }
}

fn request(page: PdfVectorPage) -> PdfFillAnnotationRequest {
    PdfFillAnnotationRequest {
        schema: "IFC4".into(),
        source_revision: "pdf-14048".into(),
        next_express_id: 100,
        container_id: 40,
        global_id: "0aaaaaaaaaaaaaaaaaaaaa".into(),
        containment_global_id: "0bbbbbbbbbbbbbbbbbbbbb".into(),
        property_set_global_id: "0cccccccccccccccccccc1".into(),
        property_relation_global_id: "0cccccccccccccccccccc2".into(),
        name: "PDF 14048".into(),
        accepted_fidelity_sha256: None,
        frame: AnnotationPlaneFrame {
            origin: [0., 0., 0.],
            axis_u: [1., 0., 0.],
            axis_v: [0., 0., 1.],
            size_metres: [8., 8.],
        },
        page,
    }
}

/// A closed 4 x 4 square from (1, 1): perimeter 16.
fn square() -> Vec<f64> {
    vec![0., 1., 1., 1., 5., 1., 1., 5., 5., 1., 1., 5., 4.]
}

fn dashed_square(lengths: Vec<f64>) -> Vec<Op> {
    vec![
        Op::LineWidth { width: 0.5 },
        Op::Dash { lengths, phase: 0. },
        Op::Path {
            paint: PdfVectorPaint::Stroke,
            commands: square(),
        },
    ]
}

fn visible_kinds(prepared: &PreparedPdfVectorPage) -> Vec<&str> {
    prepared
        .fidelity
        .summary
        .iter()
        .filter(|s| s.visible_count > 0)
        .map(|s| s.kind.as_str())
        .collect()
}

#[test]
fn issue_14048_describe_spells_out_dash_version_and_dash_topology_omissions() {
    // No PDF version: the seam semantics of a closed dash are unknown.
    let unversioned = prepare_pdf_vector_page(&page(None, dashed_square(vec![4., 4.]))).unwrap();
    assert_eq!(visible_kinds(&unversioned), ["dashVersion"]);
    assert_eq!(
        unversioned.fidelity.describe(),
        "partial conversion; omitted 1 closed dashed stroke without a PDF version",
    );
    // PDF 1.x: one dash covers the whole perimeter, so its capped ends coincide.
    let capped = prepare_pdf_vector_page(&page(Some("1.7"), dashed_square(vec![100., 1.]))).unwrap();
    assert_eq!(visible_kinds(&capped), ["dashTopology"]);
    assert_eq!(
        capped.fidelity.describe(),
        "partial conversion; omitted 1 closed dashed stroke with coincident caps",
    );
}

#[test]
fn issue_14048_pdf_2_dash_ending_exactly_on_the_seam_is_reported_not_left_to_the_planner() {
    // PDF 2.0 joins a dash that runs past the seam into one closed outline:
    // that page is exact and plans.
    let past_seam = page(Some("2.0"), dashed_square(vec![17., 4.]));
    let prepared = prepare_pdf_vector_page(&past_seam).unwrap();
    assert!(prepared.fidelity.exact, "{:?}", prepared.fidelity.summary);
    plan_pdf_fill_annotation(IFC.as_bytes(), &request(past_seam)).unwrap();

    // A dash that ends exactly on the seam leaves one open run whose capped
    // ends coincide. The planner cannot outline it, so preparation must not
    // call the page exact. Before #14048 it did, and planning then refused.
    let on_seam = page(Some("2.0"), dashed_square(vec![16., 4.]));
    let prepared = prepare_pdf_vector_page(&on_seam).unwrap();
    assert!(!prepared.fidelity.exact);
    assert_eq!(visible_kinds(&prepared), ["dashTopology"]);
}

#[test]
fn issue_14048_seam_check_covers_the_expansion_snap_envelope_of_a_long_cycle() {
    // The on interval stops 1e-9 short of the seam, but the 1e6 gap makes the
    // cycle large enough that expansion snaps that boundary onto the closing
    // vertex. Both closure modes must report it rather than call it exact.
    for version in ["1.7", "2.0"] {
        let near = page(Some(version), dashed_square(vec![16. - 1e-9, 1e6]));
        let prepared = prepare_pdf_vector_page(&near).unwrap();
        assert_eq!(visible_kinds(&prepared), ["dashTopology"], "PDF {version}");
    }
}

#[test]
fn issue_14048_pdf_2_dash_just_past_the_seam_stays_exact_and_plans() {
    // The outer side of the seam band. These dashes run past the seam by more
    // than expansion's snap envelope but less than twice it, so expansion
    // joins them into one valid closed outline. A tolerance-only check called
    // them `dashTopology` and lost pages that plan (review of #14202).
    for lengths in [vec![16.00000000000091, 4.], vec![16.000000029802322, 1e6]] {
        let past = page(Some("2.0"), dashed_square(lengths.clone()));
        let prepared = prepare_pdf_vector_page(&past).unwrap();
        assert!(prepared.fidelity.exact, "{lengths:?}: {:?}", prepared.fidelity.summary);
        let plan = plan_pdf_fill_annotation(IFC.as_bytes(), &request(past)).unwrap();
        assert_eq!(plan.regions.len(), 1, "{lengths:?}");
    }
}

/// A regular `sides`-gon fill centred on the page.
fn polygon(sides: usize) -> Vec<f64> {
    let mut commands = Vec::with_capacity(sides * 3 + 1);
    for i in 0..sides {
        let angle = std::f64::consts::TAU * i as f64 / sides as f64;
        commands.extend([if i == 0 { 0. } else { 1. }, 4. + 3. * angle.cos(), 4. + 3. * angle.sin()]);
    }
    commands.push(4.);
    commands
}

#[test]
fn issue_14048_bottom_paint_is_not_charged_for_an_unread_occlusion_union() {
    // Composition walks paints top-down, so the bottom paint is the last one
    // composed and nothing reads its occlusion union. For this one-paint page
    // that union alone costs about 16 * 235^2 = 0.88M of the shared 4M budget,
    // which pushed an otherwise ~3.7M plan over the limit before #14048.
    let fill = page(
        Some("2.0"),
        vec![Op::Path {
            paint: PdfVectorPaint::Fill,
            commands: polygon(235),
        }],
    );
    let plan = plan_pdf_fill_annotation(IFC.as_bytes(), &request(fill)).unwrap();
    assert_eq!(plan.regions.len(), 1);
    assert!(plan.geometry_work <= 4_000_000);
}

#[test]
fn issue_14048_returning_to_the_start_before_close_adds_no_ring_vertex() {
    // `m a l b l c l d l a h` and `m a l b l c l d h` close the same ring. The
    // explicit return used to stay in the ring as a zero-length edge and was
    // charged in every quadratic budget term. Now the only extra work is the
    // three command words every path pays for at intake.
    let plan = |commands: Vec<f64>| {
        let fill = page(Some("2.0"), vec![Op::Path { paint: PdfVectorPaint::Fill, commands }]);
        plan_pdf_fill_annotation(IFC.as_bytes(), &request(fill)).unwrap()
    };
    let closed = plan(square());
    let mut returning = square();
    returning.splice(12..12, [1., 1., 1.]);
    let returning = plan(returning);
    assert_eq!(returning.regions.len(), closed.regions.len());
    assert_eq!(returning.geometry_work, closed.geometry_work + 3);
}
