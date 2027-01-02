// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #15311: the server must send quantity and property unit scales, and
//! must not treat a guessed SI default as a declared unit.

use super::tests::{read_section, split_sections};
use crate::services::serialize_data_model_to_parquet;
use arrow::array::{Array, Float64Array, RecordBatchReader, StringArray};
use arrow::record_batch::RecordBatch;

#[path = "parquet_data_model_unit_review_tests.rs"]
mod review_tests;
#[path = "parquet_data_model_unit_conversion_tests.rs"]
mod conversion_tests;

/// Millimetre project whose AREAUNIT is square metres, one length quantity
/// with its own metre unit, one length property with that same metre unit,
/// and a second project authored in metres.
const MIXED_UNITS_IFC: &str = r#"ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('Proj0000000000000000001',$,'Pmm',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4,#5,#7,#8));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#5=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.);
#8=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#10=IFCWALL('Wall00000000000000001',$,'Wmm',$,$,$,$,$,$);
#20=IFCELEMENTQUANTITY('Qset00000000000000001',$,'Qto_Wall',$,$,(#21,#22,#23,#24,#25));
#21=IFCQUANTITYAREA('NetArea',$,$,12.5);
#22=IFCQUANTITYLENGTH('OwnMetre',$,#6,5.);
#23=IFCQUANTITYLENGTH('HeightMm',$,$,3000.);
#24=IFCQUANTITYTIME('Duration',$,$,3600.);
#25=IFCQUANTITYWEIGHT('Mass',$,$,12.);
#30=IFCPROPERTYSET('Pset00000000000000001',$,'Pset_Wall',$,(#31,#32));
#31=IFCPROPERTYSINGLEVALUE('OwnMetreHeight',$,IFCLENGTHMEASURE(5.),#6);
#32=IFCPROPERTYSINGLEVALUE('ProjectHeight',$,IFCLENGTHMEASURE(3000.),$);
#40=IFCSITE('Site00000000000000001',$,'Smm',$,$,$,$,$,$,$,$,$,$,$);
#41=IFCBUILDING('Bldg00000000000000001',$,'Bmm',$,$,$,$,$,$,$,$,$);
#42=IFCBUILDINGSTOREY('Stor00000000000000001',$,'Lmm',$,$,$,$,$,$,$);
#43=IFCRELAGGREGATES('Agg000000000000000001',$,$,$,#1,(#40));
#44=IFCRELAGGREGATES('Agg000000000000000002',$,$,$,#40,(#41));
#45=IFCRELAGGREGATES('Agg000000000000000003',$,$,$,#41,(#42));
#46=IFCRELCONTAINEDINSPATIALSTRUCTURE('Con000000000000000001',$,$,$,(#10),#42);
#47=IFCRELDEFINESBYPROPERTIES('Rdbp00000000000000001',$,$,$,(#10),#20);
#48=IFCRELDEFINESBYPROPERTIES('Rdbp00000000000000002',$,$,$,(#10),#30);
#50=IFCPROJECT('Proj0000000000000000002',$,'Pm',$,$,$,$,$,#51);
#51=IFCUNITASSIGNMENT((#52,#53,#54));
#52=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#53=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#54=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#60=IFCWALL('Wall00000000000000002',$,'Wm',$,$,$,$,$,$);
#61=IFCELEMENTQUANTITY('Qset00000000000000002',$,'Qto_WallM',$,$,(#62));
#62=IFCQUANTITYLENGTH('HeightM',$,$,2.4);
#70=IFCSITE('Site00000000000000002',$,'Sm',$,$,$,$,$,$,$,$,$,$,$);
#71=IFCBUILDING('Bldg00000000000000002',$,'Bm',$,$,$,$,$,$,$,$,$);
#72=IFCBUILDINGSTOREY('Stor00000000000000002',$,'Lm',$,$,$,$,$,$,$);
#73=IFCRELAGGREGATES('Agg000000000000000004',$,$,$,#50,(#70));
#74=IFCRELAGGREGATES('Agg000000000000000005',$,$,$,#70,(#71));
#75=IFCRELAGGREGATES('Agg000000000000000006',$,$,$,#71,(#72));
#76=IFCRELCONTAINEDINSPATIALSTRUCTURE('Con000000000000000002',$,$,$,(#60),#72);
#77=IFCRELDEFINESBYPROPERTIES('Rdbp00000000000000003',$,$,$,(#60),#61);
ENDSEC;
END-ISO-10303-21;
"#;

/// Offset, context-dependent, derived-unreadable, shared-set and orphan cases.
const EDGE_UNITS_IFC: &str = r#"ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('Proj0000000000000000001',$,'Pmm',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4,#5));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#5=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#6=IFCDIMENSIONALEXPONENTS(0,0,0,0,1,0,0);
#7=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);
#8=IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE(1.),#7);
#9=IFCCONVERSIONBASEDUNITWITHOFFSET(#6,.THERMODYNAMICTEMPERATUREUNIT.,'DEGREE_CELSIUS',#8,273.15);
#11=IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE(0.555555555555556),#7);
#12=IFCCONVERSIONBASEDUNITWITHOFFSET(#6,.THERMODYNAMICTEMPERATUREUNIT.,'DEGREE_FAHRENHEIT',#11,255.372222222222);
#13=IFCCONTEXTDEPENDENTUNIT($,.USERDEFINED.,'bag');
#14=IFCDERIVEDUNITELEMENT(#13,1);
#15=IFCDERIVEDUNIT((#14),.USERDEFINED.);
#10=IFCWALL('Wall00000000000000001',$,'Wmm',$,$,$,$,$,$);
#20=IFCELEMENTQUANTITY('Qset00000000000000001',$,'Qto_Wall',$,$,(#21,#22));
#21=IFCQUANTITYLENGTH('BagLength',$,#13,1.);
#22=IFCQUANTITYLENGTH('DerivedLength',$,#15,1.);
#30=IFCPROPERTYSET('Pset00000000000000001',$,'Pset_Wall',$,(#31,#32,#33));
#31=IFCPROPERTYSINGLEVALUE('AirTempC',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(20.),#9);
#32=IFCPROPERTYSINGLEVALUE('AirTempF',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(68.),#12);
#33=IFCPROPERTYSINGLEVALUE('SharedHeight',$,IFCLENGTHMEASURE(1.),$);
#40=IFCSITE('Site00000000000000001',$,'Smm',$,$,$,$,$,$,$,$,$,$,$);
#41=IFCBUILDING('Bldg00000000000000001',$,'Bmm',$,$,$,$,$,$,$,$,$);
#42=IFCBUILDINGSTOREY('Stor00000000000000001',$,'Lmm',$,$,$,$,$,$,$);
#43=IFCRELAGGREGATES('Agg000000000000000001',$,$,$,#1,(#40));
#44=IFCRELAGGREGATES('Agg000000000000000002',$,$,$,#40,(#41));
#45=IFCRELAGGREGATES('Agg000000000000000003',$,$,$,#41,(#42));
#46=IFCRELCONTAINEDINSPATIALSTRUCTURE('Con000000000000000001',$,$,$,(#10),#42);
#47=IFCRELDEFINESBYPROPERTIES('Rdbp00000000000000001',$,$,$,(#10),#20);
#48=IFCRELDEFINESBYPROPERTIES('Rdbp00000000000000002',$,$,$,(#10,#60),#30);
#50=IFCPROJECT('Proj0000000000000000002',$,'Pm',$,$,$,$,$,#51);
#51=IFCUNITASSIGNMENT((#52,#53,#54));
#52=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#53=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#54=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#60=IFCWALL('Wall00000000000000002',$,'Wm',$,$,$,$,$,$);
#70=IFCSITE('Site00000000000000002',$,'Sm',$,$,$,$,$,$,$,$,$,$,$);
#71=IFCBUILDING('Bldg00000000000000002',$,'Bm',$,$,$,$,$,$,$,$,$);
#72=IFCBUILDINGSTOREY('Stor00000000000000002',$,'Lm',$,$,$,$,$,$,$);
#73=IFCRELAGGREGATES('Agg000000000000000004',$,$,$,#50,(#70));
#74=IFCRELAGGREGATES('Agg000000000000000005',$,$,$,#70,(#71));
#75=IFCRELAGGREGATES('Agg000000000000000006',$,$,$,#71,(#72));
#76=IFCRELCONTAINEDINSPATIALSTRUCTURE('Con000000000000000002',$,$,$,(#60),#72);
#80=IFCWALL('Wall00000000000000003',$,'Worphan',$,$,$,$,$,$);
#81=IFCELEMENTQUANTITY('Qset00000000000000003',$,'Qto_Orphan',$,$,(#82));
#82=IFCQUANTITYLENGTH('OrphanHeight',$,$,1.);
#83=IFCRELDEFINESBYPROPERTIES('Rdbp00000000000000004',$,$,$,(#80),#81);
ENDSEC;
END-ISO-10303-21;
"#;

/// Labels only: every unit column is empty for the whole file.
const LABELS_ONLY_IFC: &str = r#"ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('Proj0000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCWALL('Wall00000000000000001',$,'W',$,$,$,$,$,$);
#30=IFCPROPERTYSET('Pset00000000000000001',$,'Pset_Wall',$,(#31));
#31=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('A'),$);
#40=IFCSITE('Site00000000000000001',$,'S',$,$,$,$,$,$,$,$,$,$,$);
#41=IFCBUILDING('Bldg00000000000000001',$,'B',$,$,$,$,$,$,$,$,$);
#42=IFCBUILDINGSTOREY('Stor00000000000000001',$,'L',$,$,$,$,$,$,$);
#43=IFCRELAGGREGATES('Agg000000000000000001',$,$,$,#1,(#40));
#44=IFCRELAGGREGATES('Agg000000000000000002',$,$,$,#40,(#41));
#45=IFCRELAGGREGATES('Agg000000000000000003',$,$,$,#41,(#42));
#46=IFCRELCONTAINEDINSPATIALSTRUCTURE('Con000000000000000001',$,$,$,(#10),#42);
#47=IFCRELDEFINESBYPROPERTIES('Rdbp00000000000000001',$,$,$,(#10),#30);
ENDSEC;
END-ISO-10303-21;
"#;

fn payload_tables(ifc: &str) -> (RecordBatch, RecordBatch, Vec<u8>) {
    let dm = crate::services::data_model::extract_data_model(ifc.as_bytes());
    let payload = serialize_data_model_to_parquet(&dm).expect("serialize model");
    let sections = split_sections(&payload);
    (read_section(&sections[1]), read_quantities(&sections[2]), payload)
}

/// An empty quantities table writes a Parquet file with no row groups.
/// `read_section` concatenates batches and panics on that; the unit-column
/// check still needs the schema.
fn read_quantities(section: &[u8]) -> RecordBatch {
    use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
    let reader = ParquetRecordBatchReaderBuilder::try_new(bytes::Bytes::copy_from_slice(section))
        .expect("parquet reader")
        .build()
        .expect("build reader");
    let schema = reader.schema().clone();
    let batches: Vec<RecordBatch> = reader.map(|b| b.expect("batch")).collect();
    if batches.is_empty() {
        RecordBatch::new_empty(schema)
    } else {
        arrow::compute::concat_batches(&schema, &batches).expect("concat")
    }
}

fn utf8<'a>(table: &'a RecordBatch, name: &str) -> &'a StringArray {
    table
        .column_by_name(name)
        .unwrap_or_else(|| panic!("missing column {name}"))
        .as_any()
        .downcast_ref::<StringArray>()
        .unwrap_or_else(|| panic!("{name} is not Utf8"))
}

fn f64s<'a>(table: &'a RecordBatch, name: &str) -> &'a Float64Array {
    table
        .column_by_name(name)
        .unwrap_or_else(|| panic!("missing column {name}"))
        .as_any()
        .downcast_ref::<Float64Array>()
        .unwrap_or_else(|| panic!("{name} is not Float64"))
}

fn row_named(table: &RecordBatch, name_col: &str, name: &str) -> usize {
    let names = utf8(table, name_col);
    (0..table.num_rows())
        .find(|&i| names.value(i) == name)
        .unwrap_or_else(|| panic!("row {name} missing"))
}

fn scale_at(table: &RecordBatch, row: usize) -> Option<f64> {
    let scales = f64s(table, "unit_scale");
    if scales.is_null(row) {
        None
    } else {
        Some(scales.value(row))
    }
}

fn status_at(table: &RecordBatch, row: usize) -> String {
    utf8(table, "unit_status").value(row).to_string()
}

fn symbol_at(table: &RecordBatch, row: usize) -> Option<String> {
    let symbols = utf8(table, "unit_symbol");
    if symbols.is_null(row) {
        None
    } else {
        Some(symbols.value(row).to_string())
    }
}

fn metadata_json(ifc: &str) -> serde_json::Value {
    serde_json::to_value(ifc_lite_processing::process_geometry(ifc.as_bytes()).metadata)
        .expect("metadata json")
}

/// #15311: a millimetre file whose area is already in m², a length with its
/// own metre unit, and a second project in metres must be readable from the
/// server payload without guessing.
#[test]
fn issue_15311_server_sends_declared_quantity_and_property_unit_scales() {
    let (properties, quantities, _) = payload_tables(MIXED_UNITS_IFC);

    let area = row_named(&quantities, "quantity_name", "NetArea");
    assert_eq!(scale_at(&quantities, area), Some(1.0), "declared AREAUNIT is square metres, not length²");
    assert_eq!(status_at(&quantities, area), "declared");
    assert_eq!(symbol_at(&quantities, area).as_deref(), Some("m²"));

    let own = row_named(&quantities, "quantity_name", "OwnMetre");
    assert_eq!(scale_at(&quantities, own), Some(1.0), "quantity Unit #6 is metres");
    assert_eq!(status_at(&quantities, own), "declared");
    assert_eq!(symbol_at(&quantities, own).as_deref(), Some("m"));

    let height_mm = row_named(&quantities, "quantity_name", "HeightMm");
    assert_eq!(scale_at(&quantities, height_mm), Some(0.001), "project 1 length is millimetres");
    assert_eq!(status_at(&quantities, height_mm), "declared");
    assert_eq!(symbol_at(&quantities, height_mm).as_deref(), Some("mm"));

    let height_m = row_named(&quantities, "quantity_name", "HeightM");
    assert_eq!(scale_at(&quantities, height_m), Some(1.0), "project 2 length is metres");
    assert_eq!(status_at(&quantities, height_m), "declared");
    assert_eq!(symbol_at(&quantities, height_m).as_deref(), Some("m"));

    let duration = row_named(&quantities, "quantity_name", "Duration");
    assert_eq!(scale_at(&quantities, duration), Some(1.0), "TIMEUNIT is seconds");
    assert_eq!(status_at(&quantities, duration), "declared");
    assert_eq!(symbol_at(&quantities, duration).as_deref(), Some("s"));

    let mass = row_named(&quantities, "quantity_name", "Mass");
    assert_eq!(scale_at(&quantities, mass), Some(1.0), "MASSUNIT KILO GRAM is kilograms");
    assert_eq!(status_at(&quantities, mass), "declared");
    assert_eq!(symbol_at(&quantities, mass).as_deref(), Some("kg"));

    let prop_own = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(scale_at(&properties, prop_own), Some(1.0), "property Unit #6 is metres");
    assert_eq!(status_at(&properties, prop_own), "declared");
    assert_eq!(symbol_at(&properties, prop_own).as_deref(), Some("m"));

    let prop_project = row_named(&properties, "property_name", "ProjectHeight");
    assert_eq!(scale_at(&properties, prop_project), Some(0.001));
    assert_eq!(symbol_at(&properties, prop_project).as_deref(), Some("mm"));

    let metadata = metadata_json(MIXED_UNITS_IFC);
    assert_eq!(metadata["length_unit_scale"], 0.001);
    assert_eq!(metadata["area_unit_scale"], 1.0, "AREAUNIT declared as square metres");
    assert_eq!(metadata["area_unit_status"], "declared");
    assert_eq!(metadata["volume_unit_scale"], 1.0);
    assert_eq!(metadata["volume_unit_status"], "declared");
    assert_eq!(metadata["time_unit_scale"], 1.0);
    assert_eq!(metadata["time_unit_status"], "declared");
    assert_eq!(metadata["mass_unit_scale"], 1.0);
    assert_eq!(metadata["mass_unit_status"], "declared");
    let projects = metadata["projects"].as_array().expect("several projects must be listed");
    assert_eq!(projects.len(), 2, "two IfcProject records: {projects:?}");
    assert_eq!(projects[0]["project_id"], 1);
    assert_eq!(projects[0]["length_unit_scale"], 0.001);
    assert_eq!(projects[1]["project_id"], 50);
    assert_eq!(projects[1]["length_unit_scale"], 1.0);
}

/// An undeclared AREAUNIT is reported as undeclared. The SI square-metre
/// default is not sent as if the file declared it. A file that really
/// declares m² still sends scale 1.0 with status `declared` (the test above).
#[test]
fn issue_15311_undeclared_area_unit_is_not_sent_as_declared() {
    let ifc = MIXED_UNITS_IFC
        .replace("#3,#4,#5,#7,#8", "#3,#5,#7,#8")
        .replace("#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);\n", "");
    let metadata = metadata_json(&ifc);
    assert_eq!(metadata["area_unit_status"], "undeclared");
    assert!(
        metadata.get("area_unit_scale").is_none() || metadata["area_unit_scale"].is_null(),
        "undeclared area must not look like a declared scale: {metadata}"
    );

    let (_, quantities, _) = payload_tables(&ifc);
    let area = row_named(&quantities, "quantity_name", "NetArea");
    assert_eq!(status_at(&quantities, area), "undeclared");
    assert_eq!(scale_at(&quantities, area), None);
}

/// Offset units cannot be converted by a scale alone. The symbol is sent
/// with status `not_convertible`, and `unit_scale` stays empty.
#[test]
fn issue_15311_offset_units_are_not_sent_as_a_plain_scale() {
    let (properties, quantities, _) = payload_tables(EDGE_UNITS_IFC);

    let celsius = row_named(&properties, "property_name", "AirTempC");
    assert_eq!(status_at(&properties, celsius), "not_convertible");
    assert_eq!(scale_at(&properties, celsius), None, "Celsius is not a scale conversion");
    assert_eq!(
        symbol_at(&properties, celsius).as_deref(),
        Some("DEGREE_CELSIUS"),
        "existing conversion_unit_symbol keeps the authored name"
    );

    let fahrenheit = row_named(&properties, "property_name", "AirTempF");
    assert_eq!(status_at(&properties, fahrenheit), "not_convertible");
    assert_eq!(scale_at(&properties, fahrenheit), None);
    assert_eq!(
        symbol_at(&properties, fahrenheit).as_deref(),
        Some("DEGREE_FAHRENHEIT"),
        "existing conversion_unit_symbol keeps the authored name"
    );

    let bag = row_named(&quantities, "quantity_name", "BagLength");
    assert_eq!(status_at(&quantities, bag), "unreadable");
    assert_eq!(scale_at(&quantities, bag), None);

    let derived = row_named(&quantities, "quantity_name", "DerivedLength");
    assert_eq!(status_at(&quantities, derived), "unreadable");
    assert_eq!(scale_at(&quantities, derived), None);
}

/// A set used by two projects with different units, or an element with no
/// project, is `unknown` rather than the first project's unit.
#[test]
fn issue_15311_unclear_owner_is_unknown_not_the_first_project() {
    let (properties, quantities, _) = payload_tables(EDGE_UNITS_IFC);

    let shared = row_named(&properties, "property_name", "SharedHeight");
    assert_eq!(status_at(&properties, shared), "unknown");
    assert_eq!(scale_at(&properties, shared), None, "must not take project 1 millimetres");

    let orphan = row_named(&quantities, "quantity_name", "OrphanHeight");
    assert_eq!(status_at(&quantities, orphan), "unknown");
    assert_eq!(scale_at(&quantities, orphan), None);
}

/// JSON of the extracted data model and the Parquet tables carry the same
/// unit_scale, unit_status and unit_symbol values.
#[test]
fn issue_15311_json_and_parquet_carry_the_same_unit_values() {
    let dm = crate::services::data_model::extract_data_model(MIXED_UNITS_IFC.as_bytes());
    let json = serde_json::to_value(&dm.quantity_sets).expect("quantity json");
    let (_, quantities, _) = payload_tables(MIXED_UNITS_IFC);

    let mut json_rows = Vec::new();
    for set in json.as_array().expect("quantity sets") {
        for q in set["quantities"].as_array().expect("quantities") {
            json_rows.push((
                q["quantity_name"].as_str().unwrap().to_string(),
                q.get("unit_scale").and_then(|v| v.as_f64()),
                q.get("unit_status").and_then(|v| v.as_str()).map(str::to_string),
                q.get("unit_symbol").and_then(|v| v.as_str()).map(str::to_string),
            ));
        }
    }
    json_rows.sort_by(|a, b| a.0.cmp(&b.0));

    let mut parquet_rows = Vec::new();
    let names = utf8(&quantities, "quantity_name");
    for i in 0..quantities.num_rows() {
        parquet_rows.push((
            names.value(i).to_string(),
            scale_at(&quantities, i),
            Some(status_at(&quantities, i)),
            symbol_at(&quantities, i),
        ));
    }
    parquet_rows.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(json_rows, parquet_rows, "JSON and Parquet unit values must match");
}

/// Columns that are empty for a whole file stay present and null. Their
/// payload cost is measured later on a large public model.
#[test]
fn issue_15311_empty_unit_columns_are_null_for_a_labels_only_file() {
    let (properties, quantities, payload) = payload_tables(LABELS_ONLY_IFC);
    assert_eq!(quantities.num_rows(), 0);
    let reference = row_named(&properties, "property_name", "Reference");
    assert_eq!(scale_at(&properties, reference), None);
    assert_eq!(symbol_at(&properties, reference), None);
    let status = utf8(&properties, "unit_status");
    assert!(status.is_null(reference));
    assert!(!payload.is_empty());
}

/// #15311: the header and the separately fetched rows must agree, even
/// when the same client repairs a refused project unit and uploads again.
#[tokio::test]
async fn issue_15311_one_project_refusal_and_repair_reach_the_wire() {
    use crate::parity_tests::{get, post_content, test_state};
    use axum::{body::to_bytes, http::StatusCode};

    let (first, rest) = MIXED_UNITS_IFC.split_once("#50=").unwrap();
    let (_, tail) = rest.split_once("ENDSEC;").unwrap();
    let repaired = format!("{first}ENDSEC;{tail}");
    let refused = repaired.replace(
        "#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
        "#3=IFCCONVERSIONBASEDUNIT(#80,.LENGTHUNIT.,'bad',#81);\n\
         #80=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
         #81=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.),#6);",
    );
    let mut state = test_state("15311-refusal-repair").await;
    state.config = std::sync::Arc::new(crate::config::Config::from_lookup(|_| None));
    for (source, status, scale, refusal) in [
        (refused, "unreadable", None, Some(81)),
        (repaired, "declared", Some(0.001), None),
    ] {
        let response = post_content(&state, "/api/v1/parse/parquet", source.as_bytes()).await;
        assert_eq!(response.status(), StatusCode::OK);
        let header: serde_json::Value =
            serde_json::from_slice(response.headers()["x-ifc-metadata"].as_bytes()).unwrap();
        let metadata = &header["metadata"];
        let projects = metadata["projects"].as_array().expect("project units");
        assert_eq!(projects.len(), 1);
        assert_eq!(projects[0]["project_id"], 1);
        assert_eq!(projects[0]["length_unit_status"], status);
        assert_eq!(projects[0]["length_unit_scale"], serde_json::json!(scale));
        assert_eq!(metadata["length_unit_scale"], serde_json::json!(scale));
        assert_eq!(metadata["length_unit_refused"], serde_json::json!(refusal));

        let key = header["cache_key"].as_str().unwrap();
        let model = get(&state, &format!("/api/v1/parse/data-model/{key}")).await;
        assert_eq!(model.status(), StatusCode::OK);
        let bytes = to_bytes(model.into_body(), usize::MAX).await.unwrap();
        let sections = split_sections(&bytes);
        for (table, column, inherited, explicit) in [
            (
                read_section(&sections[1]),
                "property_name",
                "ProjectHeight",
                "OwnMetreHeight",
            ),
            (
                read_quantities(&sections[2]),
                "quantity_name",
                "HeightMm",
                "OwnMetre",
            ),
        ] {
            let inherited_row = row_named(&table, column, inherited);
            assert_eq!(status_at(&table, inherited_row), status, "{inherited}");
            assert_eq!(scale_at(&table, inherited_row), scale, "{inherited}");
            let own = row_named(&table, column, explicit);
            assert_eq!(status_at(&table, own), "declared", "{explicit}");
            assert_eq!(scale_at(&table, own), Some(1.0), "{explicit}");
            assert_eq!(symbol_at(&table, own).as_deref(), Some("m"));
        }
    }
}
