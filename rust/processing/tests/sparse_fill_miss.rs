// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression test for `style::fill::fill_style_from_styled_item` on a sparse arena:
//! non-fill `IfcStyledItem` records (curve/surface styles) must inspect attr 1
//! (`Styles`) before decoding attr 0 (`Item`), so their un-installed geometry target
//! is never recorded as a spurious sparse miss during Stage 2 pre-pass.

use ifc_lite_core::{build_entity_index, EntityDecoder, SparseSource};
use ifc_lite_processing::prepass::{resolve_prepass, PrepassSpans, ResolveOptions};

#[test]
fn non_fill_styled_item_does_not_record_miss_for_uninstalled_geometry_target() {
    let ifc = "\
ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#4=IFCCARTESIANPOINT((0.,0.,0.));\n\
#8=IFCCOLOURRGB($,1.,0.,0.);\n\
#21=IFCCURVESTYLE($,$,$,#8);\n\
#22=IFCSTYLEDITEM(#25,(#21),$);\n\
#25=IFCPOLYLINE((#4));\n\
ENDSEC;\nEND-ISO-10303-21;\n";
    let bytes = ifc.as_bytes();
    let full = build_entity_index(bytes);
    let header_end = ifc.find("#4=").unwrap();
    let mut source = SparseSource::new(bytes[..header_end].to_vec());

    // Install #8, #21, #22 — deliberately omit #25 (the polyline geometry target).
    let spans: Vec<(u32, usize, usize)> = [8u32, 21, 22]
        .iter()
        .map(|&id| {
            let (s, e) = full[&id];
            (id, s, e - s)
        })
        .collect();
    source.install(&spans, bytes);

    let arena = source.bytes();
    let index = source.index();
    let styled_span = index.peek(22).expect("#22 installed");
    let prepass_spans = PrepassSpans {
        styled_items: vec![(22, styled_span.0, styled_span.1)],
        ..Default::default()
    };
    let mut decoder = EntityDecoder::with_sparse_index(arena.as_slice(), index);
    let _ = resolve_prepass(
        &prepass_spans,
        &mut decoder,
        ResolveOptions {
            collect_indexed_colour_full: false,
            defer_attached_styles: false,
        },
    );

    let misses = source.take_misses();
    assert!(
        misses.is_empty(),
        "non-fill IfcStyledItem #22 must inspect Styles (#21) before decoding Item (#25); got spurious misses: {misses:?}"
    );
}

#[test]
fn whole_file_fill_style_resolves_commented_annotation_fill_area_and_skips_non_fill_target() {
    let ifc = "\
ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#4=IFCCARTESIANPOINT((0.,0.,0.));\n\
#8=IFCCOLOURRGB($,0.25,0.5,0.75);\n\
#9=IFCFILLAREASTYLE('Hatch',(#8));\n\
#10=/* fill */ IfcAnnotationFillArea(#4,$);\n\
#11=IFCSTYLEDITEM(#10,(#9),$);\n\
#25=IFCPOLYLINE((#4));\n\
#26=IFCSTYLEDITEM(#25,(#9),$);\n\
ENDSEC;\nEND-ISO-10303-21;\n";
    let bytes = ifc.as_bytes();
    let full = build_entity_index(bytes);
    let s11 = full[&11];
    let s26 = full[&26];
    let prepass_spans = PrepassSpans {
        styled_items: vec![(11, s11.0, s11.1), (26, s26.0, s26.1)],
        ..Default::default()
    };
    let mut decoder = EntityDecoder::with_index(bytes, full);
    let res = resolve_prepass(
        &prepass_spans,
        &mut decoder,
        ResolveOptions {
            collect_indexed_colour_full: false,
            defer_attached_styles: false,
        },
    );
    assert!(res.geometry_style_index.contains_key(&10), "commented mixed-case IfcAnnotationFillArea #10 must resolve fill style");
    assert!(!res.geometry_style_index.contains_key(&25), "non-fill IfcPolyline #25 must not acquire fill style");
}
