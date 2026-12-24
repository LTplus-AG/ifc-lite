// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15025: an unreadable `IfcProject`, `IfcUnitAssignment`, or assigned unit
//! record must refuse the length unit rather than silently fall back to metres.
//! A file that declares no length unit at all must still read in metres.

use ifc_lite_core::{EntityDecoder, ProjectUnits, UnitScales};

fn mm_file(project: &str, assignment: &str, unit: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
         FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         {project}\n{assignment}\n{unit}\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

#[test]
fn unreadable_project_or_assignment_refuses_length_unit_15025() {
    let pad = ",$".repeat(260);
    let normal_project = "#1=IFCPROJECT('0001projectaaaaaaaaaaa',$,'P',$,$,$,$,$,#2);";
    let normal_assignment = "#2=IFCUNITASSIGNMENT((#3));";
    let normal_unit = "#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);";

    // Anti-vacuity: the intact millimetre file resolves cleanly to 0.001.
    let intact = mm_file(normal_project, normal_assignment, normal_unit);
    let mut dec = EntityDecoder::new(&intact);
    let ok_complete = UnitScales::resolve_complete(&mut dec, 1);
    assert_eq!(ok_complete.length_unit_scale, 0.001);
    assert_eq!(ok_complete.length_unit_refused, None);
    let ok_resolve = UnitScales::resolve(intact.as_bytes(), None, &mut EntityDecoder::new(&intact));
    assert_eq!(ok_resolve.length_unit_scale, 0.001);
    assert_eq!(ok_resolve.length_unit_refused, None);

    let cases: [(&str, String, u32); 6] = [
        (
            "project too wide (260 extra attributes)",
            mm_file(
                &format!("#1=IFCPROJECT('0001projectaaaaaaaaaaa',$,'P',$,$,$,$,$,#2{pad});"),
                normal_assignment,
                normal_unit,
            ),
            1,
        ),
        (
            "project with syntax error",
            mm_file(
                "#1=IFCPROJECT('0001projectaaaaaaaaaaa',!,'P',$,$,$,$,$,#2);",
                normal_assignment,
                normal_unit,
            ),
            1,
        ),
        (
            "unit assignment too wide (260 extra attributes)",
            mm_file(
                normal_project,
                &format!("#2=IFCUNITASSIGNMENT((#3){pad});"),
                normal_unit,
            ),
            2,
        ),
        (
            "unit assignment with syntax error",
            mm_file(normal_project, "#2=IFCUNITASSIGNMENT(!);", normal_unit),
            2,
        ),
        (
            "length unit record too wide (260 extra attributes)",
            mm_file(
                normal_project,
                normal_assignment,
                &format!("#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.{pad});"),
            ),
            3,
        ),
        (
            "length unit record with syntax error",
            mm_file(
                normal_project,
                normal_assignment,
                "#3=IFCSIUNIT(*,.LENGTHUNIT.,!,.METRE.);",
            ),
            3,
        ),
    ];

    for (label, ifc, expected_id) in cases {
        let mut complete_dec = EntityDecoder::new(&ifc);
        let complete = UnitScales::resolve_complete(&mut complete_dec, 1);
        assert_eq!(
            complete.length_unit_refused,
            Some(expected_id),
            "{label}: resolve_complete must flag refused record #{expected_id}"
        );

        let mut hint_dec = EntityDecoder::new(&ifc);
        let with_hint = UnitScales::resolve(ifc.as_bytes(), Some(1), &mut hint_dec);
        assert_eq!(
            with_hint.length_unit_refused,
            Some(expected_id),
            "{label}: resolve(Some(1)) must flag refused record #{expected_id}"
        );

        let mut no_hint_dec = EntityDecoder::new(&ifc);
        let without_hint = UnitScales::resolve(ifc.as_bytes(), None, &mut no_hint_dec);
        assert_eq!(
            without_hint.length_unit_refused,
            Some(expected_id),
            "{label}: resolve(None) must flag refused record #{expected_id}"
        );

        let mut project_units_dec = EntityDecoder::new(&ifc);
        let project_units = ProjectUnits::resolve_file(&mut project_units_dec);
        assert_eq!(
            project_units.scales().length_unit_refused,
            Some(expected_id),
            "{label}: ProjectUnits::resolve_file must flag refused record #{expected_id}"
        );
    }
}

#[test]
fn file_declaring_no_length_unit_still_reads_in_metres_15025() {
    let cases = [
        (
            "no IfcProject at all",
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
             #10=IFCWALL('0001wallaaaaaaaaaaaaaa',$,'W',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n"
                .to_string(),
            None,
        ),
        (
            "IfcProject with null UnitsInContext",
            mm_file("#1=IFCPROJECT('0001projectaaaaaaaaaaa',$,'P',$,$,$,$,$,$);", "", ""),
            Some(1),
        ),
        (
            "IfcUnitAssignment with empty unit list",
            mm_file(
                "#1=IFCPROJECT('0001projectaaaaaaaaaaa',$,'P',$,$,$,$,$,#2);",
                "#2=IFCUNITASSIGNMENT(());",
                "",
            ),
            Some(1),
        ),
        (
            "IfcUnitAssignment with only non-length units",
            mm_file(
                "#1=IFCPROJECT('0001projectaaaaaaaaaaa',$,'P',$,$,$,$,$,#2);",
                "#2=IFCUNITASSIGNMENT((#3));",
                "#3=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);",
            ),
            Some(1),
        ),
    ];

    for (label, ifc, pid) in cases {
        let resolved = UnitScales::resolve(ifc.as_bytes(), pid, &mut EntityDecoder::new(&ifc));
        assert_eq!(resolved.length_unit_scale, 1.0, "{label}");
        assert_eq!(resolved.length_unit_refused, None, "{label}");

        if let Some(id) = pid {
            let complete = UnitScales::resolve_complete(&mut EntityDecoder::new(&ifc), id);
            assert_eq!(complete.length_unit_scale, 1.0, "{label}");
            assert_eq!(complete.length_unit_refused, None, "{label}");
        }
    }
}

#[test]
fn unreadable_conversion_unit_component_refuses_instead_of_defaulting_to_metres_15025() {
    let pad = ",$".repeat(260);
    let make = |component: &str| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
             #1=IFCPROJECT('0001projectaaaaaaaaaaa',$,'P',$,$,$,$,$,#2);\n\
             #2=IFCUNITASSIGNMENT((#3));\n\
             #3=IFCCONVERSIONBASEDUNIT(#4,.LENGTHUNIT.,'CUSTOM_UNIT',#5);\n\
             #4=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
             #5=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(304.8),#6);\n\
             {component}\nENDSEC;\nEND-ISO-10303-21;\n"
        )
    };
    let ok = make("#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);");
    let ok_scales = UnitScales::resolve_complete(&mut EntityDecoder::new(&ok), 1);
    assert!((ok_scales.length_unit_scale - 0.3048).abs() < 1e-12);
    assert_eq!(ok_scales.length_unit_refused, None);

    for (label, ifc) in [
        ("UnitComponent too wide", make(&format!("#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.{pad});"))),
        ("UnitComponent syntax error", make("#6=IFCSIUNIT(*,.LENGTHUNIT.,!,.METRE.);")),
    ] {
        let complete = UnitScales::resolve_complete(&mut EntityDecoder::new(&ifc), 1);
        assert_eq!(complete.length_unit_refused, Some(5), "{label}: resolve_complete must refuse #5");
        let resolved = UnitScales::resolve(ifc.as_bytes(), Some(1), &mut EntityDecoder::new(&ifc));
        assert_eq!(resolved.length_unit_refused, Some(5), "{label}: resolve must refuse #5");
    }
}
