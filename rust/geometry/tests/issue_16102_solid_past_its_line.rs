// SPDX-License-Identifier: MPL-2.0
//! #16102: a sectioned solid past its line is drawn only by the entries that are
//! told which openings the model has. The rule itself is tested through full loads
//! in `rust/processing/tests/issue_16102_solid_past_its_line.rs`.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use ifc_lite_testkit::mesh::signed_volume;
use rustc_hash::FxHashMap;

/// Beam #25: a 2 x 1 section along a 100 m line, with stations 0 and 110, every record
/// written as in the twelve beams of the Viadotto.
const SOURCE: &str = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
    #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
    #2=IFCCARTESIANPOINT((100.,0.,0.));\n\
    #3=IFCPOLYLINE((#1,#2));\n\
    #10=IFCDERIVEDPROFILEDEF(.AREA.,$,#16,#40,$);\n\
    #16=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'Diaphragm',#17);\n\
    #17=IFCINDEXEDPOLYCURVE(#18,(IFCLINEINDEX((1,2)),IFCLINEINDEX((2,3)),IFCLINEINDEX((3,4)),IFCLINEINDEX((4,1))),$);\n\
    #18=IFCCARTESIANPOINTLIST2D(((1.,0.5),(1.,-0.5),(-1.,-0.5),(-1.,0.5)),$);\n\
    #40=IFCCARTESIANTRANSFORMATIONOPERATOR2D(#41,#42,#43,$);\n\
    #41=IFCDIRECTION((1.,0.));\n\
    #42=IFCDIRECTION((0.,1.));\n\
    #43=IFCCARTESIANPOINT((0.,0.));\n\
    #11=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#3);\n\
    #12=IFCAXIS2PLACEMENTLINEAR(#11,$,$);\n\
    #13=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(110.),$,$,$,#3);\n\
    #14=IFCAXIS2PLACEMENTLINEAR(#13,$,$);\n\
    #15=IFCSECTIONEDSOLIDHORIZONTAL(#3,(#10,#10),(#12,#14));\n\
    #20=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
    #21=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#20,$);\n\
    #22=IFCLOCALPLACEMENT($,#20);\n\
    #23=IFCSHAPEREPRESENTATION(#21,'Body','AdvancedSweptSolid',(#15));\n\
    #24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));\n\
    #25=IFCBEAM('beam-with-solid-------',$,'Beam',$,$,#22,#24,$,$);\n\
    ENDSEC;\nEND-ISO-10303-21;\n";

fn drawn(mesh: &Mesh) -> bool {
    !mesh.indices.is_empty()
}

#[test]
fn only_a_caller_that_knows_the_openings_gets_the_shortened_beam() {
    let mut decoder = EntityDecoder::with_index(SOURCE, build_entity_index(SOURCE));
    let router = GeometryRouter::new();
    let beam = decoder.decode_by_id(25).unwrap();
    let solid = decoder.decode_by_id(15).unwrap();

    // None of these is told about openings.
    assert!(router.process_element_parts(&beam, &mut decoder).unwrap_or_default().iter().all(|m| !drawn(m)));
    assert!(!router.process_element(&beam, &mut decoder).is_ok_and(|mesh| drawn(&mesh)));
    let parts = router.process_element_with_submeshes(&beam, &mut decoder);
    assert!(parts.is_ok_and(|parts| parts.sub_meshes.iter().all(|part| !drawn(&part.mesh))));
    let why = router.process_representation_item(&solid, &mut decoder).unwrap_err().to_string();
    assert!(why.contains("within the geometric horizontal length"), "{why}");
    let batch = router.plan_construction_items(&mut decoder, &[15], 1).unwrap();
    let why = format!("{:?}", batch.nodes()[0].requirement());
    assert!(why.contains("within the geometric horizontal length"), "{why}");
    assert_eq!(router.take_budget_refusal_report().0, 0);

    // An index that names the beam, even with no opening in its list.
    for openings in [vec![], vec![99]] {
        let index = FxHashMap::from_iter([(25, openings)]);
        let parts = router.process_element_with_voids_parts(&beam, &mut decoder, &index);
        assert!(parts.unwrap_or_default().iter().all(|m| !drawn(m)));
        let parts = router.process_element_with_submeshes_and_voids(&beam, &mut decoder, &index);
        assert!(parts.map_or(true, |parts| parts.sub_meshes.iter().all(|part| !drawn(&part.mesh))));
    }
    assert_eq!(router.take_budget_refusal_report().0, 0);

    // One that doesn't: both walks draw it, and it is reported once.
    let none = FxHashMap::default();
    let whole = router.process_element_with_voids(&beam, &mut decoder, &none).unwrap();
    let styled = router.process_element_with_submeshes_and_voids(&beam, &mut decoder, &none).unwrap();
    assert_eq!(styled.sub_meshes.len(), 1);
    for mesh in [&whole, &styled.sub_meshes[0].mesh] {
        let volume = signed_volume(&mesh.positions, &mesh.indices);
        assert!((volume - 200.).abs() < 1e-3, "{volume} m3");
    }
    let (total, entries) = router.take_budget_refusal_report();
    assert_eq!((total, entries.len()), (1, 1));
    assert_eq!((entries[0].source_id, entries[0].product_id), (15, Some(25)));
    assert_eq!((entries[0].limit, entries[0].reached), (100_000, 110_000));
}

/// With a length unit that can't be read a model has no size (#7678). Neither entry
/// draws the beam then, in place of one in metres.
#[test]
fn a_refused_length_unit_keeps_the_beam_left_out() {
    for refused in [false, true] {
        let mut decoder = EntityDecoder::with_index(SOURCE, build_entity_index(SOURCE));
        let beam = decoder.decode_by_id(25).unwrap();
        let none = FxHashMap::default();
        for styled in [false, true] {
            let mut router = GeometryRouter::new();
            if refused {
                router.refuse_length_unit();
            }
            let any = if styled {
                router.process_element_with_submeshes_and_voids(&beam, &mut decoder, &none)
                    .is_ok_and(|parts| parts.sub_meshes.iter().any(|part| drawn(&part.mesh)))
            } else {
                router.process_element_with_voids_parts(&beam, &mut decoder, &none).is_ok_and(|parts| parts.iter().any(drawn))
            };
            assert_eq!(any, !refused, "styled {styled}, refused {refused}");
            assert_eq!(router.take_budget_refusal_report().0, u64::from(!refused), "styled {styled}, refused {refused}");
        }
    }
}

/// Natively the vertices are absolute, in the browser they stand around an origin.
/// Both put each corner within 0.1 mm of where the file says, and so both draw a
/// section 10 mm wide and refuse one of 1 mm, near and far.
#[test]
fn native_and_browser_give_the_same_answer() {
    for away in [0., 750.3, 999.4, 5_000_000.2] {
        for (width, drawn) in [(0.01, true), (0.001, false)] {
            let half = width / 2.;
            let source = SOURCE
                .replace("(1.,0.5),(1.,-0.5),(-1.,-0.5),(-1.,0.5)", &format!("({half:?},0.5),({half:?},-0.5),(-{half:?},-0.5),(-{half:?},0.5)"))
                .replace("LOCALPLACEMENT($,#20)", "LOCALPLACEMENT($,#31)")
                .replace("DATA;\n", &format!("DATA;\n#30=IFCCARTESIANPOINT((0.,{away:?},0.));\n#31=IFCAXIS2PLACEMENT3D(#30,$,$);\n"));
            for local_frame in [false, true] {
                let case = format!("{width} m wide, {away} m away, local frame {local_frame}");
                let mut decoder = EntityDecoder::with_index(&source, build_entity_index(&source));
                let router = GeometryRouter::with_scale_and_local_frame(1.0, local_frame);
                let beam = decoder.decode_by_id(25).unwrap();
                let parts = router.process_element_with_voids_parts(&beam, &mut decoder, &FxHashMap::default());
                let meshes: Vec<_> = parts.unwrap_or_default().into_iter().filter(|m| !m.indices.is_empty()).collect();
                assert_eq!(meshes.len(), usize::from(drawn), "{case}");
                for vertex in meshes.iter().flat_map(|m| m.positions.chunks_exact(3).map(move |p| (m.origin, p))) {
                    let at = |k: usize| vertex.0[k] + f64::from(vertex.1[k]);
                    let off = [(at(0) - 50.).abs() - 50., (at(1) - away).abs() - width / 2., at(2).abs() - 0.5];
                    assert!(off.iter().map(|d| d * d).sum::<f64>().sqrt() < 1e-4, "{case}: {vertex:?} is off by {off:?}");
                }
            }
        }
    }
}
