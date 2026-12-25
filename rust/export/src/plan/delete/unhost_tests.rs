// SPDX-License-Identifier: MPL-2.0
//! #15055: a relationship that ties a feature to its host can name a record
//! that is no feature. Such a file is malformed; the record is still the
//! user's, and only the relationship goes.
use std::collections::HashSet;

use super::super::{resolve_deletes, DeleteResult};
use crate::plan::attrs::build_record;
use crate::plan::index::FileIndex;
use crate::plan::test_fixtures::{gid, two_walls_sharing_a_pset};

const HOST: u32 = 10;
const OTHER_WALL: u32 = 11;
const FEATURE: u32 = 70;
const REL: u32 = 72;
/// A point nothing else names, and one that the placement of `#10` uses.
const LOOSE_POINT: u32 = 80;
const PLACEMENT_POINT: u32 = 22;
const HOST_RELATIONSHIPS: [&str; 3] = ["IFCRELVOIDSELEMENT", "IFCRELPROJECTSELEMENT", "IFCRELADHERESTOELEMENT"];

/// The wall `#10` hosts, through one `rel_type`, the records `named`; `#70`
/// is a feature of the class that belongs there. `None` where `schema` does
/// not declare the relationship.
fn host_with(schema: &str, rel_type: &str, named: &str) -> Option<Vec<u8>> {
    ifc_lite_core::attribute_names_for_schema(schema, rel_type)?;
    let (host_attr, feature_attr, class) = match rel_type {
        "IFCRELVOIDSELEMENT" => ("RelatingBuildingElement", "RelatedOpeningElement", "IFCOPENINGELEMENT"),
        "IFCRELPROJECTSELEMENT" => ("RelatingElement", "RelatedFeatureElement", "IFCPROJECTIONELEMENT"),
        "IFCRELADHERESTOELEMENT" => ("RelatingElement", "RelatedSurfaceFeatures", "IFCSURFACEFEATURE"),
        other => panic!("no fixture for {other}"),
    };
    let guid = |id| format!("'{}'", gid(id));
    let feature = build_record(schema, FEATURE, class, &[("GlobalId", guid(FEATURE))]);
    let rel = build_record(schema, REL, rel_type, &[("GlobalId", guid(REL)), (host_attr, format!("#{HOST}")), (feature_attr, named.into())]);
    let content = String::from_utf8(two_walls_sharing_a_pset(schema)).unwrap();
    Some(content.replacen("ENDSEC;\nEND-ISO", &format!("{feature}\n{rel}\n#{LOOSE_POINT}=IFCCARTESIANPOINT((0.,0.,0.));\nENDSEC;\nEND-ISO"), 1).into_bytes())
}

fn delete(content: &[u8], schema: &str, id: u32) -> DeleteResult {
    let requested: HashSet<u32> = [id].into_iter().collect();
    resolve_deletes(&FileIndex::complete(content), schema, &requested, &[], &HashSet::new(), &HashSet::new())
}

/// Runs `check` for each relationship a schema declares, deleting the host
/// and then the relationship; returns how many relationships there were.
fn each_delete(name: impl Fn(&str) -> String, check: impl Fn(&DeleteResult, &str)) -> usize {
    let mut declared = 0;
    for schema in ["IFC2X3", "IFC4", "IFC4X3"] {
        for rel_type in HOST_RELATIONSHIPS {
            let Some(content) = host_with(schema, rel_type, &name(rel_type)) else { continue };
            declared += 1;
            for id in [HOST, REL] {
                let context = format!("{schema} {rel_type}, delete #{id}");
                let result = delete(&content, schema, id);
                assert!(result.removed.contains(&REL), "{context}: the relationship goes");
                check(&result, &context);
            }
        }
    }
    declared
}

fn slot_value(rel_type: &str, ids: &[u32]) -> String {
    let refs: Vec<String> = ids.iter().map(|id| format!("#{id}")).collect();
    if rel_type == "IFCRELADHERESTOELEMENT" { format!("({})", refs.join(",")) } else { refs.join(",") }
}

#[test]
fn a_wall_named_as_a_feature_stays() {
    let declared = each_delete(
        |rel_type| slot_value(rel_type, &[OTHER_WALL]),
        |result, context| {
            assert!(!result.removed.contains(&OTHER_WALL), "{context}: the other wall is no feature");
            assert!(result.unhosted.is_empty(), "{context}");
        },
    );
    assert_eq!(declared, 7, "voids and projects in three schemas, adheres in IFC4X3");
}

/// Unlike a wall, a point is a record that goes once nothing refers to it.
#[test]
fn a_point_named_as_a_feature_stays() {
    for point in [LOOSE_POINT, PLACEMENT_POINT] {
        let declared = each_delete(
            |rel_type| slot_value(rel_type, &[point]),
            |result, context| {
                assert!(!result.removed.contains(&point), "{context}: the point #{point} is no feature");
                assert!(result.unhosted.is_empty(), "{context}");
            },
        );
        assert_eq!(declared, 7);
    }
}

#[test]
fn a_feature_still_goes_with_its_last_host() {
    let declared = each_delete(
        |rel_type| slot_value(rel_type, &[FEATURE]),
        |result, context| {
            assert_eq!(result.unhosted, [FEATURE].into_iter().collect(), "{context}");
            assert!(result.removed.contains(&FEATURE), "{context}: the feature goes");
            assert!(!result.removed.contains(&OTHER_WALL), "{context}");
        },
    );
    assert_eq!(declared, 7);
}

/// One relationship can name both kinds: each is judged on its own.
#[test]
fn a_wall_among_surface_features_stays() {
    let content = host_with("IFC4X3", "IFCRELADHERESTOELEMENT", "(#70,#11)").expect("IFC4X3 declares it");
    for id in [HOST, REL] {
        let result = delete(&content, "IFC4X3", id);
        assert_eq!(result.unhosted, [FEATURE].into_iter().collect(), "delete #{id}");
        assert!(!result.removed.contains(&OTHER_WALL), "delete #{id}");
    }
}
