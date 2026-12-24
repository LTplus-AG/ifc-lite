// SPDX-License-Identifier: MPL-2.0
//! Units a file has no place for (#14673).

use super::super::overlay::Overlay;
use super::super::source::Source;
use super::*;

const FILE: &[u8] = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
#8=IFCWALL('2Z2BGIG3j5fRzbeoRb82Lt',$,'A \"wall\"',$,$,$,$,$,.STANDARD.);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

struct ReferenceOutcome {
    found: Vec<Option<u32>>,
    lines: Vec<(u32, String)>,
    warnings: Vec<String>,
}

fn reference(content: &[u8], names: &[&str]) -> ReferenceOutcome {
    let src = Source::index(content);
    let mut pass = Pass::new(&src, "IFC4", Overlay::default());
    let mut units = UnitWriter::default();
    let found = names
        .iter()
        .map(|name| {
            let place = UnitUse { entity: 8, set: "Pset", member: "P", quantity: None };
            units.reference(&mut pass, name, Some("IFCLENGTHMEASURE"), None, place).map_err(|e| e.0).expect("a free id")
        })
        .collect();
    let lines = units.take_lines();
    ReferenceOutcome { found, lines, warnings: units.warnings(&pass) }
}

#[test]
fn a_file_without_a_project_names_no_unit() {
    let out = reference(FILE, &["mm", "ft"]);
    assert_eq!(out.found, [None, None]);
    assert!(out.lines.is_empty(), "{:?}", out.lines);
    assert_eq!(out.warnings.len(), 2);
    assert_eq!(
        out.warnings[0],
        "The unit \"mm\" could not be written for Pset.P of IfcWall \"A \\\"wall\\\"\" (#8). The value was saved without a unit and will be read in the project's unit."
    );
}

#[test]
fn a_unit_is_reused_or_written_once() {
    let project = String::from_utf8_lossy(FILE).replace("#2=", "#1=IFCPROJECT('3hDMyWaBD34QvUUlT4RWFp',$,'P',$,$,$,$,$,$);\n#2=");
    let out = reference(project.as_bytes(), &["mm", "ft", "FOOT", "feet"]);
    assert_eq!(out.found, [Some(2), Some(12), Some(12), Some(12)]);
    let written: Vec<&str> = out.lines.iter().map(|(_, line)| line.as_str()).collect();
    assert_eq!(written, [
        "#9=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);",
        "#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#11=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#10);",
        "#12=IFCCONVERSIONBASEDUNIT(#9,.LENGTHUNIT.,'FOOT',#11);",
    ]);
    assert!(out.warnings.is_empty(), "{:?}", out.warnings);
}
