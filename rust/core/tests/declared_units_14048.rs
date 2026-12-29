// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Declared units this reader cannot convert (#14048) show no unit, not the SI
//! default. The shared vectors in `fixtures/unit_symbol_vectors.json` cover the
//! cases both readers answer alike; the ones here have no shared answer.

use ifc_lite_core::{EntityDecoder, ProjectUnits};

fn units_of(records: &str) -> ProjectUnits {
    let file = format!(
        "ISO-10303-21;\nHEADER;FILE_SCHEMA(('IFC4'));ENDSEC;\nDATA;\n\
         #1=IFCPROJECT('guid',$,'P',$,$,$,$,$,#2);\n{records}\nENDSEC;\nEND-ISO-10303-21;\n"
    );
    ProjectUnits::resolve(&mut EntityDecoder::new(&file), 1)
}

/// The TypeScript twin resolves a Fahrenheit unit with its offset. A
/// `ResolvedUnit` has no offset, so labelling the value `K` was wrong and a
/// bare factor would be too.
#[test]
fn a_unit_with_an_offset_is_not_labelled_kelvin() {
    let units = units_of(
        "#2=IFCUNITASSIGNMENT((#3));\n\
         #3=IFCCONVERSIONBASEDUNITWITHOFFSET(#4,.THERMODYNAMICTEMPERATUREUNIT.,'Fahrenheit',#5,-459.67);\n\
         #4=IFCDIMENSIONALEXPONENTS(0,0,0,0,1,0,0);\n\
         #5=IFCMEASUREWITHUNIT(IFCREAL(0.5555555555555556),#6);\n\
         #6=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);",
    );
    let shown = units.unit_for_measure("IfcThermodynamicTemperatureMeasure");
    assert_eq!(shown, None);
}

/// An element list member that is not a reference is a missing factor too.
#[test]
fn a_derived_unit_with_an_unset_element_shows_no_unit() {
    let units = units_of(
        "#2=IFCUNITASSIGNMENT((#3));\n\
         #3=IFCDERIVEDUNIT((#4,$),.MASSDENSITYUNIT.,$);\n\
         #4=IFCDERIVEDUNITELEMENT(#5,1);\n\
         #5=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);",
    );
    assert_eq!(units.unit_for_measure("IfcMassDensityMeasure"), None);
}
