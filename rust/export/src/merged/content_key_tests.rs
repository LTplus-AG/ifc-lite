// SPDX-License-Identifier: MPL-2.0
//! The content key's normalisation (#12648).

use super::*;

fn key(record: &str) -> String {
    content_key(record.as_bytes(), &|_| None)
}

#[test]
fn spelling_is_not_content() {
    let plain = key("#6=IFCWALL('g',$,'Wall',$,$,#9,$,'W-1',.STANDARD.);");
    assert_eq!(key("#16 = ifcwall( 'g' , $ ,'Wall',/* same */$,$,$,$,'W-1',.standard.);"), plain);
    assert_ne!(key("#6=IFCWALL('g',$,'wall',$,$,#9,$,'W-1',.STANDARD.);"), plain, "a literal is kept exactly");
    let named = |name: &str| key(&format!("#6=IFCWALL('g',$,'{name}',$,$,#9,$,'W-1',.STANDARD.);"));
    assert_eq!(named(r"S\X2\00FC\X0\d"), named("Süd"), "a literal is compared decoded");
    assert_eq!(named(r"S\X\FCd"), named("Süd"));
    assert_eq!(named("it''s"), named(r"it\X\27s"));
    assert_ne!(named("a''b"), named("a',$,'b"));
    assert_ne!(key("#6=IFCWALL('g',$,'Wall',$,$,#9,$,'W-1');"), plain, "a missing slot is content");
}

#[test]
fn numbers_compare_by_value() {
    let door = |h: &str| content_key(format!("#7=IFCDOOR('g',$,'D',$,$,$,$,$,{h},0.9);").as_bytes(), &|_| None);
    for spelling in ["2.1", "2.10", "2.1E0", "2.10e+00", "21.E-1", "+2.1", "2.1/* m */"] {
        assert_eq!(door(spelling), door("2.1"), "{spelling}");
    }
    assert_eq!(door("-0."), door("0"));
    assert_eq!(door("1"), door("1.E0"));
    assert_eq!(door("1152921504606846976"), door("1152921504606846976.0")); // exactly 2^60
    assert_ne!(door("1152921504606846977"), door("1152921504606846976.0"));
    assert_eq!(door(".5"), door("0.5"), "core's literal reader, as the TypeScript twin's");
    assert_ne!(door("2100."), door("2.1"));
    // Digits inside a name are not numbers.
    assert_ne!(key("#1=IFCX2D(1.);"), key("#1=IFCX2.0D(1.);"));
}

#[test]
fn a_property_set_keys_its_members_one_level_deep() {
    let lines: [(u32, &[u8]); 3] = [
        (20, b"#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);"),
        (21, b"#21=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('changed'),$);"),
        (22, b"#22=IFCPROPERTYSINGLEVALUE( 'A' ,$,IFCLABEL('a'),#5);"),
    ];
    let members = |id: u32| lines.iter().find(|(n, _)| *n == id).map(|(_, line)| *line);
    let set = |member: u32| content_key(format!("#30=IFCPROPERTYSET('g',#5,'Pset_Own',$,(#{member}));").as_bytes(), &members);
    assert_ne!(set(20), set(21), "an edited value");
    assert_eq!(set(20), set(22), "the same value, its own references positions only");
    assert_ne!(set(20), set(99), "a member with no record");
    assert_eq!(set(20), content_key(b"#30= ifcPropertySet('g',#5,'Pset_Own',$,(#22));", &members), "the type is read from the record");
    // Only list members are looked up: not the owner history, not a reference in a literal.
    let only_lists = |id: u32| if id == 20 { members(id) } else { panic!("looked up #{id}") };
    content_key(b"#30=IFCPROPERTYSET('g',#5,'(#7)',$,(#20));", &only_lists);
    let pair = |list: &str| content_key(format!("#30=IFCPROPERTYSET('g',#5,'Pset_Own',$,{list});").as_bytes(), &members);
    assert_eq!(pair("(#20,#21)"), pair("(#21,#20)"), "HasProperties is a SET");
    assert_ne!(pair("(#20,#21)"), pair("(#20,#20)"));
    // Not a property set definition: a list member is a position.
    assert_eq!(content_key(b"#1=IFCRELAGGREGATES('g',$,$,$,#2,(#20));", &members),
        content_key(b"#1=IFCRELAGGREGATES('g',$,$,$,#2,(#21));", &members));
}

#[test]
fn keyed_kinds_are_the_property_set_definitions_and_the_types() {
    for ty in ["IFCPROPERTYSET", "IFCELEMENTQUANTITY"] {
        assert!(keyed_kind(ty) == Keyed::Members, "{ty}");
    }
    for ty in ["IFCWALLTYPE", "IFCTYPEOBJECT", "IFCDOORSTYLE"] {
        assert!(keyed_kind(ty) == Keyed::TypeSets, "{ty}");
    }
    for ty in ["IFCWALL", "IFCPROPERTYSINGLEVALUE", "IFCRELDEFINESBYPROPERTIES"] {
        assert!(keyed_kind(ty) == Keyed::None, "{ty}");
    }
}

#[test]
fn a_type_keys_its_property_sets_with_their_members() {
    let lines: [(u32, &[u8]); 7] = [
        (20, b"#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);"),
        (21, b"#21=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('changed'),$);"),
        (30, b"#30=IFCPROPERTYSET('s',$,'Pset_Type',$,(#20));"),
        (31, b"#31=IFCPROPERTYSET('s',$,'Pset_Type',$,(#21));"),
        (32, b"#32=IFCPROPERTYSET('t',$,'Pset_Other',$,(#20));"),
        (33, b"#33=IFCPROPERTYSET('minted anew',$,'Pset_Type',$,(#20));"),
        (40, b"#40=IFCWALLTYPE('g',$,'WT',$,$,(#40),$,$,$,.STANDARD.);"),
    ];
    let members = |id: u32| lines.iter().find(|(n, _)| *n == id).map(|(_, line)| *line);
    let ty = |sets: &str, maps: &str| content_key(format!("#40=IFCWALLTYPE('g',$,'WT',$,$,{sets},{maps},$,$,.STANDARD.);").as_bytes(), &members);
    assert_ne!(ty("(#30)", "$"), ty("(#31)", "$"), "a set member's edited value");
    assert_eq!(ty("(#30,#32)", "$"), ty("(#32,#30)", "$"), "HasPropertySets is a SET");
    assert_eq!(ty("(#30)", "(#20)"), ty("(#30)", "(#21)"), "RepresentationMaps stays positions only");
    assert_eq!(ty("(#30)", "$"), ty("(#33)", "$"), "a set's own GlobalId is not its content");
    assert_eq!(ty("(#40)", "$"), ty("(#99)", "$").replace("#?", "#"), "a type in its own set list is a position");
}
