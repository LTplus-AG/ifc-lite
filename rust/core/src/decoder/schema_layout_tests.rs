// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::GridAxisIndex;
use crate::{ColumnarEntityIndex, EntityDecoder};
use std::sync::Arc;

fn source(schema: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n\
#1=IFCGRIDAXIS('A',$,.T.);\n#2=IFCGRIDAXIS('1',$,.T.);\n#3=IFCGRIDAXIS('X',$,.T.);\n\
#9=IfcGrid('g',$,$,$,$,$,$,(#1),(#2),$);\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

#[test]
fn grid_placement_layout_follows_the_declared_schema() {
    for (schema, rel_to, location, ref_dir) in [
        ("IFC2X3", None, Some(0), Some(1)),
        ("IFC4", None, Some(0), Some(1)),
        ("IFC4X3_ADD2", Some(0), Some(1), Some(2)),
        ("NOT_A_SCHEMA", Some(0), Some(1), Some(2)),
    ] {
        let content = source(schema);
        let mut decoder = EntityDecoder::new(&content);
        assert_eq!(
            decoder.attribute_index("IfcGridPlacement", "PlacementRelTo"),
            rel_to,
            "{schema}"
        );
        assert_eq!(
            decoder.attribute_index("IfcGridPlacement", "PlacementLocation"),
            location,
            "{schema}"
        );
        assert_eq!(
            decoder.attribute_index("IfcGridPlacement", "PlacementRefDirection"),
            ref_dir,
            "{schema}"
        );
    }
}

#[test]
fn grid_of_axis_is_the_inverse_of_the_grid_axis_lists() {
    let content = source("IFC4");
    let mut decoder = EntityDecoder::new(&content);
    assert_eq!(decoder.grid_of_axis(1), Some(9), "U axis");
    assert_eq!(decoder.grid_of_axis(2), Some(9), "V axis");
    assert_eq!(decoder.grid_of_axis(3), None, "an axis no grid lists");
}

#[test]
fn grid_axis_owners_are_shared_through_the_columnar_index() {
    let content = source("IFC2X3");
    let index = Arc::new(ColumnarEntityIndex::from_scan(content.as_bytes()).unwrap());
    let mut first = EntityDecoder::with_arc_columnar_index(&content, index.clone());
    assert_eq!(first.grid_of_axis(1), Some(9));
    drop(first);
    assert!(
        index.grid_axis_index.axis_owners.get().is_some(),
        "built once per source, not per decoder"
    );
    let mut second = EntityDecoder::with_arc_columnar_index(&content, index);
    assert_eq!(second.grid_of_axis(2), Some(9));
}

#[test]
fn a_shared_grid_axis_index_is_built_once_across_decoders() {
    let content = source("IFC4");
    let shared = Arc::new(GridAxisIndex::default());
    let mut first = EntityDecoder::new(&content);
    first.set_grid_axis_index(shared.clone());
    assert_eq!(first.grid_of_axis(1), Some(9));
    assert!(shared.axis_owners.get().is_some());
    // A second decoder over the same source reads the shared map; prove it
    // by handing it a source with no grid at all.
    let empty = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\nENDSEC;\n";
    let mut second = EntityDecoder::new(empty);
    second.set_grid_axis_index(shared);
    assert_eq!(second.grid_of_axis(2), Some(9));
}
