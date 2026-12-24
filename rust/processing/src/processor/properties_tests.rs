// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Tests for `properties.rs`.
//!
//! `IfcRelDefinesByProperties.RelatingPropertyDefinition` is typed
//! `IfcPropertySetDefinitionSelect`, whose `IfcPropertySetDefinitionSet`
//! alternative is a defined `SET [1:?] OF IfcPropertySetDefinition` —
//! schema-legally written inline in STEP as `(#20,#22)` rather than a single
//! `#id`. `collect_rel_defines_by_properties_link` used to read that slot
//! with `get_ref`, which recognises only a bare reference and returns `None`
//! for the grouped form, so the `?` silently dropped the WHOLE relationship —
//! every related space/zone lost every property/quantity set in the group.
//! This is the same root cause as issue #4772 / PR #4773
//! (`rust/processing/src/data_model/relationships.rs::extract_relationship`),
//! an independent second site in `rust/processing`.

use super::*;
use ifc_lite_core::{build_entity_index, EntityDecoder};

/// Mirrors the repro shape from the issue: a single `IfcRelDefinesByProperties`
/// whose `RelatingPropertyDefinition` groups two property-set definitions.
fn grouped_rel_defines_content() -> &'static [u8] {
    b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
      #20=IFCPROPERTYSET('gid1',$,'Pset_A',$,(#30));\n\
      #22=IFCELEMENTQUANTITY('gid2',$,'Qto_B',$,$,(#31));\n\
      #40=IFCRELDEFINESBYPROPERTIES('gid3',$,$,$,(#50),(#20,#22));\n\
      ENDSEC;\nEND-ISO-10303-21;\n"
}

#[test]
fn collects_both_property_sets_from_a_grouped_relating_property_definition() {
    let content = grouped_rel_defines_content();
    let index = build_entity_index(content);
    let mut decoder = EntityDecoder::with_index(content, index);

    let rel_defines = decoder
        .decode_by_id(40)
        .expect("IFCRELDEFINESBYPROPERTIES #40 should decode");

    let link = collect_rel_defines_by_properties_link(&rel_defines)
        .expect("a grouped RelatingPropertyDefinition must not be silently dropped");

    assert_eq!(
        link.property_set_ids,
        vec![20, 22],
        "both entries of the grouped IfcPropertySetDefinitionSet must be collected, \
         not just the first (or none, if get_ref alone returned None for the list)"
    );
    assert_eq!(link.related_object_ids, vec![50]);
}

/// EXPORT-DATA-1 (#7681): ISO 10303-21 writes a defined type inside a SELECT
/// as a typed parameter, so the `IfcPropertySetDefinitionSet` alternative is
/// also spelled `IFCPROPERTYSETDEFINITIONSET((#20,#22))`. `get_refs` saw only
/// the bare-list spelling, so that one dropped the whole relationship here too.
#[test]
fn collects_both_property_sets_from_a_typed_property_set_definition_set() {
    let content = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
        #20=IFCPROPERTYSET('gid1',$,'Pset_A',$,(#30));\n\
        #22=IFCELEMENTQUANTITY('gid2',$,'Qto_B',$,$,(#31));\n\
        #40=IFCRELDEFINESBYPROPERTIES('gid3',$,$,$,(#50),IFCPROPERTYSETDEFINITIONSET((#20,#22)));\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let index = build_entity_index(content);
    let mut decoder = EntityDecoder::with_index(content, index);
    let rel_defines = decoder.decode_by_id(40).expect("#40 decodes");
    let link = collect_rel_defines_by_properties_link(&rel_defines)
        .expect("a typed IfcPropertySetDefinitionSet must not drop the relationship");
    assert_eq!(link.property_set_ids, vec![20, 22]);
    assert_eq!(link.related_object_ids, vec![50]);
}

/// The ordinary, non-grouped shape must still work unchanged.
#[test]
fn collects_a_single_bare_relating_property_definition() {
    let content = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
        #20=IFCPROPERTYSET('gid1',$,'Pset_A',$,(#30));\n\
        #40=IFCRELDEFINESBYPROPERTIES('gid3',$,$,$,(#50),#20);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let index = build_entity_index(content);
    let mut decoder = EntityDecoder::with_index(content, index);

    let rel_defines = decoder
        .decode_by_id(40)
        .expect("IFCRELDEFINESBYPROPERTIES #40 should decode");

    let link = collect_rel_defines_by_properties_link(&rel_defines)
        .expect("a bare RelatingPropertyDefinition must still resolve");

    assert_eq!(link.property_set_ids, vec![20]);
    assert_eq!(link.related_object_ids, vec![50]);
}

#[test]
fn lazy_resolution_applies_every_grouped_property_set() {
    let content = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
        #30=IFCPROPERTYSINGLEVALUE('PropA',$,IFCLABEL('value-a'),$);\n\
        #31=IFCPROPERTYSINGLEVALUE('PropB',$,IFCLABEL('value-b'),$);\n\
        #20=IFCPROPERTYSET('gid1',$,'Pset_A',$,(#30));\n\
        #22=IFCPROPERTYSET('gid2',$,'Pset_B',$,(#31));\n\
        #40=IFCRELDEFINESBYPROPERTIES('gid3',$,$,$,(#50),(#20,#22));\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let index = build_entity_index(content);
    let spans = [index[&40]];
    let decoder = EntityDecoder::with_index(content, index);
    let mut jobs = [EntityJob::new(50, IfcType::IfcSpace, 0, 0)];

    resolve_space_zone_properties_lazy(&mut jobs, content, &decoder, &spans);

    let properties = jobs[0]
        .space_zone_properties
        .as_ref()
        .expect("lazy resolution should retain both grouped property sets");
    assert_eq!(
        properties.get("Pset_A.PropA").map(String::as_str),
        Some("value-a")
    );
    assert_eq!(
        properties.get("Pset_B.PropB").map(String::as_str),
        Some("value-b")
    );
}

/// CORE-4 (#7776): a list of two strings is both its members, not the second
/// one. `IfcPerson.MiddleNames ('Anne','Marie')` read as `Marie`.
#[test]
fn a_two_string_list_joins_both_members_core_4_7776() {
    let s = |text: &str| AttributeValue::String(text.to_owned());
    let pair = AttributeValue::List(vec![s("Anne"), s("Marie")]);
    assert_eq!(attribute_value_to_string(&pair).as_deref(), Some("Anne; Marie"));
    let typed = AttributeValue::Typed { name: "IFCLABEL".into(), value: Box::new(s("Marie")) };
    assert_eq!(attribute_value_to_string(&typed).as_deref(), Some("Marie"));
}

/// `IfcPropertyBoundedValue` is [Name, Description, UpperBoundValue,
/// LowerBoundValue, Unit] in IFC2X3, with SetPointValue appended in IFC4, and
/// `IfcPropertyReferenceValue` is [Name, Description, UsageName,
/// PropertyReference]. The space/zone display map wrote the range as
/// upper..lower and the reference as its UsageName; its twins
/// (`data_model/properties.rs`, `packages/parser/src/property-value-parser.ts`)
/// put the lower bound first and label the reference by the referenced
/// object's Name, else `#id` (#5475). Found reviewing #13738. Driven through
/// the strict-reals scan decoder the processor really uses, so reading a
/// named target that holds an unrepresentable REAL must not refuse it.
#[test]
fn space_zone_bounded_range_reads_lower_first_and_reference_reads_its_label() {
    let content: &[u8] = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
      #1=IFCPROPERTYBOUNDEDVALUE('Temp',$,IFCREAL(30.),IFCREAL(10.),$,$);\n\
      #2=IFCPROPERTYBOUNDEDVALUE('UpperOnly',$,IFCREAL(30.),$,$,$);\n\
      #3=IFCPROPERTYBOUNDEDVALUE('LowerOnly',$,$,IFCREAL(10.),$,$);\n\
      #4=IFCPROPERTYREFERENCEVALUE('Ref',$,'Usage',#30);\n\
      #5=IFCPROPERTYREFERENCEVALUE('Unnamed',$,'Usage',#31);\n\
      #6=IFCPROPERTYREFERENCEVALUE('NoTarget',$,'Usage',$);\n\
      #7=IFCPROPERTYREFERENCEVALUE('Layer',$,'Usage',#32);\n\
      #20=IFCPROPERTYSET('gid1',$,'Pset_T',$,(#1,#2,#3,#4,#5,#6,#7));\n\
      #30=IFCMATERIAL('Oak',$,$);\n\
      #31=IFCCARTESIANPOINT((0.,0.,0.));\n\
      #32=IFCMATERIALLAYER(#30,1.E400,$,'Core',$,$,$);\n\
      #40=IFCRELDEFINESBYPROPERTIES('gid2',$,$,$,(#50),#20);\n\
      ENDSEC;\nEND-ISO-10303-21;\n";
    let index = build_entity_index(content);
    let rel_defines_spans = [index[&40]];
    let decoder = EntityDecoder::with_index(content, index).with_strict_reals();
    let mut jobs = vec![EntityJob::new(50, IfcType::IfcSpace, 0, 0)];

    resolve_space_zone_properties_lazy(&mut jobs, content, &decoder, &rel_defines_spans);

    // Each property lands under its bare name and its `Pset_T.` scoped name.
    let expected: BTreeMap<String, String> = [
        ("Temp", "10..30"),
        ("UpperOnly", "30"),
        ("LowerOnly", "10"),
        ("Ref", "Oak"),
        ("Unnamed", "#31"),
        ("Layer", "Core"),
    ]
    .into_iter()
    .flat_map(|(k, v)| {
        [
            (k.to_owned(), v.to_owned()),
            (format!("Pset_T.{k}"), v.to_owned()),
        ]
    })
    .collect();
    assert_eq!(
        jobs[0].space_zone_properties.as_ref(),
        Some(&expected),
        "lower-first ranges, reference labels, and the $ reference dropped"
    );
    assert!(
        decoder.refused_record_ids().is_empty(),
        "a reference target is read losslessly"
    );
}

// #13374: malformed records must not turn Name/Description into references
// or a nominal value into a fabricated property name. Each malformed row has
// all the other inputs needed for the old fallback to succeed.
#[test]
fn ignore_misplaced_property_fields_13374() {
    let content = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
        #1=IFCPROPERTYSINGLEVALUE($,$,IFCLABEL('East'),$);\n\
        #2=IFCPROPERTYSINGLEVALUE('Side',$,IFCLABEL('East'),$);\n\
        #20=IFCPROPERTYSET('short',$,(#2));\n\
        #21=IFCPROPERTYSET('ok',$,'Pset_A',$,(#1,#2));\n\
        #40=IFCRELDEFINESBYPROPERTIES('bad1',$,$,#21,(#50),$);\n\
        #41=IFCRELDEFINESBYPROPERTIES('bad2',$,(#50),$,$,#21);\n\
        #42=IFCRELDEFINESBYPROPERTIES('ok',$,$,$,(#50),#21);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let index = build_entity_index(content);
    let spans = [index[&42]];
    let mut decoder = EntityDecoder::with_index(content, index);
    let set = decoder.decode_by_id(20).unwrap();
    assert!(collect_property_set_definition(&set).is_none());
    for id in [40, 41] {
        let rel = decoder.decode_by_id(id).unwrap();
        assert!(collect_rel_defines_by_properties_link(&rel).is_none(), "#{id}");
    }
    let mut jobs = [EntityJob::new(50, IfcType::IfcSpace, 0, 0)];
    resolve_space_zone_properties_lazy(&mut jobs, content, &decoder, &spans);
    let expected = BTreeMap::from([
        ("Side".to_owned(), "East".to_owned()),
        ("Pset_A.Side".to_owned(), "East".to_owned()),
    ]);
    assert_eq!(jobs[0].space_zone_properties.as_ref(), Some(&expected));
}

/// #14048: one link relating a space and a wall gives the space its
/// properties and leaves the wall without any. A malformed file that reuses
/// the space's express id for a wall yields two jobs with id 50; only the
/// space job may take the map, not the wall that shares its id.
#[test]
fn only_space_zone_jobs_take_properties_from_a_mixed_link_14048() {
    let content = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
        #1=IFCPROPERTYSINGLEVALUE('Side',$,IFCLABEL('East'),$);\n\
        #20=IFCPROPERTYSET('gid1',$,'Pset_A',$,(#1));\n\
        #40=IFCRELDEFINESBYPROPERTIES('gid2',$,$,$,(#50,#51),#20);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let index = build_entity_index(content);
    let spans = [index[&40]];
    let decoder = EntityDecoder::with_index(content, index);
    let mut jobs = [
        EntityJob::new(50, IfcType::IfcSpace, 0, 0),
        EntityJob::new(51, IfcType::IfcWall, 0, 0),
        EntityJob::new(50, IfcType::IfcWall, 0, 0),
    ];

    resolve_space_zone_properties_lazy(&mut jobs, content, &decoder, &spans);

    let expected = BTreeMap::from([
        ("Side".to_owned(), "East".to_owned()),
        ("Pset_A.Side".to_owned(), "East".to_owned()),
    ]);
    assert_eq!(jobs[0].space_zone_properties.as_ref(), Some(&expected));
    assert_eq!(jobs[1].space_zone_properties, None, "a wall on a mixed link");
    assert_eq!(jobs[2].space_zone_properties, None, "a wall reusing the space's id");
}

/// The decoder outlives the property lookup by the whole geometry pass, so the
/// sets and atoms read here must not stay in it: on a large model they add up.
/// An entity edited in memory is still read as edited, not as the file has it.
#[test]
fn property_reads_retain_nothing_and_respect_an_edited_atom() {
    let content = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
        #1=IFCPROPERTYSINGLEVALUE('Side',$,IFCLABEL('East'),$);\n\
        #2=IFCPROPERTYSINGLEVALUE('Floor',$,IFCLABEL('Oak'),$);\n\
        #20=IFCPROPERTYSET('gid1',$,'Pset_A',$,(#1,#2));\n\
        #40=IFCRELDEFINESBYPROPERTIES('gid2',$,$,$,(#50),#20);\n\
        #41=IFCRELDEFINESBYPROPERTIES('gid3',$,$,$,(#51),#20);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let index = build_entity_index(content);
    let spans = [index[&40], index[&41]];
    let mut decoder = EntityDecoder::with_index(content, index);
    let edited: &[u8] = b"#1=IFCPROPERTYSINGLEVALUE('Side',$,IFCLABEL('West'),$);";
    let edited = EntityDecoder::new(edited).decode_at_uncached(0, edited.len()).unwrap();
    decoder.inject_shared_cache(&FxHashMap::from_iter([(1, std::sync::Arc::new(edited))]));
    let mut jobs = [EntityJob::new(50, IfcType::IfcSpace, 0, 0)];

    resolve_space_zone_properties_lazy(&mut jobs, content, &decoder, &spans);

    let properties = jobs[0].space_zone_properties.as_ref().expect("the space has a set");
    assert_eq!(properties.get("Side").map(String::as_str), Some("West"));
    assert_eq!(properties.get("Floor").map(String::as_str), Some("Oak"));
    assert_eq!(decoder.cache_size(), 1, "only the injected edit");
}
