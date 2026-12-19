// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14149: two products whose boolean items have identical content, and
//! which each drop that item, report two CSG failures, not one.
//!
//! The #4083 latch that keeps racing misses of ONE item from double-counting
//! was keyed by the content hash alone. An empty boolean result is never
//! cached, so the second product's identical item missed too, lost the
//! content-only claim and had its own record retracted. The claim now names
//! the item as well, so distinct items keep distinct records.

use ifc_lite_processing::{process, process_geometry, Batching, ProcessingRequest, ProcessingResult};

fn streamed(content: &[u8], batch_size: usize) -> ProcessingResult {
    let request = ProcessingRequest::default().batching(Batching::new(batch_size, batch_size));
    process(content, &request, &mut ())
}

/// Two walls, each with an ordinary extruded solid and an `IfcBooleanResult`
/// whose first operand (`IFCSECTIONEDSPINE`) the boolean dispatch cannot
/// mesh. The two boolean items (#30, #50) are byte-for-byte the same content:
/// same unsupported base shape, same 1.0 m cutter. `CUTTER_B` lets a control
/// make them differ.
const TWINS: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('issue-14149 identical boolean failures'),'2;1');
FILE_NAME('t14149.ifc','2026-12-18T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6f',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCWALL('1Twin14149Wall000001',$,'Wall 1',$,$,#11,#12,$,$);
#11=IFCLOCALPLACEMENT($,#5);
#12=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));
#13=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#14,#30));
#14=IFCEXTRUDEDAREASOLID(#15,#5,#16,3.0);
#15=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.0,0.3);
#16=IFCDIRECTION((0.,0.,1.));
#30=IFCBOOLEANRESULT(.DIFFERENCE.,#31,#33);
#31=IFCSECTIONEDSPINE(#32,(#15),(#5));
#32=IFCCOMPOSITECURVE((),$);
#33=IFCEXTRUDEDAREASOLID(#34,#5,#16,1.0);
#34=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.0,0.2);
#40=IFCWALL('2Twin14149Wall000002',$,'Wall 2',$,$,#41,#42,$,$);
#41=IFCLOCALPLACEMENT($,#45);
#42=IFCPRODUCTDEFINITIONSHAPE($,$,(#43));
#43=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#44,#50));
#44=IFCEXTRUDEDAREASOLID(#15,#5,#16,3.0);
#45=IFCAXIS2PLACEMENT3D(#46,$,$);
#46=IFCCARTESIANPOINT((10.,0.,0.));
#50=IFCBOOLEANRESULT(.DIFFERENCE.,#51,#53);
#51=IFCSECTIONEDSPINE(#52,(#15),(#5));
#52=IFCCOMPOSITECURVE((),$);
#53=IFCEXTRUDEDAREASOLID(#34,#5,#16,1.0);
ENDSEC;
END-ISO-10303-21;
"#;

const CUTTER_B: &str = "#53=IFCEXTRUDEDAREASOLID(#34,#5,#16,1.0);";

/// Each wall drops its own boolean item.
const FAILING_WALLS: u64 = 2;

fn unsupported_operand_count(result: &ProcessingResult) -> u64 {
    result
        .stats
        .geometry_diagnostics
        .as_ref()
        .and_then(|d| d.failures_by_reason.iter().find(|r| r.reason == "UnsupportedOperand"))
        .map_or(0, |r| r.count)
}

fn assert_each_wall_reports(content: &str, what: &str) {
    for (label, result) in [
        ("non-streaming", process_geometry(content)),
        ("streaming, batch 1", streamed(content.as_bytes(), 1)),
        ("streaming, batch 2", streamed(content.as_bytes(), 2)),
    ] {
        for wall in [10, 40] {
            assert!(
                result.meshes.iter().any(|m| m.express_id == wall),
                "{what}, {label}: wall #{wall}'s other item must still mesh"
            );
        }
        assert_eq!(
            result.stats.total_csg_failures, FAILING_WALLS,
            "{what}, {label}: each wall dropped its own boolean item"
        );
        assert_eq!(
            unsupported_operand_count(&result),
            FAILING_WALLS,
            "{what}, {label}: one UnsupportedOperand per wall"
        );
    }
}

/// The regression: identical content, two products, two failures.
#[test]
fn identical_twin_booleans_each_report_their_drop() {
    assert_each_wall_reports(TWINS, "identical twins");
}

/// Control: distinct cutters were always counted per wall, so the twin case
/// must agree with it rather than with a dedup of the shared content.
#[test]
fn distinct_twin_booleans_report_the_same_count() {
    let distinct = TWINS.replace(CUTTER_B, "#53=IFCEXTRUDEDAREASOLID(#34,#5,#16,1.5);");
    assert_ne!(distinct, TWINS, "the control must change the second cutter");
    assert_each_wall_reports(&distinct, "distinct cutters");
}
