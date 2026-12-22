// SPDX-License-Identifier: MPL-2.0
#![cfg(feature = "retained-runtime")]
//! #7955 hand-integrated oracles, independent of any kernel or retained cutter.
use ifc_lite_retained_native::oracle::bounded;
const SOURCE:&[u8]=include_bytes!("../../../tests/fixtures/synthetic-retained/f-f-halfspaces.ifc");
#[test]
fn m6_7955_mapped_pbhs_products_are_checked() {
    let bytes=include_bytes!("../../../tests/fixtures/synthetic-retained/f-e-mapped-booleans.ifc");
    let sources=ifc_lite_processing::extract_analytic_quantity_sources(bytes,None);
    for id in [173,231] {
        assert!(bounded::applies(bytes,id),"#{id}: mapped PBHS must be detected");
        let e=bounded::expected(bytes,&sources,id).expect("mapped source expectation");
        assert!((e.section_volume.unwrap()-3.).abs()<1e-12,"#{id}");
        assert!(e.removed_clearance([1.,0.5,1.])>0.4,"#{id}: removed side");
        assert_eq!(e.removed_clearance([1.,0.5,2.]),0.,"#{id}: kept side");
    }
}
#[test]
fn m6_section_partition_matches_hand_integrals_and_overlap() {
    let sources=ifc_lite_processing::extract_analytic_quantity_sources(SOURCE,None);
    let pins:serde_json::Value=serde_json::from_str(include_str!("../../../tests/fixtures/cli-retained/expected.d/m6-halfspaces.json")).unwrap();
    for id in [1000,1001,1002,1003,1007,1008,1009,1010,1011,1014,1015] {
        let expected=bounded::expected(SOURCE,&sources,id).unwrap_or_else(||panic!("source oracle #{id}"));
        let volume=expected.section_volume.unwrap_or_else(||panic!("section #{id}"));
        let hand=if id==1011{0.}else{pins["rows"][(id-1000) as usize]["volume"].as_f64().unwrap()};
        assert!((volume-hand).abs()<=1e-10*hand.abs().max(1.),"#{id}: {volume} vs {hand}");
        assert!((expected.host_volume-64.).abs()<1e-12);
    }
}
#[test]
fn m6_outside_material_uses_original_boundary_not_partition_edges() {
    let sources=ifc_lite_processing::extract_analytic_quantity_sources(SOURCE,None);
    let e=bounded::expected(SOURCE,&sources,1000).unwrap();
    assert!(e.removed_clearance([1.5,1.5,3.])>0.4,"internal triangle diagonal is material");
    assert_eq!(e.removed_clearance([3.,1.5,3.]),0.);
    assert_eq!(e.removed_clearance([1.5,1.5,2.]),0.);
    assert_eq!(e.removed_clearance([0.5,1.5,3.]),0.);
    let e=bounded::expected(SOURCE,&sources,1002).unwrap();
    assert_eq!(e.removed_clearance([1.5,1.5,3.9]),0.,"L notch is outside");
    assert!(e.removed_clearance([0.5,1.5,3.9])>0.4);
    let arc=bounded::expected(SOURCE,&sources,1005).unwrap();
    assert!(arc.curved);assert!(arc.removed_clearance([0.5,0.5,3.])>0.4);
    assert_eq!(arc.removed_clearance([1.5,1.5,3.]),0.);
}

#[test]
fn m6_circle_boundary_clearance_remains_analytic() {
    let text=std::str::from_utf8(SOURCE).unwrap().replace("#36=IFCINDEXEDPOLYCURVE(#35,(IFCARCINDEX((1,2,3)),IFCLINEINDEX((3,4,1))),.F.);","#36=IFCCIRCLE(#9036,0.5);\n#9036=IFCAXIS2PLACEMENT2D(#9037,$);\n#9037=IFCCARTESIANPOINT((1.,1.));");
    let sources=ifc_lite_processing::extract_analytic_quantity_sources(text.as_bytes(),None);
    let e=bounded::expected(text.as_bytes(),&sources,1005).unwrap();
    assert!(e.curved);assert!((e.section_volume.unwrap()-(64.-std::f64::consts::FRAC_PI_2)).abs()<1e-10,"independent circular removed-volume integral");
    assert!((e.removed_clearance([1.,1.,3.])-0.5).abs()<1e-12);
    assert_eq!(e.removed_clearance([1.6,1.,3.]),0.);
}

// #7955: an arc in the host profile (ISSUE_129's curved walls) is tessellated
// chordally, so the section volume is judged against the curved tolerance.
#[test]
fn m6_curved_host_profile_marks_the_expectation_curved() {
    let text=std::str::from_utf8(SOURCE).unwrap().replace("#11=IFCRECTANGLEPROFILEDEF(.AREA.,$,#10,4.,4.);",
        "#11=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#9100);\n\
#9100=IFCCOMPOSITECURVE((#9101,#9102),.F.);\n\
#9101=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#9103);\n#9102=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#9104);\n\
#9103=IFCPOLYLINE((#9105,#9106,#9107,#9108));\n\
#9104=IFCTRIMMEDCURVE(#9109,(IFCPARAMETERVALUE(2.5535900500422257)),(IFCPARAMETERVALUE(3.7295952571373605)),.T.,.PARAMETER.);\n\
#9105=IFCCARTESIANPOINT((0.,0.));\n#9106=IFCCARTESIANPOINT((4.,0.));\n#9107=IFCCARTESIANPOINT((4.,4.));\n#9108=IFCCARTESIANPOINT((0.,4.));\n\
#9109=IFCCIRCLE(#9110,3.605551275463989);\n#9110=IFCAXIS2PLACEMENT2D(#9111,$);\n#9111=IFCCARTESIANPOINT((3.,2.));");
    assert!(text.contains("#9109="),"host profile replaced");
    let sources=ifc_lite_processing::extract_analytic_quantity_sources(text.as_bytes(),None);
    let e=bounded::expected(text.as_bytes(),&sources,1000).expect("curved host expectation");
    // The bulge west of x=0 adds a circular segment to the 4 m square host.
    let (r,half)=(13f64.sqrt(),(2f64/3.).atan());
    assert!((e.host_volume-4.*(16.+r*r*(half-half.sin()*half.cos()))).abs()<1e-9,"host {}",e.host_volume);
    assert!(e.curved,"a host arc is curved even though the boundary is a polyline");
    let rectangle=bounded::expected(SOURCE,&sources_of(SOURCE),1000).unwrap();
    assert!(!rectangle.curved,"the rectangular host stays linear");
}
fn sources_of(bytes:&[u8])->ifc_lite_processing::AnalyticQuantitySources { ifc_lite_processing::extract_analytic_quantity_sources(bytes,None) }

#[test]
fn m6_fzk_sections_are_available_for_both_bounded_chains() {
    let Some(bytes)=ifc_lite_testkit::fixture_bytes("ara3d/AC20-FZK-Haus.ifc") else {return;};
    let sources=ifc_lite_processing::extract_analytic_quantity_sources(&bytes,None);
    for id in [60012,67828] {
        let e=bounded::expected(&bytes,&sources,id).expect("FZK source oracle");
        assert!(e.section_volume.is_some(),"#{id}: {:?}",e.section_unavailable);
        println!("M6 FZK #{id} source section: {:?}",e.section_volume);
    }
}

#[test]
fn m6_7955_mapped_pbhs_applies_rotation_translation_and_scale() {
    let mut text=include_str!("../../../tests/fixtures/synthetic-retained/f-e-mapped-booleans.ifc").to_owned();
    for (x,y,p,op) in [(166,167,168,169),(224,225,226,227)] {
        text=text.replace(&format!("#{x}=IFCDIRECTION((1.,0.,0.));"),&format!("#{x}=IFCDIRECTION((0.,1.,0.));"))
            .replace(&format!("#{y}=IFCDIRECTION((-0.,1.,0.));"),&format!("#{y}=IFCDIRECTION((-1.,0.,0.));"))
            .replace(&format!("#{p}=IFCCARTESIANPOINT((0.,0.,0.));"),&format!("#{p}=IFCCARTESIANPOINT((10.,20.,30.));"))
            .replace(&format!("#{op}=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#{x},#{y},#{p},1.,#3);"),
                &format!("#{op}=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#{x},#{y},#{p},2.,#3);"));
    }
    let sources=ifc_lite_processing::extract_analytic_quantity_sources(text.as_bytes(),None);
    for id in [173,231] {
        assert!(bounded::applies(text.as_bytes(),id));
        let e=bounded::expected(text.as_bytes(),&sources,id).unwrap();
        assert!((e.section_volume.unwrap()-24.).abs()<1e-10,"#{id}");
        assert!(e.removed_clearance([9.,22.,32.])>0.8,"#{id}: transformed cut");
        assert_eq!(e.removed_clearance([9.,22.,34.]),0.,"#{id}: transformed kept side");
    }
}

/// Detection fails closed: an unreadable product shape is not "no bounded halfspace", and
/// without a `Body` representation the unnamed body production admits is walked too.
#[test]
fn m6_detection_fails_closed_on_unreadable_or_unnamed_bodies() {
    let base=include_str!("../../../tests/fixtures/synthetic-retained/f-e-mapped-booleans.ifc");
    let product="#173=IFCBUILDINGELEMENTPROXY('0VsyD9S1zV$85AttV8h0ZP',$,'e12',$,$,#9,#172,$,.NOTDEFINED.);";
    let body="#171=IFCSHAPEREPRESENTATION(#4,'Body','MappedRepresentation',(#170));";
    assert!(base.contains(product) && base.contains(body),"fixture lost #171/#173");
    let dangling=base.replace(product,&product.replace("#9,#172,","#9,#9172,"));
    assert!(bounded::applies(dangling.as_bytes(),173),"an unreadable shape must not read as a plain body");
    assert!(bounded::unmodelled_reason(dangling.as_bytes(),173).is_some_and(|r|r.contains("shape of #173 unavailable")));
    let unnamed=base.replace(body,&body.replace("'Body'","$"));
    assert!(bounded::applies(unnamed.as_bytes(),173),"an unnamed body still carries its bounded halfspace");
    // A representation slot holding a non-reference is malformed, not absent.
    let derived=base.replace(product,&product.replace("#9,#172,","#9,*,"));
    assert!(bounded::applies(derived.as_bytes(),173),"the representation slot cannot be derived");
    let untyped=base.replace(product,&product.replace("#9,#172,","#9,9172,"));
    assert!(bounded::applies(untyped.as_bytes(),173),"an integer in the representation slot is not `$`");
    assert!(bounded::unmodelled_reason(untyped.as_bytes(),173).is_some_and(|r|r.contains("shape of #173 unavailable")));
    // A type's slot 6 holds its RepresentationMaps list: that is no malformed product shape.
    let types=include_bytes!("../../../tests/fixtures/synthetic-retained/f-m11a-appearance.ifc");
    assert!(!bounded::applies(types,236),"#236 is an IfcBuildingElementProxyType");
    // A product with no representation at all has nothing to check.
    let bare=base.replace(product,&product.replace("#9,#172,","#9,$,"));
    assert!(!bounded::applies(bare.as_bytes(),173));
}

/// Detection and the chain read the body production selects, context-aware: a `Clearance`
/// shape is never the body, and a `Body` in a 2D context does not hide the 3D unnamed one.
#[test]
fn m6_bounded_body_follows_the_context_aware_selection() {
    let base=include_str!("../../../tests/fixtures/synthetic-retained/f-e-mapped-booleans.ifc");
    let body="#171=IFCSHAPEREPRESENTATION(#4,'Body','MappedRepresentation',(#170));";
    let shape="#172=IFCPRODUCTDEFINITIONSHAPE($,$,(#171));";
    let end="ENDSEC;\nEND-ISO";
    assert!(base.contains(body) && base.contains(shape) && base.contains(end),"fixture lost #171/#172");
    // The clipped map is a Clearance shape; production meshes the unnamed plain extrusion.
    let clearance=base.replace(body,&body.replace("'Body'","'Clearance'"))
        .replace(shape,"#172=IFCPRODUCTDEFINITIONSHAPE($,$,(#171,#9171));")
        .replace(end,"#9171=IFCSHAPEREPRESENTATION(#4,$,'SweptSolid',(#21));\nENDSEC;\nEND-ISO");
    assert!(!bounded::applies(clearance.as_bytes(),173),"a Clearance shape is no body");
    // The clipped map is unnamed; the only `Body` lies in a 2D plan context, which is no body.
    let plan=base.replace(body,&body.replace("'Body'","$"))
        .replace(shape,"#172=IFCPRODUCTDEFINITIONSHAPE($,$,(#171,#9173));")
        .replace(end,"#9172=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-7,#2,$);\n#9173=IFCSHAPEREPRESENTATION(#9172,'Body','SweptSolid',(#21));\nENDSEC;\nEND-ISO");
    assert!(bounded::applies(plan.as_bytes(),173),"the 3D unnamed shape is the body");
    let sources=ifc_lite_processing::extract_analytic_quantity_sources(plan.as_bytes(),None);
    let e=bounded::expected(plan.as_bytes(),&sources,173).expect("the chain reads the selected body");
    assert!((e.section_volume.unwrap()-3.).abs()<1e-12,"{:?}",e.section_volume);
}

/// #14110: a filtered list must not turn a malformed representation into an absent body.
#[test]
fn m6_refuses_incomplete_representation_lists_before_selection() {
    let base = include_str!("../../../tests/fixtures/synthetic-retained/f-e-mapped-booleans.ifc");
    let shape = "#172=IFCPRODUCTDEFINITIONSHAPE($,$,(#171));";
    let body = "#171=IFCSHAPEREPRESENTATION(#4,'Body','MappedRepresentation',(#170));";
    assert!(base.contains(shape) && base.contains(body));
    for (record, member, malformed) in [
        (shape, "#171", "171"), (shape, "#171", "#171,171"), (shape, "#171", ""),
        (shape, "#171", "#170"), (body, "#170", "#170,170"), (body, "#170", ""),
        (body, "#170", "#172"), (body, "#170", "#9170"),
    ] {
        let text = base.replace(record, &record.replace(member, malformed));
        assert!(bounded::applies(text.as_bytes(), 173), "skipped {malformed:?} in {record}");
        assert!(bounded::unmodelled_reason(text.as_bytes(), 173).is_some_and(|s| s.contains("unavailable")),
            "the malformed list must fail before body selection: {malformed:?} in {record}");
    }
}

#[test]
fn issue_14110_mapped_detection_rejects_empty_and_invalid_children() {
    let base = include_str!("../../../tests/fixtures/synthetic-retained/f-e-mapped-booleans.ifc");
    let row = "#164=IFCSHAPEREPRESENTATION(#4,'Body','Clipping',(#163));";
    assert!(base.contains(row));
    for items in ["", "#163,163", "#172", "#163,#99999"] {
        let text = base.replace(row, &row.replace("#163", items));
        assert!(bounded::applies(text.as_bytes(), 173), "bypassed detection for {items:?}");
        assert!(bounded::unmodelled_reason(text.as_bytes(), 173).is_some(), "{items:?}");
        assert!(bounded::expected(text.as_bytes(), &sources_of(text.as_bytes()), 173).is_none(), "{items:?}");
    }
}
