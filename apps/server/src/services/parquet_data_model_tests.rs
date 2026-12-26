// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::services::data_model::{DataModel, MaterialAssociation, Property, PropertySet};
use arrow::array::{Array, BooleanArray, Float64Array};
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;

pub(super) fn read_section(section: &[u8]) -> RecordBatch {
    let reader = ParquetRecordBatchReaderBuilder::try_new(bytes::Bytes::copy_from_slice(section))
        .expect("parquet reader")
        .build()
        .expect("build reader");
    let batches: Vec<RecordBatch> = reader.map(|b| b.expect("batch")).collect();
    arrow::compute::concat_batches(&batches[0].schema(), &batches).expect("concat")
}

/// Split the combined data-model payload into its length-prefixed sections.
pub(super) fn split_sections(payload: &[u8]) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    let mut offset = 0usize;
    while offset + 4 <= payload.len() {
        let len = u32::from_le_bytes(payload[offset..offset + 4].try_into().unwrap()) as usize;
        offset += 4;
        out.push(payload[offset..offset + len].to_vec());
        offset += len;
    }
    out
}

/// A `DataModel` with every table empty. Tests that target one table fill in
/// only that field, so a mutation elsewhere cannot be masked by unrelated rows.
fn empty_data_model() -> DataModel {
    DataModel {
        entities: vec![],
        property_sets: vec![],
        quantity_sets: vec![],
        relationships: vec![],
        classifications: vec![],
        materials: vec![],
        documents: vec![],
        spatial_hierarchy: SpatialHierarchyData {
            nodes: vec![],
            // `split_sections` treats the trailing `project_id` bytes as one
            // more length prefix, so keep it 0 to make that read a no-op.
            project_id: 0,
            element_to_storey: vec![],
            element_to_building: vec![],
            element_to_site: vec![],
            element_to_space: vec![],
        },
        refused: None,
    }
}

/// Roundtrip: the classification/material/document tables (issue #900) must
/// serialize without error and read back with the expected rows. This
/// executes the new `serialize_*_table` paths that the extraction tests don't.
#[test]
fn serializes_and_reads_back_association_tables() {
    let mut dm = DataModel {
        entities: vec![],
        property_sets: vec![],
        quantity_sets: vec![],
        relationships: vec![],
        classifications: vec![ClassificationAssociation {
            element_id: 7,
            system_name: Some("Uniclass 2015".into()),
            identification: Some("EF_25_10".into()),
            name: Some("Walls".into()),
            location: None,
        }],
        materials: vec![
            // Earlier rows have no profile columns. Deserialize them unchanged
            // to exercise compatibility with saved data models.
            serde_json::from_value::<MaterialAssociation>(serde_json::json!({
                "element_id": 7, "association_id": 35, "definition_id": 34, "member_count": 2,
                "kind": "IfcMaterialLayerSet", "member_name": "Core", "material_category": "Mineral",
                "fraction": 0.5, "set_name": "WallSet", "layer_index": 0, "material_name": "Concrete",
                "material_name_present": true, "material_id": 30, "thickness": 0.2, "is_ventilated": false,
            })).unwrap(),
            serde_json::from_value::<MaterialAssociation>(serde_json::json!({
                "element_id": 7, "association_id": 35, "definition_id": 34, "member_count": 2,
                "kind": "IfcMaterialLayerSet", "set_name": "WallSet", "layer_index": 1,
                "material_name": "Insulation", "material_name_present": true, "material_id": 31,
                "category": "thermal",
            })).unwrap(),
        ],
        documents: vec![DocumentAssociation {
            element_id: 7,
            identification: Some("DOC-1".into()),
            name: Some("Spec".into()),
            location: None,
            description: None,
        }],
        spatial_hierarchy: SpatialHierarchyData {
            nodes: vec![],
            project_id: 0,
            element_to_storey: vec![],
            element_to_building: vec![],
            element_to_site: vec![],
            element_to_space: vec![],
        },
        refused: None,
    };

    let mut absent_name = dm.materials[1].clone();
    absent_name.element_id = 8;
    absent_name.association_id = 36;
    absent_name.definition_id = 37;
    absent_name.member_count = 1;
    absent_name.kind = "IfcMaterialList".into();
    absent_name.layer_index = 0;
    absent_name.material_name = String::new();
    absent_name.material_name_present = false;
    absent_name.material_id = Some(86);
    dm.materials.push(absent_name.clone());
    let mut authored_blank = absent_name;
    authored_blank.element_id = 9;
    authored_blank.association_id = 38;
    authored_blank.definition_id = 39;
    authored_blank.material_id = Some(87);
    authored_blank.material_name_present = true;
    dm.materials.push(authored_blank);

    let payload = serialize_data_model_to_parquet(&dm).expect("serialize");
    let sections = split_sections(&payload);
    // Regenerate server-client's cross-language decoder fixture by running
    // this test with IFCLITE_MATERIAL_TABLE_OUT=<fixture path>.
    if let Ok(path) = std::env::var("IFCLITE_MATERIAL_TABLE_OUT") {
        std::fs::write(path, &sections[6]).expect("write material table for decoder fixture");
    }
    // entities, properties, quantities, relationships, spatial, classifications, materials, documents
    assert_eq!(sections.len(), 8, "expected 8 length-prefixed sections");

    let classifications = read_section(&sections[5]);
    assert_eq!(classifications.num_rows(), 1);

    let materials = read_section(&sections[6]);
    assert_eq!(materials.num_rows(), 4);
    let name_presence = materials.column_by_name("material_name_present").unwrap().as_any()
        .downcast_ref::<BooleanArray>().unwrap();
    assert!(name_presence.value(0));
    assert!(!name_presence.value(2));
    assert!(name_presence.value(3));
    let kinds = materials.column_by_name("kind").unwrap().as_any()
        .downcast_ref::<StringArray>().unwrap();
    assert_eq!(kinds.value(0), "IfcMaterialLayerSet");
    let association_ids = materials.column_by_name("association_id").unwrap().as_any()
        .downcast_ref::<UInt32Array>().unwrap();
    assert_eq!(association_ids.value(0), 35);
    let member_counts = materials.column_by_name("member_count").unwrap().as_any()
        .downcast_ref::<UInt32Array>().unwrap();
    assert_eq!(member_counts.value(0), 2);
    let material_ids = materials.column_by_name("material_id").unwrap().as_any()
        .downcast_ref::<UInt32Array>().unwrap();
    assert_eq!(material_ids.value(0), 30);
    // Nullable thickness column survives the roundtrip (row 0 = 0.2, row 1 = null).
    let thickness = materials
        .column_by_name("thickness")
        .unwrap()
        .as_any()
        .downcast_ref::<Float64Array>()
        .unwrap();
    assert!((thickness.value(0) - 0.2).abs() < 1e-9);
    assert!(thickness.is_null(1));

    let documents = read_section(&sections[7]);
    assert_eq!(documents.num_rows(), 1);
}

/// The properties table's `values_json` column round-trips (issue #1766): a
/// multi-valued property's candidate array serializes to a JSON string and a
/// single-valued property leaves the column null. Guards the untested
/// serialize→parquet→(client-decodes) seam against a column-name/encoding typo.
#[test]
fn serializes_and_reads_back_property_values_json() {
    let dm = DataModel {
        entities: vec![],
        property_sets: vec![PropertySet {
            pset_id: 42,
            pset_name: "Pset_WallCommon".into(),
            properties: vec![
                Property {
                    property_name: "AcousticRating".into(),
                    property_value: "R1, R2".into(),
                    property_type: "string".into(),
                    data_type: None,
                    data_type_mixed: true,
                    values: Some(vec!["R1".into(), "R2".into()]),
                    unit_scale: None,
                    unit_status: None,
                    unit_symbol: None,
                    unit_ref: None,
                    invalid_unit_ref: false,
                },
                Property {
                    property_name: "FireRating".into(),
                    property_value: "REI 120".into(),
                    property_type: "string".into(),
                    data_type: Some("IFCLABEL".into()),
                    data_type_mixed: false,
                    values: None,
                    unit_scale: None,
                    unit_status: None,
                    unit_symbol: None,
                    unit_ref: None,
                    invalid_unit_ref: false,
                },
            ],
        }],
        quantity_sets: vec![],
        relationships: vec![],
        classifications: vec![],
        materials: vec![],
        documents: vec![],
        spatial_hierarchy: SpatialHierarchyData {
            nodes: vec![],
            project_id: 0,
            element_to_storey: vec![],
            element_to_building: vec![],
            element_to_site: vec![],
            element_to_space: vec![],
        },
        refused: None,
    };

    let payload = serialize_data_model_to_parquet(&dm).expect("serialize");
    let properties = read_section(&split_sections(&payload)[1]); // section 1 = properties

    let names = properties
        .column_by_name("property_name")
        .unwrap()
        .as_any()
        .downcast_ref::<arrow::array::StringArray>()
        .unwrap();
    let values_json = properties
        .column_by_name("values_json")
        .expect("values_json column present")
        .as_any()
        .downcast_ref::<arrow::array::StringArray>()
        .unwrap();

    // #5224: the table exemption from an IDS dataType check rides its own
    // column, so the client never infers it from an absent data_type.
    let mixed = properties
        .column_by_name("data_type_mixed")
        .expect("data_type_mixed column present")
        .as_any()
        .downcast_ref::<arrow::array::BooleanArray>()
        .unwrap();

    for i in 0..properties.num_rows() {
        match names.value(i) {
            "AcousticRating" => {
                assert_eq!(values_json.value(i), r#"["R1","R2"]"#);
                assert!(mixed.value(i));
            }
            "FireRating" => {
                assert!(values_json.is_null(i), "single value → null candidates");
                assert!(!mixed.value(i));
            }
            other => panic!("unexpected property {other}"),
        }
    }
}

/// `relating_id` and `related_id` are both `u32` and adjacent in the tuple the
/// relationships table is built from, so swapping them is type-correct and
/// silent. Nothing asserted which column each value landed in — the swap
/// survived the whole server suite. Distinct values (10 vs 20) pin each to its
/// own column, so an inversion fails on the value rather than on a row count.
#[test]
fn relationship_columns_do_not_swap_relating_and_related() {
    let mut dm = empty_data_model();
    dm.relationships = vec![Relationship {
        rel_type: "IfcRelAggregates".into(),
        rel_id: 30,
        relating_id: 10,
        related_id: 20,
    }];

    let payload = serialize_data_model_to_parquet(&dm).expect("serialize");
    let sections = split_sections(&payload);
    // Section order: entities, properties, quantities, relationships, spatial,
    // classifications, materials, documents. Index directly rather than
    // scanning — `read_section` panics on an empty table, and every other
    // section here is empty by construction.
    let batch = read_section(&sections[3]);
    assert!(
        batch.schema().field_with_name("relating_id").is_ok(),
        "section 3 must be the relationships table"
    );

    let relating = batch
        .column_by_name("relating_id")
        .expect("relating_id column")
        .as_any()
        .downcast_ref::<arrow::array::UInt32Array>()
        .expect("u32 column");
    let related = batch
        .column_by_name("related_id")
        .expect("related_id column")
        .as_any()
        .downcast_ref::<arrow::array::UInt32Array>()
        .expect("u32 column");

    assert_eq!(relating.value(0), 10, "relating_id must carry the relating entity");
    assert_eq!(related.value(0), 20, "related_id must carry the related entity");
}

/// The relationships table must ship the `IfcRel*` express id (issue #3860):
/// the client's relationship graph and every Parquet/DuckDB export downstream
/// read `RelId` from this column, and without it a server-loaded model exports
/// `RelId = 0` on every row. The value (30) differs from both id columns, so
/// neither a constant nor a copy of a neighbour passes.
#[test]
fn relationships_table_writes_the_ifcrel_express_id() {
    let mut dm = empty_data_model();
    dm.relationships = vec![Relationship {
        rel_type: "IfcRelAggregates".into(),
        rel_id: 30,
        relating_id: 10,
        related_id: 20,
    }];

    let payload = serialize_data_model_to_parquet(&dm).expect("serialize");
    let sections = split_sections(&payload);
    let batch = read_section(&sections[3]);

    let rel_ids = batch
        .column_by_name("rel_id")
        .expect("rel_id column (data-model v6 payload)")
        .as_any()
        .downcast_ref::<arrow::array::UInt32Array>()
        .expect("u32 column");
    assert_eq!(rel_ids.value(0), 30, "rel_id must carry the IfcRel express id");
}

/// `has_geometry` is the only boolean the entities table carries, and no test
/// decoded that table at all — inverting it was invisible. Two entities with
/// opposite values pin both polarities, so neither a blanket `!` nor a
/// constant survives.
#[test]
fn serializes_and_reads_back_entities_table() {
    fn entity(entity_id: u32, has_geometry: bool) -> EntityMetadata {
        EntityMetadata {
            entity_id,
            type_name: "IfcWall".into(),
            global_id: None,
            name: None,
            description: None,
            object_type: None,
            tag: None,
            predefined_type: None,
            has_geometry,
        }
    }

    let mut dm = empty_data_model();
    dm.entities = vec![entity(1, true), entity(2, false)];

    let payload = serialize_data_model_to_parquet(&dm).expect("serialize");
    let sections = split_sections(&payload);
    // Section order: entities, properties, quantities, relationships, spatial,
    // classifications, materials, documents.
    let batch = read_section(&sections[0]);

    let ids = batch
        .column_by_name("entity_id")
        .expect("entity_id column")
        .as_any()
        .downcast_ref::<arrow::array::UInt32Array>()
        .expect("u32 column");
    let has_geometry = batch
        .column_by_name("has_geometry")
        .expect("has_geometry column")
        .as_any()
        .downcast_ref::<arrow::array::BooleanArray>()
        .expect("bool column");

    assert_eq!(ids.value(0), 1);
    assert_eq!(ids.value(1), 2);
    assert!(has_geometry.value(0), "entity 1 declared geometry");
    assert!(!has_geometry.value(1), "entity 2 declared none");
}

/// `serialize_lookup_table` pushes an `(element_id, spatial_id)` pair into two
/// same-typed columns, so swapping the push order is silent. No test decoded
/// any spatial lookup table. Distinct values pin each id to its own column.
#[test]
fn serializes_and_reads_back_spatial_lookup_table() {
    let mut dm = empty_data_model();
    dm.spatial_hierarchy.element_to_storey = vec![(42, 7)];

    let payload = serialize_data_model_to_parquet(&dm).expect("serialize");
    let sections = split_sections(&payload);
    // The spatial section is itself length-prefixed: nodes, element_to_storey,
    // element_to_building, element_to_site, element_to_space, then project_id.
    let spatial = split_sections(&sections[4]);
    let batch = read_section(&spatial[1]);

    let element_ids = batch
        .column_by_name("element_id")
        .expect("element_id column")
        .as_any()
        .downcast_ref::<arrow::array::UInt32Array>()
        .expect("u32 column");
    let spatial_ids = batch
        .column_by_name("spatial_id")
        .expect("spatial_id column")
        .as_any()
        .downcast_ref::<arrow::array::UInt32Array>()
        .expect("u32 column");

    assert_eq!(element_ids.value(0), 42, "element_id must carry the element");
    assert_eq!(spatial_ids.value(0), 7, "spatial_id must carry the storey");
}

/// SERVER-14 (#7675): every data-model section length is a wire `u32`. A
/// section past it is refused, never written with a wrapped prefix that
/// misframes every later table on the client. Checked by length, so the test
/// needs no 4 GiB buffer.
#[test]
fn a_data_model_section_past_the_u32_prefix_is_refused() {
    let oversized = u32::MAX as usize + 1;
    for slot in 0..8 {
        let lengths: Vec<(&str, usize)> =
            (0..8).map(|i| ("section", if i == slot { oversized } else { 4 })).collect();
        assert!(check_section_lengths(lengths.into_iter()).is_err(), "slot {slot} was not refused");
    }
    assert!(check_section_lengths([("entities", u32::MAX as usize)].into_iter()).is_ok());
}

#[test]
fn material_dispatch_preserves_direct_members_and_both_taper_endpoints() {
    let input = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('material dispatch'),'2;1');
FILE_NAME('dispatch.ifc','2026-12-13T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'Dispatch',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCMATERIAL('Steel',$,'Metal');
#11=IFCMATERIAL('Board',$,'Timber');
#12=IFCRECTANGLEPROFILEDEF(.AREA.,'StartShape',$,100.,50.);
#13=IFCRECTANGLEPROFILEDEF(.AREA.,'EndShape',$,200.,50.);
#20=IFCMATERIALLAYER(#11,25.,.F.,'Plain layer',$,$,$);
#21=IFCMATERIALLAYERWITHOFFSETS(#10,30.,.F.,'Offset layer',$,$,$,.AXIS2.,(0.,0.));
#22=IFCMATERIALPROFILE('Plain profile',$,#10,#12,$,'Core');
#23=IFCMATERIALPROFILEWITHOFFSETS('Offset profile',$,#11,#13,$,'Face',(0.,0.));
#24=IFCMATERIALCONSTITUENT('Part',$,#10,0.25,'Core');
#25=IFCMATERIALPROFILESETUSAGETAPERING(#31,5,$,#32,5);
#30=IFCMATERIALLAYERSET((#20,#21),'Layer set',$);
#31=IFCMATERIALPROFILESET('Start set',$,(#22),$);
#32=IFCMATERIALPROFILESET('End set',$,(#23),$);
#33=IFCMATERIALCONSTITUENTSET('Parts',$,(#24));
#34=IFCMATERIALPROFILESETUSAGE(#31,5,$);
#35=IFCMATERIALLAYERSETUSAGE(#30,.AXIS2.,.POSITIVE.,0.,$);
#36=IFCMATERIALLIST((#10,#11));
#120=IFCWALL('0Wall00000000000000020',$,'Wall 20',$,$,$,$,$,$);
#220=IFCRELASSOCIATESMATERIAL('0Mat000000000000000020',$,$,$,(#120),#20);
#121=IFCWALL('0Wall00000000000000021',$,'Wall 21',$,$,$,$,$,$);
#221=IFCRELASSOCIATESMATERIAL('0Mat000000000000000021',$,$,$,(#121),#21);
#122=IFCWALL('0Wall00000000000000022',$,'Wall 22',$,$,$,$,$,$);
#222=IFCRELASSOCIATESMATERIAL('0Mat000000000000000022',$,$,$,(#122),#22);
#123=IFCWALL('0Wall00000000000000023',$,'Wall 23',$,$,$,$,$,$);
#223=IFCRELASSOCIATESMATERIAL('0Mat000000000000000023',$,$,$,(#123),#23);
#124=IFCWALL('0Wall00000000000000024',$,'Wall 24',$,$,$,$,$,$);
#224=IFCRELASSOCIATESMATERIAL('0Mat000000000000000024',$,$,$,(#124),#24);
#125=IFCWALL('0Wall00000000000000025',$,'Wall 25',$,$,$,$,$,$);
#225=IFCRELASSOCIATESMATERIAL('0Mat000000000000000025',$,$,$,(#125),#25);
#130=IFCWALL('0Wall00000000000000030',$,'Wall 30',$,$,$,$,$,$);
#230=IFCRELASSOCIATESMATERIAL('0Mat000000000000000030',$,$,$,(#130),#30);
#131=IFCWALL('0Wall00000000000000031',$,'Wall 31',$,$,$,$,$,$);
#231=IFCRELASSOCIATESMATERIAL('0Mat000000000000000031',$,$,$,(#131),#31);
#132=IFCWALL('0Wall00000000000000032',$,'Wall 32',$,$,$,$,$,$);
#232=IFCRELASSOCIATESMATERIAL('0Mat000000000000000032',$,$,$,(#132),#32);
#133=IFCWALL('0Wall00000000000000033',$,'Wall 33',$,$,$,$,$,$);
#233=IFCRELASSOCIATESMATERIAL('0Mat000000000000000033',$,$,$,(#133),#33);
#134=IFCWALL('0Wall00000000000000034',$,'Wall 34',$,$,$,$,$,$);
#234=IFCRELASSOCIATESMATERIAL('0Mat000000000000000034',$,$,$,(#134),#34);
#135=IFCWALL('0Wall00000000000000035',$,'Wall 35',$,$,$,$,$,$);
#235=IFCRELASSOCIATESMATERIAL('0Mat000000000000000035',$,$,$,(#135),#35);
#136=IFCWALL('0Wall00000000000000036',$,'Wall 36',$,$,$,$,$,$);
#236=IFCRELASSOCIATESMATERIAL('0Mat000000000000000036',$,$,$,(#136),#36);
#110=IFCWALL('0Wall00000000000000010',$,'Wall 10',$,$,$,$,$,$);
#210=IFCRELASSOCIATESMATERIAL('0Mat000000000000000010',$,$,$,(#110),#10);
ENDSEC;
END-ISO-10303-21;
"#;
    let dm = crate::services::data_model::extract_data_model(&input.as_bytes());
    let rows = |id| dm.materials.iter().filter(|m| m.definition_id == id).collect::<Vec<_>>();
    for (id, names) in [
        (20, vec!["Board"]), (21, vec!["Steel"]), (22, vec!["Steel"]),
        (23, vec!["Board"]), (24, vec!["Steel"]), (25, vec!["Steel", "Board"]),
        (30, vec!["Board", "Steel"]), (31, vec!["Steel"]), (32, vec!["Board"]),
        (33, vec!["Steel"]), (34, vec!["Steel"]), (35, vec!["Board", "Steel"]),
        (36, vec!["Steel", "Board"]), (10, vec!["Steel"]),
    ] {
        let members = rows(id);
        assert_eq!(members.iter().map(|m| m.material_name.as_str()).collect::<Vec<_>>(), names);
        assert!(members.iter().all(|m| m.member_count == names.len() as u32));
    }
    assert_eq!(rows(20)[0].thickness, Some(0.025));
    assert_eq!(rows(21)[0].thickness, Some(0.03));
    assert_eq!(rows(24)[0].fraction, Some(0.25));
    let taper = rows(25);
    assert_eq!(taper[1].layer_index, 0);
    assert_eq!(taper[1].set_name.as_deref(), Some("End set"));
    let payload = serialize_data_model_to_parquet(&dm).unwrap();
    let table = read_section(&split_sections(&payload)[6]);
    let ids = table.column_by_name("definition_id").unwrap().as_any().downcast_ref::<UInt32Array>().unwrap();
    let ends: Vec<_> = (0..table.num_rows()).filter(|&i| ids.value(i) == 25).collect();
    let strings = |field| table.column_by_name(field).unwrap().as_any().downcast_ref::<StringArray>().unwrap();
    assert_eq!(strings("profile_position").value(ends[0]), "Start");
    assert_eq!(strings("profile_position").value(ends[1]), "End");
    assert_eq!(strings("profile_name").value(ends[1]), "EndShape");
    assert_eq!(strings("profile_type").value(ends[1]), "IfcRectangleProfileDef");
    let profiles = table.column_by_name("profile_id").unwrap().as_any().downcast_ref::<UInt32Array>().unwrap();
    assert_eq!(profiles.value(ends[1]), 13);
    // Optional cross-language check with the server-client decoder.
    if let Ok(path) = std::env::var("IFCLITE_MATERIAL_DISPATCH_OUT") {
        std::fs::write(path, payload).unwrap();
    }
    let broken = input.replace("TAPERING(#31,5,$,#32", "TAPERING(#31,5,$,#25")
        .replace("((#20,#21)", "(($,#20,#21)");
    let dm = crate::services::data_model::extract_data_model(&broken.as_bytes());
    let start = dm.materials.iter().find(|m| m.definition_id == 25).unwrap();
    assert_eq!(start.member_count, 2);
    assert_eq!(start.set_name.as_deref(), Some("Start set"));
    assert_eq!(dm.materials.iter().find(|m| m.definition_id == 30).unwrap().layer_index, 1);
}
