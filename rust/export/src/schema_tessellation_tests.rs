// SPDX-License-Identifier: MPL-2.0
//! #12565, as `schema-converter-tessellation.test.ts`: tessellated face sets reach IFC2X3 as faceted breps or surface models.
use crate::step::{export_step_with_diagnostics, StepOptions};

fn model(schema: &str, data: &str) -> String {
    format!("ISO-10303-21;HEADER;FILE_SCHEMA(('{schema}'));ENDSEC;DATA;\n{data}\nENDSEC;END-ISO-10303-21;")
}
fn to2x3() -> StepOptions {
    StepOptions {
        schema: Some("IFC2X3".into()),
        ..StepOptions::default()
    }
}
fn convert(schema: &str, data: &str) -> Result<(String, Vec<String>), String> {
    export_step_with_diagnostics(model(schema, data).as_bytes(), &to2x3())
        .map(|(o, _, w)| (o, w))
        .map_err(|e| e.to_string())
}
fn lines(out: &str) -> Vec<String> {
    out.lines()
        .filter(|l| l.starts_with('#'))
        .map(String::from)
        .collect()
}
fn record(out: &str, id: u32) -> String {
    lines(out)
        .into_iter()
        .find(|l| l.starts_with(&format!("#{id}=")))
        .unwrap_or_default()
}
fn of_type(out: &str, ty: &str) -> Vec<String> {
    lines(out)
        .into_iter()
        .filter(|l| l.contains(&format!("={ty}(")))
        .collect()
}
fn refs(line: &str) -> Vec<u32> {
    line.split('#')
        .skip(2)
        .map(|r| {
            r.chars()
                .take_while(char::is_ascii_digit)
                .collect::<String>()
                .parse()
                .unwrap()
        })
        .collect()
}

const CONTEXT: &str = "#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);\n#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);\n#3=IFCAXIS2PLACEMENT3D(#4,$,$);\n#4=IFCCARTESIANPOINT((0.,0.,0.));";
const CUBE_POINTS: &str =
    "((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.),(0.,0.,1.),(1.,0.,1.),(1.,1.,1.),(0.,1.,1.))";
const CUBE_TRIANGLES: &str = "((1,3,2),(1,4,3),(5,6,7),(5,7,8),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,4,8),(3,8,7),(4,1,5),(4,5,8))";
fn shape(items: &str) -> String {
    format!("#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',({items}));")
}
fn cube(closed: &str, normals: &str) -> String {
    format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D({CUBE_POINTS});\n#11=IFCTRIANGULATEDFACESET(#10,{normals},{closed},{CUBE_TRIANGLES},$);\n{}", shape("#11"))
}

#[test]
fn a_closed_triangulated_set_is_a_faceted_brep_with_shared_points() {
    let (out, _) = convert("IFC4", &cube(".T.", "$")).unwrap();
    let brep = record(&out, 11);
    assert!(brep.starts_with("#11=IFCFACETEDBREP(#"), "{brep}");
    let shell_id = refs(&brep)[0];
    let shell = record(&out, shell_id);
    assert!(shell.starts_with(&format!("#{shell_id}=IFCCLOSEDSHELL((")), "{shell}");
    assert_eq!(refs(&shell).len(), 12);
    assert_eq!(
        of_type(&out, "IFCCARTESIANPOINT").len(),
        9,
        "8 shared points and the context origin"
    );
    assert_eq!(of_type(&out, "IFCFACE").len(), 12);
    assert_eq!(of_type(&out, "IFCPOLYLOOP").len(), 12);
    assert_eq!(of_type(&out, "IFCFACEOUTERBOUND").len(), 12);
    assert!(of_type(&out, "IFCFACEBOUND").is_empty());
    assert!(!out.contains("POINTLIST3D") && !out.contains("TRIANGULATEDFACESET"));
    assert_eq!(
        record(&out, 12),
        "#12=IFCSHAPEREPRESENTATION(#2,'Body','Brep',(#11));"
    );
    assert_eq!(record(&out, 10), "");
}

#[test]
fn an_escaped_tessellation_label_is_read_as_tessellation() {
    let escaped = cube(".T.", "$").replace("'Tessellation'", r"'\X2\0054\X0\essellation'");
    let (out, _) = convert("IFC4", &escaped).unwrap();
    assert_eq!(
        record(&out, 12),
        "#12=IFCSHAPEREPRESENTATION(#2,'Body','Brep',(#11));"
    );
}

#[test]
fn coord_index_is_one_based() {
    let (out, _) = convert("IFC4", &cube(".T.", "$")).unwrap();
    let loop_ = of_type(&out, "IFCPOLYLOOP").remove(0);
    let coords: Vec<String> = refs(&loop_).into_iter().map(|p| record(&out, p)).collect();
    assert!(
        coords[0].contains("((0.,0.,0.))")
            && coords[1].contains("((1.,1.,0.))")
            && coords[2].contains("((1.,0.,0.))"),
        "{coords:?}"
    );
}

#[test]
fn an_open_set_is_a_face_based_surface_model() {
    let (out, _) = convert("IFC4", &cube(".F.", "$")).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL((#"));
    assert_eq!(of_type(&out, "IFCCONNECTEDFACESET").len(), 1);
    assert!(of_type(&out, "IFCCLOSEDSHELL").is_empty());
    assert_eq!(
        record(&out, 12),
        "#12=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#11));"
    );
}

#[test]
fn a_surface_or_solid_model_representation_is_retyped_like_a_tessellation_one() {
    for (closed, ty) in [(".T.", "Brep"), (".F.", "SurfaceModel")] {
        let data = cube(closed, "$").replace("'Tessellation'", "'SurfaceOrSolidModel'");
        let (out, _) = convert("IFC4", &data).unwrap();
        assert_eq!(
            record(&out, 12),
            format!("#12=IFCSHAPEREPRESENTATION(#2,'Body','{ty}',(#11));")
        );
    }
}

#[test]
fn a_property_edit_leaves_tessellation_to_the_refusal() {
    let opts = StepOptions {
        property_mutations: vec![crate::step_api::PropMutation {
            express_id: 1,
            pset_name: "Pset_X".into(),
            prop_name: "P".into(),
            value: "IFCLABEL('v')".into(),
        }],
        ..to2x3()
    };
    let source = model("IFC4", &cube(".T.", "$"));
    let err = export_step_with_diagnostics(source.as_bytes(), &opts)
        .err()
        .map(|e| e.to_string())
        .unwrap_or_default();
    assert!(err.contains("IFCCARTESIANPOINTLIST3D") || err.contains("IFCTRIANGULATEDFACESET"), "{err}");
    // Without the edit the same source converts.
    assert!(convert("IFC4", &cube(".T.", "$")).is_ok());
}

#[test]
fn an_unset_closed_is_a_surface_model_and_is_reported() {
    let (out, warnings) = convert("IFC4", &cube("$", "$")).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL("));
    assert!(warnings
        .join("\n")
        .contains("1 face set(s) leave Closed unset"));
}

#[test]
fn normals_are_dropped_and_reported() {
    let (out, warnings) = convert("IFC4", &cube(".T.", "((0.,0.,1.))")).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACETEDBREP(#"), "{out}");
    assert!(!out.contains("IFCTRIANGULATEDFACESET"));
    assert!(
        warnings.join("\n").contains("1 face set Normals"),
        "{warnings:?}"
    );
    let (_, control_warnings) = convert("IFC4", &cube(".T.", "$")).unwrap();
    assert!(
        !control_warnings.join("\n").contains("Normals"),
        "{control_warnings:?}"
    );
}

#[test]
fn dropped_normals_count_as_dropped_attribute_values() {
    let dropped = |normals: &str| {
        export_step_with_diagnostics(model("IFC4", &cube(".T.", normals)).as_bytes(), &to2x3())
            .unwrap()
            .1
            .attribute_values_dropped
    };
    assert_eq!(dropped("((0.,0.,1.))"), 1);
    assert_eq!(dropped("$"), 0);
}

#[test]
fn a_comment_inside_coord_index_reads_as_a_space() {
    let commented = cube(".T.", "$").replace("((1,3,2),", "((1/* corner */,3,2),");
    let (out, _) = convert("IFC4", &commented).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACETEDBREP("), "{out}");
    // A comment between two digits parts them: that is no index, the set is not converted, and
    // its point list, which a converted set would have consumed, refuses first.
    let split = cube(".T.", "$").replace("((1,3,2),", "((1/* c */2,3,2),");
    let error = convert("IFC4", &split).unwrap_err();
    assert!(error.contains("#10 (IFCCARTESIANPOINTLIST3D)"), "{error}");
}

#[test]
fn coord_index_goes_through_pn_index() {
    let data = format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(5.,0.,0.),(5.,5.,0.),(9.,9.,9.)));\n#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),(3,1,2));\n{}", shape("#11"));
    let (out, _) = convert("IFC4", &data).unwrap();
    let loop_ = of_type(&out, "IFCPOLYLOOP").remove(0);
    let coords: Vec<String> = refs(&loop_)
        .into_iter()
        .map(|p| record(&out, p).split_once('=').unwrap().1.to_string())
        .collect();
    assert_eq!(
        coords,
        [
            "IFCCARTESIANPOINT((5.,5.,0.));",
            "IFCCARTESIANPOINT((0.,0.,0.));",
            "IFCCARTESIANPOINT((5.,0.,0.));"
        ]
    );
    assert_eq!(
        of_type(&out, "IFCCARTESIANPOINT").len(),
        4,
        "the unused point is not written"
    );
}

fn two_sets() -> String {
    format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D({CUBE_POINTS});\n#11=IFCTRIANGULATEDFACESET(#10,$,.T.,{CUBE_TRIANGLES},$);\n#13=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);\n{}", shape("#11,#13"))
}

#[test]
fn sets_over_one_list_share_points_and_a_mixed_representation_is_a_surface_model() {
    let (out, warnings) = convert("IFC4", &two_sets()).unwrap();
    assert_eq!(of_type(&out, "IFCCARTESIANPOINT").len(), 9);
    assert_eq!(
        record(&out, 12),
        "#12=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#11,#13));"
    );
    assert!(record(&out, 11).starts_with("#11=IFCFACETEDBREP("));
    assert!(record(&out, 13).starts_with("#13=IFCFACEBASEDSURFACEMODEL("));
    assert!(!warnings.join("\n").contains("share a representation"));
}

#[test]
fn a_brep_and_an_existing_extrusion_form_a_solid_model() {
    let extrusion = "#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,3.);\n#21=IFCDIRECTION((0.,0.,1.));\n#22=IFCEXTRUDEDAREASOLID(#20,#3,#21,4.);";
    let data = format!("{}\n{extrusion}", cube(".T.", "$").replace(
        &shape("#11"),
        "#12=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceOrSolidModel',(#11,#22));",
    ));
    let (out, _) = convert("IFC4", &data).unwrap();
    assert_eq!(record(&out, 12), "#12=IFCSHAPEREPRESENTATION(#2,'Body','SolidModel',(#11,#22));");
    assert!(record(&out, 11).starts_with("#11=IFCFACETEDBREP("));
    assert!(record(&out, 22).starts_with("#22=IFCEXTRUDEDAREASOLID("));

    let incompatible = data.replace(",.T.,", ",.F.,");
    let error = convert("IFC4", &incompatible).unwrap_err();
    assert!(error.contains("no IFC2X3 representation type accepts all converted items"), "{error}");
}

#[test]
fn a_polygonal_set_with_voids_writes_inner_bounds() {
    let data = format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(4.,0.,0.),(4.,4.,0.),(0.,4.,0.),(1.,1.,0.),(2.,1.,0.),(2.,2.,0.),(1.,2.,0.)));\n#20=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,2,3,4),((5,6,7,8)));\n#21=IFCINDEXEDPOLYGONALFACE((1,2,3,4));\n#11=IFCPOLYGONALFACESET(#10,.F.,(#20,#21),$);\n{}", shape("#11"));
    let (out, _) = convert("IFC4", &data).unwrap();
    assert_eq!(of_type(&out, "IFCFACE").len(), 2);
    assert_eq!(of_type(&out, "IFCFACEOUTERBOUND").len(), 2);
    assert_eq!(of_type(&out, "IFCFACEBOUND").len(), 1);
    assert_eq!(of_type(&out, "IFCPOLYLOOP").len(), 3);
    assert_eq!(of_type(&out, "IFCCARTESIANPOINT").len(), 9);
    assert!(
        !out.contains("INDEXEDPOLYGONALFACE")
            && !out.contains("POLYGONALFACESET")
            && !out.contains("POINTLIST3D")
    );
    assert!(record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL("));
    let mut inner_loops = Vec::new();
    let mut bound_counts: Vec<(usize, usize)> = of_type(&out, "IFCFACE")
        .into_iter()
        .map(|face| {
            let mut outer = 0;
            let mut inner = 0;
            for bound_id in refs(&face) {
                let bound = record(&out, bound_id);
                if bound.contains("=IFCFACEOUTERBOUND(") {
                    outer += 1;
                } else if bound.contains("=IFCFACEBOUND(") {
                    inner += 1;
                    inner_loops.push(refs(&bound)[0]);
                } else {
                    panic!("unexpected face bound: {bound}");
                }
            }
            (outer, inner)
        })
        .collect();
    bound_counts.sort_unstable();
    assert_eq!(bound_counts, [(1, 0), (1, 1)]);
    assert_eq!(inner_loops.len(), 1);
    let inner_coords: Vec<String> = refs(&record(&out, inner_loops[0]))
        .into_iter()
        .map(|p| record(&out, p).split_once('=').unwrap().1.to_string())
        .collect();
    assert_eq!(
        inner_coords,
        [
            "IFCCARTESIANPOINT((1.,1.,0.));",
            "IFCCARTESIANPOINT((2.,1.,0.));",
            "IFCCARTESIANPOINT((2.,2.,0.));",
            "IFCCARTESIANPOINT((1.,2.,0.));",
        ]
    );
}

#[test]
fn a_map_another_record_names_is_kept_and_refused() {
    // Leaving it out would leave #32 naming a record the output does not have. The layer assignment is
    // schema-invalid on purpose (no IFC4 attribute names a map); the point is that no name may dangle.
    // The colour list comes after the map, so the refusal names the map itself.
    let data = format!("{}\n#31=IFCINDEXEDCOLOURMAP(#11,$,#33,(1,1,1,1,1,1,1,1,1,1,1,1));\n#32=IFCPRESENTATIONLAYERASSIGNMENT('Colours',$,(#31),$);\n#33=IFCCOLOURRGBLIST(((1.,0.,0.)));", cube(".T.", "$"));
    let refused = convert("IFC4", &data).expect_err("a kept map has no IFC2X3 form");
    assert!(refused.contains("#31 (IFCINDEXEDCOLOURMAP)"), "{refused}");
}

#[test]
fn colour_maps_are_dropped_and_reported() {
    let data = format!("{}\n#30=IFCCOLOURRGBLIST(((1.,0.,0.)));\n#31=IFCINDEXEDCOLOURMAP(#11,$,#30,(1,1,1,1,1,1,1,1,1,1,1,1));", cube(".T.", "$"));
    let (out, warnings) = convert("IFC4", &data).unwrap();
    assert!(!out.contains("IFCINDEXEDCOLOURMAP") && !out.contains("IFCCOLOURRGBLIST"));
    assert!(
        warnings
            .join("\n")
            .contains("1 IfcIndexedColourMap dropped"),
        "{warnings:?}"
    );
}

#[test]
fn an_index_outside_the_list_is_refused() {
    assert!(convert("IFC4", &cube(".T.", "$").replace("(1,3,2)", "(1,3,99)")).is_err());
}

#[test]
fn an_ifc4x3_point_list_with_a_tag_list_converts() {
    let data = cube(".T.", "$").replace(
        &format!("POINTLIST3D({CUBE_POINTS})"),
        &format!("POINTLIST3D({CUBE_POINTS},$)"),
    );
    let (out, _) = convert("IFC4X3", &data).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACETEDBREP("));
    assert_eq!(of_type(&out, "IFCFACE").len(), 12);
}

#[test]
fn a_closed_slot_with_comments_around_its_value_is_read() {
    let (out, _) = convert("IFC4", &cube("/* solid */.T. /* yes */", "$")).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACETEDBREP("));
    assert_eq!(
        record(&out, 12),
        "#12=IFCSHAPEREPRESENTATION(#2,'Body','Brep',(#11));"
    );
}

#[test]
fn a_face_repeating_a_point_is_left_out_and_a_closed_ring_is_collapsed() {
    let data = format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.)));\n#11=IFCPOLYGONALFACESET(#10,.F.,(#20,#21,#22,#23),$);\n#20=IFCINDEXEDPOLYGONALFACE((1,2,3));\n#21=IFCINDEXEDPOLYGONALFACE((1,2,1));\n#22=IFCINDEXEDPOLYGONALFACE((1,3,4,1));\n#23=IFCINDEXEDPOLYGONALFACE((1,2,3,2));\n{}", shape("#11"));
    let (out, warnings) = convert("IFC4", &data).unwrap();
    let loops = of_type(&out, "IFCPOLYLOOP");
    assert_eq!(loops.len(), 2, "{loops:?}");
    for l in &loops {
        let points = refs(l);
        let unique: std::collections::HashSet<_> = points.iter().collect();
        assert_eq!(unique.len(), points.len(), "{l}");
    }
    assert_eq!(refs(&loops[1]).len(), 3);
    assert!(
        warnings
            .join("\n")
            .contains("2 face(s) whose loop has fewer than three distinct points"),
        "{warnings:?}"
    );
}

#[test]
fn an_index_outside_the_list_refuses_the_set_even_in_a_loop_too_short_to_keep() {
    let data = format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.)));\n#11=IFCPOLYGONALFACESET(#10,.F.,(#20,#21),$);\n#20=IFCINDEXEDPOLYGONALFACE((1,2,3));\n#21=IFCINDEXEDPOLYGONALFACE((1,99));\n{}", shape("#11"));
    assert!(convert("IFC4", &data).is_err());
}

#[test]
fn a_polygonal_texture_map_goes_with_its_texture_coordinate_records() {
    let data = format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.)),$);\n#20=IFCINDEXEDPOLYGONALFACE((1,2,3));\n#11=IFCPOLYGONALFACESET(#10,.F.,(#20),$);\n#29=IFCIMAGETEXTURE(.T.,.T.,$,$,$,'t.png');\n#30=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(1.,1.)));\n#31=IFCTEXTURECOORDINATEINDICES((1,2,3),#20);\n#32=IFCINDEXEDPOLYGONALTEXTUREMAP((#29),#11,#30,(#31));\n{}", shape("#11"));
    let (out, warnings) = convert("IFC4X3", &data).unwrap();
    assert!(
        !out.contains("IFCINDEXEDPOLYGONALTEXTUREMAP")
            && !out.contains("IFCTEXTURECOORDINATEINDICES")
            && !out.contains("IFCTEXTUREVERTEXLIST")
            && !out.contains("INDEXEDPOLYGONALFACE")
            && !out.contains("POINTLIST3D"),
        "{out}"
    );
    assert!(record(&out, 29).starts_with("#29=IFCIMAGETEXTURE("), "{out}");
    assert!(record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL("));
    assert!(
        warnings
            .join("\n")
            .contains("1 IfcIndexedPolygonalTextureMap dropped"),
        "{warnings:?}"
    );
}

#[test]
fn a_face_another_record_still_names_is_kept_and_refuses_the_export() {
    let data = format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.)),$);\n#20=IFCINDEXEDPOLYGONALFACE((1,2,3));\n#11=IFCPOLYGONALFACESET(#10,.F.,(#20),$);\n#31=IFCTEXTURECOORDINATEINDICES((1,2,3),#20);\n{}", shape("#11"));
    // The face is kept, so the export refuses it by name: had it been left out, #31 would refuse instead.
    let error = convert("IFC4X3", &data).unwrap_err();
    assert!(error.contains("#20 (IFCINDEXEDPOLYGONALFACE)"), "{error}");
}

#[test]
fn a_tag_list_an_ifc4x3_point_list_discards_is_reported() {
    let tagged = cube(".T.", "$").replace(
        &format!("POINTLIST3D({CUBE_POINTS})"),
        &format!("POINTLIST3D({CUBE_POINTS},('a','b','c','d','e','f','g','h'))"),
    );
    let (_, stats, warnings) =
        export_step_with_diagnostics(model("IFC4X3", &tagged).as_bytes(), &to2x3()).unwrap();
    assert!(
        warnings
            .join("\n")
            .contains("1 IfcCartesianPointList3D TagList"),
        "{warnings:?}"
    );
    assert_eq!(stats.attribute_values_dropped, 1);
    let unset = cube(".T.", "$").replace(
        &format!("POINTLIST3D({CUBE_POINTS})"),
        &format!("POINTLIST3D({CUBE_POINTS},$)"),
    );
    let (_, warnings) = convert("IFC4X3", &unset).unwrap();
    assert!(!warnings.join("\n").contains("TagList"), "{warnings:?}");
}

#[test]
fn a_point_list_that_is_not_3d_leaves_the_set_to_the_refusal() {
    let data = cube(".T.", "$").replace("(0.,0.,0.),(1.,0.,0.)", "(0.,0.),(1.,0.,0.)");
    assert!(convert("IFC4", &data).is_err());
}

fn voided(inner: &str, closed: &str) -> String {
    format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(9.,0.,0.),(9.,9.,0.),(0.,9.,0.),(1.,1.,0.),(2.,1.,0.),(2.,2.,0.)));\n#11=IFCPOLYGONALFACESET(#10,{closed},(#20),$);\n#20=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,2,3,4),({inner}));\n{}", shape("#11"))
}

#[test]
fn an_inner_loop_left_out_is_reported_and_a_valid_one_is_not() {
    let (out, warnings) = convert("IFC4", &voided("(5,6,7)", ".F.")).unwrap();
    assert_eq!(of_type(&out, "IFCFACEBOUND").len(), 1);
    assert!(!warnings.join("\n").contains("inner loop"), "{warnings:?}");
    for bad in ["(5,6,5)", "(5,6,7,6)"] {
        let (out, warnings) = convert("IFC4", &voided(bad, ".F.")).unwrap();
        assert!(of_type(&out, "IFCFACEBOUND").is_empty(), "{bad}");
        let all = warnings.join("\n");
        assert!(
            all.contains("1 inner loop(s) with fewer than three distinct points"),
            "{bad}: {all}"
        );
        assert!(!all.contains("face(s) whose loop"), "{bad}: {all}");
    }
}

#[test]
fn a_plus_sign_on_an_index_is_read() {
    let data = cube(".F.", "$").replace("((1,3,2),", "((+1,3,+2),");
    let (out, _) = convert("IFC4", &data).unwrap();
    assert_eq!(of_type(&out, "IFCFACE").len(), 12);
}

#[test]
fn a_comment_in_the_representation_type_slot_is_read() {
    let data = cube(".T.", "$").replace(",'Tessellation',", ",/* Body */'Tessellation',");
    let (out, _) = convert("IFC4", &data).unwrap();
    assert_eq!(
        record(&out, 12),
        "#12=IFCSHAPEREPRESENTATION(#2,'Body','Brep',(#11));"
    );
}

#[test]
fn the_patches_of_an_open_set_that_share_no_point_are_connected_face_sets_of_their_own() {
    let points = "((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(1.,1.,0.),(5.,0.,0.),(6.,0.,0.),(5.,1.,0.))";
    let data = |faces: &str| {
        format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D({points});\n#11=IFCTRIANGULATEDFACESET(#10,$,.F.,({faces}),$);\n{}", shape("#11"))
    };
    let (out, _) = convert("IFC4", &data("(1,2,3),(2,4,3),(5,6,7)")).unwrap();
    let mut sizes: Vec<usize> = of_type(&out, "IFCCONNECTEDFACESET")
        .iter()
        .map(|l| refs(l).len())
        .collect();
    sizes.sort();
    assert_eq!(sizes, [1, 2]);
    assert_eq!(refs(&record(&out, 11)).len(), 2);
    let (joined, _) = convert("IFC4", &data("(1,2,3),(2,4,3)")).unwrap();
    assert_eq!(of_type(&joined, "IFCCONNECTEDFACESET").len(), 1);
}

#[test]
fn faces_that_meet_at_a_point_only_stay_in_one_connected_face_set() {
    // The standard asks that the faces and their loops be connected, not that they share an edge.
    let points = "((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.),(1.,1.,1.))";
    let data = format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D({points});\n#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3),(1,4,5)),$);\n{}", shape("#11"));
    let (out, _) = convert("IFC4", &data).unwrap();
    let sets = of_type(&out, "IFCCONNECTEDFACESET");
    assert_eq!(sets.len(), 1);
    // The one set holds both triangles, each as its own face with its own loop: dropping (1,4,5) fails here.
    let faces = refs(&sets[0]);
    let distinct: std::collections::BTreeSet<u32> = faces.iter().copied().collect();
    assert_eq!(distinct.len(), 2, "{sets:?}");
    let mut triangles: Vec<Vec<String>> = faces
        .iter()
        .map(|&face| {
            let bound = refs(&record(&out, face))[0];
            let loop_id = refs(&record(&out, bound))[0];
            let mut corners: Vec<String> = refs(&record(&out, loop_id))
                .iter()
                .map(|&p| {
                    record(&out, p)
                        .split_once("((")
                        .unwrap()
                        .1
                        .trim_end_matches(");")
                        .trim_end_matches(')')
                        .to_string()
                })
                .collect();
            corners.sort();
            corners
        })
        .collect();
    triangles.sort();
    assert_eq!(
        triangles,
        [
            vec!["0.,0.,0.", "0.,0.,1.", "1.,1.,1."],
            vec!["0.,0.,0.", "0.,1.,0.", "1.,0.,0."]
        ]
    );
}

#[test]
fn a_closed_set_of_two_separate_solids_is_a_surface_model_with_a_connected_face_set_each() {
    // The second cube sits at x = 5 and uses points 9 to 16: the two share no point.
    let second_points = CUBE_POINTS.replace("(1.,", "(6.,").replace("(0.,", "(5.,");
    let points = format!(
        "{},{}",
        &CUBE_POINTS[..CUBE_POINTS.len() - 1],
        &second_points[1..]
    );
    let mut second = String::new();
    let mut digits = String::new();
    for c in CUBE_TRIANGLES[1..CUBE_TRIANGLES.len() - 1]
        .chars()
        .chain(['!'])
    {
        if c.is_ascii_digit() {
            digits.push(c);
        } else {
            if !digits.is_empty() {
                second.push_str(&(digits.parse::<u32>().unwrap() + 8).to_string());
                digits.clear();
            }
            if c != '!' {
                second.push(c);
            }
        }
    }
    let one = &CUBE_TRIANGLES[1..CUBE_TRIANGLES.len() - 1];
    let data = |closed: &str, faces: &str| {
        format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D({points});\n#11=IFCTRIANGULATEDFACESET(#10,$,{closed},({faces}),$);\n{}", shape("#11"))
    };
    let (out, warnings) = convert("IFC4", &data(".T.", &format!("{one},{second}"))).unwrap();
    let set = record(&out, 11);
    assert!(set.starts_with("#11=IFCFACEBASEDSURFACEMODEL(("), "{set}");
    assert_eq!(refs(&set).len(), 2);
    assert!(of_type(&out, "IFCCLOSEDSHELL").is_empty());
    let sizes: Vec<usize> = of_type(&out, "IFCCONNECTEDFACESET")
        .iter()
        .map(|l| refs(l).len())
        .collect();
    assert_eq!(sizes, [12, 12]);
    assert_eq!(
        record(&out, 12),
        "#12=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#11));"
    );
    assert!(
        warnings
            .join("\n")
            .contains("1 closed face set(s) hold faces that share no point"),
        "{warnings:?}"
    );
    // One solid over the same list stays a brep.
    let (single, _) = convert("IFC4", &data(".T.", one)).unwrap();
    assert!(record(&single, 11).starts_with("#11=IFCFACETEDBREP("));
}

#[test]
fn a_record_spelled_in_mixed_case_is_converted_too() {
    let data = cube(".T.", "$").replace("IFCTRIANGULATEDFACESET", "IfcTriangulatedFaceSet");
    let (out, _) = convert("IFC4", &data).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACETEDBREP("), "{out}");
}

/// A closed polygonal set whose second face repeats point 1 apart from itself, a loop with area that is left out.
fn pinched(closed: &str) -> String {
    format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.),(-1.,0.,0.),(-1.,-1.,0.)));\n#20=IFCINDEXEDPOLYGONALFACE((1,2,3,4));\n#21=IFCINDEXEDPOLYGONALFACE((1,2,3,1,5,6));\n#11=IFCPOLYGONALFACESET(#10,{closed},(#20,#21),$);\n{}", shape("#11"))
}

#[test]
fn a_closed_set_that_loses_a_face_with_area_is_a_surface_model() {
    let (out, warnings) = convert("IFC4", &pinched(".T.")).unwrap();
    assert!(
        record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL(("),
        "{out}"
    );
    assert!(of_type(&out, "IFCCLOSEDSHELL").is_empty());
    assert_eq!(
        record(&out, 12),
        "#12=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#11));"
    );
    assert!(
        warnings
            .join("\n")
            .contains("1 closed face set(s) lost a face or hole that may have had area"),
        "{warnings:?}"
    );
}

#[test]
fn a_closed_set_whose_kept_faces_leave_an_edge_open_is_a_surface_model() {
    // (1,3,1) has no area and is left out, but it stood where (1,3,2) belongs: the eleven kept triangles leave three edges open.
    let (out, warnings) =
        convert("IFC4", &cube(".T.", "$").replace("((1,3,2),", "((1,3,1),")).unwrap();
    assert!(
        record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL(("),
        "{out}"
    );
    assert!(of_type(&out, "IFCCLOSEDSHELL").is_empty());
    assert!(
        warnings.join("\n").contains(
            "1 closed face set(s) lost a face or hole that may have had area, or kept faces that do not meet every edge once each way"
        ),
        "{warnings:?}"
    );
    // The whole cube with that degenerate triangle added still closes: it stays a brep.
    let (kept, warnings) =
        convert("IFC4", &cube(".T.", "$").replace("((1,3,2),", "((1,3,2),(1,3,1),")).unwrap();
    assert!(record(&kept, 11).starts_with("#11=IFCFACETEDBREP("), "{kept}");
    assert!(!warnings.join("\n").contains("closed face set(s) lost"), "{warnings:?}");
    // Two tetrahedra sharing edge 1-2 meet it four times: no IfcClosedShell, whose edges are each met twice.
    let pair = format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.),(0.,-1.,0.),(0.,0.,-1.)));\n#11=IFCTRIANGULATEDFACESET(#10,$,.T.,((1,2,3),(1,4,2),(2,4,3),(3,4,1),(1,2,5),(1,6,2),(2,6,5),(5,6,1),(1,2,1)),$);\n{}", shape("#11"));
    let (out, _) = convert("IFC4", &pair).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL(("), "{out}");
}

#[test]
fn a_comment_before_a_records_arguments_names_nothing() {
    let data = format!(
        "{}\n#40=IFCCARTESIANPOINT/* (#10 */((2.,2.,2.));",
        cube(".T.", "$")
    );
    let (out, _) = convert("IFC4", &data).unwrap();
    assert_eq!(
        record(&out, 10),
        "",
        "the point list only the set names is omitted"
    );
    assert!(record(&out, 11).starts_with("#11=IFCFACETEDBREP("));
}

#[test]
fn a_comment_before_a_records_id_keeps_the_retype() {
    let data = cube(".T.", "$").replace(
        "#12=IFCSHAPEREPRESENTATION",
        "/* note */ #12=IFCSHAPEREPRESENTATION",
    );
    let (out, _) = convert("IFC4", &data).unwrap();
    assert_eq!(
        record(&out, 12),
        "#12=IFCSHAPEREPRESENTATION(#2,'Body','Brep',(#11));"
    );
}

#[test]
fn a_closed_set_that_loses_a_hole_with_area_is_a_surface_model() {
    // (5,6,7,5,6) walks the triangle 5-6-7 and repeats 5 and 6: a hole with area, so filling it opens the shell.
    let (out, warnings) = convert("IFC4", &voided("(5,6,7,5,6)", ".T.")).unwrap();
    assert!(
        record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL(("),
        "{out}"
    );
    assert!(warnings
        .join("\n")
        .contains("1 closed face set(s) lost a face or hole that may have had area"));
    // (5,6,5) names two points: no area, but the one face kept is no closed shell either.
    let (single, _) = convert("IFC4", &voided("(5,6,5)", ".T.")).unwrap();
    assert!(
        record(&single, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL(("),
        "{single}"
    );
    // On a box whose six faces close, the same hole (9,10,9) is left out and the shell stays closed.
    let points = &CUBE_POINTS[1..CUBE_POINTS.len() - 1];
    let faces = ["(5,6,7,8)", "(1,2,6,5)", "(2,3,7,6)", "(3,4,8,7)", "(4,1,5,8)"]
        .iter()
        .enumerate()
        .map(|(i, f)| format!("#{}=IFCINDEXEDPOLYGONALFACE({f});", 21 + i))
        .collect::<Vec<_>>()
        .join("\n");
    let data = format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(({points},(0.2,0.2,0.),(0.4,0.2,0.)));\n#20=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,4,3,2),((9,10,9)));\n{faces}\n#11=IFCPOLYGONALFACESET(#10,.T.,(#20,#21,#22,#23,#24,#25),$);\n{}", shape("#11"));
    let (kept, _) = convert("IFC4", &data).unwrap();
    assert!(
        record(&kept, 11).starts_with("#11=IFCFACETEDBREP("),
        "{kept}"
    );
}

#[test]
fn a_closed_set_that_loses_a_face_whose_hole_had_area_is_a_surface_model() {
    // #20's outer loop names two points and is left out, and its hole (5,6,7) with it.
    let data = format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(9.,0.,0.),(9.,9.,0.),(0.,9.,0.),(1.,1.,0.),(2.,1.,0.),(2.,2.,0.)));\n#20=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,2,1),((5,6,7)));\n#21=IFCINDEXEDPOLYGONALFACE((1,2,3,4));\n#11=IFCPOLYGONALFACESET(#10,.T.,(#20,#21),$);\n{}", shape("#11"));
    let (out, warnings) = convert("IFC4", &data).unwrap();
    assert!(
        record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL(("),
        "{out}"
    );
    assert!(warnings
        .join("\n")
        .contains("1 closed face set(s) lost a face or hole that may have had area"));
}

#[test]
fn shared_point_list_between_face_set_and_indexed_polycurve_is_omitted_until_a_third_consumer_keeps_it() {
    let shared = format!(
        "{}\n#20=IFCINDEXEDPOLYCURVE(#10,(IFCLINEINDEX((1,2,3))),$);\n#21=IFCSHAPEREPRESENTATION(#2,'Axis','Curve3D',(#20));",
        cube(".T.", "$")
    );
    let (out, _) = convert("IFC4", &shared).unwrap();
    assert!(!out.contains("IFCCARTESIANPOINTLIST3D"), "{out}");
    assert!(record(&out, 11).starts_with("#11=IFCFACETEDBREP("), "{out}");
    assert!(record(&out, 20).starts_with("#20=IFCPOLYLINE("), "{out}");

    // A third consumer with no refusal of its own keeps #10 so the export refuses #10 itself
    // (wrongly omitting #10 would let this export succeed).
    let kept_by_third = format!("{shared}\n#22=IFCGEOMETRICSET((#10));");
    let kept_err = convert("IFC4", &kept_by_third).unwrap_err();
    assert!(kept_err.contains("#10 (IFCCARTESIANPOINTLIST3D)"), "{kept_err}");

    // A third unconverted consumer (an arc-indexed curve) also keeps #10 and refuses the export.
    let extra = format!("{shared}\n#22=IFCINDEXEDPOLYCURVE(#10,(IFCARCINDEX((1,2,3))),$);");
    let arc_err = convert("IFC4", &extra).unwrap_err();
    assert!(arc_err.contains("IfcArcIndex"), "{arc_err}");
}

#[test]
fn inner_bound_reverses_only_when_it_matches_outer_winding_12610() {
    for (inner, suffix) in [("(5,6,7)", ",.F.);"), ("(5,7,6)", ",.T.);")] {
        let (out, _) = convert("IFC4", &voided(inner, ".F.")).unwrap();
        assert!(of_type(&out, "IFCFACEBOUND")[0].ends_with(suffix), "{out}");
    }
}

#[test]
fn a_lone_triangle_marked_closed_is_a_surface_model_12610() {
    let data = cube(".T.", "$").replace(CUBE_TRIANGLES, "((1,3,2))");
    let (out, _) = convert("IFC4", &data).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL("));
    assert!(of_type(&out, "IFCCLOSEDSHELL").is_empty());
}

#[test]
fn a_polygon_closing_vertex_with_equal_coordinates_is_dropped_12610() {
    let data = voided("(5,7,6)", ".F.")
        .replace("(2.,2.,0.)))", "(2.,2.,0.),(-0.,0E0,0)))")
        .replace("(1,2,3,4)", "(1,2,3,4,8)");
    let (out, _) = convert("IFC4", &data).unwrap();
    let outer_bound = &of_type(&out, "IFCFACEOUTERBOUND")[0];
    let outer_loop = record(&out, refs(outer_bound)[0]);
    let outer_coords: Vec<String> = refs(&outer_loop)
        .into_iter()
        .map(|p| record(&out, p).split_once('=').unwrap().1.to_string())
        .collect();
    assert_eq!(
        outer_coords,
        [
            "IFCCARTESIANPOINT((0.,0.,0.));",
            "IFCCARTESIANPOINT((9.,0.,0.));",
            "IFCCARTESIANPOINT((9.,9.,0.));",
            "IFCCARTESIANPOINT((0.,9.,0.));",
        ],
        "{out}"
    );
}

/// `data` with a Boolean result over set #11, as the first or second operand, in a CSG representation (#12742).
fn operand(data: &str, first: bool) -> String {
    let operands = if first { "#11,#21" } else { "#21,#11" };
    format!("{data}\n#20=IFCBOOLEANRESULT(.DIFFERENCE.,{operands});\n#21=IFCHALFSPACESOLID(#22,.F.);\n#22=IFCPLANE(#3);\n#23=IFCSHAPEREPRESENTATION(#2,'Body','CSG',(#20));")
}

#[test]
fn a_closed_set_split_into_separate_solids_is_refused_as_a_boolean_operand() {
    // Two tetrahedra that share no point, in one set marked closed: a surface model.
    let points = "((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.),(5.,0.,0.),(6.,0.,0.),(5.,1.,0.),(5.,0.,1.))";
    let faces = "((1,3,2),(1,2,4),(2,3,4),(3,1,4),(5,7,6),(5,6,8),(6,7,8),(7,5,8))";
    let split = format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D({points});\n#11=IFCTRIANGULATEDFACESET(#10,$,.T.,{faces},$);\n{}", shape("#11"));
    let (out, _) = convert("IFC4", &split).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL("));
    for first in [true, false] {
        let error = convert("IFC4", &operand(&split, first)).unwrap_err();
        assert!(error.contains("#10 (IFCCARTESIANPOINTLIST3D)"), "first operand {first}: {error}");
    }
}

#[test]
fn a_set_that_lost_a_face_or_is_open_is_refused_as_a_boolean_operand() {
    for open in [cube(".T.", "$").replace("((1,3,2),", "((1,3,1),"), cube(".F.", "$"), cube("$", "$")] {
        assert!(convert("IFC4", &open).is_ok());
        let error = convert("IFC4", &operand(&open, true)).unwrap_err();
        assert!(error.contains("#10 (IFCCARTESIANPOINTLIST3D)"), "{error}");
    }
}

#[test]
fn a_closed_set_demoted_by_edge_incidence_is_refused_as_a_boolean_operand() {
    // Three faces over four points keep every loop valid in one patch, but boundary edges appear once (unsealed).
    let points = "((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.))";
    let unsealed = format!(
        "{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D({points});\n#11=IFCTRIANGULATEDFACESET(#10,$,.T.,((1,3,2),(1,2,4),(2,3,4)),$);\n{}",
        shape("#11")
    );
    let (out, _) = convert("IFC4", &unsealed).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL("));
    for first in [true, false] {
        let error = convert("IFC4", &operand(&unsealed, first)).unwrap_err();
        assert!(error.contains("#10 (IFCCARTESIANPOINTLIST3D)"), "first operand {first}: {error}");
    }
}

#[test]
fn a_closed_boolean_operand_sharing_a_representation_with_an_open_set_stays_a_faceted_brep() {
    let mixed = cube(".T.", "$").replace(&shape("#11"), &format!("#13=IFCTRIANGULATEDFACESET(#14,$,.F.,((1,2,3)),$);\n#14=IFCCARTESIANPOINTLIST3D(((2.,0.,0.),(3.,0.,0.),(2.,1.,0.)));\n{}", shape("#11,#13")));
    let (out, _) = convert("IFC4", &operand(&mixed, true)).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACETEDBREP("), "{}", record(&out, 11));
    assert_eq!(record(&out, 20), "#20=IFCBOOLEANRESULT(.DIFFERENCE.,#11,#21);");
}

#[test]
fn an_unreadable_boolean_result_refuses_surface_model_face_sets() {
    let points = "((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.),(5.,0.,0.),(6.,0.,0.),(5.,1.,0.),(5.,0.,1.))";
    let faces = "((1,3,2),(1,2,4),(2,3,4),(3,1,4),(5,7,6),(5,6,8),(6,7,8),(7,5,8))";
    let split = format!(
        "{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D({points});\n#11=IFCTRIANGULATEDFACESET(#10,$,.T.,{faces},$);\n{}",
        shape("#11")
    );
    for bad in [
        "#20=IFCBOOLEANRESULT(.DIFFERENCE.,#11,);",
        "#20=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#11);",
    ] {
        let error = convert("IFC4", &format!("{split}\n{bad}")).unwrap_err();
        assert!(error.contains("#10 (IFCCARTESIANPOINTLIST3D)"), "{bad}: {error}");
    }
    let (closed_out, _) = convert(
        "IFC4",
        &format!("{}\n#20=IFCBOOLEANRESULT(.DIFFERENCE.,#11,);", cube(".T.", "$")),
    )
    .unwrap();
    assert!(record(&closed_out, 11).starts_with("#11=IFCFACETEDBREP("), "{closed_out}");
}

#[test]
fn a_closed_set_with_a_face_wound_against_its_neighbours_is_a_surface_model_12565() {
    // (1,2,3) runs each of its edges the way the neighbouring face does: every edge is still met twice.
    let (out, warnings) =
        convert("IFC4", &cube(".T.", "$").replace("((1,3,2),", "((1,2,3),")).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL(("), "{out}");
    assert!(of_type(&out, "IFCCLOSEDSHELL").is_empty());
    assert!(warnings.join("\n").contains("1 closed face set(s) lost a face or hole that may have had area, or kept faces that do not meet every edge once each way"));
}

/// A 3 x 3 x 1 block with a 1 x 1 hole through it: the bottom and top faces each have a hole, four walls line the tunnel.
fn frame(bottom_hole: &str, top_hole: &str) -> String {
    format!("{CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(3.,0.,0.),(3.,3.,0.),(0.,3.,0.),(0.,0.,1.),(3.,0.,1.),(3.,3.,1.),(0.,3.,1.),(1.,1.,0.),(2.,1.,0.),(2.,2.,0.),(1.,2.,0.),(1.,1.,1.),(2.,1.,1.),(2.,2.,1.),(1.,2.,1.)));
#11=IFCPOLYGONALFACESET(#10,.T.,(#20,#21,#22,#23,#24,#25,#26,#27,#28,#29),$);
#20=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,4,3,2),({bottom_hole}));
#21=IFCINDEXEDPOLYGONALFACEWITHVOIDS((5,6,7,8),({top_hole}));
#22=IFCINDEXEDPOLYGONALFACE((1,2,6,5));
#23=IFCINDEXEDPOLYGONALFACE((2,3,7,6));
#24=IFCINDEXEDPOLYGONALFACE((3,4,8,7));
#25=IFCINDEXEDPOLYGONALFACE((4,1,5,8));
#26=IFCINDEXEDPOLYGONALFACE((9,13,14,10));
#27=IFCINDEXEDPOLYGONALFACE((10,14,15,11));
#28=IFCINDEXEDPOLYGONALFACE((11,15,16,12));
#29=IFCINDEXEDPOLYGONALFACE((12,16,13,9));
{}", shape("#11"))
}

#[test]
fn a_closed_set_with_a_tunnel_is_checked_by_the_direction_its_holes_are_written_12565() {
    // Holes stored against their outer loop are written .T., holes stored with it .F.: both shells close.
    for (bottom, top, suffix) in [("(9,10,11,12)", "(13,16,15,14)", ",.T.);"), ("(9,12,11,10)", "(13,14,15,16)", ",.F.);")] {
        let (out, warnings) = convert("IFC4", &frame(bottom, top)).unwrap();
        assert!(record(&out, 11).starts_with("#11=IFCFACETEDBREP("), "{out}");
        let bounds = of_type(&out, "IFCFACEBOUND");
        assert!(bounds.len() == 2 && bounds.iter().all(|b| b.ends_with(suffix)), "{out}");
        assert!(!warnings.join("\n").contains("closed face set(s) lost"));
    }
}

/// A second cube shifted by (1,1,1) whose first corner is the first cube's point 7.
fn touching(closed: &str) -> String {
    format!("{CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.),(0.,0.,1.),(1.,0.,1.),(1.,1.,1.),(0.,1.,1.),(2.,1.,1.),(2.,2.,1.),(1.,2.,1.),(1.,1.,2.),(2.,1.,2.),(2.,2.,2.),(1.,2.,2.)));
#11=IFCTRIANGULATEDFACESET(#10,$,{closed},({},(7,10,9),(7,11,10),(12,13,14),(12,14,15),(7,9,13),(7,13,12),(9,10,14),(9,14,13),(10,11,15),(10,15,14),(11,7,12),(11,12,15)),$);
{}", &CUBE_TRIANGLES[1..CUBE_TRIANGLES.len() - 1], shape("#11"))
}

#[test]
fn a_closed_set_whose_two_solids_touch_at_one_point_is_refused_12565() {
    let error = convert("IFC4", &touching(".T.")).unwrap_err();
    assert_eq!(error, "Cannot convert #11 (IFCTRIANGULATEDFACESET) to IFC2X3: its closed faces touch at a point without sharing an edge there, and an IfcClosedShell must be a 2-manifold");
    // A third cube apart from both splits the set into patches; the touching pair is still refused.
    let shifted: Vec<String> = CUBE_TRIANGLES[1..CUBE_TRIANGLES.len() - 1]
        .split(',')
        .map(|t| {
            let n: String = t.chars().filter(char::is_ascii_digit).collect();
            t.replace(&n, &(n.parse::<u32>().unwrap() + 15).to_string())
        })
        .collect();
    let third = touching(".T.")
        .replace("(1.,2.,2.)))", "(1.,2.,2.),(5.,0.,0.),(6.,0.,0.),(6.,1.,0.),(5.,1.,0.),(5.,0.,1.),(6.,0.,1.),(6.,1.,1.),(5.,1.,1.)))")
        .replace("(11,12,15))", &format!("(11,12,15),{})", shifted.join(",")));
    assert_eq!(convert("IFC4", &third).unwrap_err(), error);
    // A representation written first over it and a set that converts is left to the set's refusal, which names the cause.
    let shared = touching(".T.")
        .replace("#10=", "#9=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#11,#13));\n#10=")
        .replace(&shape("#11"), &format!("#13=IFCTRIANGULATEDFACESET(#10,$,.T.,{CUBE_TRIANGLES},$);"));
    let error = convert("IFC4", &shared).unwrap_err();
    assert!(error.starts_with("Cannot convert #11 (IFCTRIANGULATEDFACESET) to IFC2X3: its closed faces touch"), "{error}");
    let (out, _) = convert("IFC4", &touching(".F.")).unwrap();
    let model = record(&out, 11);
    assert!(model.starts_with("#11=IFCFACEBASEDSURFACEMODEL((") && refs(&model).len() == 1, "{out}");
}

#[test]
fn a_misoriented_closed_set_is_refused_as_a_boolean_operand_12565() {
    let flipped = cube(".T.", "$").replace("((1,3,2),", "((1,2,3),");
    let (out, _) = convert("IFC4", &flipped).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL(("), "{out}");
    for first in [true, false] {
        let error = convert("IFC4", &operand(&flipped, first)).unwrap_err();
        assert!(error.contains("#10 (IFCCARTESIANPOINTLIST3D)"), "first operand {first}: {error}");
    }
}

#[test]
fn a_touching_closed_set_keeps_the_2_manifold_refusal_as_a_boolean_operand_12565() {
    let expected = "Cannot convert #11 (IFCTRIANGULATEDFACESET) to IFC2X3: its closed faces touch at a point without sharing an edge there, and an IfcClosedShell must be a 2-manifold";
    for first in [true, false] {
        let error = convert("IFC4", &operand(&touching(".T."), first)).unwrap_err();
        assert_eq!(error, expected, "first operand {first}");
    }
}
