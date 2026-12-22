// SPDX-License-Identifier: MPL-2.0
#![cfg(feature = "retained-runtime")]
//! #7955: hand integrals and source constraints, without a retained run.
use ifc_lite_core::SourceBundle;
use ifc_lite_retained_native::oracle::clips::{self, ClipExpectation};
#[path = "../../geometry/tests/support/m5_clips.rs"]
mod fixture;
fn oracle(text: &str,id:u32)->ClipExpectation {
    let model=SourceBundle::new(text.as_bytes().to_vec());
    let sources=ifc_lite_processing::extract_analytic_quantity_sources(text.as_bytes(),None);
    clips::ClipOracle::new(&model,&sources).expected(id).unwrap().expect("clip source must be recognized")
}
#[test]
fn issue_7955_clip_oracle_preserves_type_map_authority_and_occurrence_errors() {
    let text=include_str!("../../geometry/tests/fixtures/issue_6446_mapped_source_frames.ifc");
    let model=SourceBundle::new(text.as_bytes().to_vec());
    let sources=ifc_lite_processing::extract_analytic_quantity_sources(text.as_bytes(),None);
    let context=clips::ClipOracle::new(&model,&sources);
    assert!(context.expected(105).unwrap().is_none());
    assert!(context.expected(70).unwrap().is_none());
    let maps=ifc_lite_processing::element::retained_runtime::canonical_type_maps(&model);
    let expected=ifc_lite_retained_native::oracle::type_maps::expected(text.as_bytes(),&sources,&maps[&105])
        .unwrap().expect("M9 must still qualify the orphan type");
    assert_eq!(expected.parts,6);
    assert!((expected.volume-6.).abs()<1e-12);
    assert!(expected.bbox.is_some());
    // A malformed occurrence shape is still an oracle failure, never abstention.
    let malformed=fixture::SOURCE.replace("#12,$,$);","#8,$,$);");
    let model=SourceBundle::new(malformed.as_bytes().to_vec());
    let sources=ifc_lite_processing::extract_analytic_quantity_sources(malformed.as_bytes(),None);
    assert!(clips::ClipOracle::new(&model,&sources).expected(13).is_err());
}
#[test]
fn issue_7955_section_integrals_match_hand_authored_constraints() {
    for (text,expected) in [(fixture::SOURCE.to_string(),36.),
        (fixture::SOURCE.replace("#8,.T.","#8,.F."),12.),(fixture::chain(),1229./48.)] {
        let e=oracle(&text,13);let v=e.section_volume().expect("section oracle must execute");
        assert!((v-expected).abs()/expected<1e-12,"{v} vs {expected}");
        assert!(!e.parts.iter().any(|p|p.curved));assert!(e.host_volume().unwrap()>=v);
    }
}
#[test]
fn issue_7955_source_plane_flag_and_georeferenced_frame() {
    let a=oracle(fixture::SOURCE,13);
    let b=oracle(&fixture::SOURCE.replace("#8,.T.","#8,.F."),13);
    assert_eq!(a.parts[0].planes[0].excess([0.,0.,0.]),0.5);
    assert_eq!(b.parts[0].planes[0].excess([0.,0.,2.]),1.5);
    let text=fixture::SOURCE.replace("$,$,$,#12", "$,$,#53,#12")
        .replace("ENDSEC;END-ISO", "#50=IFCCARTESIANPOINT((2600000.,100000.,10.));#51=IFCDIRECTION((0.8660254037844386,0.5,0.));#52=IFCAXIS2PLACEMENT3D(#50,$,#51);#53=IFCLOCALPLACEMENT($,#52);ENDSEC;END-ISO");
    let e=oracle(&text,13);assert!((e.section_volume().unwrap()-36.).abs()<1e-8);
    assert_eq!(e.parts[0].planes[0].point,[2600000.,100000.,10.5]);
    let opposite=oracle(&text.replace("#8,.T.","#8,.F."),13);
    assert!((opposite.section_volume().unwrap()-12.).abs()<1e-8);
    assert_eq!(opposite.parts[0].planes[0].normal,[0.,0.,1.]);
}
#[test]
fn issue_7955_original_corpus_clips_have_independent_section_authority() {
    let hand:serde_json::Value=serde_json::from_str(include_str!("../../../tests/fixtures/cli-retained/expected.d/m5.json")).unwrap();
    for (text,ids) in [
        (include_str!("../../../apps/viewer/public/_fixtures/AC20-FZK-Haus.ifc"),vec![67536,75347]),
        (include_str!("../../geometry/tests/fixtures/issue_5314_halfspace_edge.ifc"),vec![30]),
    ] {
        for id in ids {
            let e=oracle(text,id);let volume=e.section_volume().unwrap_or_else(||panic!("#{id}: required source integral; host={:?}, planes={:?}",e.host_volume(),e.parts.iter().map(|p|&p.planes).collect::<Vec<_>>()));
            assert!(volume>0.&&volume<e.host_volume().unwrap());
            let family=if id==30{"issue5314"}else{"fzk"};
            let row=hand[family].as_array().unwrap().iter().find(|r|r["id"]==id).unwrap();
            let hand=row["volume"].as_f64().unwrap();
            assert!((volume-hand).abs()/hand<1e-10,"#{id} source integral {volume} vs hand {hand}");
            println!("source clip #{id}: {volume}");
        }
    }
}

#[test]
fn issue_7955_synthetic_oracle_covers_curves_mixed_nodes_and_openings() {
    let text=include_str!("../../../tests/fixtures/synthetic-retained/f-e-clips.ifc");
    let rows:serde_json::Value=serde_json::from_str(include_str!("../../../tests/fixtures/cli-retained/expected.d/m5.json")).unwrap();
    for row in rows["synthetic"].as_array().unwrap() {
        let id=row["id"].as_u64().unwrap() as u32;
        if row["code"]!="published" || row["unclipped"]==true{continue;}
        let e=oracle(text,id);
        if row["mixed"]==true {assert!(e.section_volume().is_none());assert!(e.parts[0].mixed);continue;}
        let v=e.section_volume().unwrap_or_else(||panic!("#{id}: required section integral; host={:?}, planes={:?}",e.host_volume(),e.parts.iter().map(|p|&p.planes).collect::<Vec<_>>()));let expected=row["volume"].as_f64().unwrap();
        assert!((v-expected).abs()/expected<1e-9,"#{id}: {v} vs {expected}");
    }
}

#[test]
fn issue_7955_source_oracle_clipped_opening_composes_after_host_clip(){
    let text=include_str!("../../../tests/fixtures/synthetic-retained/f-e-clips.ifc");
    // Existing opening column [-.5,2.5] becomes z>=1; the clipped host is z>=.5.
    // Net source volume 36 - 1*1*(2-1) = 35.
    let text=text.replace("'SweptSolid',(#115)","'CSG',(#505)")
        .replace("ENDSEC;\nEND-ISO","#500=IFCCARTESIANPOINT((0.,0.,1.));#501=IFCAXIS2PLACEMENT3D(#500,$,$);#502=IFCPLANE(#501);#503=IFCHALFSPACESOLID(#502,.T.);#505=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#115,#503);ENDSEC;\nEND-ISO");
    assert!((oracle(&text,200).section_volume().unwrap()-35.).abs()<1e-10);
}

#[test]
fn issue_7955_unknown_clip_host_never_qualifies_as_curved() {
    // A valid CSG primitive outside this extrusion oracle supplies no positive
    // curvature evidence. Its outer plane remains an independent constraint.
    let text=fixture::SOURCE.replace("IFCEXTRUDEDAREASOLID(#4,#2,#3,2.)","IFCBLOCK(#2,4.,6.,2.)");
    let e=oracle(&text,13);
    assert_eq!(e.parts[0].planes.len(),1);
    assert!(e.parts[0].host_volume.is_none());
    assert!(!e.parts[0].curved,"unknown source must never widen parity tolerance");
}

#[test]
fn issue_7955_outer_clips_survive_unknown_union_and_intersection_subtrees() {
    for operator in ["UNION","INTERSECTION"] {
        let e=oracle(&fixture::clipped_solid(operator),13);
        assert_eq!(e.parts[0].planes.len(),1,"outer constraint must never disappear");
        let plane=&e.parts[0].planes[0];
        assert_eq!(plane.point,[0.,0.,0.5]);assert_eq!(plane.normal,[0.,0.,-1.]);
        assert_eq!(plane.excess([0.,0.,0.]),0.5);
        assert_eq!(plane.excess([0.,0.,0.5]),0.);
        assert!(e.parts[0].mixed);assert!(!e.parts[0].curved,"unknown is not curved qualification");
        assert!(e.host_volume().is_none());assert!(e.section_volume().is_none());
    }
}
#[test]
fn issue_7955_oracle_flags_invalid_agreement_independently_of_exact_default() {
    for flag in ["$",".U.",".UNKNOWN."] {
        let text=fixture::SOURCE.replace("#8,.T.",&format!("#8,{flag}"));
        let model=SourceBundle::new(text.as_bytes().to_vec());
        let sources=ifc_lite_processing::extract_analytic_quantity_sources(text.as_bytes(),None);
        let error=clips::ClipOracle::new(&model,&sources).expected(13).err().expect("invalid mandatory flag must fail oracle");
        assert!(error.contains("AgreementFlag"),"{error}");
    }
}

/// `NaN.max(0.)` is `0.`: a non-finite vertex must exceed every plane, not sit on it.
#[test]
fn issue_7955_plane_excess_never_hides_a_non_finite_point() {
    let plane=clips::Plane{entity:1,point:[0.;3],normal:[1.,0.,0.]};
    assert_eq!(plane.excess([2.,0.,0.]),2.);
    assert_eq!(plane.excess([-2.,0.,0.]),0.);
    for p in [[f64::NAN,0.,0.],[0.,f64::NAN,0.],[f64::NEG_INFINITY,0.,0.],[f64::INFINITY,0.,0.]] {
        assert_eq!(plane.excess(p),f64::INFINITY,"{p:?}");
    }
}
