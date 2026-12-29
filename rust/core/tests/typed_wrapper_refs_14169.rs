// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14169: `get_refs` (through `AttributeValue::as_ref_members`) unwraps a
//! typed value only when it is `IFCPROPERTYSETDEFINITIONSET`, the rule of the
//! shared vectors (`fixtures/property_definition_refs_vectors.json`). A typed
//! value of any other type round ONE reference names none, as it already did
//! round a set (`IFCOTHERSET((#20))`).

use ifc_lite_core::{build_entity_index, AttributeValue, EntityDecoder};

/// The decoded attribute 5 of a one-record file holding `attr5` there.
fn attr5(attr5: &str) -> (Option<Vec<u32>>, Option<usize>) {
    let content = format!("DATA;\n#1=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#50),{attr5});\nENDSEC;\n");
    let bytes = content.as_bytes();
    let mut decoder = EntityDecoder::with_index(bytes, build_entity_index(bytes));
    let entity = decoder.decode_by_id(1).expect("the record decodes");
    let members = entity.get(5).and_then(AttributeValue::as_ref_members).map(<[_]>::len);
    (entity.get_refs(5), members)
}

/// The issue's minimal repro, and the same through `as_ref_members`.
#[test]
fn a_typed_label_round_one_reference_names_none_14169() {
    assert_eq!(attr5("IFCLABEL(#20)"), (None, None));
}

#[test]
fn another_typed_wrapper_round_one_reference_names_none_14169() {
    for wrapper in ["IFCOTHERSET(#20)", "ifcOtherSet ( #20 )", "IFCIDENTIFIER(#20)"] {
        assert_eq!(attr5(wrapper), (None, None), "{wrapper}");
    }
}

/// The definition set is still unwrapped, round one reference or a set.
#[test]
fn the_property_set_definition_set_is_still_unwrapped_14169() {
    assert_eq!(attr5("IFCPROPERTYSETDEFINITIONSET(#20)"), (Some(vec![20]), Some(1)));
    assert_eq!(attr5("IFCPROPERTYSETDEFINITIONSET((#20,#22))"), (Some(vec![20, 22]), Some(2)));
    assert_eq!(attr5("#20"), (Some(vec![20]), Some(1)));
}
