// SPDX-License-Identifier: MPL-2.0
//! A whole model with a transition curve: solids along the axis and objects
//! placed on it follow the curve, and a curve that cannot be read is named in
//! the diagnostics of a normal load.
use ifc_lite_processing::{process_geometry, ProcessingResult};

const BAR: u32 = 40;
const SIGN: u32 = 50;

/// A 100 m transition on `curve`, a round bar along it if `bar`, and `signs`
/// cubes of 200 mm placed on it at 50 m.
fn model(curve: &str, bar: bool, signs: u32) -> ProcessingResult {
    let body = |id: u32, name: &str, placement: u32, item: u32| {
        format!(
            "#{}=IFCSHAPEREPRESENTATION(#3,'Body','SweptSolid',(#{item}));#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));\
             #{id}=IFCBUILDINGELEMENTPROXY('00000000000000000000{id}',$,'{name}',$,$,#{placement},#{},$,$);",
            id + 1, id + 2, id + 1, id + 2
        )
    };
    let mut products = String::new();
    if bar {
        products += &body(BAR, "bar", 7, 21);
    }
    for i in 0..signs {
        products += &body(SIGN + 10 * i, "sign", 33, 24);
    }
    process_geometry(
        format!(
            "ISO-10303-21;HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t.ifc','2027-01-01T00:00:00',(''),(''),'','','');\
             FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;DATA;\
             #1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);\
             #3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);\
             #4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);#5=IFCUNITASSIGNMENT((#4));\
             #6=IFCPROJECT('0000000000000000000001',$,'t',$,$,$,$,(#3),#5);#7=IFCLOCALPLACEMENT($,#2);\
             #10=IFCCARTESIANPOINT((0.,0.));#13=IFCAXIS2PLACEMENT2D(#10,$);#17={curve};\
             #18=IFCCURVESEGMENT(.CONTINUOUS.,#13,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(100.),#17);\
             #20=IFCCOMPOSITECURVE((#18),.F.);#21=IFCSWEPTDISKSOLID(#20,0.05,$,$,$);\
             #22=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.2,0.2);#23=IFCDIRECTION((0.,0.,1.));\
             #24=IFCEXTRUDEDAREASOLID(#22,#2,#23,0.2);\
             #31=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(50.),$,$,$,#20);\
             #32=IFCAXIS2PLACEMENTLINEAR(#31,$,$);#33=IFCLINEARPLACEMENT($,#32,$);\
             {products}ENDSEC;END-ISO-10303-21;"
        )
        .as_bytes(),
    )
}

fn reported(result: &ProcessingResult) -> Vec<String> {
    let diagnostics = result.stats.geometry_diagnostics.as_ref();
    diagnostics.map_or(Vec::new(), |d| {
        d.unsupported_items_by_type.iter().map(|entry| entry.reason.clone()).collect()
    })
}

/// Plan coordinates of a product in the model.
fn plan(result: &ProcessingResult, id: u32) -> Vec<[f64; 2]> {
    let mesh = result.meshes.iter().find(|m| m.express_id == id).expect("product mesh");
    let at = |v: &[f32], c: usize| mesh.origin[c] + f64::from(v[c]);
    mesh.positions.chunks_exact(3).map(|v| [at(v, 0), at(v, 1)]).collect()
}

/// Cosine curve from straight to R = 300 m: θ = s/600 - sin(πs/100)/(6π).
const COSINE: &str = "IFCCOSINESPIRAL(#13,-600.,600.)";

#[test]
fn bars_and_placed_objects_follow_a_cosine_curve() {
    let result = model(COSINE, true, 1);
    assert_eq!(reported(&result), Vec::<String>::new());
    // y(s) from the heading; the integral of sin is far finer than needed.
    let heading = |s: f64| s / 600.0 - (std::f64::consts::PI * s / 100.0).sin() / (6.0 * std::f64::consts::PI);
    let mut axis = vec![[0.0_f64; 2]];
    for i in 0..10_000 {
        let angle = heading((f64::from(i) + 0.5) * 0.01);
        let [x, y] = axis[axis.len() - 1];
        axis.push([x + 0.01 * angle.cos(), y + 0.01 * angle.sin()]);
    }
    let sign = plan(&result, SIGN);
    let centre = [0, 1].map(|c| {
        let (lo, hi) = sign.iter().fold((f64::MAX, f64::MIN), |(lo, hi), p| (lo.min(p[c]), hi.max(p[c])));
        (lo + hi) / 2.0
    });
    let gap = (centre[0] - axis[5_000][0]).hypot(centre[1] - axis[5_000][1]);
    assert!(gap < 1e-3, "sign {gap} m off");
    // No part of the bar leaves the axis by more than its radius.
    for p in plan(&result, BAR) {
        let gap = axis.iter().map(|a| (p[0] - a[0]).hypot(p[1] - a[1])).fold(f64::MAX, f64::min);
        assert!(gap < 0.0515, "bar point {p:?} is {gap} m from the axis");
    }
    assert!(plan(&result, BAR).len() > 600, "one ring per metre");
}

#[test]
fn a_normal_load_names_the_curve_it_drew_as_one_line() {
    let unreadable = "IFCCOSINESPIRAL(#13,$,600.)";
    let mut counts = Vec::new();
    for (bar, signs) in [(true, 0), (false, 1), (false, 2), (true, 1)] {
        let result = model(unreadable, bar, signs);
        assert_eq!(reported(&result), ["IfcCosineSpiral"], "bar {bar}, {signs} signs");
        assert_eq!(result.meshes.len(), usize::from(bar) + signs as usize, "nothing is dropped");
        counts.push(result.stats.geometry_diagnostics.as_ref().unwrap().total_unsupported_items);
    }
    assert!(counts[2] > counts[1], "every object on the curve is counted: {counts:?}");
}
