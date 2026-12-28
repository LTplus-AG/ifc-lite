// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The tables a client gets for a container too large to read (#14718).

use super::tests::{read_section, split_sections};
use super::*;
use arrow::array::{Array, Float64Array, UInt32Array};

#[test]
fn a_refused_container_without_guid_and_name_reaches_the_client_14718() {
    let file = format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('proj',$,'Project',$,$,$,$,$,$);\n\
         #2=IFCBUILDINGSTOREY($,$,$,$,$,$,$,$,.ELEMENT.,3.5{});\n\
         #10=IFCWALL('wall',$,'Good',$,$,$,$,$,$);\n\
         #20=IFCRELAGGREGATES('agg',$,$,$,#1,(#2));\n\
         #21=IFCRELCONTAINEDINSPATIALSTRUCTURE('con',$,$,$,(#10),#2);\n\
         ENDSEC;\nEND-ISO-10303-21;\n",
        ",$".repeat(260)
    );
    let mut model = crate::services::data_model::extract_data_model(file.as_bytes());
    // `split_sections` reads the trailing project id as one more length.
    model.spatial_hierarchy.project_id = 0;
    let sections = split_sections(&serialize_data_model_to_parquet(&model).expect("serialize"));

    let row_of = |table: &RecordBatch| {
        let ids = table.column_by_name("entity_id").unwrap().as_any().downcast_ref::<UInt32Array>().unwrap();
        (0..table.num_rows()).find(|&row| ids.value(row) == 2).expect("the storey has a row")
    };
    let text = |table: &RecordBatch, column: &str| {
        let column = table.column_by_name(column).unwrap().as_any().downcast_ref::<StringArray>().unwrap();
        let row = row_of(table);
        column.is_valid(row).then(|| column.value(row).to_string())
    };
    let entities = read_section(&sections[0]);
    assert_eq!(text(&entities, "type_name").unwrap().to_uppercase(), "IFCBUILDINGSTOREY");
    assert_eq!(text(&entities, "global_id").as_deref(), Some(""));
    assert_eq!(text(&entities, "name").as_deref(), Some(""));

    let spatial = split_sections(&sections[4]);
    let nodes = read_section(&spatial[0]);
    assert_eq!(text(&nodes, "name"), None);
    let elevations = nodes.column_by_name("elevation").unwrap().as_any().downcast_ref::<Float64Array>().unwrap();
    assert!(elevations.is_null(row_of(&nodes)), "an unread elevation is unknown, not 0");

    let storeys = read_section(&spatial[1]);
    let ids = |column: &str| storeys.column_by_name(column).unwrap().as_any().downcast_ref::<UInt32Array>().unwrap().values().to_vec();
    assert_eq!((ids("element_id"), ids("spatial_id")), (vec![10], vec![2]));
}

#[test]
fn unreadable_length_keeps_the_storey_but_omits_its_elevation_15025() {
    let mm = include_str!("../../../../rust/processing/tests/fixtures/model_structure_mm.ifc");
    let wide = mm.replace("(#20),#2);", &format!("(#20),#2{});", ",$".repeat(260)));
    let derived = mm.replace("(#20),#2);", "(#20),*);");
    let wrong = mm.replace("(#20),#2);", "(#20),#3);");
    let empty = mm.replace("IFCUNITASSIGNMENT((#3))", "IFCUNITASSIGNMENT($)");
    for (file, expected) in [
        (mm, Some(3.0)), (wide.as_str(), None), (derived.as_str(), None),
        (wrong.as_str(), None), (empty.as_str(), None),
    ] {
        let mut model = crate::services::data_model::extract_data_model(file.as_bytes());
        // As above, the splitter expects a zero trailing project id.
        model.spatial_hierarchy.project_id = 0;
        let sections = split_sections(&serialize_data_model_to_parquet(&model).expect("serialize"));
        let spatial = split_sections(&sections[4]);
        let nodes = read_section(&spatial[0]);
        let ids = nodes.column_by_name("entity_id").unwrap().as_any().downcast_ref::<UInt32Array>().unwrap();
        let row = (0..nodes.num_rows()).find(|&i| ids.value(i) == 60).expect("storey retained");
        let elevations = nodes.column_by_name("elevation").unwrap().as_any().downcast_ref::<Float64Array>().unwrap();
        assert_eq!(elevations.is_valid(row).then(|| elevations.value(row)), expected);
    }
}
