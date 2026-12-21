// SPDX-License-Identifier: MPL-2.0
#![cfg(feature = "retained-runtime")]
//! #7955 admission (M1, M3-A, M4): the real planner admits or refuses a
//! product from IFC source alone, without acquiring a numerical worker.
use ifc_lite_core::SourceBundle;
use ifc_lite_processing::element::retained_runtime::{admit_product, RetainedProductRefusal};
const SOURCE: &str = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4X1'));ENDSEC;DATA;
#1=IFCPROJECT('p',$,$,$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCAXIS2PLACEMENT3D(#8,$,$);#8=IFCCARTESIANPOINT((10.,20.,30.));
#9=IFCLOCALPLACEMENT($,#7);#10=IFCWALL('w',$,'Wall',$,$,#9,#11,$,$);
#11=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));#12=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#13));
#13=IFCEXTRUDEDAREASOLID(#14,#5,#15,3.);#14=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,4.);
#15=IFCDIRECTION((0.,0.,1.));
#17=IFCAXIS2PLACEMENT3D(#18,$,$);#18=IFCCARTESIANPOINT((-4.,3.,2.));
#19=IFCLOCALPLACEMENT($,#17);
#21=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));#22=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#23));
#23=IFCEXTRUDEDAREASOLID(#14,#5,#15,0.5);
ENDSEC;END-ISO-10303-21;";
const END: &str = "ENDSEC;END-ISO-10303-21;";
const LAYERS: &str = "#80=IFCMATERIALLAYER($,0.1,$);#81=IFCMATERIALLAYER($,0.2,$);#82=IFCMATERIALLAYERSET((#80,#81),'layers');#83=IFCMATERIALLAYERSETUSAGE(#82,.AXIS2.,.POSITIVE.,0.);#84=IFCRELASSOCIATESMATERIAL('m',$,$,$,(#10),#83);";
const OPENING: &str =
    "#30=IFCOPENINGELEMENT('o',$,$,$,$,#19,#21,$,$);#31=IFCRELVOIDSELEMENT('v',$,$,$,#10,#30);";
/// The wall's IfcRelVoidsElement names an opening the file does not hold.
const DANGLING_OPENING: (&str, &str) = ("#10,#30);", "#10,#999999);");
/// #7955 M4: a three-point Axis is unsupported; straight layers admit.
const UNSUPPORTED_AXIS: [(&str, &str); 2] = [("(#12));", "(#12,#9001));"),
    (END, "#9000=IFCPOLYLINE((#4,#8,#4));#9001=IFCSHAPEREPRESENTATION(#2,'Axis','Curve2D',(#9000));ENDSEC;END-ISO-10303-21;")];
const CURVED: &str = include_str!("../../../tests/fixtures/synthetic-retained/f-a-curved.ifc");
const ELLIPSE_AXIS: (&str, &str) = ("IFCCIRCLE(#26,10.)", "IFCELLIPSE(#26,10.,9.)");
const MISSING_AXIS: (&str, &str) = ("(#53,#29)", "(#53)");
/// The host's IfcRelVoidsElement names an opening the file does not hold.
const INVALID_OPENING: (&str, &str) = ("$,$,$,#55,#63);", "$,$,$,#55,#999999);");

/// `text` with every edit applied. Each edit must match, so a fixture change
/// cannot quietly turn a refusal case back into the unedited source.
fn edit(text: &str, edits: &[(&str, &str)]) -> String {
    edits.iter().fold(text.to_owned(), |text, (from, to)| {
        assert!(text.contains(from), "fixture no longer contains {from}");
        text.replace(from, to)
    })
}

fn admit_all(text: &str, ids: &[u32]) -> Result<(), RetainedProductRefusal> {
    let source = SourceBundle::new(text.as_bytes().to_vec());
    let mut decoder = source.decoder();
    for &id in ids {
        admit_product(source.clone(), &mut decoder, id).map_err(|error| error.refusal())?;
    }
    Ok(())
}

fn refusal(text: &str, id: u32) -> RetainedProductRefusal {
    admit_all(text, &[id]).expect_err("product must be refused")
}

#[test]
fn issue_7955_supported_hosts_admit_without_a_numerical_worker() {
    admit_all(SOURCE, &[10]).expect("plain extrusion");
    let issue_2019 = include_str!("fixtures/issue_2019_wall_two_overlapping_openings.ifc");
    admit_all(issue_2019, &[30]).expect("M3-A opened plain extrusion host");
    // M4: the layered, opened curved wall and its three band products share one decoder.
    admit_all(CURVED, &[55, 122, 188, 254]).expect("M4 layered opened curved wall");
}

// Refs #7955: observes the real admission refusal, not an executor error constructor.
#[test]
fn layered_wall_refuses_before_execution() {
    let text = edit(SOURCE, &[(END, &format!("{LAYERS}{END}")), UNSUPPORTED_AXIS[0], UNSUPPORTED_AXIS[1]]);
    let layered = refusal(&text, 10);
    assert_eq!(layered, RetainedProductRefusal::MaterialLayerStrategy);
    assert_eq!(layered.code(), "material_layer_strategy");
    let straight = edit(SOURCE, &[(END, &format!("{LAYERS}{END}"))]);
    admit_all(&straight, &[10]).expect("straight layers admit; only the three-point Axis refuses");
}

#[test]
fn layers_precede_openings_on_the_same_wall() {
    // The well-formed opening admits, so it cannot show which check runs first.
    admit_all(&edit(SOURCE, &[(END, &format!("{OPENING}{END}"))]), &[10]).expect("opened plain wall");
    // The dangling opening refuses the wall on its own, so the layered case
    // below observes precedence: the layer refusal is reported before the
    // malformed opening is read.
    let opened = edit(SOURCE, &[(END, &format!("{OPENING}{END}")), DANGLING_OPENING]);
    let opening = refusal(&opened, 10);
    assert_eq!(opening.code(), "source_invalid", "{opening:?}");
    let text = edit(
        SOURCE,
        &[(END, &format!("{LAYERS}{OPENING}{END}")), DANGLING_OPENING, UNSUPPORTED_AXIS[0], UNSUPPORTED_AXIS[1]],
    );
    assert_eq!(refusal(&text, 10), RetainedProductRefusal::MaterialLayerStrategy);
}

#[test]
fn m4_unsupported_curved_axis_precedes_invalid_opening() {
    assert_eq!(refusal(&edit(CURVED, &[ELLIPSE_AXIS]), 55).code(), "material_layer_strategy");
    // The dangling opening refuses the host on its own, so the case below
    // observes precedence: admission reports the layer refusal before it
    // reads a malformed related opening.
    let opening = refusal(&edit(CURVED, &[INVALID_OPENING]), 55);
    assert_eq!(opening.code(), "source_invalid", "{opening:?}");
    assert_eq!(refusal(&edit(CURVED, &[ELLIPSE_AXIS, INVALID_OPENING]), 55).code(), "material_layer_strategy");
}

#[test]
fn m4_disallows_missing_curved_axis() {
    assert_eq!(refusal(&edit(CURVED, &[MISSING_AXIS]), 55).code(), "material_layer_strategy");
}
