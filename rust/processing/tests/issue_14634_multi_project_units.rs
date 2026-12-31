// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for #14634: draw each IfcProject of a multi-project file in
//! its own length and plane-angle units.

use ifc_lite_processing::{extract_symbolic_data, process_geometry, MeshData};

fn frame_aabb(mesh: &MeshData) -> ([f64; 3], [f64; 3]) {
    assert!(!mesh.positions.is_empty(), "mesh #{} has no vertices", mesh.express_id);
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for c in mesh.positions.chunks_exact(3) {
        for axis in 0..3 {
            let v = f64::from(c[axis]) + mesh.origin[axis];
            min[axis] = min[axis].min(v);
            max[axis] = max[axis].max(v);
        }
    }
    (min, max)
}

fn sorted_extents(mesh: &MeshData) -> [f64; 3] {
    let (min, max) = frame_aabb(mesh);
    let mut ext = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    ext.sort_by(|a, b| a.total_cmp(b));
    ext
}

fn mesh_by_id(meshes: &[MeshData], id: u32) -> &MeshData {
    meshes
        .iter()
        .find(|m| m.express_id == id)
        .unwrap_or_else(|| panic!("missing mesh for express_id #{id}"))
}

#[test]
fn metre_and_millimetre_projects_draw_at_their_own_size_and_position() {
    let ifc = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('multi-length.ifc','2026-12-29T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCUNITASSIGNMENT((#1));
#3=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#3,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#6=IFCPROJECT('0111111111111111111111',$,'MetreProj',$,$,$,$,(#5),#2);
#7=IFCBUILDINGSTOREY('0111111111111111111112',$,'S1',$,$,#8,$,$,.ELEMENT.,0.);
#8=IFCLOCALPLACEMENT($,#4);
#9=IFCRELAGGREGATES('0111111111111111111113',$,$,$,#6,(#7));
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.0,0.4);
#11=IFCDIRECTION((0.,0.,1.));
#12=IFCEXTRUDEDAREASOLID(#10,#4,#11,3.0);
#13=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#12));
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));
#15=IFCLOCALPLACEMENT(#8,#4);
#16=IFCWALL('0111111111111111111114',$,'MetreWall',$,$,#15,#14,$,$);
#17=IFCRELCONTAINEDINSPATIALSTRUCTURE('0111111111111111111115',$,$,$,(#16),#7);

#101=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#102=IFCUNITASSIGNMENT((#101));
#103=IFCCARTESIANPOINT((5000.,0.,0.));
#104=IFCAXIS2PLACEMENT3D(#103,$,$);
#105=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#106=IFCPROJECT('0222222222222222222221',$,'MilliProj',$,$,$,$,(#105),#102);
#107=IFCBUILDINGSTOREY('0222222222222222222222',$,'S2',$,$,#108,$,$,.ELEMENT.,0.);
#108=IFCLOCALPLACEMENT($,#4);
#109=IFCRELAGGREGATES('0222222222222222222223',$,$,$,#106,(#107));
#110=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2000.0,400.0);
#112=IFCEXTRUDEDAREASOLID(#110,#4,#11,3000.0);
#113=IFCSHAPEREPRESENTATION(#105,'Body','SweptSolid',(#112));
#114=IFCPRODUCTDEFINITIONSHAPE($,$,(#113));
#115=IFCLOCALPLACEMENT(#108,#104);
#116=IFCWALL('0222222222222222222224',$,'MilliWall',$,$,#115,#114,$,$);
#117=IFCRELCONTAINEDINSPATIALSTRUCTURE('0222222222222222222225',$,$,$,(#116),#107);
ENDSEC;
END-ISO-10303-21;
"#;
    let res = process_geometry(ifc);
    let m_wall = mesh_by_id(&res.meshes, 16);
    let mm_wall = mesh_by_id(&res.meshes, 116);

    let m_ext = sorted_extents(m_wall);
    let mm_ext = sorted_extents(mm_wall);
    for (i, expected) in [0.4, 2.0, 3.0].into_iter().enumerate() {
        assert!((m_ext[i] - expected).abs() < 1e-3, "metre wall extent[{i}]={}", m_ext[i]);
        assert!((mm_ext[i] - expected).abs() < 1e-3, "mm wall extent[{i}]={}", mm_ext[i]);
    }
    // These boxes are centrally symmetric. Restore their centres to world
    // coordinates after adding each mesh's origin in the model frame.
    let world_center_x = |mesh: &MeshData| {
        let (min, max) = frame_aabb(mesh);
        res.frame.to_world(std::array::from_fn(|i| (min[i] + max[i]) * 0.5))[0]
    };
    assert!(world_center_x(m_wall).abs() < 1e-2);
    let mm_center_x = world_center_x(mm_wall);
    assert!(
        (mm_center_x - 5.0).abs() < 1e-2,
        "mm wall placed at 5000 mm should sit at x=5.0 m, got {mm_center_x}"
    );
}

#[test]
fn identical_arc_elements_in_degree_and_radian_projects_do_not_share_a_mesh() {
    // Extrude the same 20 mm band along each trimmed circle. An open curve
    // alone has no area for IfcExtrudedAreaSolid to sweep.
    let ifc = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('multi-angle.ifc','2026-12-29T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#3=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),#2);
#4=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);
#5=IFCCONVERSIONBASEDUNIT(#4,.PLANEANGLEUNIT.,'DEGREE',#3);
#6=IFCUNITASSIGNMENT((#1,#5));
#7=IFCUNITASSIGNMENT((#1,#2));
#8=IFCCARTESIANPOINT((0.,0.,0.));
#9=IFCAXIS2PLACEMENT3D(#8,$,$);
#13=IFCCARTESIANPOINT((0.,0.));
#10=IFCAXIS2PLACEMENT2D(#13,$);
#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#9,$);
#12=IFCDIRECTION((0.,0.,1.));

#20=IFCPROJECT('0333333333333333333331',$,'DegProj',$,$,$,$,(#11),#6);
#21=IFCBUILDINGSTOREY('0333333333333333333332',$,'SDeg',$,$,#22,$,$,.ELEMENT.,0.);
#22=IFCLOCALPLACEMENT($,#9);
#23=IFCRELAGGREGATES('0333333333333333333333',$,$,$,#20,(#21));
#24=IFCCIRCLE(#10,1.0);
#25=IFCTRIMMEDCURVE(#24,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(3.14159265358979)),.T.,.PARAMETER.);
#26=IFCCENTERLINEPROFILEDEF(.AREA.,$,#25,0.02);
#27=IFCEXTRUDEDAREASOLID(#26,#9,#12,1.0);
#28=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#27));
#29=IFCPRODUCTDEFINITIONSHAPE($,$,(#28));
#30=IFCLOCALPLACEMENT(#22,#9);
#31=IFCWALL('0333333333333333333334',$,'DegArcWall',$,$,#30,#29,$,$);
#32=IFCRELCONTAINEDINSPATIALSTRUCTURE('0333333333333333333335',$,$,$,(#31),#21);

#40=IFCPROJECT('0444444444444444444441',$,'RadProj',$,$,$,$,(#11),#7);
#41=IFCBUILDINGSTOREY('0444444444444444444442',$,'SRad',$,$,#42,$,$,.ELEMENT.,0.);
#42=IFCLOCALPLACEMENT($,#9);
#43=IFCRELAGGREGATES('0444444444444444444443',$,$,$,#40,(#41));
#44=IFCCIRCLE(#10,1.0);
#45=IFCTRIMMEDCURVE(#44,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(3.14159265358979)),.T.,.PARAMETER.);
#46=IFCCENTERLINEPROFILEDEF(.AREA.,$,#45,0.02);
#47=IFCEXTRUDEDAREASOLID(#46,#9,#12,1.0);
#48=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#47));
#49=IFCPRODUCTDEFINITIONSHAPE($,$,(#48));
#50=IFCLOCALPLACEMENT(#42,#9);
#51=IFCWALL('0444444444444444444444',$,'RadArcWall',$,$,#50,#49,$,$);
#52=IFCRELCONTAINEDINSPATIALSTRUCTURE('0444444444444444444445',$,$,$,(#51),#41);
ENDSEC;
END-ISO-10303-21;
"#;
    let res = process_geometry(ifc);
    assert!(res.instances.is_empty(), "direct swept solids must emit flat meshes");
    let deg_mesh = mesh_by_id(&res.meshes, 31);
    let rad_mesh = mesh_by_id(&res.meshes, 51);
    assert!(!deg_mesh.indices.is_empty() && !rad_mesh.indices.is_empty());
    let (deg_min, deg_max) = frame_aabb(deg_mesh);
    let (rad_min, rad_max) = frame_aabb(rad_mesh);
    let deg_span_x = deg_max[0] - deg_min[0];
    let rad_span_x = rad_max[0] - rad_min[0];
    // The short arc spans roughly the band thickness in X. A semicircle
    // spans the full diameter plus the band thickness.
    assert!(deg_span_x < 0.1, "degree arc should be ~3.14 deg, got dx={deg_span_x}");
    assert!(rad_span_x > 1.5, "radian arc should be a semicircle (dx ~ 2.0), got dx={rad_span_x}");
}

#[test]
fn shared_representation_map_across_projects_meshes_in_each_projects_units() {
    let ifc = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('shared-map.ifc','2026-12-29T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCUNITASSIGNMENT((#1));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCUNITASSIGNMENT((#3));
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#5,$,$);
#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);
#8=IFCDIRECTION((0.,0.,1.));
#9=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.0,1.0);
#10=IFCEXTRUDEDAREASOLID(#9,#6,#8,4.0);
#11=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#10));
#12=IFCREPRESENTATIONMAP(#6,#11);
#13=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#5,1.0,$);

#20=IFCPROJECT('0555555555555555555551',$,'MetreProj',$,$,$,$,(#7),#2);
#21=IFCBUILDINGSTOREY('0555555555555555555552',$,'S1',$,$,#22,$,$,.ELEMENT.,0.);
#22=IFCLOCALPLACEMENT($,#6);
#23=IFCRELAGGREGATES('0555555555555555555553',$,$,$,#20,(#21));
#24=IFCMAPPEDITEM(#12,#13);
#25=IFCSHAPEREPRESENTATION(#7,'Body','MappedRepresentation',(#24));
#26=IFCPRODUCTDEFINITIONSHAPE($,$,(#25));
#27=IFCLOCALPLACEMENT(#22,#6);
#28=IFCWALL('0555555555555555555554',$,'MetreMapped',$,$,#27,#26,$,$);
#29=IFCRELCONTAINEDINSPATIALSTRUCTURE('0555555555555555555555',$,$,$,(#28),#21);

#30=IFCPROJECT('0666666666666666666661',$,'MilliProj',$,$,$,$,(#7),#4);
#31=IFCBUILDINGSTOREY('0666666666666666666662',$,'S2',$,$,#32,$,$,.ELEMENT.,0.);
#32=IFCLOCALPLACEMENT($,#6);
#33=IFCRELAGGREGATES('0666666666666666666663',$,$,$,#30,(#31));
#34=IFCMAPPEDITEM(#12,#13);
#35=IFCSHAPEREPRESENTATION(#7,'Body','MappedRepresentation',(#34));
#36=IFCPRODUCTDEFINITIONSHAPE($,$,(#35));
#37=IFCLOCALPLACEMENT(#32,#6);
#38=IFCWALL('0666666666666666666664',$,'MilliMapped',$,$,#37,#36,$,$);
#39=IFCRELCONTAINEDINSPATIALSTRUCTURE('0666666666666666666665',$,$,$,(#38),#31);
ENDSEC;
END-ISO-10303-21;
"#;
    let res = process_geometry(ifc);
    let m_ext = sorted_extents(mesh_by_id(&res.meshes, 28));
    let mm_ext = sorted_extents(mesh_by_id(&res.meshes, 38));
    assert!((m_ext[2] - 4.0).abs() < 1e-2, "metre mapped wall max extent={}", m_ext[2]);
    assert!((mm_ext[2] - 0.004).abs() < 1e-4, "mm mapped wall max extent={}", mm_ext[2]);
}

#[test]
fn symbolic_2d_draws_each_project_in_its_own_units() {
    let ifc = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('multi-symbolic.ifc','2026-12-29T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCUNITASSIGNMENT((#1));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCUNITASSIGNMENT((#3));
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#5,$,$);
#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-5,#6,$);

#10=IFCPROJECT('0777777777777777777771',$,'MetreProj',$,$,$,$,(#7),#2);
#11=IFCBUILDINGSTOREY('0777777777777777777772',$,'S1',$,$,#12,$,$,.ELEMENT.,0.);
#12=IFCLOCALPLACEMENT($,#6);
#13=IFCRELAGGREGATES('0777777777777777777773',$,$,$,#10,(#11));
#14=IFCCARTESIANPOINT((0.,0.));
#15=IFCCARTESIANPOINT((2.,0.));
#16=IFCPOLYLINE((#14,#15));
#17=IFCSHAPEREPRESENTATION(#7,'Plan','Curve2D',(#16));
#18=IFCPRODUCTDEFINITIONSHAPE($,$,(#17));
#19=IFCLOCALPLACEMENT(#12,#6);
#20=IFCWALL('0777777777777777777774',$,'MetreSym',$,$,#19,#18,$,$);
#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('0777777777777777777775',$,$,$,(#20),#11);

#30=IFCPROJECT('0888888888888888888881',$,'MilliProj',$,$,$,$,(#7),#4);
#31=IFCBUILDINGSTOREY('0888888888888888888882',$,'S2',$,$,#32,$,$,.ELEMENT.,0.);
#32=IFCLOCALPLACEMENT($,#6);
#33=IFCRELAGGREGATES('0888888888888888888883',$,$,$,#30,(#31));
#34=IFCCARTESIANPOINT((0.,0.));
#35=IFCCARTESIANPOINT((2000.,0.));
#36=IFCPOLYLINE((#34,#35));
#37=IFCSHAPEREPRESENTATION(#7,'Plan','Curve2D',(#36));
#38=IFCPRODUCTDEFINITIONSHAPE($,$,(#37));
#39=IFCLOCALPLACEMENT(#32,#6);
#40=IFCWALL('0888888888888888888884',$,'MilliSym',$,$,#39,#38,$,$);
#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0888888888888888888885',$,$,$,(#40),#31);
ENDSEC;
END-ISO-10303-21;
"#;
    let sym = extract_symbolic_data(ifc).expect("symbolic extraction succeeds");
    let p_m = sym.polylines.iter().find(|p| p.express_id == 20).expect("metre polyline");
    let p_mm = sym.polylines.iter().find(|p| p.express_id == 40).expect("mm polyline");
    let len = |pts: &[f32]| ((pts[2] - pts[0]).hypot(pts[3] - pts[1])) as f64;
    assert!((len(&p_m.points) - 2.0).abs() < 1e-3, "metre polyline len={}", len(&p_m.points));
    assert!((len(&p_mm.points) - 2.0).abs() < 1e-3, "mm polyline len={}", len(&p_mm.points));
}
