// SPDX-License-Identifier: MPL-2.0
//! Tests for `refilter.rs`, split out under the house pattern (AGENTS.md).

use super::*;

/// #7589: a list item that is a `\S\'`-operand literal stays one item, so the
/// reference after it is its own item.
#[test]
fn list_items_keep_a_page_operand_inside_its_string_7589() {
    assert_eq!(split_list_body(r"'Para \S\' 5',#7, 'Art \S\' 7'"), vec![r"'Para \S\' 5'", "#7", r"'Art \S\' 7'"]);
}

/// #7711: a palette attachment must not retain a dangling MappedTo after a
/// crop replaces or excludes the source tessellation.
#[test]
fn issue_7711_colour_map_is_withheld_when_its_geometry_is_excluded() {
    let line = "#90=IFCINDEXEDCOLOURMAP(#42,$,#80,(1,2));";
    for schema in ["IFC4", "IFC4X3"] {
        assert!(matches!(
            filter_source_line(line, 90, "IFCINDEXEDCOLOURMAP", schema, &|id| id == 42, true),
            Filtered::Withhold(_)
        ));
        assert!(matches!(
            filter_source_line(line, 90, "IFCINDEXEDCOLOURMAP", schema, &|id| id == 999, true),
            Filtered::Keep
        ));
    }
}

#[test]
fn type_object_narrows_has_property_sets_without_touching_representation_maps() {
    let line = "#5=IFCWALLTYPE('0WallType0000000000005',$,'W',$,$,(#7,#11),(#15),$,$,.STANDARD.);";
    // Deleting #7 and #15 narrows HasPropertySets (#7,#11) -> (#11) while leaving RepresentationMaps (#15) untouched.
    match filter_source_line(line, 5, "IFCWALLTYPE", "IFC4", &|id| id == 7 || id == 15, true) {
        Filtered::Rewrite(out) => {
            assert_eq!(out, "#5=IFCWALLTYPE('0WallType0000000000005',$,'W',$,$,(#11),(#15),$,$,.STANDARD.);");
        }
        _ => panic!("expected HasPropertySets rewrite"),
    }
    // Deleting all HasPropertySets members collapses slot 5 to `$` (never `()`).
    match filter_source_line(line, 5, "IFCWALLTYPE", "IFC4", &|id| id == 7 || id == 11, true) {
        Filtered::Rewrite(out) => {
            assert_eq!(out, "#5=IFCWALLTYPE('0WallType0000000000005',$,'W',$,$,$,(#15),$,$,.STANDARD.);");
        }
        _ => panic!("expected empty HasPropertySets collapse to $"),
    }
    // IFC2X3 style type (TYPE_OBJECT_CLASSES) and mixed non-ref tokens keep valid surviving refs.
    let style = "#33=IFCDOORSTYLE('0DoorStyleGlobalId0033',$,'D',$,$,(#7,$,'bad',#11),$,$,.SINGLE_SWING_LEFT.,.WOOD.,.F.,.F.);";
    match filter_source_line(style, 33, "IFCDOORSTYLE", "IFC2X3", &|id| id == 7, true) {
        Filtered::Rewrite(out) => {
            assert_eq!(out, "#33=IFCDOORSTYLE('0DoorStyleGlobalId0033',$,'D',$,$,($,'bad',#11),$,$,.SINGLE_SWING_LEFT.,.WOOD.,.F.,.F.);");
        }
        _ => panic!("expected IFCDOORSTYLE HasPropertySets rewrite"),
    }
}

#[test]
fn type_object_narrowing_handles_surrounding_and_internal_step_comments() {
    let leading = "#5=IFCWALLTYPE('0WallType0000000000005',$,'W',$,$,/*c*/(#7,#11),(#15),$,$,.STANDARD.);";
    match filter_source_line(leading, 5, "IFCWALLTYPE", "IFC4", &|id| id == 7, true) {
        Filtered::Rewrite(out) => {
            assert_eq!(out, "#5=IFCWALLTYPE('0WallType0000000000005',$,'W',$,$,/*c*/(#11),(#15),$,$,.STANDARD.);");
        }
        _ => panic!("expected commented HasPropertySets narrowing"),
    }
    match filter_source_line(leading, 5, "IFCWALLTYPE", "IFC4", &|id| id == 7 || id == 11, true) {
        Filtered::Rewrite(out) => {
            assert_eq!(out, "#5=IFCWALLTYPE('0WallType0000000000005',$,'W',$,$,/*c*/$,(#15),$,$,.STANDARD.);");
        }
        _ => panic!("expected commented empty HasPropertySets collapse to $"),
    }
    assert!(matches!(
        filter_source_line(leading, 5, "IFCWALLTYPE", "IFC4", &|id| id == 99, true),
        Filtered::Keep
    ));

    // Surrounding and internal comments containing parens, commas, and `/*` stay trivia and preserve surviving bytes.
    let rich = "#5=IFCWALLTYPE('0WallType0000000000005',$,'W',$,$, /* lead ( */ ( /* a,b */ #7 /* /* c) */ , /* keep */ #11 ) /* trail ) */ ,(#15),$,$,.STANDARD.);";
    match filter_source_line(rich, 5, "IFCWALLTYPE", "IFC4", &|id| id == 7 || id == 15, true) {
        Filtered::Rewrite(out) => {
            assert_eq!(
                out,
                "#5=IFCWALLTYPE('0WallType0000000000005',$,'W',$,$, /* lead ( */ (/* keep */ #11) /* trail ) */ ,(#15),$,$,.STANDARD.);"
            );
        }
        _ => panic!("expected rich commented HasPropertySets narrowing"),
    }
    match filter_source_line(rich, 5, "IFCWALLTYPE", "IFC4", &|id| id == 7 || id == 11, true) {
        Filtered::Rewrite(out) => {
            assert_eq!(
                out,
                "#5=IFCWALLTYPE('0WallType0000000000005',$,'W',$,$, /* lead ( */ $ /* trail ) */ ,(#15),$,$,.STANDARD.);"
            );
        }
        _ => panic!("expected rich commented HasPropertySets collapse to $"),
    }
    assert!(matches!(
        filter_source_line(rich, 5, "IFCWALLTYPE", "IFC4", &|id| id == 99, true),
        Filtered::Keep
    ));

    // Commented empty lists and commented non-list slots are preserved untouched.
    for untouched in [
        "#5=IFCWALLTYPE('0WallType0000000000005',$,'W',$,$,/*c*/(/* empty */),(#15),$,$,.STANDARD.);",
        "#5=IFCWALLTYPE('0WallType0000000000005',$,'W',$,$,/*c*/#7,(#15),$,$,.STANDARD.);",
        "#5=IFCWALLTYPE('0WallType0000000000005',$,'W',$,$,/*c*/$,(#15),$,$,.STANDARD.);",
    ] {
        assert!(matches!(
            filter_source_line(untouched, 5, "IFCWALLTYPE", "IFC4", &|id| id == 7, true),
            Filtered::Keep
        ));
    }

    // Never treat a prefix of a malformed slot as the full property list.
    for slot in [
        "(#7)(#11)",
        "/*c*/(#7)/*d*/(#11)",
        "/* unclosed (#7)",
        "(#7 /* unclosed)",
        "(#7) /* unclosed",
    ] {
        let line = format!("#5=IFCWALLTYPE('0WallType0000000000005',$,'W',$,$,{slot},(#15),$,$,.STANDARD.);");
        assert!(matches!(
            filter_source_line(&line, 5, "IFCWALLTYPE", "IFC4", &|id| id == 7, true),
            Filtered::Keep
        ), "unexpected rewrite of {slot}");
    }

    // Relationship list slots share the same trivia-preserving unwrapper.
    let rel = "#20=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000020',$,$,$,/*c*/(#7,#11)/*d*/,#99);";
    match filter_source_line(rel, 20, "IFCRELDEFINESBYPROPERTIES", "IFC4", &|id| id == 7, true) {
        Filtered::Rewrite(out) => {
            assert_eq!(out, "#20=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000020',$,$,$,/*c*/(#11)/*d*/,#99);");
        }
        _ => panic!("expected commented relationship list narrowing"),
    }
}
