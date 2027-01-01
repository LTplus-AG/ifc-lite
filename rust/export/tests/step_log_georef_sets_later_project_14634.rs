// SPDX-License-Identifier: MPL-2.0
//! #14634: a save writes the IFC2X3 map properties of a later project in that
//! project's length unit, so they read back at the place the written
//! IfcMapConversion states. The twin of `georef-later-project-14634.test.ts`.

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

fn prefix(unit: &str) -> &'static str {
    if unit == "mm" { ".MILLI." } else { "$" }
}

fn metres(unit: &str) -> f64 {
    if unit == "mm" { 0.001 } else { 1.0 }
}

/// Project A in `a`, then project B in `b` with the map conversion on its own
/// context and an `ePSet_MapConversion` on its site, offsets in B's unit.
fn source(a: &str, b: &str) -> String {
    let in_b = |m: f64| format!("{}.", m / metres(b));
    let scale = if b == "mm" { "0.001" } else { "1." };
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('0ProjectA0000000000001',$,'A',$,$,$,$,(#10),#2);\n#2=IFCUNITASSIGNMENT((#3));\n#3=IFCSIUNIT(*,.LENGTHUNIT.,{pa},.METRE.);\n\
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);\n#11=IFCAXIS2PLACEMENT3D(#12,$,$);\n#12=IFCCARTESIANPOINT((0.,0.,0.));\n\
#101=IFCPROJECT('0ProjectB0000000000001',$,'B',$,$,$,$,(#110),#102);\n#102=IFCUNITASSIGNMENT((#103));\n#103=IFCSIUNIT(*,.LENGTHUNIT.,{pb},.METRE.);\n\
#110=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);\n#130=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#131);\n#131=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#132=IFCMAPCONVERSION(#110,#130,2600000.,1200000.,400.,$,$,{scale});\n\
#140=IFCSITE('0SiteB0000000000000001',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);\n#141=IFCRELAGGREGATES('0AggregatesB000000001',$,$,$,#101,(#140));\n\
#150=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE({e}),$);\n#151=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE({n}),$);\n\
#152=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE({h}),$);\n\
#154=IFCPROPERTYSET('0ConversionB000000001',$,'ePSet_MapConversion',$,(#150,#151,#152));\n\
#155=IFCRELDEFINESBYPROPERTIES('0ConversionRelB000001',$,$,$,(#140),#154);\nENDSEC;\nEND-ISO-10303-21;\n",
        pa = prefix(a),
        pb = prefix(b),
        e = in_b(2_600_000.0),
        n = in_b(1_200_000.0),
        h = in_b(400.0),
    )
}

/// The number a written `IFCPROPERTYSINGLEVALUE('<name>',$,IFCLENGTHMEASURE(<n>),$)` states.
fn written(text: &str, name: &str) -> f64 {
    let head = format!("IFCPROPERTYSINGLEVALUE('{name}',$,IFCLENGTHMEASURE(");
    let at = text.find(&head).unwrap_or_else(|| panic!("no {name} in\n{text}")) + head.len();
    text[at..].split(')').next().and_then(|n| n.parse().ok()).expect("a number")
}

#[test]
fn a_later_projects_map_properties_are_saved_in_its_unit_14634() {
    for (a, b) in [("m", "mm"), ("mm", "m")] {
        let log = MutationLog::from_json(r#"{"mutations":[],"georefMutations":{"mapConversion":{"eastings":2600010}}}"#).expect("edits");
        let (text, _) = export_step_with_log(source(a, b).as_bytes(), &StepOptions::default(), &log).expect("export");
        assert!(text.contains("IFCMAPCONVERSION(#110,#130,2600010.,"), "{text}");
        // Read again: B's property set places the model where the written IfcMapConversion does.
        let eastings = written(&text, "Eastings") * metres(b);
        assert!((eastings - 2_600_010.0).abs() < 1e-6, "{a} then {b}: {eastings} m\n{text}");
        assert!((written(&text, "Northings") * metres(b) - 1_200_000.0).abs() < 1e-6, "{text}");
    }
}
