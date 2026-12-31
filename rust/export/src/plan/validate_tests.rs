// SPDX-License-Identifier: MPL-2.0
use super::validate;
use crate::plan::test_fixtures::wall_with_own_pset;
use crate::plan::types::{Disposition, ExportPlan, ObjectRef, PlanContext};

#[test]
fn a_clean_fixture_carries_no_findings() {
    for schema in ["IFC2X3", "IFC4", "IFC4X3"] {
        let content = wall_with_own_pset(schema);
        let findings = validate(&content, schema);
        assert!(findings.is_empty(), "{schema}: {findings:?}");
    }
}

#[test]
fn a_dangling_reference_is_reported() {
    let schema = "IFC4";
    let content = String::from_utf8(wall_with_own_pset(schema))
        .unwrap()
        .replace("#20=IFCLOCALPLACEMENT($,#21);", "#20=IFCLOCALPLACEMENT($,#9999);")
        .into_bytes();
    let findings = validate(&content, schema);
    assert!(findings.iter().any(|f| f.message.contains("#9999")), "{findings:?}");
}

#[test]
fn a_duplicated_global_id_is_reported() {
    let schema = "IFC4";
    let content = String::from_utf8(wall_with_own_pset(schema))
        .unwrap()
        .replace(
            "#31=IFCPROPERTYSET('0000000000000000000031',$,'Pset_WallCommon',$,(#30));",
            "#31=IFCPROPERTYSET('0000000000000000000010',$,'Pset_WallCommon',$,(#30));",
        )
        .into_bytes();
    let findings = validate(&content, schema);
    assert!(findings.iter().any(|f| f.message.contains("duplicated")), "{findings:?}");
}

/// Fail on purpose: an attribute-count mismatch (a hand-corrupted record
/// with one slot too few) must be flagged, proving the counter is real and
/// not comparing a record to itself.
#[test]
fn a_wrong_attribute_count_is_reported() {
    let schema = "IFC4";
    let content = String::from_utf8(wall_with_own_pset(schema))
        .unwrap()
        .replace(
            "#30=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);",
            "#30=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'));",
        )
        .into_bytes();
    let findings = validate(&content, schema);
    assert!(findings.iter().any(|f| f.message.contains("declares 4")), "{findings:?}");
}

/// `wall_with_own_pset` (IFC4) with a second property set `#33` attached to
/// the same wall: `first` and `second` are the two `Name` slots as written,
/// and `definition` is what `#32` attaches (`None`: `#33` gets its own rel).
fn wall_with_two_psets(first: &str, second: &str, definition: Option<&str>) -> Vec<u8> {
    let first_set = "#31=IFCPROPERTYSET('0000000000000000000031',$,'Pset_WallCommon',$,(#30));";
    let rel = "#32=IFCRELDEFINESBYPROPERTIES('0000000000000000000032',$,$,$,(#10),#31);";
    let text = String::from_utf8(wall_with_own_pset("IFC4")).unwrap();
    assert!(text.contains(first_set) && text.contains(rel), "fixture moved");
    let second_set = format!("#33=IFCPROPERTYSET('0000000000000000000033',$,{second},$,(#30));");
    let rels = match definition {
        Some(definition) => format!("#32=IFCRELDEFINESBYPROPERTIES('0000000000000000000032',$,$,$,(#10),{definition});"),
        None => format!("{rel}\n#34=IFCRELDEFINESBYPROPERTIES('0000000000000000000034',$,$,$,(#10),#33);"),
    };
    text.replace(first_set, &format!("#31=IFCPROPERTYSET('0000000000000000000031',$,{first},$,(#30));\n{second_set}"))
        .replace(rel, &rels)
        .into_bytes()
}

fn duplicate_name_findings(content: &[u8]) -> Vec<String> {
    validate(content, "IFC4").into_iter().map(|f| f.message).filter(|m| m.contains("two property/quantity sets")).collect()
}

/// #14048: IFC4 attaches a set of definitions at once; two same-named sets in
/// one list or one typed IFCPROPERTYSETDEFINITIONSET are still two sets.
#[test]
fn issue_14048_duplicate_names_inside_a_property_set_definition_set_are_reported() {
    for definition in ["(#31,#33)", "IFCPROPERTYSETDEFINITIONSET((#31,#33))"] {
        let content = wall_with_two_psets("'Pset_WallCommon'", "'Pset_WallCommon'", Some(definition));
        let findings = duplicate_name_findings(&content);
        assert_eq!(findings, ["#10 carries two property/quantity sets named 'Pset_WallCommon': #31 and #33"], "{definition}");
    }
    let distinct = wall_with_two_psets("'Pset_WallCommon'", "'Pset_Other'", Some("(#31,#33)"));
    assert!(duplicate_name_findings(&distinct).is_empty());
}

/// #14048: a name is compared as the text it says. Comments around the
/// literal and STEP escapes do not make two names differ, an escaped quote
/// does not make two names equal, and an unset `Name` names nothing.
#[test]
fn issue_14048_set_names_compare_as_decoded_strings() {
    for (first, second, duplicate) in [
        ("'Pset_WallCommon'", "/* copy */ 'Pset_WallCommon'", true),
        ("'Pset_\\X2\\00E4\\X0\\'", "'Pset_\u{e4}'", true),
        ("'Pset'''", "'Pset'", false),
        ("$", "$", false),
        ("'$'", "$", false),
    ] {
        let content = wall_with_two_psets(first, second, None);
        let findings = duplicate_name_findings(&content);
        assert_eq!(findings.len(), usize::from(duplicate), "{first} vs {second}: {findings:?}");
    }
}

/// `wall_with_own_pset(schema)` with a second wall `#11` sharing placement
/// `#20`, whose `RelativePlacement` names `#9999`, a record not in the file.
fn two_walls_sharing_a_dangling_placement(schema: &str) -> Vec<u8> {
    let shared = String::from_utf8(wall_with_own_pset(schema)).unwrap();
    assert!(shared.contains("#20=IFCLOCALPLACEMENT($,#21);"), "fixture moved");
    let shared = shared.replace("#20=IFCLOCALPLACEMENT($,#21);", "#20=IFCLOCALPLACEMENT($,#9999);");
    // Before the DATA section's ENDSEC, not the header's.
    let (head, tail) = shared.rsplit_once("ENDSEC;").unwrap();
    format!("{head}{}ENDSEC;{tail}", crate::plan::test_fixtures::wall(schema, 11, "Wall 2", 20)).into_bytes()
}

/// #14048: an IFC2X3 output is validated as its placement pass writes it, not
/// as its records enter that pass. The copy the pass gives the second wall
/// says what the shared placement says, so the dangling reference is reported
/// on the copy too; IFC4 keeps the one shared placement and one finding.
#[test]
fn issue_14048_ifc2x3_placement_copies_are_validated_as_written() {
    for schema in ["IFC2X3", "IFC4"] {
        let content = two_walls_sharing_a_dangling_placement(schema);
        let plan = ExportPlan { dispositions: vec![(ObjectRef::Id(10), Disposition::Preserve)], context: PlanContext::attributed() };
        let mut out = Vec::new();
        let report = crate::plan::execute(&content, &plan, &mut out).expect(schema);
        let output = String::from_utf8(out).unwrap();
        let second_wall = output.lines().find(|line| line.starts_with("#11=")).expect("wall #11 written");
        let placement: u32 = second_wall.split(',').nth(5).unwrap().trim_start_matches('#').parse().unwrap();
        let dangling: Vec<Option<u32>> =
            report.findings.iter().filter(|f| f.message.contains("#9999")).map(|f| f.express_id).collect();
        if schema == "IFC4" {
            assert_eq!(placement, 20, "IFC4 allows a shared placement");
            assert_eq!(dangling, [Some(20)], "{:?}", report.findings);
        } else {
            assert_ne!(placement, 20, "IFC2X3 gives the second wall its own placement");
            assert_eq!(dangling, [Some(20), Some(placement)], "{:?}", report.findings);
        }
    }
}

/// #14048: one set attached twice in one definition list is not two sets.
#[test]
fn issue_14048_a_set_listed_twice_is_not_a_duplicate_of_itself() {
    let content = wall_with_two_psets("'Pset_WallCommon'", "'Pset_WallCommon'", Some("(#31,#31)"));
    assert!(duplicate_name_findings(&content).is_empty(), "{:?}", duplicate_name_findings(&content));
}

/// Records checked in output order: a reference to a later record is fine, one
/// to a record that never comes is reported, also for neighbouring ids that
/// share a word with a seen one.
#[test]
fn issue_16146_in_order_validation_reports_only_references_that_never_resolve() {
    let mut v = super::StreamValidator::new("IFC2X3");
    let point = |v: &mut super::StreamValidator, id: u32, to: u32| {
        v.record_in_order(id, "IFCAXIS2PLACEMENT3D", &format!("#{id}=IFCAXIS2PLACEMENT3D(#{to},$,$);"));
    };
    point(&mut v, 63, 64); // forward, across a word boundary
    point(&mut v, 64, 63); // backward
    point(&mut v, 128, 129); // never written, same word as #128
    point(&mut v, u32::MAX, u32::MAX - 1); // never written, last word
    let findings = v.finish(Vec::new());
    let missing: Vec<_> = findings.iter().map(|f| (f.express_id, f.message.contains("which is not in the file"))).collect();
    assert_eq!(missing, [(Some(128), true), (Some(u32::MAX), true)], "{findings:?}");
}
