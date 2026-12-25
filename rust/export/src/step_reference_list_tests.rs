// SPDX-License-Identifier: MPL-2.0
//! The answers `step-reference-list-slot.ts` gives for the same slots (#14625).

use super::{slot_references, typed_property_definitions, unwrap_reference_list, with_property_definitions};

#[test]
fn every_spelling_names_its_sets_14625() {
    for (slot, ids) in [
        ("#12", vec![12]),
        ("/* set */ #12 /* end */", vec![12]),
        ("(#12,#22)", vec![12, 22]),
        ("IFCPROPERTYSETDEFINITIONSET((#12,#22))", vec![12, 22]),
        ("ifcPropertySetDefinitionSet /* c */ ( /* d */ (#12, /* , */ #22) )", vec![12, 22]),
        ("IFCPROPERTYSETDEFINITIONSET(#12)", vec![12]),
        ("(#12,'#22')", vec![12]),
        ("IFCLABEL(#12)", vec![]),
        ("$", vec![]),
    ] {
        assert_eq!(slot_references(slot), ids, "{slot}");
    }
}

#[test]
fn a_typed_list_keeps_its_own_spelling_14625() {
    let slot = " IFCPROPERTYSETDEFINITIONSET ( /* a */ (#12,#22) /* b */ ) /* c */";
    let (lead, body, trail) = unwrap_reference_list(slot).expect("a list");
    assert_eq!(format!("{lead}({body}){trail}"), slot);
    assert_eq!(body, "#12,#22");
    assert_eq!(
        with_property_definitions(slot, &[22, 32]),
        " IFCPROPERTYSETDEFINITIONSET ( /* a */ (#22,#32) /* b */ ) /* c */"
    );
}

#[test]
fn a_rewritten_list_is_typed_and_names_each_set_once_14625() {
    for (slot, written) in [
        ("(#12,#22,#12)", Some("IFCPROPERTYSETDEFINITIONSET((#12,#22))")),
        ("(#12,#12)", Some("#12")),
        ("IFCPROPERTYSETDEFINITIONSET((#12))", Some("#12")),
        // A member that is no reference: nothing to say about the list.
        ("(#12,'x')", None),
        ("()", None),
        ("#12", None),
    ] {
        assert_eq!(typed_property_definitions(slot).as_deref(), written, "{slot}");
    }
}
