// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #12531: a rotated model-context `WorldCoordinateSystem` must not turn plan
//! symbols away from the 3D bodies they annotate.
//!
//! The 3D placement path never reads the context WCS (IfcOpenShell's geometry
//! does not either), so the plan path must not compose it in. The fixture
//! puts one box on a model context whose WCS is offset (10, 0, 0) and rotated
//! 90 degrees about Z. The box carries a Body (in the Body subcontext) and a
//! `FootPrint` outline of the same 4 x 1 rectangle held directly on the model
//! context. Every outline vertex must coincide with a vertex of the box mesh
//! the same pipeline produces, in the renderer's plan pair (`x`, `-y`).
//!
//! With the WCS composed in, the outline lands at x in [9, 10], y in [0, 4]:
//! turned a quarter and shifted, metres away from every mesh vertex.

use ifc_lite_processing::{
    extract_symbolic_data, extract_symbolic_data_with_provenance_in_frame, process_geometry,
    ProcessingResult,
};

const EPS: f32 = 1e-4;

const MODEL: &str = r##"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-12-03T00:00:00',(''),(''),'test','test','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCUNITASSIGNMENT((#1));
#3=IFCCARTESIANPOINT((10.,0.,0.));
#80=IFCDIRECTION((0.,0.,1.));
#81=IFCDIRECTION((0.,1.,0.));
#4=IFCAXIS2PLACEMENT3D(#3,#80,#81);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-06,#4,$);
#6=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#5,$,.MODEL_VIEW.,$);
#7=IFCPROJECT('11tEAnIV5BixApwp1YzpwS',$,'t',$,$,$,$,(#5),#2);
#8=IFCCARTESIANPOINT((0.,0.));
#9=IFCCARTESIANPOINT((4.,0.));
#10=IFCCARTESIANPOINT((4.,1.));
#11=IFCCARTESIANPOINT((0.,1.));
#12=IFCPOLYLINE((#8,#9,#10,#11,#8));
#13=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#12);
#14=IFCCARTESIANPOINT((0.,0.,0.));
#15=IFCAXIS2PLACEMENT3D(#14,$,$);
#16=IFCDIRECTION((0.,0.,1.));
#17=IFCEXTRUDEDAREASOLID(#13,#15,#16,2.);
#18=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#17));
#24=IFCSHAPEREPRESENTATION(#5,'FootPrint','Curve2D',(#12));
#19=IFCPRODUCTDEFINITIONSHAPE($,$,(#18,#24));
#20=IFCCARTESIANPOINT((0.,0.,0.));
#21=IFCAXIS2PLACEMENT3D(#20,$,$);
#22=IFCLOCALPLACEMENT($,#21);
#23=IFCBUILDINGELEMENTPROXY('36FTsOKg956eWgO6DwnT8U',$,'box',$,$,#22,#19,$,$);
ENDSEC;
END-ISO-10303-21;
"##;

fn mesh_vertices(result: &ProcessingResult) -> Vec<[f32; 3]> {
    let mut out = Vec::new();
    for m in result.meshes.iter().filter(|m| m.express_id == 23) {
        for p in m.positions.chunks_exact(3) {
            out.push([
                p[0] + m.origin[0] as f32,
                p[1] + m.origin[1] as f32,
                p[2] + m.origin[2] as f32,
            ]);
        }
    }
    assert!(!out.is_empty(), "the box (#23) must mesh");
    out
}

#[test]
fn footprint_on_a_rotated_model_context_lands_on_the_body() {
    let result = process_geometry(MODEL);
    let vertices = mesh_vertices(&result);
    let symbolic = extract_symbolic_data_with_provenance_in_frame(MODEL, result.frame)
        .expect("symbolic extraction must complete")
        .into_parts()
        .0;
    let outline = symbolic
        .polylines
        .iter()
        .find(|p| p.representation == "FootPrint")
        .unwrap_or_else(|| panic!("the FootPrint must be drawn: {:?}", symbolic.polylines));
    assert!(outline.points.len() >= 8, "{:?}", outline.points);
    for plan in outline.points.chunks_exact(2) {
        let nearest = vertices
            .iter()
            .map(|v| {
                let dx = plan[0] - v[0];
                let dy = plan[1] - -v[1];
                (dx * dx + dy * dy).sqrt()
            })
            .fold(f32::INFINITY, f32::min);
        assert!(
            nearest < EPS,
            "FootPrint vertex {plan:?} is {nearest} m from the nearest body vertex; \
             the plan symbol was turned by the context WCS the body ignores. \
             Outline: {:?}",
            outline.points
        );
    }
}

#[test]
fn standalone_annotation_on_rotated_model_context_keeps_wcs() {
    let source = MODEL.replace(
        "ENDSEC;\nEND-ISO-10303-21;",
        "#30=IFCSHAPEREPRESENTATION(#5,'Annotation','Annotation2D',(#12));\n\
         #31=IFCPRODUCTDEFINITIONSHAPE($,$,(#30));\n\
         #32=IFCANNOTATION('46FTsOKg956eWgO6DwnT8U',$,'note',$,$,#22,#31);\n\
         ENDSEC;\nEND-ISO-10303-21;",
    );
    let data = extract_symbolic_data(&source).expect("symbolic extraction must complete");
    let note = data
        .polylines
        .iter()
        .find(|p| p.express_id == 32)
        .expect("standalone annotation #32 must emit a polyline");
    // Under WCS translation (10,0,0) + 90 deg CCW about Z, local (4, 1) maps
    // to world (9, 4), which in plan (x, -y) is (9, -4).
    assert!(
        (note.points[0] - 10.0).abs() < EPS && note.points[1].abs() < EPS,
        "standalone annotation must keep context WCS at origin: {:?}",
        note.points
    );
    assert!(
        (note.points[4] - 9.0).abs() < EPS && (note.points[5] - -4.0).abs() < EPS,
        "standalone annotation must keep rotated context WCS: {:?}",
        note.points
    );
}

#[test]
fn annotation_with_surface2d_identifier_and_null_type_fill_keeps_wcs() {
    // An IfcAnnotation carrying a fill representation whose identifier is
    // 'Surface2D' and RepresentationType is $ (null) is admitted by the mesher
    // as an annotation fill (effective_rep_type -> "Surface2D"), not a 3D
    // product body. Its sibling symbolic representation on a rotated context
    // must therefore keep the context WCS.
    let source = MODEL.replace(
        "ENDSEC;\nEND-ISO-10303-21;",
        "#29=IFCANNOTATIONFILLAREA(#12,$);\n\
         #30=IFCSHAPEREPRESENTATION(#5,'Surface2D',$,(#29));\n\
         #31=IFCSHAPEREPRESENTATION(#5,'Annotation','Annotation2D',(#12));\n\
         #32=IFCPRODUCTDEFINITIONSHAPE($,$,(#30,#31));\n\
         #33=IFCANNOTATION('46FTsOKg956eWgO6DwnT8U',$,'filled-note',$,$,#22,#32);\n\
         ENDSEC;\nEND-ISO-10303-21;",
    );
    let data = extract_symbolic_data(&source).expect("symbolic extraction must complete");
    let note = data
        .polylines
        .iter()
        .find(|p| p.express_id == 33 && p.representation == "Annotation")
        .expect("annotation #33 must emit its Annotation polyline");
    assert!(
        (note.points[0] - 10.0).abs() < EPS && note.points[1].abs() < EPS,
        "annotation with Surface2D fill (null type) must keep context WCS at origin: {:?}",
        note.points
    );
    assert!(
        (note.points[4] - 9.0).abs() < EPS && (note.points[5] - -4.0).abs() < EPS,
        "annotation with Surface2D fill (null type) must keep rotated context WCS: {:?}",
        note.points
    );
}

#[test]
fn malformed_wcs_stays_unresolved_for_body_and_type_map_symbols() {
    // Occurrence path: product with selected Body whose FootPrint context WCS
    // has an absent Location (#9997) must still report non-finite elevation.
    let occurrence_malformed = MODEL.replace(
        "#4=IFCAXIS2PLACEMENT3D(#3,#80,#81);",
        "#4=IFCAXIS2PLACEMENT3D(#9997,#80,#81);",
    );
    let occ_data =
        extract_symbolic_data(&occurrence_malformed).expect("symbolic extraction must complete");
    let occ_fp = occ_data
        .polylines
        .iter()
        .find(|p| p.express_id == 23 && p.representation == "FootPrint")
        .expect("occurrence FootPrint must emit");
    assert!(
        !occ_fp.world_y.is_finite(),
        "malformed WCS on occurrence with body must stay unresolved, got {}",
        occ_fp.world_y
    );

    // Type-map path: occurrence with selected Body only, inheriting a FootPrint
    // map whose context WCS has an absent Location (#9997), must also stay
    // unresolved.
    let type_malformed = occurrence_malformed
        .replace(
            "#19=IFCPRODUCTDEFINITIONSHAPE($,$,(#18,#24));",
            "#19=IFCPRODUCTDEFINITIONSHAPE($,$,(#18));",
        )
        .replace(
            "ENDSEC;\nEND-ISO-10303-21;",
            "#40=IFCREPRESENTATIONMAP(#15,#24);\n\
             #41=IFCBUILDINGELEMENTPROXYTYPE('56FTsOKg956eWgO6DwnT8U',$,'t',$,$,$,(#40),$,$,.NOTDEFINED.);\n\
             #42=IFCRELDEFINESBYTYPE('66FTsOKg956eWgO6DwnT8U',$,$,$,(#23),#41);\n\
             ENDSEC;\nEND-ISO-10303-21;",
        );
    let type_data =
        extract_symbolic_data(&type_malformed).expect("symbolic extraction must complete");
    let type_fp = type_data
        .polylines
        .iter()
        .find(|p| p.express_id == 23 && p.representation == "FootPrint")
        .expect("type-map FootPrint must emit");
    assert!(
        !type_fp.world_y.is_finite(),
        "malformed WCS on type-map symbol accompanying a body must stay unresolved, got {}",
        type_fp.world_y
    );
}

#[test]
fn type_map_symbol_without_selected_body_keeps_wcs() {
    let source = MODEL
        .replace(
            "#23=IFCBUILDINGELEMENTPROXY('36FTsOKg956eWgO6DwnT8U',$,'box',$,$,#22,#19,$,$);",
            "#23=IFCBUILDINGELEMENTPROXY('36FTsOKg956eWgO6DwnT8U',$,'box',$,$,#22,$,$,$);",
        )
        .replace(
            "ENDSEC;\nEND-ISO-10303-21;",
            "#40=IFCREPRESENTATIONMAP(#15,#24);\n\
             #41=IFCBUILDINGELEMENTPROXYTYPE('56FTsOKg956eWgO6DwnT8U',$,'t',$,$,$,(#40),$,$,.NOTDEFINED.);\n\
             #42=IFCRELDEFINESBYTYPE('66FTsOKg956eWgO6DwnT8U',$,$,$,(#23),#41);\n\
             ENDSEC;\nEND-ISO-10303-21;",
        );
    let data = extract_symbolic_data(&source).expect("symbolic extraction must complete");
    let fp = data
        .polylines
        .iter()
        .find(|p| p.express_id == 23 && p.representation == "FootPrint")
        .expect("bodyless occurrence must inherit type-map FootPrint");
    assert!(
        (fp.points[0] - 10.0).abs() < EPS && fp.points[1].abs() < EPS,
        "type-map symbol without selected body must keep context WCS: {:?}",
        fp.points
    );
}

#[test]
fn type_map_symbol_with_unused_type_body_and_no_own_representation_keeps_wcs() {
    // Occurrence #23 has no own Representation ($) and never references Body
    // map #39 via IfcMappedItem, while its type #41 carries both #39 (Body)
    // and #40 (FootPrint on rotated+offset model context #5). The 3D mesher
    // emits no body for #23 (and suppresses instantiated type #41), so the
    // inherited FootPrint keeps #5's context WCS.
    let source = MODEL
        .replace(
            "#23=IFCBUILDINGELEMENTPROXY('36FTsOKg956eWgO6DwnT8U',$,'box',$,$,#22,#19,$,$);",
            "#23=IFCBUILDINGELEMENTPROXY('36FTsOKg956eWgO6DwnT8U',$,'box',$,$,#22,$,$,$);",
        )
        .replace(
            "ENDSEC;\nEND-ISO-10303-21;",
            "#39=IFCREPRESENTATIONMAP(#15,#18);\n\
             #40=IFCREPRESENTATIONMAP(#15,#24);\n\
             #41=IFCBUILDINGELEMENTPROXYTYPE('56FTsOKg956eWgO6DwnT8U',$,'t',$,$,$,(#39,#40),$,$,.NOTDEFINED.);\n\
             #42=IFCRELDEFINESBYTYPE('66FTsOKg956eWgO6DwnT8U',$,$,$,(#23),#41);\n\
             ENDSEC;\nEND-ISO-10303-21;",
        );
    let result = process_geometry(&source);
    assert!(
        result.meshes.iter().all(|m| m.express_id != 23),
        "unused type Body map must not mesh occurrence #23"
    );
    let data = extract_symbolic_data(&source).expect("symbolic extraction must complete");
    let fp = data
        .polylines
        .iter()
        .find(|p| p.express_id == 23 && p.representation == "FootPrint")
        .expect("occurrence with unused type Body + FootPrint maps must emit FootPrint");
    assert!(
        (fp.points[0] - 10.0).abs() < EPS && fp.points[1].abs() < EPS,
        "origin vertex must keep context WCS (10, 0) when no body renders: {:?}",
        fp.points
    );
    assert!(
        (fp.points[4] - 9.0).abs() < EPS && (fp.points[5] - -4.0).abs() < EPS,
        "opposite corner must keep rotated context WCS (9, -4) when no body renders: {:?}",
        fp.points
    );
}

#[test]
fn plan_swept_solid_body_and_footprint_on_rotated_model_context_align() {
    // When a product has no primary 'Body' and instead carries a 3D 'Plan'
    // SweptSolid alongside a separate 'FootPrint' on a rotated model context,
    // Select::Meshed admits the 3D Plan/SweptSolid as the meshed body (in the
    // context-free frame). The FootPrint must therefore ignore the model WCS
    // too so it lands on the meshed solid.
    let source = MODEL.replace(
        "#18=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#17));",
        "#18=IFCSHAPEREPRESENTATION(#5,'Plan','SweptSolid',(#17));",
    );
    let result = process_geometry(&source);
    let vertices = mesh_vertices(&result);
    let symbolic = extract_symbolic_data_with_provenance_in_frame(&source, result.frame)
        .expect("symbolic extraction must complete")
        .into_parts()
        .0;
    let outline = symbolic
        .polylines
        .iter()
        .find(|p| p.express_id == 23 && p.representation == "FootPrint")
        .unwrap_or_else(|| panic!("the FootPrint must be drawn: {:?}", symbolic.polylines));
    assert!(outline.points.len() >= 8, "{:?}", outline.points);
    for plan in outline.points.chunks_exact(2) {
        let nearest = vertices
            .iter()
            .map(|v| {
                let dx = plan[0] - v[0];
                let dy = plan[1] - -v[1];
                (dx * dx + dy * dy).sqrt()
            })
            .fold(f32::INFINITY, f32::min);
        assert!(
            nearest < EPS,
            "FootPrint vertex {plan:?} is {nearest} m from the nearest 3D Plan/SweptSolid \
             body vertex; outline: {:?}",
            outline.points
        );
    }
}

#[test]
fn own_footprint_with_unused_type_body_map_keeps_wcs() {
    // Occurrence #23 carries only FootPrint (#24) in its own ProductShape and
    // never references Body map #39 via IfcMappedItem. No 3D body renders for
    // #23, so its FootPrint retains #5's rotated context WCS.
    let source = MODEL
        .replace(
            "#19=IFCPRODUCTDEFINITIONSHAPE($,$,(#18,#24));",
            "#19=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));",
        )
        .replace(
            "ENDSEC;\nEND-ISO-10303-21;",
            "#39=IFCREPRESENTATIONMAP(#15,#18);\n\
             #41=IFCBUILDINGELEMENTPROXYTYPE('56FTsOKg956eWgO6DwnT8U',$,'t',$,$,$,(#39),$,$,.NOTDEFINED.);\n\
             #42=IFCRELDEFINESBYTYPE('66FTsOKg956eWgO6DwnT8U',$,$,$,(#23),#41);\n\
             ENDSEC;\nEND-ISO-10303-21;",
        );
    let result = process_geometry(&source);
    assert!(
        result.meshes.iter().all(|m| m.express_id != 23),
        "unused type Body map must not mesh occurrence #23"
    );
    let data = extract_symbolic_data(&source).expect("symbolic extraction must complete");
    let fp = data
        .polylines
        .iter()
        .find(|p| p.express_id == 23 && p.representation == "FootPrint")
        .expect("occurrence with own FootPrint and unused type Body map must emit FootPrint");
    assert!(
        (fp.points[0] - 10.0).abs() < EPS && fp.points[1].abs() < EPS,
        "origin vertex must keep context WCS (10, 0) when no body renders: {:?}",
        fp.points
    );
    assert!(
        (fp.points[4] - 9.0).abs() < EPS && (fp.points[5] - -4.0).abs() < EPS,
        "opposite corner must keep rotated context WCS (9, -4) when no body renders: {:?}",
        fp.points
    );
}

#[test]
fn mapped_type_body_with_own_and_type_footprint_ignores_wcs() {
    // Occurrence #23 references type #41's Body map (#39 -> #18) via
    // IfcMappedItem (#44 -> #45 'Body'/'MappedRepresentation'). Both an own
    // FootPrint (#24) and a type-map FootPrint (#40 -> #24) must ignore #5's
    // rotated WCS and align with the meshed #23 body vertices.
    let with_own_footprint = MODEL
        .replace(
            "#19=IFCPRODUCTDEFINITIONSHAPE($,$,(#18,#24));",
            "#39=IFCREPRESENTATIONMAP(#15,#18);\n\
             #43=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#14,1.,$);\n\
             #44=IFCMAPPEDITEM(#39,#43);\n\
             #45=IFCSHAPEREPRESENTATION(#6,'Body','MappedRepresentation',(#44));\n\
             #19=IFCPRODUCTDEFINITIONSHAPE($,$,(#45,#24));",
        )
        .replace(
            "ENDSEC;\nEND-ISO-10303-21;",
            "#41=IFCBUILDINGELEMENTPROXYTYPE('56FTsOKg956eWgO6DwnT8U',$,'t',$,$,$,(#39),$,$,.NOTDEFINED.);\n\
             #42=IFCRELDEFINESBYTYPE('66FTsOKg956eWgO6DwnT8U',$,$,$,(#23),#41);\n\
             ENDSEC;\nEND-ISO-10303-21;",
        );
    let with_type_footprint = with_own_footprint
        .replace(
            "#19=IFCPRODUCTDEFINITIONSHAPE($,$,(#45,#24));",
            "#19=IFCPRODUCTDEFINITIONSHAPE($,$,(#45));",
        )
        .replace(
            "#41=IFCBUILDINGELEMENTPROXYTYPE('56FTsOKg956eWgO6DwnT8U',$,'t',$,$,$,(#39),$,$,.NOTDEFINED.);",
            "#40=IFCREPRESENTATIONMAP(#15,#24);\n\
             #41=IFCBUILDINGELEMENTPROXYTYPE('56FTsOKg956eWgO6DwnT8U',$,'t',$,$,$,(#39,#40),$,$,.NOTDEFINED.);",
        );

    for (label, source) in [
        ("own FootPrint", with_own_footprint),
        ("type-map FootPrint", with_type_footprint),
    ] {
        let result = process_geometry(&source);
        let vertices = mesh_vertices(&result);
        let symbolic = extract_symbolic_data_with_provenance_in_frame(&source, result.frame)
            .expect("symbolic extraction must complete")
            .into_parts()
            .0;
        let outline = symbolic
            .polylines
            .iter()
            .find(|p| p.express_id == 23 && p.representation == "FootPrint")
            .unwrap_or_else(|| panic!("{label}: FootPrint must be drawn"));
        assert!(outline.points.len() >= 8, "{label}: {:?}", outline.points);
        for plan in outline.points.chunks_exact(2) {
            let nearest = vertices
                .iter()
                .map(|v| {
                    let dx = plan[0] - v[0];
                    let dy = plan[1] - -v[1];
                    (dx * dx + dy * dy).sqrt()
                })
                .fold(f32::INFINITY, f32::min);
            assert!(
                nearest < EPS,
                "{label}: FootPrint vertex {plan:?} is {nearest} m from nearest mapped Body vertex; \
                 outline: {:?}",
                outline.points
            );
        }
    }
}

#[test]
fn non_type_product_relating_type_does_not_panic() {
    // Malformed IfcRelDefinesByType whose RelatingType points to IfcProject #7
    // (not an IfcTypeProduct subtype) must complete cleanly without panicking
    // on slot access, both with no own representation and with own FootPrint.
    let no_own_rep = MODEL
        .replace(
            "#23=IFCBUILDINGELEMENTPROXY('36FTsOKg956eWgO6DwnT8U',$,'box',$,$,#22,#19,$,$);",
            "#23=IFCBUILDINGELEMENTPROXY('36FTsOKg956eWgO6DwnT8U',$,'box',$,$,#22,$,$,$);",
        )
        .replace(
            "ENDSEC;\nEND-ISO-10303-21;",
            "#42=IFCRELDEFINESBYTYPE('66FTsOKg956eWgO6DwnT8U',$,$,$,(#23),#7);\n\
             ENDSEC;\nEND-ISO-10303-21;",
        );
    let data_no_rep =
        extract_symbolic_data(&no_own_rep).expect("malformed RelatingType must not panic");
    assert!(
        data_no_rep.polylines.iter().all(|p| p.express_id != 23),
        "non-IfcTypeProduct RelatingType must emit no type symbols for #23"
    );

    let own_footprint = MODEL
        .replace(
            "#19=IFCPRODUCTDEFINITIONSHAPE($,$,(#18,#24));",
            "#19=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));",
        )
        .replace(
            "ENDSEC;\nEND-ISO-10303-21;",
            "#42=IFCRELDEFINESBYTYPE('66FTsOKg956eWgO6DwnT8U',$,$,$,(#23),#7);\n\
             ENDSEC;\nEND-ISO-10303-21;",
        );
    let data_own_fp =
        extract_symbolic_data(&own_footprint).expect("malformed RelatingType must not panic");
    let fp = data_own_fp
        .polylines
        .iter()
        .find(|p| p.express_id == 23 && p.representation == "FootPrint")
        .expect("own FootPrint must still emit with malformed RelatingType");
    assert!(
        (fp.points[0] - 10.0).abs() < EPS && fp.points[1].abs() < EPS,
        "own FootPrint without body must keep context WCS: {:?}",
        fp.points
    );
}

#[test]
fn structural_curve_member_edge_topology_keeps_wcs() {
    // Select::Meshed admits an IfcStructuralCurveMember's Edge
    // IfcTopologyRepresentation via admits_non_body (structural reference
    // topology, not a 3D product body). A sibling FootPrint on the rotated
    // model context #5 must therefore keep #5's context WCS.
    let source = MODEL.replace(
        "ENDSEC;\nEND-ISO-10303-21;",
        "#50=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #51=IFCVERTEXPOINT(#50);\n\
         #52=IFCCARTESIANPOINT((4.,0.,0.));\n\
         #53=IFCVERTEXPOINT(#52);\n\
         #54=IFCEDGE(#51,#53);\n\
         #55=IFCTOPOLOGYREPRESENTATION(#5,'Reference','Edge',(#54));\n\
         #56=IFCPRODUCTDEFINITIONSHAPE($,$,(#55,#24));\n\
         #57=IFCSTRUCTURALCURVEMEMBER('76FTsOKg956eWgO6DwnT8U',$,'member',$,$,#22,#56,.RIGID_JOINED_MEMBER.,$);\n\
         ENDSEC;\nEND-ISO-10303-21;",
    );
    let data = extract_symbolic_data(&source).expect("symbolic extraction must complete");
    let fp = data
        .polylines
        .iter()
        .find(|p| p.express_id == 57 && p.representation == "FootPrint")
        .expect("structural curve member #57 must emit its FootPrint polyline");
    assert!(
        (fp.points[0] - 10.0).abs() < EPS && fp.points[1].abs() < EPS,
        "structural curve member with Edge topology must keep context WCS (10, 0): {:?}",
        fp.points
    );
    assert!(
        (fp.points[4] - 9.0).abs() < EPS && (fp.points[5] - -4.0).abs() < EPS,
        "structural curve member with Edge topology must keep rotated context WCS (9, -4): {:?}",
        fp.points
    );
}
