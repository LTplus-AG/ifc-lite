// SPDX-License-Identifier: MPL-2.0
//! #14665. IFC2X3 names one property set per `IfcRelDefinesByProperties` and
//! lets at most one relation name a set (`PropertyDefinitionOf SET [0:1]`). A
//! relation over several sets, in IFC4 or IFC4X3, becomes one relation per set
//! when the plain and the merged writer convert it, whichever way the list is
//! spelled; the line converter alone wrote `$` for the typed list and copied
//! the bare one as a list IFC2X3 does not take.
use std::collections::HashSet;

use ifc_lite_export::{
    deterministic_global_id, export_merged, export_merged_with_stats,
    export_step_json_with_warnings, export_step_with_diagnostics, MergedOptions, StepOptions,
};

/// The GlobalId of record `n` of the model tagged `tag`.
fn guid(tag: char, n: u32) -> String {
    format!("1{}{n:03}", tag.to_string().repeat(18))
}

/// Two walls `#1`, `#2`, the sets `#12` and `#22`, the quantity set `#32`, and
/// the relation `#40` over the walls, naming `definition`.
fn model_with(
    schema: &str,
    tag: char,
    s12: &str,
    s22: &str,
    extra_rels: &str,
    definition: &str,
) -> String {
    let g = |n| guid(tag, n);
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');\n\
FILE_NAME('src.ifc','2024-05-01T10:00:00',('Author'),('Org'),'Tool 1.0','Tool','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n\
#1=IFCWALL('{w1}',#9,'Wall 1',$,$,$,$,$,$);\n#2=IFCWALL('{w2}',#9,'Wall 2',$,$,$,$,$,$);\n\
#5=IFCPERSON($,'Doe','Jane',$,$,$,$,$);\n#6=IFCORGANIZATION($,'Org',$,$,$);\n#7=IFCPERSONANDORGANIZATION(#5,#6,$);\n\
#8=IFCAPPLICATION(#6,'1.0','Tool','Tool');\n#9=IFCOWNERHISTORY(#7,#8,$,.ADDED.,$,$,$,1714557600);\n\
#10=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI60'),$);\n#12=IFCPROPERTYSET('{s12}',#9,'Pset_A',$,(#10));\n\
#20=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('o'),$);\n#22=IFCPROPERTYSET('{s22}',#9,'Pset_B',$,(#20));\n\
#30=IFCQUANTITYLENGTH('Length',$,$,5.,$);\n#32=IFCELEMENTQUANTITY('{s32}',#9,'Qto_C',$,$,(#30));\n\
#40=IFCRELDEFINESBYPROPERTIES('{rel}',#9,'defs',$,(#1,#2),{definition});\n{extra_rels}\
#51=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#52=IFCUNITASSIGNMENT((#51));\n#53=IFCPROJECT('{project}',#9,'P',$,$,$,$,$,#52);\n\
ENDSEC;\nEND-ISO-10303-21;\n",
        w1 = g(1), w2 = g(2), s32 = g(32), rel = g(40), project = g(53),
    )
}

fn model(schema: &str, tag: char, definition: &str) -> String {
    model_with(schema, tag, &guid(tag, 12), &guid(tag, 22), "", definition)
}

/// A relation as written: its GlobalId, related objects and set slot.
#[derive(Debug, PartialEq)]
struct Written {
    guid: String,
    related: Vec<u32>,
    set: String,
}

/// The arguments of `line`, split where no parenthesis or quote is open.
fn arguments(line: &str) -> Vec<String> {
    let open = line.find('(').expect("a record");
    let body = &line[open + 1..line.rfind(");").expect("a closed record")];
    let (mut args, mut depth, mut quoted, mut start) = (Vec::new(), 0, false, 0);
    for (at, c) in body.char_indices() {
        match c {
            '\'' => quoted = !quoted,
            '(' if !quoted => depth += 1,
            ')' if !quoted => depth -= 1,
            ',' if !quoted && depth == 0 => {
                args.push(body[start..at].to_owned());
                start = at + 1;
            }
            _ => {}
        }
    }
    args.push(body[start..].to_owned());
    args
}

fn relations(text: &str) -> Vec<Written> {
    text.lines()
        .filter(|line| line.contains("=IFCRELDEFINESBYPROPERTIES("))
        .map(|line| {
            let args = arguments(line);
            Written {
                guid: args[0].trim_matches('\'').to_owned(),
                related: args[4]
                    .trim_matches(['(', ')'])
                    .split(',')
                    .map(|id| id[1..].parse().unwrap())
                    .collect(),
                set: args[5].clone(),
            }
        })
        .collect()
}

/// The express id of the record whose GlobalId is `guid`.
fn id_of(text: &str, guid: &str) -> u32 {
    let line = text
        .lines()
        .find(|line| line.contains(&format!("('{guid}'")))
        .unwrap_or_else(|| panic!("{guid} is in the output:\n{text}"));
    line[1..line.find('=').unwrap()].parse().unwrap()
}

/// Every `IfcRelDefinesByProperties` in `text` names one plain `#id` set,
/// each set is named by at most one relation (`SET [0:1]`), and GlobalIds are unique.
fn assert_valid_ifc2x3_relations(text: &str) {
    assert!(!text.contains("IFCPROPERTYSETDEFINITIONSET"), "{text}");
    let all = relations(text);
    let guids: HashSet<_> = all.iter().map(|rel| &rel.guid).collect();
    assert_eq!(guids.len(), all.len(), "GlobalIds are unique:\n{text}");
    let sets: HashSet<_> = all.iter().map(|rel| &rel.set).collect();
    assert_eq!(
        sets.len(),
        all.len(),
        "each set is named by one relation (SET [0:1]):\n{text}"
    );
    assert!(
        all.iter().all(|rel| rel.set.starts_with('#') && rel.set[1..].chars().all(|c| c.is_ascii_digit())),
        "every RelatingPropertyDefinition is a plain reference:\n{text}",
    );
    for rel in &all {
        let unique_related: HashSet<_> = rel.related.iter().copied().collect();
        assert_eq!(
            unique_related.len(),
            rel.related.len(),
            "each element listed once:\n{text}"
        );
    }
    assert_no_dangling_refs(text);
}

/// Every `#id` reference in the DATA section (outside string literals) resolves to a written record.
fn assert_no_dangling_refs(text: &str) {
    let mut written = HashSet::new();
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix('#') {
            if let Some((digits, _)) = rest.split_once('=') {
                if let Ok(id) = digits.parse::<u32>() {
                    written.insert(id);
                }
            }
        }
    }
    for line in text.lines().filter(|line| line.starts_with('#')) {
        let Some((_, body)) = line.split_once('=') else {
            continue;
        };
        let bytes = body.as_bytes();
        let (mut i, mut in_str) = (0usize, false);
        while i < bytes.len() {
            match bytes[i] {
                b'\'' => {
                    in_str = !in_str;
                    i += 1;
                }
                b'#' if !in_str => {
                    let start = i + 1;
                    let mut end = start;
                    while end < bytes.len() && bytes[end].is_ascii_digit() {
                        end += 1;
                    }
                    if end > start {
                        let target: u32 = body[start..end].parse().unwrap();
                        assert!(
                            written.contains(&target),
                            "dangling reference #{target} in `{line}`:\n{text}"
                        );
                    }
                    i = end;
                }
                _ => i += 1,
            }
        }
    }
}

/// `text` names each of `sets` (by the GlobalId of the set) in a relation of its own over `walls`: the first on
/// the relation `original`, which keeps its GlobalId, and each other on one whose GlobalId is the one every
/// writer derives; no relation names a list, and every GlobalId of a relation is its own.
fn expect_split(text: &str, original: &str, walls: [&str; 2], sets: &[&str]) {
    assert_valid_ifc2x3_relations(text);
    let walls: Vec<u32> = walls.iter().map(|wall| id_of(text, wall)).collect();
    let written: Vec<Written> = relations(text)
        .into_iter()
        .filter(|rel| rel.related == walls)
        .collect();
    let sets: Vec<u32> = sets.iter().map(|set| id_of(text, set)).collect();
    assert_eq!(written.len(), sets.len(), "one relation per set:\n{text}");
    assert_eq!(
        (written[0].guid.as_str(), written[0].set.as_str()),
        (original, format!("#{}", sets[0]).as_str()),
        "{text}"
    );
    let joined = walls
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    for (rel, set) in written.iter().zip(&sets).skip(1) {
        let expected = deterministic_global_id(&format!("rel-split|{original}|{joined}|{set}"));
        assert_eq!(
            rel,
            &Written {
                guid: expected,
                related: walls.clone(),
                set: format!("#{set}")
            },
            "{text}"
        );
    }
}

fn exported(source: &str) -> (String, Vec<String>) {
    let opts = StepOptions {
        schema: Some("IFC2X3".into()),
        ..Default::default()
    };
    let (text, _, warnings) =
        export_step_with_diagnostics(source.as_bytes(), &opts).expect("exports");
    (text, warnings)
}

const SCHEMAS: [&str; 2] = ["IFC4", "IFC4X3_ADD2"];

/// IFC2X3 has no `IfcQuantityNumber`, so the quantity set `#32` is omitted with its only quantity. The relation
/// is written cut to its first set until the merge settles it: its other set must stay taken in either order.
#[test]
fn an_omitted_sibling_set_does_not_free_a_live_set_for_an_override_14665() {
    let opts = MergedOptions {
        schema: Some("IFC2X3".into()),
        ..Default::default()
    };
    let shared = guid('S', 22);
    let b = model_with(
        "IFC2X3",
        'B',
        &guid('B', 12),
        &shared,
        "#21=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('override'),$);\n",
        "#22",
    )
    .replace("IFCRELDEFINESBYPROPERTIES", "IFCRELOVERRIDESPROPERTIES")
    .replace("(#1,#2),#22);", "(#1),#22,(#21));");
    for pair in ["(#32,#22)", "(#22,#32)"] {
        let a = model_with(
            "IFC4X3_ADD2",
            'A',
            &guid('A', 12),
            &shared,
            "",
            &format!("IFCPROPERTYSETDEFINITIONSET({pair})"),
        )
        .replace(
            "IFCQUANTITYLENGTH('Length',$,$,5.,$)",
            "IFCQUANTITYNUMBER('Count',$,$,5.,$)",
        );
        let (out, stats) = export_merged_with_stats(&[a.as_bytes(), b.as_bytes()], &opts);
        assert_valid_ifc2x3_relations(&out);
        assert!(!out.contains(&guid('A', 32)), "{pair}: {out}");
        assert!(
            !out.contains("=IFCRELOVERRIDESPROPERTIES("),
            "{pair}: {out}"
        );
        let written = relations(&out);
        assert_eq!(written.len(), 1, "{pair}: {out}");
        assert_eq!(written[0].set, format!("#{}", id_of(&out, &shared)));
        assert_eq!(
            written[0].related,
            [id_of(&out, &guid('A', 1)), id_of(&out, &guid('A', 2))],
            "{pair}: {out}"
        );
        // Model A ends at #53, so the override #40 of model B is #93.
        let refused =
            |w: &&String| w.contains("merged id #93") && w.contains("could not take the 1 other");
        assert_eq!(
            stats.warnings.iter().filter(refused).count(),
            1,
            "{pair}: {:?}",
            stats.warnings
        );
    }
}

#[test]
fn the_plain_writer_writes_one_relation_per_set_14665() {
    for schema in SCHEMAS {
        for definition in ["IFCPROPERTYSETDEFINITIONSET((#12,#22))", "(#12,#22)"] {
            let source = model(schema, 'A', definition);
            let (text, warnings) = exported(&source);
            let g = |n| guid('A', n);
            expect_split(&text, &g(40), [&g(1), &g(2)], &[&g(12), &g(22)]);
            assert_eq!(relations(&text).len(), 2, "{schema} {definition}");
            assert!(
                !warnings
                    .iter()
                    .any(|w| w.contains("RelatingPropertyDefinition")),
                "{schema} {definition}: {warnings:?}"
            );
            // The WASM JSON entry point (`GeometryProcessor.exportStep`) writes the same result.
            let (wasm_text, wasm_warnings) =
                export_step_json_with_warnings(source.as_bytes(), Some("IFC2X3".into()), None, "")
                    .expect("wasm export");
            assert_eq!(wasm_text, text, "{schema} {definition}");
            assert_eq!(wasm_warnings, warnings, "{schema} {definition}");
        }
    }
}

#[test]
fn mixed_definition_list_reaches_the_required_slot_diagnostic_14665() {
    let extra = format!(
        "#45=IFCRELDEFINESBYPROPERTIES('{}',#9,$,$,(#2),#22);\n",
        guid('A', 45)
    );
    for (bad, peer) in [("(#12,'x',#22)", ""), ("(#22,'x')", extra.as_str())] {
        let source = model_with(
            "IFC4",
            'A',
            &guid('A', 12),
            &guid('A', 22),
            peer,
            &format!("IFCPROPERTYSETDEFINITIONSET({bad})"),
        );
        let (text, warnings) = exported(&source);
        let written = relations(&text);
        assert_eq!(written.len(), 1 + usize::from(!peer.is_empty()), "{text}");
        assert_eq!(written[0].guid, guid('A', 40));
        assert_eq!(written[0].set, "$");
        if !peer.is_empty() {
            assert_eq!(written[1].set, "#22");
            assert_eq!(written[1].related, [2]);
        }
        assert!(
            warnings
                .iter()
                .any(|w| w.contains("left a slot the target requires as $")
                    && w.contains("IFCRELDEFINESBYPROPERTIES.RelatingPropertyDefinition (#10847)")),
            "{warnings:?}"
        );
    }
}

#[test]
fn a_quantity_set_and_a_third_set_get_their_own_relation_14665() {
    for schema in SCHEMAS {
        for definition in [
            "IFCPROPERTYSETDEFINITIONSET((#32,#12,#22))",
            "(#32,#12,#22)",
        ] {
            let (text, _) = exported(&model(schema, 'A', definition));
            let g = |n| guid('A', n);
            expect_split(&text, &g(40), [&g(1), &g(2)], &[&g(32), &g(12), &g(22)]);
        }
    }
}

#[test]
fn a_list_of_one_is_a_plain_reference_14665() {
    for schema in SCHEMAS {
        for definition in ["(#12)", "IFCPROPERTYSETDEFINITIONSET((#12))"] {
            let (text, warnings) = exported(&model(schema, 'A', definition));
            let g = |n| guid('A', n);
            expect_split(&text, &g(40), [&g(1), &g(2)], &[&g(12)]);
            assert_eq!(relations(&text).len(), 1, "{schema} {definition}");
            assert!(
                !warnings
                    .iter()
                    .any(|w| w.contains("RelatingPropertyDefinition")),
                "{schema} {definition}: {warnings:?}"
            );
        }
    }
}

#[test]
fn same_file_shared_set_keeps_one_relation_per_set_14665() {
    let extra = format!(
        "#45=IFCRELDEFINESBYPROPERTIES('{}',#9,$,$,(#2),#22);\n",
        guid('A', 45)
    );
    let source = model_with(
        "IFC4",
        'A',
        &guid('A', 12),
        &guid('A', 22),
        &extra,
        "IFCPROPERTYSETDEFINITIONSET((#12,#22))",
    )
    .replace(
        "(#1,#2),IFCPROPERTYSETDEFINITIONSET",
        "(#1),IFCPROPERTYSETDEFINITIONSET",
    );
    let (text, _) = exported(&source);
    assert_valid_ifc2x3_relations(&text);
    let rels = relations(&text);
    assert_eq!(rels.len(), 2, "{text}");
    assert_eq!(
        rels[0],
        Written {
            guid: guid('A', 40),
            related: vec![1],
            set: "#12".into()
        }
    );
    assert_eq!(
        rels[1],
        Written {
            guid: guid('A', 45),
            related: vec![1, 2],
            set: "#22".into()
        }
    );
}

#[test]
fn a_conversion_to_ifc4x3_keeps_the_typed_list_14665() {
    let opts = StepOptions {
        schema: Some("IFC4X3_ADD2".into()),
        ..Default::default()
    };
    let source = model("IFC4", 'A', "IFCPROPERTYSETDEFINITIONSET((#12,#22))");
    let (text, _, _) = export_step_with_diagnostics(source.as_bytes(), &opts).expect("exports");
    assert_eq!(relations(&text).len(), 1, "{text}");
    assert!(
        text.contains("IFCPROPERTYSETDEFINITIONSET((#12,#22))"),
        "{text}"
    );
}

#[test]
fn a_merge_writes_one_relation_per_set_for_every_model_14665() {
    let (a, b) = (
        model("IFC4", 'A', "IFCPROPERTYSETDEFINITIONSET((#12,#22))"),
        model("IFC4X3_ADD2", 'B', "(#32,#12)"),
    );
    let (text, stats) = export_merged_with_stats(
        &[a.as_bytes(), b.as_bytes()],
        &MergedOptions {
            schema: Some("IFC2X3".into()),
            ..Default::default()
        },
    );
    assert!(!text.is_empty(), "the merge is written");
    let (ga, gb) = (|n| guid('A', n), |n| guid('B', n));
    expect_split(&text, &ga(40), [&ga(1), &ga(2)], &[&ga(12), &ga(22)]);
    expect_split(&text, &gb(40), [&gb(1), &gb(2)], &[&gb(32), &gb(12)]);
    assert_eq!(relations(&text).len(), 4, "{text}");
    let actual_entities = text.lines().filter(|line| line.starts_with('#')).count();
    assert_eq!(
        stats.written, actual_entities,
        "stats.written matches emitted lines"
    );
}

#[test]
fn first_definer_beats_an_incompatible_override_in_either_set_position_14665() {
    let opts = MergedOptions {
        schema: Some("IFC2X3".into()),
        ..Default::default()
    };
    let shared = guid('S', 22);
    let other = guid('A', 12);
    let b = model_with(
        "IFC2X3",
        'B',
        &guid('B', 12),
        &shared,
        "#21=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('override'),$);\n",
        "#22",
    )
    .replace("IFCRELDEFINESBYPROPERTIES", "IFCRELOVERRIDESPROPERTIES")
    .replace("(#1,#2),#22);", "(#1),#22,(#21));")
    .replace(
        &format!("IFCWALL('{}',#9,'Wall 1',$,$,$,$,$,$)", guid('B', 1)),
        &format!("IFCDOOR('{}',#9,'Door',$,$,$,$,$,$,$)", guid('B', 1)),
    );
    for pair in ["(#12,#22)", "(#22,#12)"] {
        let a = model_with(
            "IFC4",
            'A',
            &other,
            &shared,
            "",
            &format!("IFCPROPERTYSETDEFINITIONSET({pair})"),
        );
        for override_first in [false, true] {
            let models = if override_first { [&b, &a] } else { [&a, &b] };
            let (out, stats) = export_merged_with_stats(&models.map(|m| m.as_bytes()), &opts);
            assert_valid_ifc2x3_relations(&out);
            let walls = [id_of(&out, &guid('A', 1)), id_of(&out, &guid('A', 2))];
            let rels = relations(&out);
            let definer = |pset: &str| {
                let target = format!("#{}", id_of(&out, pset));
                rels.iter()
                    .find(|r| r.set == target)
                    .map(|r| r.related.clone())
            };
            assert_eq!(definer(&other), Some(walls.to_vec()), "{out}");
            assert_eq!(
                definer(&shared),
                (!override_first).then(|| walls.to_vec()),
                "{out}"
            );
            let overrides: Vec<_> = out
                .lines()
                .filter(|l| l.contains("=IFCRELOVERRIDESPROPERTIES("))
                .collect();
            assert_eq!(overrides.len(), usize::from(override_first), "{out}");
            if override_first {
                let args = arguments(overrides[0]);
                assert_eq!(args[4], format!("(#{})", id_of(&out, &guid('B', 1))));
                assert_eq!(args[5], format!("#{}", id_of(&out, &shared)));
            }
            let losses: Vec<_> = stats
                .warnings
                .iter()
                .filter(|w| w.contains("lost that relationship"))
                .collect();
            assert_eq!(losses.len(), 1, "{losses:?}");
            // Both models end at #53, so the later model's #40 is #93.
            assert!(losses[0].contains("merged id #93"), "{losses:?}");
            let reason = if override_first {
                "earlier IfcRelOverridesProperties already owns it in IFC2X3, so 2 object(s)"
            } else {
                "could not take the 1 other object(s)"
            };
            assert!(losses[0].contains(reason), "{losses:?}");
            assert_eq!(
                stats.written,
                out.lines().filter(|l| l.starts_with('#')).count()
            );
        }
    }
}

#[test]
fn a_merge_settles_unified_sets_across_multi_and_single_set_relations_14665() {
    let shared_a = guid('S', 12);
    let shared_b = guid('S', 22);
    let opts = MergedOptions {
        schema: Some("IFC2X3".into()),
        ..Default::default()
    };

    // Case 1: Model A names (#12,#22), Model B names unified #22 alone.
    let a = model_with(
        "IFC4",
        'A',
        &shared_a,
        &shared_b,
        "",
        "IFCPROPERTYSETDEFINITIONSET((#12,#22))",
    );
    let b = model_with("IFC4", 'B', &guid('B', 12), &shared_b, "", "#22");
    let text = export_merged(&[a.as_bytes(), b.as_bytes()], &opts);
    assert_valid_ifc2x3_relations(&text);
    let (w_a1, w_a2, w_b1, w_b2) = (
        id_of(&text, &guid('A', 1)),
        id_of(&text, &guid('A', 2)),
        id_of(&text, &guid('B', 1)),
        id_of(&text, &guid('B', 2)),
    );
    let (s_a, s_b) = (
        format!("#{}", id_of(&text, &shared_a)),
        format!("#{}", id_of(&text, &shared_b)),
    );
    let rels = relations(&text);
    assert_eq!(
        rels.len(),
        2,
        "no duplicate relation for shared #22:\n{text}"
    );
    assert_eq!(
        rels.iter().find(|r| r.set == s_a).unwrap().related,
        vec![w_a1, w_a2]
    );
    assert_eq!(
        rels.iter().find(|r| r.set == s_b).unwrap().related,
        vec![w_a1, w_a2, w_b1, w_b2]
    );

    // Case 2: Model A names unified #12 alone, Model B names (#12,#22); #22 must not be dropped when #12 folds.
    let a = model_with("IFC4", 'A', &shared_a, &guid('A', 22), "", "#12");
    let b = model_with(
        "IFC4",
        'B',
        &shared_a,
        &shared_b,
        "",
        "IFCPROPERTYSETDEFINITIONSET((#12,#22))",
    );
    let text = export_merged(&[a.as_bytes(), b.as_bytes()], &opts);
    assert_valid_ifc2x3_relations(&text);
    let (w_a1, w_a2, w_b1, w_b2) = (
        id_of(&text, &guid('A', 1)),
        id_of(&text, &guid('A', 2)),
        id_of(&text, &guid('B', 1)),
        id_of(&text, &guid('B', 2)),
    );
    let (s_a, s_b) = (
        format!("#{}", id_of(&text, &shared_a)),
        format!("#{}", id_of(&text, &shared_b)),
    );
    let rels = relations(&text);
    assert_eq!(
        rels.len(),
        2,
        "Model B's #22 survives when #12 folds into Model A:\n{text}"
    );
    assert_eq!(
        rels.iter().find(|r| r.set == s_a).unwrap().related,
        vec![w_a1, w_a2, w_b1, w_b2]
    );
    assert_eq!(
        rels.iter().find(|r| r.set == s_b).unwrap().related,
        vec![w_b1, w_b2]
    );

    // Case 3: Both models name shared #22 as their second set (typed + bare).
    let a = model_with(
        "IFC4",
        'A',
        &guid('A', 12),
        &shared_b,
        "",
        "IFCPROPERTYSETDEFINITIONSET((#12,#22))",
    );
    let b = model_with(
        "IFC4X3_ADD2",
        'B',
        &guid('B', 12),
        &shared_b,
        "",
        "(#32,#22)",
    );
    let text = export_merged(&[a.as_bytes(), b.as_bytes()], &opts);
    assert_valid_ifc2x3_relations(&text);
    let (w_a1, w_a2, w_b1, w_b2) = (
        id_of(&text, &guid('A', 1)),
        id_of(&text, &guid('A', 2)),
        id_of(&text, &guid('B', 1)),
        id_of(&text, &guid('B', 2)),
    );
    let s_b = format!("#{}", id_of(&text, &shared_b));
    let rels = relations(&text);
    assert_eq!(
        rels.len(),
        3,
        "shared #22 gets one combined relation:\n{text}"
    );
    assert_eq!(
        rels.iter().find(|r| r.set == s_b).unwrap().related,
        vec![w_a1, w_a2, w_b1, w_b2]
    );

    // Case 4: Both models use a bare list for the exact same two shared sets.
    let a = model_with("IFC4", 'A', &shared_a, &shared_b, "", "(#12,#22)");
    let b = model_with("IFC4", 'B', &shared_a, &shared_b, "", "(#12,#22)");
    let text = export_merged(&[a.as_bytes(), b.as_bytes()], &opts);
    assert_valid_ifc2x3_relations(&text);
    let (w_a1, w_a2, w_b1, w_b2) = (
        id_of(&text, &guid('A', 1)),
        id_of(&text, &guid('A', 2)),
        id_of(&text, &guid('B', 1)),
        id_of(&text, &guid('B', 2)),
    );
    let (s_a, s_b) = (
        format!("#{}", id_of(&text, &shared_a)),
        format!("#{}", id_of(&text, &shared_b)),
    );
    let rels = relations(&text);
    assert_eq!(
        rels.len(),
        2,
        "redundant Model B relation dropped, both walls kept on both sets:\n{text}"
    );
    assert_eq!(
        rels.iter().find(|r| r.set == s_a).unwrap().related,
        vec![w_a1, w_a2, w_b1, w_b2]
    );
    assert_eq!(
        rels.iter().find(|r| r.set == s_b).unwrap().related,
        vec![w_a1, w_a2, w_b1, w_b2]
    );

    // Case 5: Model A uses a 1-element bare list `(#12)`, Model B uses plain `#12`.
    let a = model_with("IFC4", 'A', &shared_a, &guid('A', 22), "", "(#12)");
    let b = model_with("IFC4", 'B', &shared_a, &guid('B', 22), "", "#12");
    let text = export_merged(&[a.as_bytes(), b.as_bytes()], &opts);
    assert_valid_ifc2x3_relations(&text);
    let (w_a1, w_a2, w_b1, w_b2) = (
        id_of(&text, &guid('A', 1)),
        id_of(&text, &guid('A', 2)),
        id_of(&text, &guid('B', 1)),
        id_of(&text, &guid('B', 2)),
    );
    let rels = relations(&text);
    assert_eq!(
        rels.len(),
        1,
        "1-element bare list folds with plain ref:\n{text}"
    );
    assert_eq!(rels[0].related, vec![w_a1, w_a2, w_b1, w_b2]);
}

#[test]
fn ifc4x3_pruned_quantity_number_set_keeps_sibling_pset_in_both_orders_14665() {
    // #30 is an IFC4X3-only IfcQuantityNumber, so converting to IFC2X3 omits #30 and prunes empty #32.
    // Both (#12,#32) and (#32,#12) must keep Pset_A (#12) attached and leave zero dangling references.
    for definition in [
        "IFCPROPERTYSETDEFINITIONSET((#12,#32))",
        "IFCPROPERTYSETDEFINITIONSET((#32,#12))",
        "(#12,#32)",
        "(#32,#12)",
    ] {
        let source = model("IFC4X3_ADD2", 'A', definition).replace(
            "#30=IFCQUANTITYLENGTH('Length',$,$,5.,$);",
            "#30=IFCQUANTITYNUMBER('Ratio',$,$,0.5,$);",
        );
        let opts = MergedOptions {
            schema: Some("IFC2X3".into()),
            ..Default::default()
        };
        let (merged, stats) = export_merged_with_stats(&[source.as_bytes()], &opts);
        assert_valid_ifc2x3_relations(&merged);
        assert!(
            !merged.contains("IFCQUANTITYNUMBER"),
            "{definition}:\n{merged}"
        );
        assert!(
            !merged.contains(&guid('A', 32)),
            "empty quantity set pruned ({definition}):\n{merged}"
        );
        let pset_a = format!("#{}", id_of(&merged, &guid('A', 12)));
        let walls = vec![id_of(&merged, &guid('A', 1)), id_of(&merged, &guid('A', 2))];
        let rels = relations(&merged);
        assert_eq!(
            rels.len(),
            1,
            "only Pset_A relation survives ({definition}):\n{merged}"
        );
        assert_eq!(
            (&rels[0].related, &rels[0].set),
            (&walls, &pset_a),
            "{definition}:\n{merged}"
        );
        let actual_entities = merged.lines().filter(|line| line.starts_with('#')).count();
        assert_eq!(
            stats.written, actual_entities,
            "stats.written exact after split + pruning ({definition})"
        );

        // Plain Rust STEP export preserves Pset_A in both orders too.
        let (plain, _) = exported(&source);
        assert_valid_ifc2x3_relations(&plain);
        let plain_rels = relations(&plain);
        assert_eq!(
            plain_rels.len(),
            1,
            "plain export keeps Pset_A only ({definition}):\n{plain}"
        );
        assert_eq!(
            (&plain_rels[0].related, &plain_rels[0].set),
            (&walls, &format!("#{}", id_of(&plain, &guid('A', 12))))
        );
    }
}
