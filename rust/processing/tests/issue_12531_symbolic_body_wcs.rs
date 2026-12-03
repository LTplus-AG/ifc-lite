// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_processing::{
    extract_symbolic_data, extract_symbolic_data_with_provenance_in_frame, process_geometry,
};

const MODEL: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('triage.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCUNITASSIGNMENT((#1));
#3=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#3,#10,#11);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);
#6=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#5,$,.MODEL_VIEW.,$);
#7=IFCPROJECT('01tEAnIV5BixApwp1YzpwS',$,'t',$,$,$,$,(#5),#2);
#8=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Annotation','Model',*,*,*,*,#5,$,.PLAN_VIEW.,$);
#9=IFCDIRECTION((0.,1.,0.));
#10=IFCDIRECTION((0.,0.,1.));
#11=IFCDIRECTION((1.,0.,0.));
#20=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(2.,0.,0.),(0.,1.,0.),(0.,0.,1.)));
#21=IFCTRIANGULATEDFACESET(#20,$,.T.,((1,3,2),(1,2,4),(1,4,3),(2,3,4)),$);
#22=IFCSHAPEREPRESENTATION(#6,'Body','Tessellation',(#21));
#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22,#34));
#24=IFCCARTESIANPOINT((3.,4.,0.));
#25=IFCAXIS2PLACEMENT3D(#24,$,$);
#26=IFCLOCALPLACEMENT($,#25);
#27=IFCBUILDINGELEMENTPROXY('11tEAnIV5BixApwp1YzpwS',$,'solid',$,$,#26,#23,$,$);
#30=IFCCARTESIANPOINT((0.,0.));
#31=IFCCARTESIANPOINT((2.,0.));
#32=IFCPOLYLINE((#30,#31));
#34=IFCSHAPEREPRESENTATION(#5,'Annotation','Curve2D',(#32));
ENDSEC;
END-ISO-10303-21;
"#;

#[test]
fn plan_line_overlays_the_body_edge_with_shared_or_equal_world_coordinate_system() {
    let rotated = MODEL.replace("#3,#10,#11", "#3,#10,#9");
    let subcontext = rotated.replace(
        "#34=IFCSHAPEREPRESENTATION(#5",
        "#34=IFCSHAPEREPRESENTATION(#8",
    );
    let direct_body = rotated.replace(
        "#22=IFCSHAPEREPRESENTATION(#6",
        "#22=IFCSHAPEREPRESENTATION(#5",
    );
    let equal = rotated
        .replace("(#5),#2", "(#5,#13),#2")
        .replace("#34=IFCSHAPEREPRESENTATION(#5", "#34=IFCSHAPEREPRESENTATION(#13")
        .replace("#20=", "#12=IFCAXIS2PLACEMENT3D(#3,#10,#9);\n#13=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',3,1.E-05,#12,$);\n#20=");
    let normalized_body = rotated.replace("'Body','Tessellation'", "'  BODY  ','Tessellation'");
    let mapped = rotated
        .replace("(#22,#34)", "(#22)")
        .replace("#30=", concat!(
            "#40=IFCREPRESENTATIONMAP(#43,#34);\n",
            "#41=IFCBUILDINGELEMENTPROXYTYPE('21tEAnIV5BixApwp1YzpwS',$,'type',$,$,$,(#40),$,$,.NOTDEFINED.);\n",
            "#42=IFCRELDEFINESBYTYPE('31tEAnIV5BixApwp1YzpwS',$,$,$,(#27),#41);\n",
            "#43=IFCAXIS2PLACEMENT3D(#3,$,$);\n",
            "#30="
        ));

    for (name, model) in [
        ("identity", MODEL),
        ("rotated", &rotated),
        ("rotated subcontext", &subcontext),
        ("rotated direct Body", &direct_body),
        ("equal separate contexts", &equal),
        ("normalized Body identifier", &normalized_body),
        ("inherited type plan", &mapped),
    ] {
        let body = process_geometry(model);
        let mesh = body
            .meshes
            .iter()
            .find(|mesh| mesh.express_id == 27)
            .expect(name);
        // The fixture's X-aligned 2 m edge is identifiable among its bottom
        // vertices. Plan output uses the same XY projection with Y flipped.
        let mut edge: Vec<_> = mesh
            .positions
            .chunks_exact(3)
            .filter(|xyz| xyz[1] == 4.0 && xyz[2] == 0.0)
            .map(|xyz| [xyz[0], -xyz[1]])
            .collect();
        edge.sort_by(|a, b| a[0].total_cmp(&b[0]));
        edge.dedup();
        assert_eq!(edge, [[3.0, -4.0], [5.0, -4.0]], "{name}: body edge");
        let expected: Vec<_> = edge.into_iter().flatten().collect();

        let viewer = extract_symbolic_data(model).expect(name);
        let native = extract_symbolic_data_with_provenance_in_frame(model, body.frame)
            .expect(name)
            .into_parts()
            .0;
        for data in [viewer, native] {
            let line = data
                .polylines
                .iter()
                .find(|line| line.express_id == 27)
                .expect(name);
            assert_eq!(line.points, expected, "{name}: plan line");
        }
    }
}

#[test]
fn plan_context_is_compared_with_the_rendered_fallback_instead_of_a_rejected_2d_body() {
    let model = MODEL
        .replace("(#5),#2", "(#5,#13),#2")
        .replace("(#22,#34)", "(#22,#34,#35)")
        .replace(
            "#22=IFCSHAPEREPRESENTATION(#6,'Body','Tessellation',(#21));",
            "#22=IFCSHAPEREPRESENTATION(#13,'Body','Tessellation',(#36));",
        )
        .replace(
            "#34=IFCSHAPEREPRESENTATION(#5",
            "#34=IFCSHAPEREPRESENTATION(#13",
        )
        .replace(
            "#20=",
            concat!(
                "#12=IFCAXIS2PLACEMENT2D(#30,#14);\n",
                "#13=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-05,#12,$);\n",
                "#14=IFCDIRECTION((0.,1.));\n",
                "#35=IFCSHAPEREPRESENTATION(#6,'Body-FallBack','Tessellation',(#21));\n",
                "#36=IFCTRIANGULATEDFACESET(#20,$,.T.,((1,3,2),(1,2,4),(1,4,3),(2,3,4)),$);\n",
                "#20="
            ),
        );
    let equal = model.replace("#3,#10,#11", "#3,#10,#9");

    for (model, expected) in [(&model, [-4., -3., -4., -5.]), (&equal, [3., -4., 5., -4.])] {
        let body = process_geometry(model);
        let meshes: Vec<_> = body
            .meshes
            .iter()
            .filter(|mesh| mesh.express_id == 27)
            .collect();
        assert_eq!(meshes.len(), 1);
        assert_eq!(meshes[0].geometry_item_id, Some(21));
        let viewer = extract_symbolic_data(model).unwrap();
        let native = extract_symbolic_data_with_provenance_in_frame(model, body.frame)
            .unwrap()
            .into_parts()
            .0;
        for data in [viewer, native] {
            let line = data
                .polylines
                .iter()
                .find(|line| line.express_id == 27)
                .unwrap();
            assert_eq!(line.points, expected);
        }
    }
}

#[test]
fn plan_matches_both_bodies_when_their_contexts_resolve_to_the_same_wcs() {
    let model = MODEL
        .replace("#3,#10,#11", "#3,#10,#9")
        .replace("(#22,#34)", "(#22,#34,#35)")
        .replace(
            "#30=",
            concat!(
                "#35=IFCSHAPEREPRESENTATION(#5,'Body','Tessellation',(#37));\n",
                "#36=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(2.,0.,0.),(0.,-1.,0.),(0.,0.,-1.)));\n",
                "#37=IFCTRIANGULATEDFACESET(#36,$,.T.,((1,3,2),(1,2,4),(1,4,3),(2,3,4)),$);\n",
                "#30="
            ),
        );
    let other_context = model
        .replace("(#5),#2", "(#5,#13),#2")
        .replace(
            "#35=IFCSHAPEREPRESENTATION(#5",
            "#35=IFCSHAPEREPRESENTATION(#13",
        )
        .replace(
            "#20=",
            "#13=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#12,$);\n#20=",
        );
    let inconsistent = other_context.replace("#20=", "#12=IFCAXIS2PLACEMENT3D(#3,#10,#11);\n#20=");

    for (source, expected) in [
        (&model, [3., -4., 5., -4.]),
        (&inconsistent, [-4., -3., -4., -5.]),
        (&other_context, [-4., -3., -4., -5.]),
    ] {
        let body = process_geometry(source);
        let meshes: Vec<_> = body
            .meshes
            .iter()
            .filter(|mesh| mesh.express_id == 27)
            .collect();
        assert_eq!(meshes.len(), 2);
        for item in [21, 37] {
            let mesh = meshes
                .iter()
                .find(|mesh| mesh.geometry_item_id == Some(item))
                .unwrap();
            for x in [3., 5.] {
                assert!(mesh.positions.chunks_exact(3).any(|xyz| xyz == [x, 4., 0.]));
            }
        }
        let viewer = extract_symbolic_data(source).unwrap();
        let native = extract_symbolic_data_with_provenance_in_frame(source, body.frame)
            .unwrap()
            .into_parts()
            .0;
        for data in [viewer, native] {
            let line = data
                .polylines
                .iter()
                .find(|line| line.express_id == 27)
                .unwrap();
            assert_eq!(line.points, expected);
        }
    }
}
