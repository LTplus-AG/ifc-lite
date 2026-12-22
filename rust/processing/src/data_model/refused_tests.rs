// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A refused record leaves the data model with one warning (#14546).

use crate::data_model::rows::build_export_model;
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

fn refusals_warned<R>(read: impl FnOnce() -> R) -> (R, Vec<String>) {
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
