// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Host tests for [`super`] (the streaming pre-pass meta resolver). Split into
//! its own `*_tests.rs` file so the production module stays small; every case
//! drives the PUBLIC surface (`resolve_stream_meta` / `MetaMode` / `StreamMeta`
//! / `MeshFrame`) with crafted inputs — no wasm needed.

use super::*;
use ifc_lite_core::{EntityDecoder, RtcVerdict};

// A minimal IFC4 fragment: metric project, an origin-local wall, and an
// IfcSite whose placement carries a large national-grid offset that only
// resolves once the FULL index is available. `\n` line breaks keep the
// spans byte-addressable for the scanner-free decoder path.
//
// The wall (#40) is placed at the LARGE world coordinate directly so the
// job-sample detector can find the shift when — and only when — its
// placement chain resolves.
const IFC: &str = "\
ISO-10303-21;
HEADER;
ENDSEC;
DATA;
#1=IFCPROJECT('p',$,'P',$,$,$,$,(#5),#8);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#6,$);
#6=IFCAXIS2PLACEMENT3D(#7,$,$);
#7=IFCCARTESIANPOINT((0.,0.,0.));
#8=IFCUNITASSIGNMENT((#9));
#9=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCSITE('site',$,$,$,$,#21,$,$,.ELEMENT.,$,$,$,$,$);
#21=IFCLOCALPLACEMENT($,#22);
#22=IFCAXIS2PLACEMENT3D(#23,$,$);
#23=IFCCARTESIANPOINT((800000.,900000.,0.));
#40=IFCWALL('wall',$,$,$,$,#41,#50,$,$);
#41=IFCLOCALPLACEMENT($,#42);
#42=IFCAXIS2PLACEMENT3D(#43,$,$);
#43=IFCCARTESIANPOINT((800000.,900000.,0.));
#50=IFCPRODUCTDEFINITIONSHAPE($,$,(#51));
#51=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#52));
#52=IFCEXTRUDEDAREASOLID(#53,#56,#60,1.0);
#53=IFCRECTANGLEPROFILEDEF(.AREA.,$,#54,1.0,1.0);
#54=IFCAXIS2PLACEMENT2D(#55,$);
#55=IFCCARTESIANPOINT((0.,0.));
#56=IFCAXIS2PLACEMENT3D(#57,$,$);
#57=IFCCARTESIANPOINT((0.,0.,0.));
#60=IFCDIRECTION((0.,0.,1.));
ENDSEC;
END-ISO-10303-21;
";

/// SmallFileSingle over the FULL index resolves the metric scale and the
/// large IfcSite/wall offset in one detect pass.
#[test]
fn small_file_single_resolves_scale_and_offset() {
    let content = IFC.as_bytes();
    let full_index = ifc_lite_core::build_entity_index(content);
    let mut decoder = EntityDecoder::with_index(content, full_index);

    let meta = resolve_stream_meta(
        MetaMode::SmallFileSingle,
        content,
        Some(1),
        None,
        &mut decoder,
    );

    assert_eq!(meta.length_unit_scale, 1.0, "metric project → scale 1");
    assert!(meta.frame.needs_shift(), "800 km offset must trigger a shift");
    assert!(
        coord_is_large(meta.frame.rtc_offset()),
        "resolved RTC must exceed the large-coordinate threshold, got {:?}",
        meta.frame.rtc_offset()
    );
}

/// StreamingPartial: when the partial index is missing the wall's
/// placement chain (empty index → detect returns None), the 3-stage
/// ladder rebuilds the FULL index and recovers the large offset instead of
/// defaulting to no-shift.
#[test]
fn streaming_partial_full_index_fallback_recovers_offset() {
    let content = IFC.as_bytes();
    // A DELIBERATELY EMPTY partial index: the file-head scan hasn't reached
    // the wall/site placement rows yet, so the partial decoder resolves no
    // usable samples and the first detect pass returns None.
    let partial_index = ifc_lite_core::EntityIndex::default();
    let mut decoder = EntityDecoder::with_index(content, partial_index);

    let meta = resolve_stream_meta(
        MetaMode::StreamingPartial { scanned_through: content.len() },
        content,
        Some(1),
        None, // IfcSite not scanned yet → gates the full-index re-detect on
        &mut decoder,
    );

    assert!(
        meta.frame.needs_shift(),
        "3-stage fallback must recover the large offset from the full index, got {:?}",
        meta.frame.rtc_offset()
    );
    assert!(coord_is_large(meta.frame.rtc_offset()));
}

/// StreamingPartial suppression: when the FIRST-pass detect SUCCEEDS on the
/// partial index (a genuine origin-local resolution) and the IfcSite has
/// been scanned, BOTH fallback arms are closed by that success — no
/// full-index re-detect, no placement-bounds scan — so the offset is the
/// partial pass's own no-shift, NOT the large centroid the fallback would
/// have produced. (The prior version passed `site_position = None`, which
/// forced the stage-2 gate open and so never exercised suppression.)
#[test]
fn streaming_partial_first_pass_success_suppresses_fallback() {
    // Wall made origin-local; the IfcSite placement (#23) stays at the large
    // national-grid coordinate, so `scan_placement_bounds` WOULD return a
    // large offset if the placement-bounds fallback were (wrongly) reached.
    let near = IFC.replace(
        "#43=IFCCARTESIANPOINT((800000.,900000.,0.));",
        "#43=IFCCARTESIANPOINT((1.,2.,0.));",
    );
    let content = near.as_bytes();
    let full = ifc_lite_core::build_entity_index(content);

    // A genuinely PARTIAL index: the wall's whole placement + representation
    // chain, the project/units, and the IfcSite ENTITY — but NOT the site's
    // forward-referenced placement (#21/#22/#23). The origin-local wall
    // resolves (first pass SUCCEEDS) and the site is present, so both
    // fallback arms are closed by the success itself, not by a None site.
    let partial = || {
        let mut p = ifc_lite_core::EntityIndex::default();
        for id in [1u32, 8, 9, 20, 40, 41, 42, 43, 50, 51] {
            if let Some(&s) = full.get(&id) {
                p.insert(id, s);
            }
        }
        p
    };

    // The first pass genuinely SUCCEEDS with a no-shift result, and the
    // placement-bounds fallback WOULD differ (large) if it were reached.
    let mut probe = EntityDecoder::with_index(content, partial());
    assert_eq!(
        GeometryRouter::with_scale(1.0).detect_rtc_anchor_for_file(content, &mut probe),
        Some((0.0, 0.0, 0.0)),
        "first pass must succeed on the partial index"
    );
    assert!(
        matches!(
            ifc_lite_core::scan_placement_bounds(content, 1.0).rtc_offset(1.0),
            Some(RtcVerdict::Large { .. })
        ),
        "placement-bounds fallback would shift (large) if taken"
    );

    let site = *full.get(&20).expect("site present");
    let mut decoder = EntityDecoder::with_index(content, partial());
    let meta = resolve_stream_meta(
        MetaMode::StreamingPartial { scanned_through: content.len() },
        content,
        Some(1),
        Some((20, site.0, site.1)),
        &mut decoder,
    );

    assert!(!meta.frame.needs_shift(), "partial-pass success suppresses the shift");
    assert_eq!(
        meta.frame.rtc_offset(),
        (0.0, 0.0, 0.0),
        "offset comes from the partial pass, not the placement-bounds fallback"
    );
}

// A MILLIMETRE model whose only geometry-job element (#40) carries NO
// representation, so `sample_element_translation` abstains and BOTH detect
// passes return None. The large world offset lives solely in the wall's
// placement point (#43), which `scan_placement_bounds` reads in raw FILE
// units — driving stage 3, the leg other tests only cover by suppression.
// That is the only IfcAxis2Placement3D, so the bounds box == that point.
const IFC_STAGE3: &str = "\
ISO-10303-21;
HEADER;
ENDSEC;
DATA;
#1=IFCPROJECT('p',$,'P',$,$,$,$,$,#8);
#8=IFCUNITASSIGNMENT((#9));
#9=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#40=IFCWALL('wall',$,$,$,$,#41,$,$,$);
#41=IFCLOCALPLACEMENT($,#42);
#42=IFCAXIS2PLACEMENT3D(#43,$,$);
#43=IFCCARTESIANPOINT((80000000.,90000000.,0.));
ENDSEC;
END-ISO-10303-21;
";

/// StreamingPartial stage 3: both detect passes abstain (no representation),
/// so resolution falls through to `scan_placement_bounds`, which gates and
/// answers in metres given the unit scale. Asserts the RTC offset equals
/// the unit-scaled placement bounds exactly.
#[test]
fn streaming_partial_stage3_placement_bounds_fallback() {
    let content = IFC_STAGE3.as_bytes();
    let full_index = ifc_lite_core::build_entity_index(content);
    let mut decoder = EntityDecoder::with_index(content, full_index);

    let meta = resolve_stream_meta(
        MetaMode::StreamingPartial { scanned_through: content.len() },
        content,
        Some(1),
        None,
        &mut decoder,
    );

    // Millimetre project → a non-trivial (≠ 1.0) scale, so stage 3's
    // unit-scaling is actually exercised.
    let scale = meta.length_unit_scale;
    assert!((scale - 0.001).abs() < 1e-12, "expected mm scale, got {scale}");

    // Reproduce exactly what stage 3 computes: raw placement bounds times scale.
    let raw = ifc_lite_core::scan_placement_bounds(content, 1.0)
        .rtc_offset(1.0)
        .expect("the fixture has placement points")
        .offset();
    assert_eq!(raw, (80_000_000.0, 90_000_000.0, 0.0), "raw mm bounds");
    let expected = (raw.0 * scale, raw.1 * scale, raw.2 * scale);
    assert_eq!(meta.frame.rtc_offset(), expected, "stage 3 unit-scales raw bounds");
    assert_ne!(meta.frame.rtc_offset(), raw, "scaling changed the value");
    assert!(meta.frame.needs_shift());
}

// A metric model whose only geometry job (#40) has NO representation, so both
// detect passes abstain and the placement-bounds scan decides. The two
// placement points put one bbox corner past the 1 km gate (1.5 km) while the
// bbox centre (850 m) stays inside it, so the fallback answers with a
// non-zero anchor that is not itself "large". The site placement is
// identity.
const IFC_SUB_THRESHOLD_ANCHOR: &str = "\
ISO-10303-21;
HEADER;
ENDSEC;
DATA;
#1=IFCPROJECT('p',$,'P',$,$,$,$,$,#8);
#8=IFCUNITASSIGNMENT((#9));
#9=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40=IFCWALL('wall',$,$,$,$,#41,$,$,$);
#41=IFCLOCALPLACEMENT($,#42);
#42=IFCAXIS2PLACEMENT3D(#43,$,$);
#43=IFCCARTESIANPOINT((1500.,0.,0.));
#44=IFCAXIS2PLACEMENT3D(#45,$,$);
#45=IFCCARTESIANPOINT((200.,0.,0.));
ENDSEC;
END-ISO-10303-21;
";

/// #4611, #4643 (threshold lowered to 1 km by #4934): the browser resolver
/// and the native pipeline choose the same frame for the same model, and
/// that frame re-bases it. The bounds reach 1.5 km, so the model needs a
/// shift; the anchor is the 850 m bbox centre. Main shifted it on native
/// only (the browser gated the centre on the same threshold), and an
/// intermediate version of this PR shifted it on neither, casting far
/// coordinates straight to f32 (Codex P1 on #4643). Gating the anchor on its
/// own magnitude again fails the native and the browser assertions.
#[test]
fn browser_and_native_pick_the_same_frame_for_a_sub_threshold_anchor() {
    let content = IFC_SUB_THRESHOLD_ANCHOR.as_bytes();
    let anchor = (850.0, 0.0, 0.0);
    assert_eq!(
        ifc_lite_core::scan_placement_bounds(content, 1.0).rtc_offset(1.0),
        Some(RtcVerdict::Large { anchor }),
        "premise: the bounds are large and anchor on the in-threshold centre"
    );
    assert!(!coord_is_large(anchor), "premise: the anchor is inside 1 km");

    let native = crate::process_geometry(IFC_SUB_THRESHOLD_ANCHOR);
    assert_eq!(native.mesh_coordinate_space, crate::MeshCoordinateSpace::ModelRtc);
    assert_eq!(native.metadata.coordinate_info.origin_shift, [850.0, 0.0, 0.0]);

    for mode in [
        MetaMode::SmallFileSingle,
        MetaMode::StreamingPartial { scanned_through: content.len() },
    ] {
        let full_index = ifc_lite_core::build_entity_index(content);
        let mut decoder = EntityDecoder::with_index(content, full_index);
        let meta = resolve_stream_meta(mode, content, Some(1), None, &mut decoder);
        assert_eq!(meta.frame, MeshFrame::ModelRtc { anchor }, "{mode:?}");
        assert!(meta.frame.needs_shift(), "{mode:?}");
        assert_eq!(meta.frame.coordinate_space(), native.mesh_coordinate_space, "{mode:?}");
    }
}

/// The unscaled-fallback hazard in the MILLIMETRE direction (JUDGMENT
/// item 1): `SmallFileSingle` runs one `detect_rtc_offset_for_file`,
/// whose bounds arm used to hand back the RAW file-unit centroid. For a mm
/// model 25 m wide whose only job carries no representation (so the job
/// sampler abstains), that centroid is 25 000, which `coord_is_large` read
/// as 25 km: `needs_shift` came back true and the router subtracted 25 km
/// from every vertex of a model that sits 12.5 m from the origin.
#[test]
fn small_file_single_bounds_fallback_scales_millimetres_before_the_gate() {
    // 25 m wide in millimetres: raw 25 000 > 1 000, scaled 25 < 1 000.
    let mm = IFC_STAGE3.replace(
        "#43=IFCCARTESIANPOINT((80000000.,90000000.,0.));",
        "#43=IFCCARTESIANPOINT((25000.,25000.,0.));",
    );
    let content = mm.as_bytes();
    let full_index = ifc_lite_core::build_entity_index(content);
    let mut decoder = EntityDecoder::with_index(content, full_index);

    // Premises: the job sampler abstains, and the raw centroid alone would
    // pass the gate.
    assert_eq!(
        GeometryRouter::with_scale(0.001).detect_rtc_anchor_for_file(content, &mut decoder),
        None,
        "premise: no representation, so no job sample"
    );
    assert!(
        coord_is_large(ifc_lite_core::scan_placement_bounds(content, 1.0).centroid()),
        "premise: the raw mm centroid reads as large"
    );

    let meta = resolve_stream_meta(
        MetaMode::SmallFileSingle,
        content,
        Some(1),
        None,
        &mut decoder,
    );

    assert!((meta.length_unit_scale - 0.001).abs() < 1e-12, "mm project");
    assert!(
        !meta.frame.needs_shift(),
        "a 25 m mm model must not be re-based, got offset {:?}",
        meta.frame.rtc_offset()
    );
    assert_eq!(meta.frame.rtc_offset(), (0.0, 0.0, 0.0));
}

/// The other direction of the same gate: a KILOMETRE model 500 000 km out
/// reads `500 < 1000` raw and was never re-based, while the identical
/// geometry declared in metres was. The gate must see metres.
#[test]
fn small_file_single_bounds_fallback_rebases_a_kilometre_model() {
    let km = IFC_STAGE3
        .replace(
            "#9=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
            "#9=IFCSIUNIT(*,.LENGTHUNIT.,.KILO.,.METRE.);",
        )
        .replace(
            "#43=IFCCARTESIANPOINT((80000000.,90000000.,0.));",
            "#43=IFCCARTESIANPOINT((500.,500.,0.));",
        );
    let content = km.as_bytes();
    let full_index = ifc_lite_core::build_entity_index(content);
    let mut decoder = EntityDecoder::with_index(content, full_index);

    assert!(
        !coord_is_large(ifc_lite_core::scan_placement_bounds(content, 1.0).centroid()),
        "premise: the raw km centroid reads as small"
    );

    let meta = resolve_stream_meta(
        MetaMode::SmallFileSingle,
        content,
        Some(1),
        None,
        &mut decoder,
    );

    assert!((meta.length_unit_scale - 1000.0).abs() < 1e-9, "km project");
    assert!(meta.frame.needs_shift(), "500 000 km out must be re-based");
    assert_eq!(
        meta.frame.rtc_offset(),
        (500_000.0, 500_000.0, 0.0),
        "offset in metres"
    );
}

// #9480: a MILLIMETRE model whose IfcSite placement repeats a UTM anchor in
// metre numbers (Vectorworks 2026 Update 7), rotated like the reporter's file.
const IFC_SITE_ORIGIN: &str = "\
ISO-10303-21;
HEADER;
ENDSEC;
DATA;
#1=IFCPROJECT('p',$,'P',$,$,$,$,$,#8);
#8=IFCUNITASSIGNMENT((#9));
#9=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#20=IFCSITE('site',$,$,$,$,#21,$,$,.ELEMENT.,$,$,$,$,$);
#21=IFCLOCALPLACEMENT($,#22);
#22=IFCAXIS2PLACEMENT3D(#23,#24,#25);
#23=IFCCARTESIANPOINT((311988.18054,5996148.56499,14.));
#24=IFCDIRECTION((0.,0.,1.));
#25=IFCDIRECTION((-0.46689605,-0.88431221,0.));
ENDSEC;
END-ISO-10303-21;
";

/// The site's world translation is published in metres next to its rotation,
/// both read off the one resolved placement.
#[test]
fn site_origin_is_the_scaled_site_translation() {
    let content = IFC_SITE_ORIGIN.as_bytes();
    let full_index = ifc_lite_core::build_entity_index(content);
    let site = *full_index.get(&20).expect("site present");
    let mut decoder = EntityDecoder::with_index(content, full_index);

    let meta = resolve_stream_meta(
        MetaMode::SmallFileSingle,
        content,
        Some(1),
        Some((20, site.0, site.1)),
        &mut decoder,
    );

    let mut decoder = EntityDecoder::with_index(content, ifc_lite_core::build_entity_index(content));
    let origin = resolve_site_origin(&meta, Some((20, site.0, site.1)), &mut decoder).expect("site origin resolves");
    let expected = [311.98818054, 5996.14856499, 0.014];
    for (got, want) in origin.iter().zip(expected) {
        assert!((got - want).abs() < 1e-9, "site origin {origin:?}, expected {expected:?}");
    }
    let rotation = meta.building_rotation.expect("site rotation resolves");
    assert!((rotation - (-0.88431221f64).atan2(-0.46689605)).abs() < 1e-9, "rotation {rotation}");
}

/// No site position, no site origin.
#[test]
fn site_origin_is_absent_without_a_site() {
    let content = IFC_SITE_ORIGIN.as_bytes();
    let full_index = ifc_lite_core::build_entity_index(content);
    let mut decoder = EntityDecoder::with_index(content, full_index);
    let meta = resolve_stream_meta(MetaMode::SmallFileSingle, content, Some(1), None, &mut decoder);
    assert_eq!(resolve_site_origin(&meta, None, &mut decoder), None);
    assert_eq!(meta.building_rotation, None);
}

#[test]
fn resolve_stream_meta_sparse_rejects_non_geometry_site_and_never_runs_partial_bounds_fallback() {
    let content = IFC_SITE_ORIGIN.as_bytes();
    let full_index = ifc_lite_core::build_entity_index(content);
    let site = *full_index.get(&20).expect("site #20 in fixture");

    // Passing representationless IfcSite (#20) as a candidate must not skew
    // sampling (`is_geometry_job` rejects it), so sample_count stays 0 and
    // resolve_stream_meta_sparse leaves frame as World (never scanning partial
    // arena bytes for placement bounds) while still resolving unit scale and
    // site building rotation.
    let mut dec_sparse = EntityDecoder::with_index(content, full_index);
    let (got, sample_count) = resolve_stream_meta_sparse(
        1,
        Some((20, site.0, site.1)),
        &[20],
        &mut dec_sparse,
    );
    assert_eq!(sample_count, 0, "representationless IfcSite is not a geometry job");
    assert!((got.length_unit_scale - 0.001).abs() < 1e-12);
    assert!(got.building_rotation.is_some());
    assert!(!got.frame.needs_shift(), "sparse meta must not run partial-arena bounds fallback");

    // Without any geometry products (only raw large IfcCartesianPoint), sample_count is 0
    // and sparse meta leaves the frame unshifted so the host refuses sparse pre-pass
    // and falls back to the exact whole-file scan.
    let points_only = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('0001',$,'P',$,$,$,$,$,#3);\n\
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#3=IFCUNITASSIGNMENT((#2));\n\
#10=IFCCARTESIANPOINT((500000.,600000.,0.));\n\
ENDSEC;\nEND-ISO-10303-21;\n";
    let idx = ifc_lite_core::build_entity_index(points_only);
    let mut dec_points = EntityDecoder::with_index(points_only, idx);
    let (meta_points, count_points) =
        resolve_stream_meta_sparse(1, None, &[], &mut dec_points);
    assert_eq!(count_points, 0);
    assert!(!meta_points.frame.needs_shift(), "partial arena must never run placement-bounds fallback");
}

#[test]
fn resolve_stream_meta_sparse_samples_candidates_in_caller_order_and_suppresses_fallback() {
    // Wall #40 is origin-local; IfcSite #20 is at 800 km. A single usable wall
    // sample yields World frame matching SmallFileSingle.
    let near = IFC.replace(
        "#43=IFCCARTESIANPOINT((800000.,900000.,0.));",
        "#43=IFCCARTESIANPOINT((1.,2.,0.));",
    );
    let content = near.as_bytes();
    let full = ifc_lite_core::build_entity_index(content);
    let site = *full.get(&20).expect("site present");

    let mut dec_sparse = EntityDecoder::with_index(content, full);
    let (meta, sample_count) = resolve_stream_meta_sparse(
        1,
        Some((20, site.0, site.1)),
        &[40],
        &mut dec_sparse,
    );
    assert_eq!(sample_count, 1);
    assert!(!meta.frame.needs_shift(), "origin-local wall sample must suppress site bounds fallback");

    // Caller-supplied file order decides the 50-sample window even when arena
    // storage order differs: 50 origin-local walls followed by 60 far walls
    // yields 50 origin samples and no shift; reversing candidate order shifts.
    let mut many = String::from(
        "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('p',$,'P',$,$,$,$,(#5),#8);\n\
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#6,$);\n\
#6=IFCAXIS2PLACEMENT3D(#7,$,$);\n\
#7=IFCCARTESIANPOINT((0.,0.,0.));\n\
#8=IFCUNITASSIGNMENT((#9));\n\
#9=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#41=IFCLOCALPLACEMENT($,#42);\n\
#42=IFCAXIS2PLACEMENT3D(#43,$,$);\n\
#43=IFCCARTESIANPOINT((1.,2.,0.));\n\
#44=IFCLOCALPLACEMENT($,#45);\n\
#45=IFCAXIS2PLACEMENT3D(#46,$,$);\n\
#46=IFCCARTESIANPOINT((800000.,900000.,0.));\n\
#50=IFCPRODUCTDEFINITIONSHAPE($,$,(#51));\n\
#51=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#52));\n\
#52=IFCEXTRUDEDAREASOLID(#53,#56,#60,1.0);\n\
#53=IFCRECTANGLEPROFILEDEF(.AREA.,$,#54,1.0,1.0);\n\
#54=IFCAXIS2PLACEMENT2D(#55,$);\n\
#55=IFCCARTESIANPOINT((0.,0.));\n\
#56=IFCAXIS2PLACEMENT3D(#57,$,$);\n\
#57=IFCCARTESIANPOINT((0.,0.,0.));\n\
#60=IFCDIRECTION((0.,0.,1.));\n",
    );
    let mut near_first = Vec::new();
    let mut far_first = Vec::new();
    for i in 0..50u32 {
        let id = 100 + i;
        many.push_str(&format!("#{id}=IFCWALL('n{i}',$,$,$,$,#41,#50,$,$);\n"));
        near_first.push(id);
    }
    for i in 0..60u32 {
        let id = 200 + i;
        many.push_str(&format!("#{id}=IFCWALL('f{i}',$,$,$,$,#44,#50,$,$);\n"));
        near_first.push(id);
        far_first.push(id);
    }
    far_first.extend(100..150u32);
    many.push_str("ENDSEC;\nEND-ISO-10303-21;\n");

    let many_bytes = many.as_bytes();
    let many_idx = ifc_lite_core::build_entity_index(many_bytes);
    let mut dec_near = EntityDecoder::with_index(many_bytes, many_idx.clone());
    let (meta_near, count_near) =
        resolve_stream_meta_sparse(1, None, &near_first, &mut dec_near);
    assert_eq!(count_near, 50);
    assert!(!meta_near.frame.needs_shift(), "first 50 candidates are near origin");

    let mut dec_far = EntityDecoder::with_index(many_bytes, many_idx);
    let (meta_far, count_far) =
        resolve_stream_meta_sparse(1, None, &far_first, &mut dec_far);
    assert_eq!(count_far, 50);
    assert!(meta_far.frame.needs_shift(), "first 50 candidates in far_first are at 800 km");
}

#[test]
fn resolve_stream_meta_sparse_tracks_conversion_unit_misses_and_strict_real_refusal() {
    // Use a custom conversion unit name (not in the built-in name table) so
    // resolution must walk IfcMeasureWithUnit (#10) and its prefixed
    // UnitComponent IfcSIUnit (#11): 304.8 * 0.001 (MILLI METRE) = 0.3048 m.
    let custom_ifc = "\
ISO-10303-21;
HEADER;
ENDSEC;
DATA;
#1=IFCPROJECT('p',$,'P',$,$,$,$,$,#8);
#8=IFCUNITASSIGNMENT((#9));
#9=IFCCONVERSIONBASEDUNIT(#12,.LENGTHUNIT.,'CUSTOM_UNIT',#10);
#10=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(304.8),#11);
#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#12=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
ENDSEC;
END-ISO-10303-21;
";
    let bytes = custom_ifc.as_bytes();
    let full = ifc_lite_core::build_entity_index(bytes);
    let header_end = custom_ifc.find("#1=").unwrap();
    let mut source = ifc_lite_core::SparseSource::new(bytes[..header_end].to_vec());
    let install = |source: &mut ifc_lite_core::SparseSource, ids: &[u32]| {
        let spans: Vec<(u32, usize, usize)> = ids
            .iter()
            .map(|&id| {
                let (s, e) = full[&id];
                (id, s, e - s)
            })
            .collect();
        source.install(&spans, bytes);
    };

    // Round 0: project #1 not installed yet -> #1 itself must be reported as a miss.
    {
        let arena = source.bytes();
        let mut dec = EntityDecoder::with_sparse_index(arena.as_slice(), source.index()).with_strict_reals();
        let _ = resolve_stream_meta_sparse(1, None, &[], &mut dec);
    }
    assert!(source.take_misses().contains(&1), "missing IfcProject #1 must be reported");

    // Round 1: install #1, #8, #9 only -> #10 (IfcMeasureWithUnit) must be reported as a miss.
    install(&mut source, &[1, 8, 9]);
    {
        let arena = source.bytes();
        let mut dec = EntityDecoder::with_sparse_index(arena.as_slice(), source.index()).with_strict_reals();
        let _ = resolve_stream_meta_sparse(1, None, &[], &mut dec);
    }
    assert!(source.take_misses().contains(&10), "missing IfcMeasureWithUnit #10 must be reported");

    // Round 2: install #10 -> #11 (IfcSIUnit) must be reported as a miss.
    install(&mut source, &[10]);
    {
        let arena = source.bytes();
        let mut dec = EntityDecoder::with_sparse_index(arena.as_slice(), source.index()).with_strict_reals();
        let _ = resolve_stream_meta_sparse(1, None, &[], &mut dec);
    }
    assert!(source.take_misses().contains(&11), "missing IfcSIUnit #11 must be reported");

    // Round 3: install #11 -> zero misses and exact custom scale 304.8 * 0.001 = 0.3048.
    install(&mut source, &[11]);
    let (meta, _) = {
        let arena = source.bytes();
        let mut dec = EntityDecoder::with_sparse_index(arena.as_slice(), source.index()).with_strict_reals();
        resolve_stream_meta_sparse(1, None, &[], &mut dec)
    };
    assert!(source.take_misses().is_empty(), "all unit records installed -> no misses");
    assert!((meta.length_unit_scale - 0.3048).abs() < 1e-12, "got {}", meta.length_unit_scale);
    assert_eq!(meta.length_unit_refused, None);

    // Overflowing conversion factor (1.E400) must still flag length_unit_refused
    // under strict_reals (matching SmallFileSingle).
    let overflow_ifc = custom_ifc.replace("304.8", "1.E400");
    let obytes = overflow_ifc.as_bytes();
    let oidx = ifc_lite_core::build_entity_index(obytes);
    let mut dec_strict = EntityDecoder::with_index(obytes, oidx.clone()).with_strict_reals();
    let (meta_refused, _) =
        resolve_stream_meta_sparse(1, None, &[], &mut dec_strict);
    let mut dec_full = EntityDecoder::with_index(obytes, oidx).with_strict_reals();
    let expected_refused = resolve_stream_meta(MetaMode::SmallFileSingle, obytes, Some(1), None, &mut dec_full);
    assert_eq!(meta_refused.length_unit_refused, Some(10));
    assert_eq!(meta_refused.length_unit_refused, expected_refused.length_unit_refused);
}

#[path = "../tests/support/mixed_unit_projects.rs"]
mod mixed;

/// Every whole-file reader picks the offset the native pipeline picks, whichever
/// project is in millimetres (#14634). Read in the first project's units, the
/// offset was 1000 times too far or missing.
#[test]
fn projects_in_different_units_get_the_native_offset_14634() {
    use mixed::{expected_offset, model, Shape, FAR, ORDERS};
    for far in FAR {
        for units in ORDERS {
            for counts in [[1, 2], [20, 60]] {
                for late_project in [false, true] {
                    let name = format!("{far:?} {}-first {counts:?} late={late_project}", units[0].name);
                    let source = model(&units, &counts, far, Shape { late_project, ..Shape::default() });
                    let content = source.as_bytes();
                    let (x, y, z) = expected_offset(&counts, far);
                    let native = crate::process(content, &crate::ProcessingRequest::full_pass(), &mut ()).frame;
                    let got = native.rtc_offset();
                    let off = (got.0 - x).abs().max((got.1 - y).abs()).max((got.2 - z).abs());
                    assert!(off < 1e-3, "{name}: native offset {got:?}, expected ({x}, {y}, {z})");

                    let full = || EntityDecoder::with_index(content, ifc_lite_core::build_entity_index(content));
                    let first = Some(mixed::project_id(0));
                    let once = resolve_stream_meta(MetaMode::SmallFileSingle, content, first, None, &mut full());
                    assert_eq!(once.frame, native, "{name}: one-shot");
                    assert_eq!(once.length_unit_scale, if units[0].name == "mm" { 0.001 } else { 1.0 }, "{name}");

                    let mut decoder = full();
                    let router = GeometryRouter::with_units(content, &mut decoder);
                    assert_eq!(MeshFrame::for_overlay(&router, content, &mut decoder), native, "{name}: overlay");
                }
            }
        }
    }
}

/// A caller that knows both projects but only the start of the file still gets
/// the offset of the whole file (#14634).
#[test]
fn a_partial_index_with_two_known_projects_gets_the_native_offset_14634() {
    use mixed::{model, Shape, FAR, ORDERS};
    for units in ORDERS {
        let source = model(&units, &[20, 60], FAR[1], Shape::default());
        let content = source.as_bytes();
        let native = crate::process(content, &crate::ProcessingRequest::full_pass(), &mut ()).frame;
        // Up to the second project's 29th wall. With the first one's 20 walls
        // and grid that is the 50th geometry job.
        let last = format!("#{}=IFCWALL", mixed::project_id(1) + 100 + 10 * 28);
        let start = source.find(&last).expect("the 50th wall");
        let scanned_through = start + source[start..].find(';').unwrap() + 1;
        let head = &content[..scanned_through];
        let mut decoder = EntityDecoder::with_index(content, ifc_lite_core::build_entity_index(head));
        let mode = MetaMode::StreamingPartial { scanned_through };
        let meta = resolve_stream_meta(mode, content, Some(mixed::project_id(0)), None, &mut decoder);
        assert_eq!(meta.frame, native, "{}-first", units[0].name);
    }
}

/// One project keeps the ladder it had: a partial index judges the start of
/// the file alone, and a full one gives the whole-file offset (#14634).
#[test]
fn one_project_keeps_its_offset_14634() {
    use mixed::{expected_offset, model, Shape, FAR, METRE, MILLI};
    for far in FAR {
        for unit in [METRE, MILLI] {
            let source = model(&[unit], &[60], far, Shape::default());
            let content = source.as_bytes();
            let mut decoder = EntityDecoder::with_index(content, ifc_lite_core::build_entity_index(content));
            let router = GeometryRouter::with_units(content, &mut decoder);
            let verdict = router.detect_rtc_offset_for_file(content, &mut decoder);
            let whole = MeshFrame::select(None, verdict);
            let (x, y, _) = expected_offset(&[60], far);
            let got = whole.rtc_offset();
            assert!((got.0 - x).abs().max((got.1 - y).abs()) < 1e-3, "{} {far:?}: {got:?}", unit.name);
            for mode in [MetaMode::SmallFileSingle, MetaMode::StreamingPartial { scanned_through: content.len() }] {
                let mut decoder = EntityDecoder::with_index(content, ifc_lite_core::build_entity_index(content));
                let meta = resolve_stream_meta(mode, content, Some(mixed::project_id(0)), None, &mut decoder);
                assert_eq!(meta.frame, whole, "{} {far:?} {mode:?}", unit.name);
            }
        }
    }
}
