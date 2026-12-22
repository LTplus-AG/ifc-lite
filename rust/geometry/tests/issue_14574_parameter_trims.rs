// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14574: an advanced face whose curves are trimmed by parameters meshes the
//! same as one trimmed by the matching points. Both faces go through the
//! public router, in a file that measures angles in degrees.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh};

const DEGREES: &str = "#900=IFCPROJECT('p',$,$,$,$,$,$,$,#901);\n#901=IFCUNITASSIGNMENT((#902,#903));\n\
    #902=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#903=IFCCONVERSIONBASEDUNIT(#904,.PLANEANGLEUNIT.,'DEGREE',#905);\n\
    #904=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n\
    #905=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.017453292519943295),#906);\n#906=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n";

fn meshed(data: &str) -> Mesh {
    let content = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n{DEGREES}{data}ENDSEC;\nEND-ISO-10303-21;\n"
    );
    let index = build_entity_index(&content);
    let mut decoder = EntityDecoder::with_index(&content, index);
    let brep = decoder.decode_by_id(1).expect("decode");
    let mesh = GeometryRouter::new()
        .process_representation_item(&brep, &mut decoder)
        .expect("the brep meshes");
    assert!(!mesh.indices.is_empty());
    mesh
}

fn assert_same_mesh(parameters: &str, points: &str) -> Mesh {
    let (got, want) = (meshed(parameters), meshed(points));
    assert_eq!(got.indices, want.indices);
    assert_eq!(got.positions.len(), want.positions.len());
    for (g, w) in got.positions.iter().zip(&want.positions) {
        assert!((g - w).abs() < 1e-5, "{g} must be {w}");
    }
    got
}

fn area(mesh: &Mesh) -> f64 {
    let p = |i: u32| {
        let k = i as usize * 3;
        nalgebra::Vector3::new(
            mesh.positions[k],
            mesh.positions[k + 1],
            mesh.positions[k + 2],
        )
        .cast::<f64>()
    };
    mesh.indices
        .chunks_exact(3)
        .map(|t| (p(t[1]) - p(t[0])).cross(&(p(t[2]) - p(t[0]))).norm() / 2.)
        .sum()
}

/// A flat face in z = 0: a 4 x 1 rectangle under a half disc of radius 2,
/// bounded by one straight edge and one composite edge of line, arc, line.
/// The first line's parameters fall, which `SenseAgreement` .F. states.
fn rounded_window(line_up: &str, arc: &str, line_down: &str) -> String {
    format!(
        "#1=IFCADVANCEDBREP(#2);\n#2=IFCCLOSEDSHELL((#3));\n#3=IFCADVANCEDFACE((#4),#10,.T.);\n\
         #4=IFCFACEOUTERBOUND(#5,.T.);\n#5=IFCEDGELOOP((#61,#62));\n#10=IFCPLANE(#11);\n\
         #11=IFCAXIS2PLACEMENT3D(#12,$,$);\n#12=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #21=IFCCARTESIANPOINT((-2.,-1.,0.));\n#22=IFCCARTESIANPOINT((2.,-1.,0.));\n\
         #23=IFCCARTESIANPOINT((2.,0.,0.));\n#24=IFCCARTESIANPOINT((-2.,0.,0.));\n\
         #31=IFCVERTEXPOINT(#21);\n#32=IFCVERTEXPOINT(#22);\n#41=IFCPOLYLINE((#21,#22));\n\
         #42=IFCCOMPOSITECURVE((#43,#44,#45),.F.);\n#43=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#46);\n\
         #44=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#47);\n#45=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#48);\n\
         #46=IFCTRIMMEDCURVE(#71,{line_up});\n#47=IFCTRIMMEDCURVE(#72,{arc});\n#48=IFCTRIMMEDCURVE(#73,{line_down});\n\
         #70=IFCVECTOR(#74,0.25);\n#74=IFCDIRECTION((0.,-1.,0.));\n\
         #71=IFCLINE(#23,#70);\n#72=IFCCIRCLE(#11,2.);\n#73=IFCLINE(#24,#70);\n\
         #51=IFCEDGECURVE(#31,#32,#41,.T.);\n#52=IFCEDGECURVE(#32,#31,#42,.T.);\n\
         #61=IFCORIENTEDEDGE(*,*,#51,.T.);\n#62=IFCORIENTEDEDGE(*,*,#52,.T.);\n"
    )
}

#[test]
fn a_composite_edge_trimmed_by_parameters_bounds_the_same_face() {
    let mesh = assert_same_mesh(
        &rounded_window(
            "(IFCPARAMETERVALUE(4.)),(IFCPARAMETERVALUE(0.)),.F.,.PARAMETER.",
            "(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(180.)),.T.,.PARAMETER.",
            "(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(4.)),.T.,.PARAMETER.",
        ),
        &rounded_window(
            "(#22),(#23),.F.,.CARTESIAN.",
            "(#23),(#24),.T.,.CARTESIAN.",
            "(#24),(#21),.T.,.CARTESIAN.",
        ),
    );
    // The half disc is drawn with chords, so it falls just short of 2 pi.
    let expected = 4. + 2. * std::f64::consts::PI;
    assert!(
        (area(&mesh) - expected).abs() < 0.1,
        "area {} must be about {expected}",
        area(&mesh)
    );
}

/// A quarter circle about (3, 0, 0) in the XZ plane, turned a full turn about Z.
fn revolved(trims: &str) -> String {
    format!(
        "#1=IFCADVANCEDBREP(#2);\n#2=IFCCLOSEDSHELL((#3));\n#3=IFCADVANCEDFACE((#4),#10,.T.);\n\
         #4=IFCFACEOUTERBOUND(#5,.T.);\n#5=IFCEDGELOOP(());\n#10=IFCSURFACEOFREVOLUTION(#13,$,#11);\n\
         #11=IFCAXIS1PLACEMENT(#12,$);\n#12=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #13=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#15);\n#15=IFCTRIMMEDCURVE(#16,{trims});\n\
         #16=IFCCIRCLE(#17,1.);\n#17=IFCAXIS2PLACEMENT3D(#18,#19,#20);\n#18=IFCCARTESIANPOINT((3.,0.,0.));\n\
         #19=IFCDIRECTION((0.,-1.,0.));\n#20=IFCDIRECTION((1.,0.,0.));\n\
         #21=IFCCARTESIANPOINT((4.,0.,0.));\n#22=IFCCARTESIANPOINT((3.,0.,1.));\n"
    )
}

#[test]
fn a_revolved_profile_trimmed_by_parameters_sweeps_only_its_arc() {
    let mesh = assert_same_mesh(
        &revolved("(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(90.)),.T.,.PARAMETER."),
        &revolved("(#21),(#22),.T.,.CARTESIAN."),
    );
    for p in mesh.positions.chunks_exact(3) {
        let radius = p[0].hypot(p[1]);
        assert!(
            radius > 3. - 1e-4 && p[2] > -1e-4,
            "vertex {p:?} is off the quarter arc"
        );
    }
}
