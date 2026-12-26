// SPDX-License-Identifier: MPL-2.0
use std::collections::HashSet;

use crate::plan::index::FileIndex;
use super::resolve_deletes;
use crate::plan::test_fixtures::{gid, project_aggregates_one_building, wall_with_own_pset};

#[path = "delete/unhost_tests.rs"]
mod unhost;

#[test]
fn deleting_a_wall_removes_its_unshared_pset_via_the_rel() {
    for schema in ["IFC2X3", "IFC4", "IFC4X3"] {
        let content = wall_with_own_pset(schema);
        let index = FileIndex::complete(&content);
        let requested: HashSet<u32> = [10].into_iter().collect();
        let result = resolve_deletes(&index, schema, &requested, &[], &HashSet::new(), &HashSet::new());

        assert!(result.removed.contains(&10), "{schema}: the wall itself");
        // The rel's RelatedObjects held only #10: emptying it takes the rel
        // out (mandatory SET), which then leaves the pset with no referrer.
        assert!(result.removed.contains(&32), "{schema}: the now-empty rel");
        assert!(result.removed.contains(&31), "{schema}: the pset, unreachable once the rel is gone");
        assert!(result.removed.contains(&30), "{schema}: the property, unreachable once the pset is gone");
        // Everything upstream of the wall (project, units, context) survives.
        assert!(!result.removed.contains(&1), "{schema}: the project root is protected");
        assert!(!result.removed.contains(&50), "{schema}: the unit assignment is untouched");
    }
}

#[test]
fn deleting_one_of_two_walls_sharing_a_pset_keeps_the_pset_and_shrinks_the_rel() {
    use crate::plan::test_fixtures::two_walls_sharing_a_pset;
    let schema = "IFC4";
    let content = two_walls_sharing_a_pset(schema);
    let index = FileIndex::complete(&content);
    let requested: HashSet<u32> = [10].into_iter().collect();
    let result = resolve_deletes(&index, schema, &requested, &[], &HashSet::new(), &HashSet::new());

    assert!(result.removed.contains(&10));
    assert!(!result.removed.contains(&32), "the rel survives: it still relates #11");
    assert!(!result.removed.contains(&31), "the shared pset survives");
    assert!(!result.removed.contains(&30), "the shared property survives");
    let stripped = result.stripped.get(&(32, 4)).expect("RelatedObjects was rewritten");
    assert_eq!(stripped, &[10].into_iter().collect());
}

#[test]
fn deleting_the_aggregated_building_drops_the_now_empty_aggregation() {
    let schema = "IFC4";
    let content = project_aggregates_one_building(schema);
    let index = FileIndex::complete(&content);
    let requested: HashSet<u32> = [60].into_iter().collect();
    let result = resolve_deletes(&index, schema, &requested, &[], &HashSet::new(), &HashSet::new());

    assert!(result.removed.contains(&60));
    assert!(result.removed.contains(&61), "RelatedObjects would go empty, so the rel goes too");
    assert!(!result.removed.contains(&1), "the project is a protected root, not merely unreferenced");
}

/// Fail the guard on purpose: an entity type this rule does not recognise as
/// carrying a mandatory members set survives with an EMPTY list rather than
/// being cascaded, proving `is_mandatory_members_attr` is doing real work and
/// not defaulting to "always cascade".
#[test]
fn a_non_rel_list_attribute_is_stripped_but_never_cascades() {
    // IfcUnitAssignment.Units is a list on a non-IFCREL entity: deleting its
    // one member must strip it from the list, never remove the assignment.
    let schema = "IFC4";
    let content = wall_with_own_pset(schema);
    let index = FileIndex::complete(&content);
    let requested: HashSet<u32> = [51].into_iter().collect();
    let result = resolve_deletes(&index, schema, &requested, &[], &HashSet::new(), &HashSet::new());

    assert!(result.removed.contains(&51));
    assert!(!result.removed.contains(&50), "IfcUnitAssignment is not an IFCREL* entity, so it never cascades");
    let stripped = result.stripped.get(&(50, 0)).expect("Units was rewritten");
    assert_eq!(stripped, &[51].into_iter().collect());
}

#[test]
fn deleting_the_only_covering_drops_the_now_empty_covers_relationship() {
    use crate::plan::test_fixtures::wall_with_one_covering;
    for schema in ["IFC2X3", "IFC4", "IFC4X3"] {
        let content = wall_with_one_covering(schema);
        let index = FileIndex::complete(&content);
        let requested: HashSet<u32> = [12].into_iter().collect();
        let result = resolve_deletes(&index, schema, &requested, &[], &HashSet::new(), &HashSet::new());
        assert!(result.removed.contains(&13), "{schema}: RelatedCoverings is SET [1:?], so the rel goes");
    }
}

/// A presentation layer's `AssignedItems` is `SET [1:?]`: stripping its last
/// entry takes the layer out rather than writing `()`. One that keeps an
/// entry is rewritten.
#[test]
fn a_layer_whose_last_item_is_stripped_goes() {
    use crate::plan::test_fixtures::products_with_geometry;
    for schema in ["IFC2X3", "IFC4", "IFC4X3"] {
        let content = products_with_geometry(schema);
        let index = FileIndex::complete(&content);
        let idx = crate::plan::attrs::attribute_index(schema, "IFCPRESENTATIONLAYERASSIGNMENT", "AssignedItems").unwrap();
        let detach = [(83, idx, 62), (80, idx, 62)];
        let result = resolve_deletes(&index, schema, &HashSet::new(), &detach, &HashSet::new(), &HashSet::new());
        assert!(result.removed.contains(&83), "{schema}: the emptied layer");
        assert!(!result.removed.contains(&80), "{schema}: the layer with items left");
        assert_eq!(result.stripped.get(&(80, idx)), Some(&[62].into_iter().collect()), "{schema}");
    }
}

/// Delete cascade of the export plan (#8078): deleting a host takes the
/// relationships that needed it and the records only it used, but no object or type the plan did not name: the nested
/// port and the type stay, and so does the host placement the port is
/// placed relative to.
#[test]
fn deleting_a_host_keeps_its_port_and_type_and_prunes_only_its_own_records() {
    use crate::plan::test_fixtures::host_with_port_type_and_body;
    for schema in ["IFC2X3", "IFC4", "IFC4X3"] {
        let content = host_with_port_type_and_body(schema);
        let index = FileIndex::complete(&content);
        let requested: HashSet<u32> = [10].into_iter().collect();
        let result = resolve_deletes(&index, schema, &requested, &[], &HashSet::new(), &HashSet::new());

        for id in [14, 15, 16, 17, 20, 21, 22] {
            assert!(!result.removed.contains(&id), "{schema}: the port and its placement chain stay (#{id})");
        }
        for id in [40, 41, 42] {
            assert!(!result.removed.contains(&id), "{schema}: the type with no occurrence left stays declared (#{id})");
        }
        for id in [11, 30, 31, 32] {
            assert!(!result.removed.contains(&id), "{schema}: the survivor and its shared set stay (#{id})");
        }
        assert_eq!(result.stripped.get(&(32, 4)), Some(&[10].into_iter().collect()), "{schema}: the shared rel only loses #10");
        for id in [18, 43, 35] {
            assert!(result.removed.contains(&id), "{schema}: a relationship that needed the host goes (#{id})");
        }
        if index.contains(19) {
            assert!(result.removed.contains(&19), "{schema}: the port connection names the host");
        }
        for id in [33, 34, 60, 61, 62, 63, 64, 65, 66] {
            assert!(result.removed.contains(&id), "{schema}: a record only the host used is pruned (#{id})");
        }
        // IFC requires an opening to void exactly one element: it goes even
        // though its own property set still names it.
        for id in [70, 71, 72, 73, 74, 75, 76, 77] {
            assert!(result.removed.contains(&id), "{schema}: the host's opening goes with it (#{id})");
        }
    }
}

/// The O(1) list strip that made bulk deletes linear (#8078's cascade): a
/// list stripped many times empties exactly once, at its last member, and
/// a member listed twice is stripped by one deletion.
#[test]
fn a_long_shared_list_is_stripped_entry_by_entry_and_cascades_only_when_empty() {
    use crate::plan::test_fixtures::two_walls_sharing_a_pset;
    for schema in ["IFC2X3", "IFC4", "IFC4X3"] {
        let content = String::from_utf8(two_walls_sharing_a_pset(schema)).unwrap().replace("(#10,#11)", "(#10,#11,#10)");
        let index = FileIndex::complete(content.as_bytes());
        let one: HashSet<u32> = [10].into_iter().collect();
        let result = resolve_deletes(&index, schema, &one, &[], &HashSet::new(), &HashSet::new());
        assert!(!result.removed.contains(&32), "{schema}: #11 is still related");
        assert_eq!(result.stripped.get(&(32, 4)), Some(&[10].into_iter().collect()), "{schema}: both #10 entries, one strip");
        let both: HashSet<u32> = [10, 11].into_iter().collect();
        let result = resolve_deletes(&index, schema, &both, &[], &HashSet::new(), &HashSet::new());
        assert!(result.removed.contains(&32), "{schema}: nothing left to relate");
        assert!(result.removed.contains(&31), "{schema}: the set only the two walls used");
    }
}

/// Delete cascade of the export plan (#8078): an opening goes with its host
/// or its voids relationship, but not while a second host it (wrongly) also
/// voids survives.
#[test]
fn an_opening_goes_once_nothing_it_voids_is_left() {
    use crate::plan::test_fixtures::host_with_port_type_and_body;
    for schema in ["IFC2X3", "IFC4", "IFC4X3"] {
        let content = host_with_port_type_and_body(schema);
        let index = FileIndex::complete(&content);
        let rel_only: HashSet<u32> = [71].into_iter().collect();
        let result = resolve_deletes(&index, schema, &rel_only, &[], &HashSet::new(), &HashSet::new());
        assert!(result.removed.contains(&70), "{schema}: an opening voiding nothing goes with its relationship");

        let text = String::from_utf8(content.clone()).unwrap();
        let line71 = text.lines().find(|l| l.starts_with("#71=")).unwrap();
        let line78 = line71.replacen("#71=", "#78=", 1).replace("#10,#70", "#11,#70").replace(&gid(71), &gid(78));
        let two_hosts = text.replacen("ENDSEC;\nEND-ISO", &format!("{line78}\nENDSEC;\nEND-ISO"), 1);
        let index = FileIndex::complete(two_hosts.as_bytes());
        let host: HashSet<u32> = [10].into_iter().collect();
        let result = resolve_deletes(&index, schema, &host, &[], &HashSet::new(), &HashSet::new());
        assert!(result.removed.contains(&71), "{schema}: the deleted host's voids relationship goes");
        assert!(!result.removed.contains(&70), "{schema}: the opening still voids #11");
        assert!(!result.removed.contains(&78), "{schema}: and #11 keeps it");
        let both: HashSet<u32> = [10, 11].into_iter().collect();
        let result = resolve_deletes(&index, schema, &both, &[], &HashSet::new(), &HashSet::new());
        assert!(result.removed.contains(&70), "{schema}: no host left");
        // #71 is asked first, while #78 still stands; #78 only goes a round
        // later (#23 takes #11 through its placement, #11 takes #78). The
        // last relationship to go decides.
        let rel_then_cascade: HashSet<u32> = [71, 23].into_iter().collect();
        let result = resolve_deletes(&index, schema, &rel_then_cascade, &[], &HashSet::new(), &HashSet::new());
        assert!(result.removed.contains(&11) && result.removed.contains(&78), "{schema}: the cascade reaches #78");
        assert!(result.removed.contains(&70), "{schema}: and the opening goes with it");
        // Deleting a host's body takes the host through its Representation.
        let body: HashSet<u32> = [60].into_iter().collect();
        assert!(resolve_deletes(&index, schema, &body, &[], &HashSet::new(), &HashSet::new()).removed.contains(&10), "{schema}");
    }
}

/// A target `prunable` never prunes is not counted: a count collects the
/// target's whole forward closure, for an answer the cascade cannot use.
#[test]
fn a_kept_type_or_port_is_never_counted() {
    use crate::plan::test_fixtures::host_with_port_type_and_body;
    let mut ports = 0;
    for schema in ["IFC2X3", "IFC4", "IFC4X3"] {
        let content = host_with_port_type_and_body(schema);
        let mut index = FileIndex::scan(&content, &Default::default());
        let requested: HashSet<u32> = [10].into_iter().collect();
        let mut result = resolve_deletes(&index, schema, &requested, &[], &HashSet::new(), &HashSet::new());
        while index.collect_missing_referrers() {
            result = resolve_deletes(&index, schema, &requested, &[], &HashSet::new(), &HashSet::new());
        }
        assert!(result.removed.contains(&43) && !result.removed.contains(&40), "{schema}: the type stays");
        assert!(!index.referrers.knows(40), "{schema}: the type is not counted");
        if index.contains(19) {
            assert!(result.removed.contains(&19) && !result.removed.contains(&14), "{schema}: the port stays");
            assert!(!index.referrers.knows(14), "{schema}: the port is not counted");
            ports += 1;
        }
    }
    assert!(ports > 0, "some schema's fixture connects the port");
}

/// [`two_walls_sharing_a_pset`](crate::plan::test_fixtures::two_walls_sharing_a_pset)
/// in IFC4X3 with two surface features on `#10` through one
/// `IfcRelAdheresToElement` (`#72`): `#70`, placed at `#73`..`#75` relative to
/// the host, and `#71`. With `second_host`, `#70` also adheres to `#11`
/// through `#78`, which IFC does not allow but a file can hold.
fn host_with_surface_features(second_host: bool) -> Vec<u8> {
    use crate::plan::attrs::build_record;
    const SCHEMA: &str = "IFC4X3";
    let guid = |id| format!("'{}'", gid(id));
    let feature = |id, placement: &str| build_record(SCHEMA, id, "IFCSURFACEFEATURE", &[("GlobalId", guid(id)), ("Name", format!("'Marking {id}'")), ("ObjectPlacement", placement.into())]);
    let adheres = |id, host: &str, features: &str| {
        build_record(SCHEMA, id, "IFCRELADHERESTOELEMENT", &[("GlobalId", guid(id)), ("RelatingElement", host.into()), ("RelatedSurfaceFeatures", features.into())])
    };
    let mut records = vec![
        feature(70, "#73"),
        feature(71, "$"),
        adheres(72, "#10", "(#70,#71)"),
        "#73=IFCLOCALPLACEMENT(#20,#74);\n#74=IFCAXIS2PLACEMENT3D(#75,$,$);\n#75=IFCCARTESIANPOINT((0.2,0.,0.));".into(),
    ];
    if second_host {
        records.push(adheres(78, "#11", "(#70)"));
    }
    String::from_utf8(crate::plan::test_fixtures::two_walls_sharing_a_pset(SCHEMA))
        .unwrap()
        .replacen("ENDSEC;\nEND-ISO", &format!("{}\nENDSEC;\nEND-ISO", records.join("\n")), 1)
        .into_bytes()
}

fn ids(ids: &[u32]) -> HashSet<u32> {
    ids.iter().copied().collect()
}

/// #14626: IFC4X3 requires a surface feature to adhere to exactly one
/// element, so every feature of the SET goes with the host, or with the
/// relationship itself.
#[test]
fn surface_features_go_with_the_host_they_adhere_to() {
    let content = host_with_surface_features(false);
    let index = FileIndex::complete(&content);
    let result = resolve_deletes(&index, "IFC4X3", &ids(&[10]), &[], &HashSet::new(), &HashSet::new());
    for id in [72, 70, 71, 73, 74, 75] {
        assert!(result.removed.contains(&id), "#{id} goes with the host");
    }
    assert_eq!(result.unhosted, ids(&[70, 71]));
    assert!(!result.removed.contains(&11), "the other wall stays");

    let result = resolve_deletes(&index, "IFC4X3", &ids(&[72]), &[], &HashSet::new(), &HashSet::new());
    assert_eq!(result.unhosted, ids(&[70, 71]), "features of a deleted relationship");
    assert!(!result.removed.contains(&10), "the host stays");

    // An Add that names a feature needs it.
    let result = resolve_deletes(&index, "IFC4X3", &ids(&[10]), &[], &HashSet::new(), &ids(&[70]));
    assert!(!result.removed.contains(&70) && result.removed.contains(&71));
    assert_eq!(result.unhosted, ids(&[71]));
}

#[test]
fn a_surface_feature_stays_while_another_host_has_it() {
    let content = host_with_surface_features(true);
    let index = FileIndex::complete(&content);
    let result = resolve_deletes(&index, "IFC4X3", &ids(&[10]), &[], &HashSet::new(), &HashSet::new());
    assert!(result.removed.contains(&72) && result.removed.contains(&71));
    assert!(!result.removed.contains(&70) && !result.removed.contains(&78), "#70 still adheres to #11");

    let result = resolve_deletes(&index, "IFC4X3", &ids(&[10, 11]), &[], &HashSet::new(), &HashSet::new());
    assert_eq!(result.unhosted, ids(&[70, 71]), "no host left");
}

/// Deleting one feature leaves the relationship to the others.
#[test]
fn deleting_one_surface_feature_keeps_the_others_on_the_host() {
    let content = host_with_surface_features(false);
    let index = FileIndex::complete(&content);
    let result = resolve_deletes(&index, "IFC4X3", &ids(&[70]), &[], &HashSet::new(), &HashSet::new());
    assert!(!result.removed.contains(&10) && !result.removed.contains(&71) && !result.removed.contains(&72));
    assert_eq!(result.stripped.get(&(72, 5)), Some(&ids(&[70])));
}

/// A feature taken out of a relationship that survives has lost its host as
/// much as one whose relationship went, unless another host has it.
#[test]
fn a_surface_feature_detached_from_a_surviving_relationship_goes() {
    let content = host_with_surface_features(false);
    let index = FileIndex::complete(&content);
    let result = resolve_deletes(&index, "IFC4X3", &HashSet::new(), &[(72, 5, 70)], &HashSet::new(), &HashSet::new());
    assert!(!result.removed.contains(&72) && !result.removed.contains(&71), "#71 still adheres to #10");
    assert_eq!(result.stripped.get(&(72, 5)), Some(&ids(&[70])));
    assert_eq!(result.unhosted, ids(&[70]));
    assert!(result.removed.contains(&70) && result.removed.contains(&73), "the feature and its placement");

    let content = host_with_surface_features(true);
    let index = FileIndex::complete(&content);
    let result = resolve_deletes(&index, "IFC4X3", &HashSet::new(), &[(72, 5, 70)], &HashSet::new(), &HashSet::new());
    assert!(!result.removed.contains(&70), "#70 still adheres to #11");
    // The relationship it was detached from no longer counts as a host.
    let result = resolve_deletes(&index, "IFC4X3", &ids(&[11]), &[(72, 5, 70)], &HashSet::new(), &HashSet::new());
    assert!(!result.removed.contains(&72) && !result.removed.contains(&71));
    assert_eq!(result.unhosted, ids(&[70]));
}

/// The relationship is new in IFC4X3; IFC4 has the feature without it. An
/// IFC4 file that holds one anyway is treated as before: the record goes,
/// the features stay.
#[test]
fn ifc4_without_the_adheres_relationship_keeps_the_features() {
    let content = host_with_surface_features(false);
    let index = FileIndex::complete(&content);
    let result = resolve_deletes(&index, "IFC4", &ids(&[10]), &[], &HashSet::new(), &HashSet::new());
    assert!(result.removed.contains(&72), "it names the deleted host");
    assert!(!result.removed.contains(&70) && !result.removed.contains(&71));
    assert!(result.unhosted.is_empty());
}

/// The whole plan, which collects referrers pass by pass: the written file
/// holds neither feature nor a reference to one, and the report says why.
#[test]
fn a_plan_that_deletes_a_host_writes_no_hostless_surface_feature() {
    use crate::plan::types::{Disposition, ExportPlan, ObjectRef};
    use crate::plan::{execute, RemovalReason};
    let content = host_with_surface_features(false);
    let plan = ExportPlan::new(vec![(ObjectRef::Id(10), Disposition::Delete), (ObjectRef::Id(70), Disposition::Preserve)]);
    let mut out = Vec::new();
    let report = execute(&content, &plan, &mut out).expect("execute");
    let text = String::from_utf8(out).unwrap();
    assert!(!text.contains("IFCSURFACEFEATURE") && !text.contains("IFCRELADHERESTOELEMENT"), "{text}");
    for id in [70, 71] {
        let reason = report.removed.iter().find(|r| r.express_id == id).map(|r| r.reason);
        assert_eq!(reason, Some(RemovalReason::Unhosted), "#{id}");
    }
    let refusal = report.refusals.iter().find(|r| r.object == ObjectRef::Id(70)).expect("the Preserve is refused");
    assert!(refusal.reason.contains("surface feature has no host relationship left"), "{}", refusal.reason);
}
