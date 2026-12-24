// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A refused record leaves the data model with one warning (#14546).

use crate::data_model::rows::{build_export_model, build_export_model_with_options, ModelOptions};
use crate::data_model::{extract_data_model, extract_data_model_with, DataModelEntities, DataModelOptions};
use std::sync::{Arc, Mutex};
use tracing_subscriber::layer::{Context, Layer, SubscriberExt};

/// Collects the message of every WARN event.
struct Warnings(Arc<Mutex<Vec<String>>>);

impl<S: tracing::Subscriber> Layer<S> for Warnings {
    fn on_event(&self, event: &tracing::Event<'_>, _: Context<'_, S>) {
        struct Message(String);
        impl tracing::field::Visit for Message {
            fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn std::fmt::Debug) {
                if field.name() == "message" {
                    self.0 = format!("{value:?}");
                }
            }
        }
        if *event.metadata().level() == tracing::Level::WARN {
            let mut message = Message(String::new());
            event.record(&mut message);
            self.0.lock().unwrap().push(message.0);
        }
    }
}

pub(super) fn refusals_warned<R>(read: impl FnOnce() -> R) -> (R, Vec<String>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let subscriber = tracing_subscriber::registry().with(Warnings(seen.clone()));
    let result = tracing::subscriber::with_default(subscriber, read);
    let mut warnings = std::mem::take(&mut *seen.lock().unwrap());
    warnings.retain(|w| w.starts_with("STEP records left out"));
    (result, warnings)
}

/// A good wall and a wall, a property set and a property of 257 attributes.
fn model(padding: usize) -> String {
    let pad = ",$".repeat(padding);
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('p',$,'P',$,$,$,$,$,$);\n\
         #10=IFCWALL('a',$,'Good',$,$,$,$,$,$);\n\
         #11=IFCWALL('b',$,'Wide',$,$,$,$,$,${pad});\n\
         #20=IFCPROPERTYSINGLEVALUE('Kept',$,IFCLABEL('x'),$);\n\
         #21=IFCPROPERTYSINGLEVALUE('Wide',$,IFCLABEL('x'),${pad});\n\
         #22=IFCPROPERTYSET('c',$,'Pset_Kept',$,(#20,#21));\n\
         #23=IFCPROPERTYSET('d',$,'Pset_Wide',$,(#20){pad});\n\
         #30=IFCRELDEFINESBYPROPERTIES('e',$,$,$,(#10),#22);\n\
         #31=IFCRELDEFINESBYPROPERTIES('f',$,$,$,(#10),#23);\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

const EXPECTED: &str = "STEP records left out of the data model: \
    Entity #11 holds more than 256 attributes, the most one STEP record may hold; refused; \
    Entity #21 holds more than 256 attributes, the most one STEP record may hold; refused; \
    Entity #23 holds more than 256 attributes, the most one STEP record may hold; refused";

#[test]
fn a_data_model_names_every_refused_record_in_one_warning_14546() {
    let wide = model(256);
    // `Rooted` never decodes the property for its own row, only through its set.
    for entities in [DataModelEntities::All, DataModelEntities::Rooted] {
        let options = DataModelOptions::for_entities(entities);
        let (extraction, warnings) = refusals_warned(|| extract_data_model_with(&wide, options));
        assert_eq!(warnings, [EXPECTED]);
        let ids: Vec<u32> = extraction.model.entities.iter().map(|e| e.entity_id).collect();
        assert!(ids.contains(&10) && !ids.contains(&11), "{ids:?}");
    }
    let (_, warnings) = refusals_warned(|| extract_data_model(&model(0)));
    assert_eq!(warnings, [""; 0]);
}

/// The index keeps the last of two records with one number; the refused one is the first.
#[test]
fn a_refused_record_keeps_its_reason_when_its_number_is_used_again_14546() {
    let again = "#11=IFCWALL('g',$,'Again',$,$,$,$,$,$);\nENDSEC;\nEND-";
    let file = model(256).replace("ENDSEC;\nEND-", again);
    let (_, warnings) = refusals_warned(|| extract_data_model(&file));
    assert_eq!(warnings, [EXPECTED]);
    let (_, warnings) = refusals_warned(|| build_export_model(file.as_bytes()));
    assert_eq!(warnings, [EXPECTED]);
}

#[test]
fn the_row_stream_names_every_refused_record_in_one_warning_14546() {
    let (rows, warnings) = refusals_warned(|| build_export_model(model(256).as_bytes()));
    assert_eq!(warnings, [EXPECTED]);
    assert_eq!(rows.entities.iter().filter(|row| row.ifc_type == "IfcWall").count(), 1);
    let (_, warnings) = refusals_warned(|| build_export_model(model(0).as_bytes()));
    assert_eq!(warnings, [""; 0]);
}

/// #14738: two refused records with one number are two records. The TypeScript
/// parser counts them by position too.
#[test]
fn two_refused_records_with_one_number_count_as_two_14738() {
    let pad = ",$".repeat(256);
    let again = format!("#11=IFCWALL('g',$,'Again',$,$,$,$,$,${pad});\nENDSEC;\nEND-");
    let file = model(256).replace("ENDSEC;\nEND-", &again);
    let expected = format!("{EXPECTED}; Entity #11 holds more than 256 attributes, the most one STEP record may hold; refused");
    let (_, warnings) = refusals_warned(|| extract_data_model(&file));
    assert_eq!(warnings, [expected.as_str()]);
    let (_, warnings) = refusals_warned(|| build_export_model(file.as_bytes()));
    assert_eq!(warnings, [expected.as_str()]);
}

/// #14600: records with a syntax error are named with the parser's reason, and
/// records that are referenced and not in the file are counted once each.
#[test]
fn unreadable_and_missing_records_join_the_one_warning_14600() {
    let broken = "#12=IFCWALL('h',!,'Broken',$,$,$,$,$,$);\n\
         #24=IFCPROPERTYSINGLEVALUE('Broken',$,!,$);\n\
         #25=IFCPROPERTYSET('i',$,'Pset_Gaps',$,(#20,#24,#98,#99));\n\
         #32=IFCRELDEFINESBYPROPERTIES('j',$,$,$,(#10),#25);\n\
         #33=IFCRELDEFINESBYPROPERTIES('k',$,!,$,(#10),#22);\n\
         ENDSEC;\nEND-";
    let missing = "; referenced records not in the file: 2";
    let check = |warnings: Vec<String>, before: &str| {
        let [warning] = &warnings[..] else { panic!("one warning: {warnings:?}") };
        let named = warning.strip_prefix(before).and_then(|rest| rest.strip_suffix(missing));
        let named = named.unwrap_or_else(|| panic!("{warning}"));
        // The parser quotes the bytes at the error, which may hold a `; `.
        let ids: Vec<&str> = named.split("Entity ").skip(1).filter_map(|part| part.split(' ').next()).collect();
        assert_eq!(ids, ["#12", "#24", "#33"], "{warning}");
        assert_eq!(named.matches("cannot be read: Parse error at position").count(), 3, "{warning}");
    };
    let only_broken = model(0).replace("ENDSEC;\nEND-", broken);
    let prefix = "STEP records left out of the data model: ";
    for entities in [DataModelEntities::All, DataModelEntities::Rooted] {
        let options = DataModelOptions::for_entities(entities);
        let (extraction, warnings) = refusals_warned(|| extract_data_model_with(&only_broken, options));
        check(warnings, prefix);
        assert!(extraction.model.entities.iter().all(|entity| entity.entity_id != 12));
    }
    let (_, warnings) = refusals_warned(|| build_export_model(only_broken.as_bytes()));
    let wall = format!("Entity #12 at byte {} cannot be read", only_broken.find("#12=").unwrap());
    assert!(warnings[0].contains(&wall), "{warnings:?}");
    check(warnings, prefix);

    // Refused records come first, in the same warning.
    let both = model(256).replace("ENDSEC;\nEND-", broken);
    let (_, warnings) = refusals_warned(|| extract_data_model(&both));
    check(warnings, &format!("{EXPECTED}; "));

    let gap = model(0).replace("(#20,#21)", "(#20,#21,#98)");
    let (_, warnings) = refusals_warned(|| extract_data_model(&gap));
    assert_eq!(warnings, ["STEP records left out of the data model: referenced records not in the file: 1"]);
}

/// The warning names ten records and counts the rest.
#[test]
fn a_file_full_of_unreadable_records_gets_a_short_warning_14600() {
    let walls: String = (100..150).map(|id| format!("#{id}=IFCWALL('{id}',!,$,$,$,$,$,$,$);\n")).collect();
    let file = model(0).replace("ENDSEC;\nEND-", &format!("{walls}ENDSEC;\nEND-"));
    let (_, warnings) = refusals_warned(|| extract_data_model(&file));
    let [warning] = &warnings[..] else { panic!("one warning: {warnings:?}") };
    assert_eq!(warning.matches("cannot be read").count(), 10, "{warning}");
    assert!(warning.ends_with("; ..."), "{warning}");
    assert!(warning.len() < 4_000, "{}", warning.len());
}

const PREFIX: &str = "STEP records left out of the data model: ";
const ONE_MISSING: &str = "STEP records left out of the data model: referenced records not in the file: 1";

/// The unit of the file is read again by a second decoder, which reports too.
#[test]
fn an_unreadable_length_unit_factor_is_reported_14600() {
    let units = |factor: &str| {
        model(0).replace("'P',$,$,$,$,$,$)", "'P',$,$,$,$,$,#5)").replace("ENDSEC;\nEND-", &format!(
            "#5=IFCUNITASSIGNMENT((#6));\n#6=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'CUSTOM',#99);\n{factor}ENDSEC;\nEND-"
        ))
    };
    let missing = units("");
    let (_, warnings) = refusals_warned(|| build_export_model(missing.as_bytes()));
    assert_eq!(warnings, [ONE_MISSING]);
    let broken = units("#99=IFCMEASUREWITHUNIT(!,$);\n");
    let (_, warnings) = refusals_warned(|| build_export_model(broken.as_bytes()));
    let named = format!("{PREFIX}Entity #99 at byte {} cannot be read", broken.find("#99=").unwrap());
    assert!(matches!(&warnings[..], [warning] if warning.starts_with(&named)), "{warnings:?}");
}

/// A storey takes its elevation from its placement when it states none. The
/// point is read from its bytes, without a decode.
#[test]
fn an_unreadable_storey_location_is_reported_14600() {
    let storey = |point: &str| {
        model(0).replace("ENDSEC;\nEND-", &format!(
            "#2=IFCBUILDINGSTOREY('s',$,'S',$,$,#5,$,$,.ELEMENT.,$);\n#5=IFCLOCALPLACEMENT($,#6);\n\
             #6=IFCAXIS2PLACEMENT3D(#99,$,$);\n#32=IFCRELAGGREGATES('j',$,$,$,#1,(#2));\n{point}ENDSEC;\nEND-"
        ))
    };
    let read = |file: &str| {
        let options = DataModelOptions::for_entities(DataModelEntities::Rooted);
        let (extraction, warnings) = refusals_warned(|| extract_data_model_with(file, options));
        let nodes = &extraction.model.spatial_hierarchy.nodes;
        (nodes.iter().find(|node| node.entity_id == 2).expect("storey").elevation, warnings)
    };
    let whole = storey("#99=IFCCARTESIANPOINT((0.,0.,3.));\n");
    assert_eq!(read(&whole), (Some(3.0), vec![]));
    assert_eq!(read(&storey("")), (None, vec![ONE_MISSING.to_string()]));
    let broken = storey("#99=IFCCARTESIANPOINT((0.,0.,!));\n");
    let (elevation, warnings) = read(&broken);
    assert_eq!(elevation, None);
    let named = format!("{PREFIX}Entity #99 at byte {} cannot be read", broken.find("#99=").unwrap());
    assert!(matches!(&warnings[..], [warning] if warning.starts_with(&named)), "{warnings:?}");
}

/// A wall too wide to build and a malformed point under the same number.
#[test]
fn a_malformed_point_is_not_hidden_by_a_wide_record_with_its_number_14738() {
    let points = "#11=IFCCARTESIANPOINT((1.));\n#12=IFCWALL('h',$,'Placed',$,$,#13,$,$,$);\n\
        #13=IFCLOCALPLACEMENT($,#14);\n#14=IFCAXIS2PLACEMENT3D(#11,$,$);\nENDSEC;\nEND-";
    let read = |file: &str| {
        let options = ModelOptions::default().with_placements(true);
        refusals_warned(|| build_export_model_with_options(file.as_bytes(), &options)).1
    };
    let point = "Entity #11 holds input the decoder refused";
    assert_eq!(read(&model(256).replace("ENDSEC;\nEND-", points)), [format!("{EXPECTED}; {point}")]);
    let only_point = model(0).replace("#11=IFCWALL", "#15=IFCWALL").replace("ENDSEC;\nEND-", points);
    assert_eq!(read(&only_point), [format!("{PREFIX}{point}")]);
}

/// The number is written once, whatever the count of zeros in front of it.
#[test]
fn a_number_with_a_million_zeros_gets_a_short_warning_14600() {
    let zeros = "0".repeat(1_000_000);
    for wall in ["'h',!,'Broken',$,$,$,$,$,$".to_string(), format!("'h',$,'Wide',$,$,$,$,$,${}", ",$".repeat(256))] {
        let file = model(0).replace("ENDSEC;\nEND-", &format!("#{zeros}12=IFCWALL({wall});\nENDSEC;\nEND-"));
        let warned = [refusals_warned(|| extract_data_model(&file)).1, refusals_warned(|| build_export_model(file.as_bytes())).1];
        for warnings in warned {
            let [warning] = &warnings[..] else { panic!("one warning, not {}", warnings.len()) };
            assert!(warning.starts_with(&format!("{PREFIX}Entity #12 ")), "{}", &warning[..100]);
            assert!(warning.len() < 1_000, "{}", warning.len());
        }
    }
}
