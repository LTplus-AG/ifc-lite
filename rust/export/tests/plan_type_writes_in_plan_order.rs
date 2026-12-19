// SPDX-License-Identifier: MPL-2.0
//! Type-scoped property writes made through several occurrences of one type
//! land in plan order, through public `plan::execute` (#14048): the type's
//! set is one every occurrence's patches write to, so the last write in the
//! plan wins whichever occurrence it came through, and a property two of
//! them add to it becomes one member.

use std::collections::HashMap;

use ifc_lite_core::EntityScanner;
use ifc_lite_export::plan::{execute, Disposition, ExportPlan, ObjectRef, Patch, PropScope, PropWrite, PsetKind, WriteReport};

const SCHEMAS: [&str; 2] = ["IFC2X3", "IFC4"];

/// One record in `schema`'s attribute order: named fields in their slot,
/// `$` elsewhere, but an IFC2X3 `OwnerHistory` names `#5`.
fn entity(schema: &str, id: u32, entity_type: &str, fields: &[(&str, &str)]) -> String {
    let names = ifc_lite_core::attribute_names_for_schema(schema, entity_type).unwrap_or_else(|| panic!("{schema} lacks {entity_type}"));
    let slots: Vec<String> = names
        .iter()
        .map(|n| match fields.iter().find(|(name, _)| name == n) {
            Some((_, v)) => v.to_string(),
            None if *n == "OwnerHistory" && schema == "IFC2X3" => "#5".into(),
            None => "$".into(),
        })
        .collect();
    format!("#{id}={entity_type}({});\n", slots.join(","))
}

/// Walls `#10` and `#11` of one type `#40`, whose `Pset_WallCommon` (`#42`)
/// holds `FireRating` (`#41`).
fn two_walls_of_one_type(schema: &str) -> Vec<u8> {
    let gid = |n: u32| format!("'{n:0>22}'");
    let mut s = format!("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n");
    s += &entity(schema, 1, "IFCPROJECT", &[("GlobalId", &gid(1)), ("Name", "'Project'"), ("RepresentationContexts", "(#100)"), ("UnitsInContext", "#50")]);
    if schema == "IFC2X3" {
        s += &entity(schema, 5, "IFCOWNERHISTORY", &[("OwningUser", "#6"), ("OwningApplication", "#7"), ("ChangeAction", ".NOCHANGE."), ("CreationDate", "0")]);
        s += &entity(schema, 6, "IFCPERSONANDORGANIZATION", &[("ThePerson", "#8"), ("TheOrganization", "#9")]);
        s += &entity(schema, 7, "IFCAPPLICATION", &[("ApplicationDeveloper", "#9"), ("Version", "'1'"), ("ApplicationFullName", "'Fixture'"), ("ApplicationIdentifier", "'fixture'")]);
        s += &entity(schema, 8, "IFCPERSON", &[("Id", "'fixture'"), ("FamilyName", "'Fixture'")]);
        s += &entity(schema, 9, "IFCORGANIZATION", &[("Name", "'Fixture'")]);
    }
    s += "#50=IFCUNITASSIGNMENT((#51));\n#51=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n";
    s += "#100=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#101,$);\n#101=IFCAXIS2PLACEMENT3D(#102,$,$);\n#102=IFCCARTESIANPOINT((0.,0.,0.));\n";
    for (wall, placement) in [(10, 20), (11, 23)] {
        s += &entity(schema, wall, "IFCWALL", &[("GlobalId", &gid(wall)), ("Name", "'Wall'"), ("ObjectPlacement", &format!("#{placement}"))]);
        s += &format!("#{placement}=IFCLOCALPLACEMENT($,#{});\n#{}=IFCAXIS2PLACEMENT3D(#{},$,$);\n", placement + 1, placement + 1, placement + 2);
        s += &format!("#{}=IFCCARTESIANPOINT((0.,0.,0.));\n", placement + 2);
    }
    s += &entity(schema, 40, "IFCWALLTYPE", &[("GlobalId", &gid(40)), ("Name", "'WallType'"), ("HasPropertySets", "(#42)"), ("PredefinedType", ".NOTDEFINED.")]);
    s += "#41=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);\n";
    s += &entity(schema, 42, "IFCPROPERTYSET", &[("GlobalId", &gid(42)), ("Name", "'Pset_WallCommon'"), ("HasProperties", "(#41)")]);
    s += &entity(schema, 43, "IFCRELDEFINESBYTYPE", &[("GlobalId", &gid(43)), ("RelatedObjects", "(#10,#11)"), ("RelatingType", "#40")]);
    s += "ENDSEC;\nEND-ISO-10303-21;\n";
    s.into_bytes()
}

fn typed(wall: u32, prop: &str, literal: &str) -> (ObjectRef, Disposition) {
    let write = PropWrite::new("Pset_WallCommon", prop, "IFCLABEL", literal, PsetKind::Property, PropScope::Type);
    (ObjectRef::Id(wall), Disposition::Patch(Patch::new().with_psets(vec![write])))
}

fn run(source: &[u8], dispositions: Vec<(ObjectRef, Disposition)>) -> (WriteReport, HashMap<u32, String>) {
    let mut out = Vec::new();
    let report = execute(source, &ExportPlan::new(dispositions), &mut out).expect("execute");
    let mut lines = HashMap::new();
    let mut scanner = EntityScanner::new(&out);
    while let Some((id, _, start, end)) = scanner.next_entity() {
        lines.insert(id, String::from_utf8_lossy(&out[start..end]).trim_end().to_string());
    }
    (report, lines)
}

/// Three writes to the type's `FireRating`, through `#10`, `#11`, `#10` and
/// the rotation `#11`, `#10`, `#11`: the third lands, as it does with one
/// patch per object.
#[test]
fn the_last_type_scoped_write_in_the_plan_wins() {
    for schema in SCHEMAS {
        let source = two_walls_of_one_type(schema);
        for (a, b) in [(10, 11), (11, 10)] {
            let plan = vec![typed(a, "FireRating", "'first'"), typed(b, "FireRating", "'middle'"), typed(a, "FireRating", "'last'")];
            let (report, after) = run(&source, plan);
            assert!(report.refusals.is_empty(), "{schema}: {:?}", report.refusals);
            assert_eq!(report.patched, 3, "{schema}");
            assert!(after[&41].contains("IFCLABEL('last')"), "{schema} {a}/{b}: {}", after[&41]);
        }
    }
}

/// A property the type's set lacks, added through `#10`, `#11`, `#10`: one
/// member, carrying the last value.
#[test]
fn a_property_added_to_a_type_set_through_several_occurrences_is_one_member() {
    for schema in SCHEMAS {
        let source = two_walls_of_one_type(schema);
        for (a, b) in [(10, 11), (11, 10)] {
            let plan = vec![typed(a, "Reference", "'first'"), typed(b, "Reference", "'middle'"), typed(a, "Reference", "'last'")];
            let (report, after) = run(&source, plan);
            assert!(report.refusals.is_empty(), "{schema}: {:?}", report.refusals);
            let added: Vec<(&u32, &String)> = after.iter().filter(|(_, l)| l.contains("IFCPROPERTYSINGLEVALUE('Reference'")).collect();
            assert_eq!(added.len(), 1, "{schema} {a}/{b}: {added:?}");
            assert!(added[0].1.contains("IFCLABEL('last')"), "{schema}: {added:?}");
            let set = &after[&42];
            assert!(set.contains(&format!("(#41,#{})", added[0].0)), "{schema}: {set}");
        }
    }
}
