// SPDX-License-Identifier: MPL-2.0
//! The content key's normalisation (#12648).

use super::*;

fn content_key<'a>(record: &[u8], members: &dyn Fn(u32) -> Option<&'a [u8]>) -> Option<String> {
    content_key_normalized(record, &|id| match members(id) {
        Some(bytes) => MemberLookup::Found(Cow::Borrowed(bytes)),
        None => MemberLookup::Missing,
    })
}

fn key(record: &str) -> String {
    content_key(record.as_bytes(), &|_| None).unwrap()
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
    let door = |h: &str| content_key(format!("#7=IFCDOOR('g',$,'D',$,$,$,$,$,{h},0.9);").as_bytes(), &|_| None).unwrap();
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
    let lines: [(u32, &[u8]); 5] = [
        (5, b"#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);"),
        (6, b"#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);"),
        (20, b"#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);"),
        (21, b"#21=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('changed'),$);"),
        (22, b"#22=IFCPROPERTYSINGLEVALUE( 'A' ,$,IFCLABEL('a'),$);"),
    ];
    let with_unit: [(u32, &[u8]); 3] = [
        (23, b"#23=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(1.),#5);"),
        (24, b"#24=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(1.),#6);"),
        (25, b"#25=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(1.),#99);"),
    ];
    let members = |id: u32| {
        lines.iter().chain(with_unit.iter()).find(|(n, _)| *n == id).map(|(_, line)| *line)
    };
    let set = |member: u32| content_key(format!("#30=IFCPROPERTYSET('g',#5,'Pset_Own',$,(#{member}));").as_bytes(), &members).unwrap();
    assert_ne!(set(20), set(21), "an edited value");
    assert_eq!(set(20), set(22), "the same value with different spacing");
    assert_ne!(set(23), set(24), "different explicit property units differ");
    assert_eq!(
        content_key(b"#30=IFCPROPERTYSET('g',#5,'Pset_Own',$,(#25));", &members),
        None,
        "a dangling explicit property unit fails closed",
    );
    assert_ne!(set(20), set(99), "a member with no record");
    assert_eq!(set(20), content_key(b"#30= ifcPropertySet('g',#5,'Pset_Own',$,(#22));", &members).unwrap(), "the type is read from the record");
    // Only list members are looked up: not the owner history, not a reference in a literal.
    let only_lists = |id: u32| if id == 20 { members(id) } else { panic!("looked up #{id}") };
    content_key(b"#30=IFCPROPERTYSET('g',#5,'(#7)',$,(#20));", &only_lists);
    let pair = |list: &str| content_key(format!("#30=IFCPROPERTYSET('g',#5,'Pset_Own',$,{list});").as_bytes(), &members).unwrap();
    assert_eq!(pair("(#20,#21)"), pair("(#21,#20)"), "HasProperties is a SET");
    assert_ne!(pair("(#20,#21)"), pair("(#20,#20)"));
    // Not a property set definition: a list member is a position.
    assert_eq!(content_key(b"#1=IFCRELAGGREGATES('g',$,$,$,#2,(#20));", &members),
        content_key(b"#1=IFCRELAGGREGATES('g',$,$,$,#2,(#21));", &members));
}

#[test]
fn keyed_kinds_are_the_property_set_definitions_compounds_and_types() {
    for ty in ["IFCPROPERTYSET", "IFCELEMENTQUANTITY"] {
        assert!(keyed_kind(ty) == Keyed::Members, "{ty}");
    }
    for ty in ["IFCREINFORCEMENTDEFINITIONPROPERTIES", "IFCSOUNDPROPERTIES"] {
        assert!(keyed_kind(ty) == Keyed::OrderedMembers, "{ty}");
    }
    for ty in ["IFCCOMPLEXPROPERTY", "IFCPHYSICALCOMPLEXQUANTITY"] {
        assert!(keyed_kind(ty) == Keyed::Compound, "{ty}");
    }
    for ty in ["IFCWALLTYPE", "IFCTYPEOBJECT", "IFCDOORSTYLE"] {
        assert!(keyed_kind(ty) == Keyed::TypeSets, "{ty}");
    }
    for ty in ["IFCPROPERTYSINGLEVALUE", "IFCPROPERTYREFERENCEVALUE", "IFCQUANTITYLENGTH"] {
        assert!(keyed_kind(ty) == Keyed::Leaf, "{ty}");
    }
    assert!(keyed_kind("IFCDERIVEDUNIT") == Keyed::DerivedUnit);
    for ty in ["IFCWALL", "IFCRELDEFINESBYPROPERTIES"] {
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
    let ty = |sets: &str, maps: &str| content_key(format!("#40=IFCWALLTYPE('g',$,'WT',$,$,{sets},{maps},$,$,.STANDARD.);").as_bytes(), &members).unwrap();
    assert_ne!(ty("(#30)", "$"), ty("(#31)", "$"), "a set member's edited value");
    assert_eq!(ty("(#30,#32)", "$"), ty("(#32,#30)", "$"), "HasPropertySets is a SET");
    assert_eq!(ty("(#30)", "(#20)"), ty("(#30)", "(#21)"), "RepresentationMaps stays positions only");
    assert_eq!(ty("(#30)", "$"), ty("(#33)", "$"), "a set's own GlobalId is not its content");
    assert_eq!(ty("(#40)", "$"), ty("(#99)", "$").replace("#?", "#"), "a type in its own set list is a position");
}

#[test]
fn compound_properties_and_quantities_recurse_with_cycle_and_depth_bounds() {
    let lines: [(u32, &[u8]); 14] = [
        (10, b"#10=IFCPROPERTYSINGLEVALUE('Leaf',$,IFCLABEL('a'),$);"),
        (11, b"#11=IFCPROPERTYSINGLEVALUE('Leaf',$,IFCLABEL('edited'),$);"),
        (12, b"#12=IFCPROPERTYSINGLEVALUE('Extra',$,IFCLABEL('b'),$);"),
        (20, b"#20=IFCCOMPLEXPROPERTY('Group',$,'Usage',(#10,#12));"),
        (21, b"#21=IFCCOMPLEXPROPERTY('Group',$,'Usage',(#12,#10));"),
        (22, b"#22=IFCCOMPLEXPROPERTY('Group',$,'Usage',(#11,#12));"),
        (23, b"#23=IFCCOMPLEXPROPERTY('Outer',$,'Usage',(#20));"),
        (24, b"#24=IFCCOMPLEXPROPERTY('Outer',$,'Usage',(#22));"),
        (25, b"#25=IFCCOMPLEXPROPERTY('SharedA',$,'Usage',(#20));"),
        (26, b"#26=IFCCOMPLEXPROPERTY('SharedB',$,'Usage',(#20));"),
        (30, b"#30=IFCCOMPLEXPROPERTY('LoopA',$,'Usage',(#31));"),
        (31, b"#31=IFCCOMPLEXPROPERTY('LoopB',$,'Usage',(#30));"),
        (40, b"#40=IFCQUANTITYLENGTH('Len',$,$,1.5,$);"),
        (41, b"#41=IFCQUANTITYLENGTH('Len',$,$,2.5,$);"),
    ];
    let extra: [(u32, &[u8]); 2] = [
        (50, b"#50=IFCPHYSICALCOMPLEXQUANTITY('QGroup',$,(#40),'disc',$,$);"),
        (51, b"#51=IFCPHYSICALCOMPLEXQUANTITY('QGroup',$,(#41),'disc',$,$);"),
    ];
    let members = |id: u32| {
        lines.iter().chain(extra.iter()).find(|(n, _)| *n == id).map(|(_, line)| *line)
    };
    let pset = |list: &str| content_key(format!("#90=IFCPROPERTYSET('g',$,'Pset_C',$,{list});").as_bytes(), &members).unwrap();
    assert_ne!(pset("(#20)"), pset("(#22)"), "edited leaf inside IfcComplexProperty");
    assert_eq!(pset("(#20)"), pset("(#21)"), "IfcComplexProperty HasProperties is a SET");
    assert_ne!(pset("(#23)"), pset("(#24)"), "edited leaf two levels deep");
    assert_eq!(pset("(#25,#26)"), pset("(#26,#25)"), "shared DAG complex child is order-independent");
    assert_eq!(pset("(#30)"), pset("(#30)"), "mutual cycle terminates deterministically");

    let qset = |q: u32| content_key(format!("#91=IFCELEMENTQUANTITY('g',$,'Qto_C',$,$,(#{q}));").as_bytes(), &members).unwrap();
    assert_ne!(qset(50), qset(51), "edited leaf inside IfcPhysicalComplexQuantity");

    // 30-level shared diamond DAG (60 compound records, 2^30 paths): linear time & bounded size,
    // identical DAGs match and an edited leaf at the bottom still changes the key.
    let diamond = |leaf: &str| {
        let mut nodes: Vec<(u32, String)> = Vec::new();
        for level in 0..30u32 {
            let a = 10 + level * 2;
            let b = a + 1;
            let children = if level == 29 { "(#999)".to_owned() } else { format!("(#{},#{})", a + 2, a + 3) };
            nodes.push((a, format!("#{a}=IFCCOMPLEXPROPERTY('A{level}',$,'U',{children});")));
            nodes.push((b, format!("#{b}=IFCCOMPLEXPROPERTY('B{level}',$,'U',{children});")));
        }
        nodes.push((999, format!("#999=IFCPROPERTYSINGLEVALUE('Leaf',$,IFCLABEL('{leaf}'),$);")));
        let lookup = |id: u32| nodes.iter().find(|(n, _)| *n == id).map(|(_, line)| line.as_bytes());
        content_key(b"#1=IFCPROPERTYSET('g',$,'Pset_Dag',$,(#10,#11));", &lookup).unwrap()
    };
    let d1 = diamond("v1");
    assert_eq!(d1, diamond("v1"), "30-level diamond DAG produces a bounded, deterministic key");
    assert_ne!(d1, diamond("v2"), "leaf edit at level 30 of a diamond DAG changes the key");
    assert!(d1.len() < 256, "bounded digest prevents exponential key growth: len={}", d1.len());

    // Depth past MAX_COMPOUND_DEPTH returns None so unverified deep chains stay separate.
    let mut chain: Vec<(u32, String)> = (1..=40u32)
        .map(|n| (n, format!("#{n}=IFCCOMPLEXPROPERTY('L{n}',$,'U',(#{}));", n + 1)))
        .collect();
    chain.push((41, "#41=IFCPROPERTYSINGLEVALUE('Deep',$,IFCLABEL('v'),$);".to_owned()));
    let deep_members = |id: u32| chain.iter().find(|(n, _)| *n == id).map(|(_, line)| line.as_bytes());
    assert_eq!(content_key(b"#92=IFCPROPERTYSET('g',$,'Pset_Deep',$,(#1));", &deep_members), None);
}

#[test]
fn ordered_property_set_definitions_preserve_list_order() {
    let sections: [(u32, &[u8]); 2] = [
        (20, b"#20=IFCSECTIONREINFORCEMENTPROPERTIES(0.,10.,$,$,.NOTDEFINED.,(#99));"),
        (21, b"#21=IFCSECTIONREINFORCEMENTPROPERTIES(10.,20.,$,$,.NOTDEFINED.,(#99));"),
    ];
    let members = |id: u32| sections.iter().find(|(n, _)| *n == id).map(|(_, line)| *line);
    let rdp = |list: &str| {
        content_key(
            format!("#30=IFCREINFORCEMENTDEFINITIONPROPERTIES('g',$,'R',$,'Desc',{list});").as_bytes(),
            &members,
        )
        .unwrap()
    };
    assert_eq!(rdp("(#20,#21)"), rdp("(#20,#21)"));
    assert_ne!(rdp("(#20,#21)"), rdp("(#21,#20)"), "ReinforcementSectionDefinitions is an ordered LIST");
}

#[test]
fn non_finite_reals_return_none_and_root_global_id_is_excluded_for_rooted_records_only() {
    assert_eq!(content_key(b"#7=IFCDOOR('g',$,'D',$,$,$,$,$,1.E400,0.9);", &|_| None), None);
    assert_eq!(content_key(b"#7=IFCDOOR('g',$,'D',$,$,$,$,$,2.E400,0.9);", &|_| None), None);
    assert_eq!(
        key("#6=IFCWALL('g1',$,'Wall',$,$,#9,$,'W-1',.STANDARD.);"),
        key("#6=IFCWALL('g2',$,'Wall',$,$,#9,$,'W-1',.STANDARD.);"),
        "root GlobalId is excluded for IfcRoot subtypes",
    );
    assert_ne!(
        key("#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('v'),$);"),
        key("#20=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('v'),$);"),
        "attribute 0 is preserved for non-rooted records",
    );
}

#[test]
fn depth_limit_on_shared_compound_is_member_order_independent() {
    // #50 has height 1; #1 -> ... -> #32 -> #50 has height 33 (> MAX_COMPOUND_DEPTH = 32);
    // #2 -> ... -> #32 -> #50 has height 32 (exactly at the limit).
    let mut nodes: Vec<(u32, String)> = (1..=31u32)
        .map(|n| (n, format!("#{n}=IFCCOMPLEXPROPERTY('L{n}',$,'U',(#{}));", n + 1)))
        .collect();
    nodes.push((32, "#32=IFCCOMPLEXPROPERTY('L32',$,'U',(#50));".to_owned()));
    nodes.push((50, "#50=IFCCOMPLEXPROPERTY('Shared',$,'U',(#99));".to_owned()));
    nodes.push((99, "#99=IFCPROPERTYSINGLEVALUE('Leaf',$,IFCLABEL('v'),$);".to_owned()));
    let members = |id: u32| nodes.iter().find(|(n, _)| *n == id).map(|(_, line)| line.as_bytes());
    let pset = |list: &str| content_key(format!("#90=IFCPROPERTYSET('g',$,'Pset_Depth',$,{list});").as_bytes(), &members);
    assert_eq!(pset("(#50,#1)"), None, "cached height check rejects depth 33 even when #50 is visited first");
    assert_eq!(pset("(#1,#50)"), None, "uncached walk also rejects depth 33");
    assert!(pset("(#50,#2)").is_some(), "height 32 succeeds when #50 is visited first");
    assert_eq!(pset("(#50,#2)"), pset("(#2,#50)"), "height 32 produces the same key in both member orders");
}

#[test]
fn leaf_unit_height_propagates_for_member_order_independent_depth_checks() {
    // Compound #60 holds a leaf with an explicit SI unit (#50), so #60 has height 2
    // (1 for #60 + 1 for #50). Chain #1 -> ... -> #31 -> #60 reaches total depth 33 (> 32);
    // chain #2 -> ... -> #31 -> #60 reaches total depth 32 (at the limit).
    let mut nodes: Vec<(u32, String)> = (1..=30u32)
        .map(|n| (n, format!("#{n}=IFCCOMPLEXPROPERTY('C{n}',$,'U',(#{}));", n + 1)))
        .collect();
    nodes.push((31, "#31=IFCCOMPLEXPROPERTY('C31',$,'U',(#60));".to_owned()));
    nodes.push((50, "#50=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".to_owned()));
    nodes.push((60, "#60=IFCCOMPLEXPROPERTY('X',$,'U',(#99));".to_owned()));
    nodes.push((99, "#99=IFCPROPERTYSINGLEVALUE('Len',$,IFCLENGTHMEASURE(1.),#50);".to_owned()));
    let members = |id: u32| nodes.iter().find(|(n, _)| *n == id).map(|(_, line)| line.as_bytes());
    let pset = |list: &str| content_key(format!("#90=IFCPROPERTYSET('g',$,'Pset_UnitDepth',$,{list});").as_bytes(), &members);
    assert_eq!(pset("(#60,#1)"), None, "direct-first rejects depth 33 with explicit leaf unit");
    assert_eq!(pset("(#1,#60)"), None, "chain-first also rejects depth 33 with explicit leaf unit");
    assert!(pset("(#60,#2)").is_some(), "depth 32 with explicit leaf unit succeeds");
    assert_eq!(pset("(#60,#2)"), pset("(#2,#60)"), "depth 32 matches in both member orders");

    // Unit-free leaf retains height 0: 31 compounds + #60 = depth 32 succeeds in both orders.
    nodes.last_mut().unwrap().1 = "#99=IFCPROPERTYSINGLEVALUE('Len',$,IFCLENGTHMEASURE(1.),$);".to_owned();
    let members_no_unit = |id: u32| nodes.iter().find(|(n, _)| *n == id).map(|(_, line)| line.as_bytes());
    let pset_no_unit = |list: &str| content_key(format!("#90=IFCPROPERTYSET('g',$,'Pset_UnitDepth',$,{list});").as_bytes(), &members_no_unit);
    assert!(pset_no_unit("(#60,#1)").is_some(), "unit-free leaf retains height 0 at depth 32");
    assert_eq!(pset_no_unit("(#60,#1)"), pset_no_unit("(#1,#60)"));

    // IfcPropertyReferenceValue keys normally when PropertyReference is $, and fails closed on non-$ refs.
    let ref_nodes: [(u32, &[u8]); 3] = [
        (50, b"#50=IFCMATERIAL('Paint',$,$);"),
        (20, b"#20=IFCPROPERTYREFERENCEVALUE('Finish',$,$,$);"),
        (21, b"#21=IFCPROPERTYREFERENCEVALUE('Finish',$,$,#50);"),
    ];
    let ref_lookup = |id: u32| ref_nodes.iter().find(|(n, _)| *n == id).map(|(_, l)| *l);
    assert!(content_key(b"#30=IFCPROPERTYSET('g',$,'P',$,(#20));", &ref_lookup).is_some());
    assert_eq!(content_key(b"#30=IFCPROPERTYSET('g',$,'P',$,(#21));", &ref_lookup), None);
}
