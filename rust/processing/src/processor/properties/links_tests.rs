// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use ifc_lite_core::EntityScanner;

fn targets() -> FxHashSet<u32> {
    FxHashSet::from_iter([50, 60])
}

/// The byte check may only skip a relation it can read completely.
#[test]
fn only_a_plain_record_without_a_target_is_skipped() {
    let skipped: &[&str] = &[
        "#40=IFCRELDEFINESBYPROPERTIES('g',#5,$,$,(#51,#500),#20);",
        "#50=IFCRELDEFINESBYPROPERTIES('own id is no reference',$,$,$,(#51),#20);",
        "#40 = IFCRELDEFINESBYPROPERTIES ( 'it''s #50', $, 'x\\S\\'' , * , ( #51 ) , (#20,#22) ) ;",
        "#40=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#51),IFCPROPERTYSETDEFINITIONSET((#20)));",
    ];
    for record in skipped {
        assert!(names_no_target(record.as_bytes(), &targets()), "{record}");
    }
    let decoded: &[&str] = &[
        "#40=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#51,#50),#20);",
        "#40=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#0060),#20);",
        "#40=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#51/* */),#20);",
        "#40=IFCRELDEFINESBYPROPERTIES('g',$,$,1.E400,(#51),#20);",
        "#40=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#4294967296),#20);",
        "#40=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(# 51),#20);",
        "#40=IFCRELDEFINESBYPROPERTIES('open,$,$,$,(#51),#20);",
        "no record",
    ];
    for record in decoded {
        assert!(!names_no_target(record.as_bytes(), &targets()), "{record}");
    }
    let wide = format!("#40=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#51),#20{});", ",$".repeat(300));
    assert!(!names_no_target(wide.as_bytes(), &targets()), "a refused record is counted by the decoder");
}

/// The same links in the same order on one thread and on four, refusals
/// included, and the decoder keeps none of the records.
#[test]
fn links_and_refusals_do_not_depend_on_the_thread_count() {
    let mut content = String::from("ISO-10303-21;\nDATA;\n");
    for id in 1000..8000u32 {
        let object = if id % 97 == 0 { 50 } else { id + 100_000 };
        let description = if id % 1000 == 0 { "1.E400" } else { "$" };
        content += &format!("#{id}=IFCRELDEFINESBYPROPERTIES('g{id}',$,$,{description},(#{object}),#{});\n", id + 1);
    }
    let content = content.as_bytes();
    let mut spans = Vec::new();
    let mut scanner = EntityScanner::new(content);
    while let Some((_, _, start, end)) = scanner.next_entity() {
        spans.push((start, end));
    }
    let run = |threads: usize| {
        let decoder = EntityDecoder::new(content).with_strict_reals();
        let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap();
        let links = pool.install(|| links_to(&targets(), content, &decoder, &spans));
        assert_eq!(decoder.cache_size(), 0);
        let mut refused = decoder.refused_record_ids();
        refused.sort_unstable();
        (links.into_iter().map(|link| (link.property_set_ids, link.related_object_ids)).collect::<Vec<_>>(), refused)
    };
    let (links, refused) = run(1);
    let expected: Vec<_> = (1000..8000u32).filter(|id| id % 97 == 0).map(|id| (vec![id + 1], vec![50])).collect();
    assert_eq!(links, expected);
    assert_eq!(refused, (1..8).map(|k| k * 1000).collect::<Vec<u32>>());
    assert_eq!(run(4), (links, refused));
}
