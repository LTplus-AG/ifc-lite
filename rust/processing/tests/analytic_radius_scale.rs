// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14048: a swept-disk radius that the length unit or occurrence scale makes
//! unrepresentable is never published as a complete or finite-looking disk.

use ifc_lite_geometry::analytic::AnalyticStatus;
use ifc_lite_processing::{
    extract_analytic_quantity_sources, extract_swept_disk_definitions,
    extract_swept_disk_descriptions, extract_swept_disk_views,
};

const SOLID: &str = "#43=IFCSWEPTDISKSOLID(#42,14.5,$,0.,2750.);";
const OPERATOR: &str = "#46=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#10,$,$);";
const MILLI: &str = "#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);";

fn fixture() -> String {
    std::fs::read_to_string("../geometry/tests/fixtures/swept_disk_trimmed_line.ifc").unwrap()
}

fn with(replacements: &[(&str, &str)]) -> String {
    replacements.iter().fold(fixture(), |model, (from, to)| {
        assert!(model.contains(from), "fixture lost {from}");
        model.replace(from, to)
    })
}

fn kilometre() -> (&'static str, &'static str) {
    (MILLI, "#1=IFCSIUNIT(*,.LENGTHUNIT.,.KILO.,.METRE.);")
}

#[test]
fn issue_14048_world_radius_underflow_is_unsupported_not_a_complete_zero_disk() {
    // 1e-293 m outer and 1e-303 m inner radii under a 1e-25 occurrence scale:
    // the outer world radius is subnormal but positive, the inner one is 0.
    let model = with(&[
        (SOLID, "#43=IFCSWEPTDISKSOLID(#42,1.E-290,1.E-300,0.,2750.);"),
        (OPERATOR, "#46=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#10,1.E-25,$);"),
    ]);
    let view = extract_swept_disk_descriptions(model.as_bytes(), None);
    assert!(view.diagnostics.is_empty(), "{:?}", view.diagnostics);
    let disk = &view.elements[&50][0];
    assert!(
        matches!(&disk.status, AnalyticStatus::Unsupported(reason) if reason.contains("radius")),
        "{:?}",
        disk.status
    );
    assert!(disk.directrix.is_empty());
    assert!(disk.inner_radius.is_some_and(|radius| radius > 0.0), "{:?}", disk.inner_radius);
    assert!(disk.nominal_quantities().is_none());

    // The outer radius alone collapsing to zero is the same refusal.
    let model = with(&[
        (SOLID, "#43=IFCSWEPTDISKSOLID(#42,1.E-300,$,0.,2750.);"),
        (OPERATOR, "#46=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#10,1.E-30,$);"),
    ]);
    let view = extract_swept_disk_descriptions(model.as_bytes(), None);
    let disk = &view.elements[&50][0];
    assert!(matches!(disk.status, AnalyticStatus::Unsupported(_)), "{:?}", disk.status);
    assert!(disk.radius > 0.0, "{}", disk.radius);
}

#[test]
fn issue_14048_missing_world_matrix_keeps_the_instance_unsupported() {
    // A conversion-based unit of 1e200 m and a 1e150 occurrence scale: the
    // world-space directrix is finite, but the raw-source matrix (scale × unit)
    // is not representable.
    let model = with(&[
        (
            MILLI,
            "#1=IFCCONVERSIONBASEDUNIT(#1001,.LENGTHUNIT.,'HUGE',#1002);\n\
             #1001=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
             #1002=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.E200),#1003);\n\
             #1003=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        ),
        (
            "#42=IFCTRIMMEDCURVE(#41,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(2750.)),.T.,.PARAMETER.);",
            "#42=IFCTRIMMEDCURVE(#41,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(1.E-300)),.T.,.PARAMETER.);",
        ),
        (SOLID, "#43=IFCSWEPTDISKSOLID(#42,1.E-300,$,0.,1.E-300);"),
        (OPERATOR, "#46=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#10,1.E150,$);"),
    ]);
    let (descriptions, definitions) = extract_swept_disk_views(model.as_bytes(), None);
    assert!(definitions.diagnostics.is_empty(), "{:?}", definitions.diagnostics);
    // The flattened world description is still exact.
    assert_eq!(descriptions.elements[&50][0].status, AnalyticStatus::Complete);
    let instance = &definitions.instances[&50][0];
    assert!(instance.world_from_source.is_none());
    assert!(
        matches!(&instance.status, AnalyticStatus::Unsupported(reason) if reason.contains("transform")),
        "{:?}",
        instance.status
    );
    // Every view that publishes the instance agrees.
    let alone = extract_swept_disk_definitions(model.as_bytes(), None);
    assert_eq!(alone.instances[&50][0].status, instance.status);
    let combined = extract_analytic_quantity_sources(model.as_bytes(), None);
    assert_eq!(combined.swept_disk_definitions.instances[&50][0].status, instance.status);
}

fn assert_refused(model: &str) {
    let descriptions = extract_swept_disk_descriptions(model.as_bytes(), None);
    assert!(!descriptions.elements.contains_key(&50), "{:?}", descriptions.elements);
    assert!(
        descriptions
            .diagnostics
            .iter()
            .any(|d| d.contains("product #50") && d.contains("solid #43") && d.contains("radius")),
        "{:?}",
        descriptions.diagnostics
    );
    let definitions = extract_swept_disk_definitions(model.as_bytes(), None);
    assert!(definitions.instances.is_empty() && definitions.sources.is_empty());
    assert_eq!(definitions.diagnostics, descriptions.diagnostics);
    let combined = extract_analytic_quantity_sources(model.as_bytes(), None);
    assert!(combined.swept_disk_descriptions.elements.is_empty());
    assert!(combined.swept_disk_definitions.sources.is_empty());
    assert_eq!(combined.swept_disk_definitions.diagnostics, descriptions.diagnostics);
}

#[test]
fn issue_14048_radius_unrepresentable_in_metres_refuses_the_product() {
    // 1e306 km overflows to an infinite metre radius.
    assert_refused(&with(&[kilometre(), (SOLID, "#43=IFCSWEPTDISKSOLID(#42,1.E306,$,0.,2750.);")]));
    // 1e-322 mm underflows to a zero metre radius.
    assert_refused(&with(&[(SOLID, "#43=IFCSWEPTDISKSOLID(#42,1.E-322,$,0.,2750.);")]));
    // An inner radius that collapses to zero beside a positive outer one.
    assert_refused(&with(&[(SOLID, "#43=IFCSWEPTDISKSOLID(#42,1.,1.E-322,0.,2750.);")]));

    // The fixture itself is unaffected.
    let view = extract_swept_disk_descriptions(fixture().as_bytes(), None);
    assert!(view.diagnostics.is_empty(), "{:?}", view.diagnostics);
    assert_eq!(view.elements[&50][0].status, AnalyticStatus::Complete);
}
