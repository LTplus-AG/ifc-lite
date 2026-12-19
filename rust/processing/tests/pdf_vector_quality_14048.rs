// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! PDF vector preparation and fill planning through the public API (#14048):
//! the fidelity sentence names every omission kind, closed dashes whose ends
//! meet on the seam are reported before planning, and the bottom paint is not
//! charged for an occlusion union nothing reads.
//!
//! The seam cases share one rule: preparation runs the planner's own dash
//! expansion and reports `dashTopology` when it leaves an open run whose
//! capped ends meet to within rounding of the coordinates, so the verdict does
//! not depend on phase rounding or coordinate magnitude.

use ifc_lite_processing::appearance::{
    plan_pdf_fill_annotation, AnnotationPlaneFrame, PdfFillAnnotationRequest,
};
use ifc_lite_processing::pdf_vector::{
    prepare_pdf_vector_page, prepare_pdf_vector_page_with_clip, PdfVectorOperation,
    PdfVectorOperator as Op, PdfVectorPage, PdfVectorPaint, PreparedPdfVectorPage,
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

/// A dashed stroke of `commands` under `prefix` (a transform, a cap, a fill).
fn dashed(version: &str, prefix: Vec<Op>, lengths: Vec<f64>, phase: f64, commands: Vec<f64>) -> PdfVectorPage {
    let mut ops = prefix;
    ops.extend([
        Op::LineWidth { width: 0.5 },
        Op::Dash { lengths, phase },
        Op::Path { paint: PdfVectorPaint::Stroke, commands },
    ]);
    page(Some(version), ops)
}

/// `square()` moved by `(d, d)`, drawn under a transform that moves it back.
fn shifted_square(d: f64) -> (Op, Vec<f64>) {
    let commands = square()
        .chunks(3)
        .flat_map(|c| match c {
            [op, x, y] => vec![*op, x + d, y + d],
            close => close.to_vec(),
        })
        .collect();
    (Op::Transform { matrix: [1., 0., 0., 1., -d, -d] }, commands)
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
        "partial conversion; omitted 1 closed dashed stroke with a missing or unrecognized PDF version",
    );
    // A version with no known dash closure reads the same, not "without".
    let unknown = prepare_pdf_vector_page(&page(Some("2.1"), dashed_square(vec![4., 4.]))).unwrap();
    assert_eq!(unknown.fidelity.describe(), unversioned.fidelity.describe());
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
    // These dashes run past the seam by more than expansion's snap envelope
    // but less than twice it, so expansion joins them into one valid closed
    // outline. A tolerance-only check called them `dashTopology` and lost
    // pages that plan (review of #14202).
    for lengths in [vec![16.00000000000091, 4.], vec![16.000000029802322, 1e6]] {
        let past = page(Some("2.0"), dashed_square(lengths.clone()));
        let prepared = prepare_pdf_vector_page(&past).unwrap();
        assert!(prepared.fidelity.exact, "{lengths:?}: {:?}", prepared.fidelity.summary);
        let plan = plan_pdf_fill_annotation(IFC.as_bytes(), &request(past)).unwrap();
        assert_eq!(plan.regions.len(), 1, "{lengths:?}");
    }
}

#[test]
fn issue_14202_unused_gap_cannot_close_a_visible_dash() {
    // The planner stops 0.00005 short of the seam. The unused off interval
    // must not turn this into a topology omission after expansion.
    for gap in [4., 1e9] {
        let input = page(Some("2.0"), vec![
            Op::LineWidth { width: 0.00002 },
            Op::LineCap { cap: 0 },
            Op::Dash { lengths: vec![15.99995, gap], phase: 0. },
            Op::Path { paint: PdfVectorPaint::Stroke, commands: square() },
        ]);
        let prepared = prepare_pdf_vector_page(&input).unwrap();
        assert!(prepared.fidelity.exact, "gap {gap}: {:?}", prepared.fidelity.summary);
        // The unscaled 20 µm line is below the canonical mesher's reliable
        // resolution even with the short gap. Check export at a 2 mm width,
        // keeping the PDF dash, coordinates and cap unchanged.
        let mut export = request(input);
        export.page.model_metres_from_pdf = [100., 0., 0., 100., 0., 0.];
        export.frame.size_metres = [800., 800.];
        let plan = plan_pdf_fill_annotation(IFC.as_bytes(), &export).unwrap();
        assert_eq!(plan.regions.len(), 1, "gap {gap}");
    }
}

fn page_at_seam_budget() -> PdfVectorPage {
    let mut ops = vec![
        Op::LineWidth { width: 0.1 },
        Op::Dash { lengths: vec![16., 4.], phase: 0. },
    ];
    // 250 squares × 4 sides × 250 cycles × 2 decisions × 8 = 4M charges.
    for _ in 0..250 {
        ops.push(Op::Path {
            paint: PdfVectorPaint::Stroke,
            commands: vec![0., 20., 20., 1., 5020., 20., 1., 5020., 5020., 1., 20., 5020., 4.],
        });
    }
    ops.push(Op::Path { paint: PdfVectorPaint::Stroke, commands: square() });
    let mut input = page(Some("2.0"), ops);
    input.view_box = [0., 0., 6000., 6000.];
    input
}

#[test]
fn issue_14202_off_clip_dashes_cannot_hide_a_visible_seam() {
    let prepared = prepare_pdf_vector_page_with_clip(
        &page_at_seam_budget(), Some([0., 0., 8., 8.]),
    ).unwrap();
    assert_eq!(visible_kinds(&prepared), ["dashTopology"]);
    assert!(prepared.paths.is_empty());
}

#[test]
fn issue_14202_seam_budget_exhaustion_refuses_instead_of_certifying_the_page() {
    let mut input = page_at_seam_budget();
    let result = prepare_pdf_vector_page(&input);
    assert!(matches!(result, Err(ref error) if error.contains("dash seam") && error.contains("budget")));
    // Exhausting the allowance exactly is fine if no other check needs it.
    input.operations.pop();
    assert!(prepare_pdf_vector_page(&input).unwrap().fidelity.exact);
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

#[test]
fn issue_14048_seam_check_does_not_trust_phase_rounding() {
    // Phase 0.3 over [0.1, 0.2, ...] lands a few ulps short of the 16 dash,
    // in an infinitesimal gap. The 16 dash then covers the ring from [1, 1]
    // back to [1, 1]. A check that returned early for a phase in a gap called
    // this page exact, and planning refused it.
    let rounded = dashed("2.0", vec![], vec![0.1, 0.2, 16., 4.], 0.3, square());
    assert_eq!(visible_kinds(&prepare_pdf_vector_page(&rounded).unwrap()), ["dashTopology"]);
    // A tiny negative phase wraps to the full cycle the same way. At 17 the
    // run's ends are the same point; at 1 they are a few ulps apart.
    for d in [16., 0.] {
        let (transform, commands) = shifted_square(d);
        let wrapped = dashed("2.0", vec![transform], vec![16., 0.2], -1e-20, commands);
        let prepared = prepare_pdf_vector_page(&wrapped).unwrap();
        assert_eq!(visible_kinds(&prepared), ["dashTopology"], "shift {d}");
    }
}

#[test]
fn issue_14048_seam_check_compares_run_ends_at_their_coordinate_magnitude() {
    // At 1e8 a 1e-9 shortfall is far below one ulp: the run's ends are the
    // same point, although the dash is 1e-9 short in length terms. A
    // tolerance scaled only by the perimeter missed that under both closures.
    let (transform, commands) = shifted_square(1e8);
    for version in ["1.7", "2.0"] {
        let far = dashed(version, vec![transform.clone()], vec![15.999999999, 4.], 0., commands.clone());
        let prepared = prepare_pdf_vector_page(&far).unwrap();
        assert_eq!(visible_kinds(&prepared), ["dashTopology"], "PDF {version}");
    }
}

#[test]
fn issue_14048_a_dash_folding_back_at_a_hairpin_is_not_a_seam() {
    // `1 2 m 7 2 l h` runs out and back along one line. After a 4 gap, the 4
    // dash goes from [5, 2] to the far vertex and back to [5, 2]: it ends
    // where it started without wrapping the 12 ring, so its caps do not
    // coincide and the page stays exact, as on `main`.
    let hairpin = dashed("2.0", vec![], vec![4., 8.], -4., vec![0., 1., 2., 1., 7., 2., 4.]);
    let prepared = prepare_pdf_vector_page(&hairpin).unwrap();
    assert!(prepared.fidelity.exact, "{:?}", prepared.fidelity.summary);
}

#[test]
fn issue_14048_round_capped_degenerate_closed_dash_is_reported_not_dropped() {
    // PDF 32000 8.5.3.2 paints `7 7 m 7 7 l h S` as a dot under round caps.
    // Expansion has no run for it, so PDF 2.0 dropped the dot silently.
    let dot = |cap: u8, version: &str| {
        let fill = Op::Path { paint: PdfVectorPaint::Fill, commands: square() };
        let page = dashed(version, vec![fill, Op::LineCap { cap }], vec![16., 4.], 0., vec![0., 7., 7., 1., 7., 7., 4.]);
        prepare_pdf_vector_page(&page).unwrap()
    };
    for version in ["1.7", "2.0"] {
        assert_eq!(visible_kinds(&dot(1, version)), ["dashTopology"], "PDF {version}");
    }
    // Butt caps paint nothing there, so PDF 2.0 stays exact.
    assert!(dot(0, "2.0").fidelity.exact);
}

#[test]
fn issue_14048_expansion_refusals_keep_their_own_error() {
    // The repeated vertex is a zero-length segment. Expansion refuses that
    // itself, and the planner reports it as such; it is not a seam with
    // coincident caps, so the page must not drop the stroke as one.
    let commands = vec![0., 1., 1., 1., 5., 1., 1., 5., 1., 1., 5., 5., 1., 1., 5., 4.];
    let ops = vec![
        Op::LineWidth { width: 0.5 },
        Op::Dash { lengths: vec![16.00004, 1e9], phase: 0. },
        Op::Path { paint: PdfVectorPaint::FillStroke, commands },
    ];
    let degenerate = page(Some("2.0"), ops);
    let prepared = prepare_pdf_vector_page(&degenerate).unwrap();
    assert!(prepared.fidelity.exact, "{:?}", prepared.fidelity.summary);
    let error = plan_pdf_fill_annotation(IFC.as_bytes(), &request(degenerate)).unwrap_err();
    assert!(error.contains("zero-length segment"), "{error}");
}

#[test]
fn issue_14048_every_repeated_start_vertex_is_dropped() {
    let plan = |commands: Vec<f64>| {
        let fill = page(Some("2.0"), vec![Op::Path { paint: PdfVectorPaint::Fill, commands }]);
        plan_pdf_fill_annotation(IFC.as_bytes(), &request(fill)).unwrap()
    };
    let closed = plan(square());
    let mut twice = square();
    twice.splice(12..12, [1., 1., 1., 1., 1., 1.]);
    let twice = plan(twice);
    assert_eq!(twice.regions.len(), closed.regions.len());
    // Only the six extra command words are charged at intake.
    assert_eq!(twice.geometry_work, closed.geometry_work + 6);
}
