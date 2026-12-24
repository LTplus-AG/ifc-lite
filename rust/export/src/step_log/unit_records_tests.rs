// SPDX-License-Identifier: MPL-2.0
//! Unit records that end nowhere, or state no size (#14673). `fixtures/step_log_parity_vectors.json` holds the rest.

use std::collections::HashMap;

use super::super::extract::extract_entity;
use super::*;

/// The unit `id` of a file with `lines`.
fn unit(lines: &[String], id: u32) -> Option<DeclaredUnit> {
    let records: HashMap<u32, Record> =
        lines.iter().filter_map(|line| extract_entity(line)).map(|(id, class, attrs)| (id, (class, attrs))).collect();
    declared_unit(&|id| records.get(&id).cloned(), id, false)
}

fn value(lines: &[&str], id: u32) -> Option<UnitValue> {
    unit(&lines.iter().map(|line| line.to_string()).collect::<Vec<_>>(), id)?.value
}

#[test]
fn a_chain_of_derived_units_ends_without_a_size() {
    let chain: Vec<String> = (0..5_000u32)
        .flat_map(|at| {
            let id = 10 + 2 * at;
            [format!("#{id}=IFCDERIVEDUNIT((#{}),.USERDEFINED.,'link');", id + 1), format!("#{}=IFCDERIVEDUNITELEMENT(#{},1);", id + 1, id + 2)]
        })
        .chain(["#10010=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".to_string()])
        .collect();
    let read = unit(&chain, 10).expect("the record is a unit");
    assert_eq!((read.unit_type.as_deref(), read.value), (Some("USERDEFINED"), None));
    // Two links are within the bounds.
    assert_eq!(unit(&chain, 10_006).and_then(|unit| unit.value).map(|unit| (unit.symbol, unit.si_scale)), Some(("m".to_string(), 1.0)));
}

#[test]
fn a_unit_that_refers_to_itself_has_no_size() {
    assert_eq!(value(&["#1=IFCDERIVEDUNIT((#2),.USERDEFINED.,$);", "#2=IFCDERIVEDUNITELEMENT(#1,1);"], 1), None);
    assert_eq!(value(&["#1=IFCCONVERSIONBASEDUNIT(#9,.LENGTHUNIT.,'LOOP',#2);", "#2=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(2.),#1);"], 1), None);
}

#[test]
fn a_conversion_unit_with_an_offset_states_both() {
    let file = [
        "#1=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);",
        "#2=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(0.5),#1);",
        "#3=IFCCONVERSIONBASEDUNITWITHOFFSET(#9,.THERMODYNAMICTEMPERATUREUNIT.,'HALF',#2,-100.);",
        "#4=IFCCONVERSIONBASEDUNITWITHOFFSET(#9,.THERMODYNAMICTEMPERATUREUNIT.,'OPEN',#2,$);",
        "#5=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(2.),#3);",
        "#6=IFCCONVERSIONBASEDUNIT(#9,.THERMODYNAMICTEMPERATUREUNIT.,'DOUBLE',#5);",
    ];
    let half = value(&file, 3).expect("a size");
    assert_eq!((half.si_scale, half.si_offset), (0.5, Some(50.0)));
    assert_eq!(value(&file, 4), None, "no offset, no size");
    assert_eq!(value(&file, 6), None, "a factor of a unit with an offset is no size");
}

#[test]
fn a_property_shows_a_unit_it_cannot_use_as_its_reference() {
    let read = |id: u32| match id {
        1 => extract_entity("#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);").map(|(_, class, attrs)| (class, attrs)),
        _ => None,
    };
    let shown = |line: &str, measure: &str| {
        let (_, class, attrs) = extract_entity(line).expect("a record");
        property_unit(&read, &class, &attrs, Some(measure))
    };
    assert_eq!(shown("#5=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(1.),#1);", "IFCLENGTHMEASURE"), (Some("mm".into()), Some(1e-3)));
    assert_eq!(shown("#5=IFCPROPERTYSINGLEVALUE('A',$,IFCAREAMEASURE(1.),#1);", "IFCAREAMEASURE"), (Some("#1".into()), None));
    assert_eq!(shown("#5=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(1.),#7);", "IFCLENGTHMEASURE"), (Some("#7".into()), None));
    assert_eq!(shown("#5=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(1.),$);", "IFCLENGTHMEASURE"), (None, None));
}
