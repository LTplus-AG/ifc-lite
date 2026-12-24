// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Styles, materials and fills of a model with edited entities: the resolver
//! answers like it does for a file that says the same.

use ifc_lite_core::{DecodedEntity, EntityDecoder, EntityScanner};
use ifc_lite_processing::prepass::{
    resolve_geometry_finishes, resolve_geometry_optics, resolve_prepass, resolve_styled_item_spans, PrepassSpans,
    ResolveOptions,
};
use ifc_lite_processing::style::collect_full_indexed_colour_maps;
use rustc_hash::FxHashMap;
use std::collections::BTreeMap;
use std::fmt::Debug;
use std::sync::Arc;

const MODEL: &str = "\
#1=IFCCOLOURRGB($,1.,0.,0.);
#2=IFCCOLOURRGB($,0.,1.,0.);
#3=IFCSURFACESTYLERENDERING(#1,0.,$,$,$,#1,IFCNORMALISEDRATIOMEASURE(0.5),IFCSPECULARROUGHNESS(0.25),.GLASS.);
#4=IFCSURFACESTYLERENDERING(#2,0.,$,$,$,#2,IFCNORMALISEDRATIOMEASURE(0.5),IFCSPECULARROUGHNESS(0.75),.GLASS.);
#5=IFCSURFACESTYLE('Red',.BOTH.,(#3));
#6=IFCSURFACESTYLE('Green',.BOTH.,(#4));
#10=IFCSTYLEDITEM(#50,(#5),$);
#11=IFCSTYLEDITEM($,(#5),$);
#12=IFCSTYLEDREPRESENTATION($,'Style','Material',(#11));
#13=IFCMATERIAL('M',$,$);
#14=IFCMATERIAL('N',$,$);
#15=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#12),#13);
#16=IFCRELASSOCIATESMATERIAL('r',$,$,$,(#60),#13);
#17=IFCRELDEFINESBYTYPE('t',$,$,$,(#61),#60);
#18=IFCRELFILLSELEMENT('f',$,$,$,#70,#71);
#19=IFCRELVOIDSELEMENT('v',$,$,$,#73,#70);
#21=IFCRELAGGREGATES('a',$,$,$,#73,(#74));
#20=IFCCOLOURRGBLIST(((1.,0.,0.),(0.,1.,0.)));
#22=IFCINDEXEDCOLOURMAP(#51,$,#20,(1,2,2));
";

fn sorted<T: Debug>(map: &FxHashMap<u32, T>) -> String {
    format!("{:?}", map.iter().collect::<BTreeMap<_, _>>())
}

fn reads(text: &str, decoder: &mut EntityDecoder) -> [(&'static str, String); 11] {
    reads_with_added(text, &[], decoder)
}

/// Everything the resolver reads from the scanned records, by name. `added`
/// are styled items that only an edit has.
fn reads_with_added(text: &str, added: &[u32], decoder: &mut EntityDecoder) -> [(&'static str, String); 11] {
    let mut spans = PrepassSpans::default();
    let mut scanner = EntityScanner::new(text);
    while let Some((id, name, start, end)) = scanner.next_entity() {
        spans.stash(name, id, start, end);
    }
    spans.styled_items.extend(added.iter().map(|&id| (id, 0, 0)));
    let resolved = resolve_prepass(&spans, decoder, ResolveOptions::default());
    let deferred = resolve_prepass(&spans, decoder, ResolveOptions { defer_attached_styles: true, ..Default::default() });
    assert!(deferred.geometry_style_index.is_empty(), "the styles wait for the replay");
    let replayed = resolve_styled_item_spans(&deferred.deferred_attached_styled_spans, decoder);
    [
        ("styles", sorted(&resolved.geometry_style_index)),
        ("replayed styles", sorted(&replayed)),
        ("finishes", sorted(&resolve_geometry_finishes(&spans.styled_items, decoder))),
        ("optics", sorted(&resolve_geometry_optics(&spans.styled_items, decoder))),
        ("material styles", sorted(&resolved.orphan_styled_items)),
        ("material representations", sorted(&resolved.material_def_reprs)),
        ("materials", sorted(&resolved.element_to_material)),
        ("fillings", sorted(&resolved.filling_by_opening)),
        ("voids", sorted(&resolved.void_index)),
        ("palettes", sorted(&resolved.indexed_colour_full)),
        ("palettes in the browser", sorted(&collect_full_indexed_colour_maps(text.as_bytes(), decoder))),
    ]
}

/// The last record of `id` in `text`, replaced by `new`.
fn rewrite(text: &str, id: u32, new: &str) -> String {
    let start = text.rfind(&format!("#{id}=")).expect("the record exists");
    let end = start + text[start..].find('\n').expect("one record per line");
    format!("{}{new}{}", &text[..start], &text[end..])
}

/// `file` with `id` edited reads like the file rewritten to say `new`, and
/// exactly the reads in `changes` differ from the unedited file.
fn assert_reads_like_rewritten(file: &str, id: u32, new: &str, changes: &[&str]) {
    let text = rewrite(file, id, new);
    let mut rewritten = EntityDecoder::new(&text);
    let expected = reads(&text, &mut rewritten);
    let before = reads(file, &mut EntityDecoder::new(file));
    let changed: Vec<&str> = before.iter().zip(&expected).filter(|(a, b)| a != b).map(|(a, _)| a.0).collect();
    assert_eq!(changed, changes, "{new}: what the edit shows in");

    let edit: Arc<DecodedEntity> = Arc::new(rewritten.decode_by_id(id).expect("the edit decodes"));
    let edit = FxHashMap::from_iter([(id, edit)]);
    for read_before in [false, true] {
        let mut edited = EntityDecoder::new(file);
        if read_before {
            reads(file, &mut edited);
        }
        edited.inject_shared_cache(&edit);
        assert_eq!(reads(file, &mut edited), expected, "{new}, read before the edit: {read_before}");
    }
}

const ALL_STYLES: [&str; 4] = ["styles", "replayed styles", "finishes", "optics"];
const PALETTES: [&str; 2] = ["palettes", "palettes in the browser"];

#[test]
fn an_edited_style_or_relationship_resolves_like_a_file_that_says_the_same() {
    let cases: [(u32, &str, &[&str]); 11] = [
        (10, "#10=IFCSTYLEDITEM(#50,(#6),$);", &ALL_STYLES),
        (10, "#10=IFCSTYLEDITEM(#52,(#5),$);", &ALL_STYLES),
        // Into another type: the scan's list of styled items no longer has it.
        (10, "#10=IFCCARTESIANPOINT((0.,0.,0.));", &ALL_STYLES),
        (11, "#11=IFCSTYLEDITEM($,(#6),$);", &["material styles"]),
        (15, "#15=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#12),#14);", &["material representations"]),
        (16, "#16=IFCRELASSOCIATESMATERIAL('r',$,$,$,(#60),#14);", &["materials"]),
        (17, "#17=IFCRELDEFINESBYTYPE('t',$,$,$,(#62),#60);", &["materials"]),
        (18, "#18=IFCRELFILLSELEMENT('f',$,$,$,#70,#72);", &["fillings"]),
        (19, "#19=IFCRELVOIDSELEMENT('v',$,$,$,#73,#71);", &["voids"]),
        (21, "#21=IFCRELAGGREGATES('a',$,$,$,#73,(#75));", &["voids"]),
        (22, "#22=IFCINDEXEDCOLOURMAP(#51,$,#20,(1,1,2));", &PALETTES),
    ];
    for (id, new, changes) in cases {
        assert_reads_like_rewritten(MODEL, id, new, changes);
    }
}

/// A file with one id twice keeps both styled items. The edit stands for the
/// last record only, the one the id means everywhere else.
#[test]
fn an_edit_replaces_the_last_of_two_records_with_its_id() {
    let file = format!("{MODEL}#10=IFCSTYLEDITEM(#52,(#6),$);\n");
    assert_reads_like_rewritten(&file, 10, "#10=IFCSTYLEDITEM(#53,(#6),$);", &ALL_STYLES);
}

/// An edit can repair a record that the scan finds but whose values do not
/// parse. Styles read at once and styles read later both see the repair.
#[test]
fn an_edit_repairs_a_damaged_styled_item() {
    let damaged = rewrite(MODEL, 10, "#10=IFCSTYLEDITEM(#50,(#5),?);");
    assert_reads_like_rewritten(&damaged, 10, "#10=IFCSTYLEDITEM(#50,(#5),$);", &ALL_STYLES);
}

/// A styled item that only an edit has comes after the file's own ones, read at
/// once or later: it styles #53, and #50 keeps the style the file gives it.
#[test]
fn an_added_styled_item_reads_like_one_at_the_end_of_the_file() {
    for (item, shows) in [(53, true), (50, false)] {
        let text = format!("{MODEL}#30=IFCSTYLEDITEM(#{item},(#6),$);\n");
        let mut rewritten = EntityDecoder::new(&text);
        let expected = reads(&text, &mut rewritten);
        assert_eq!(expected != reads(MODEL, &mut EntityDecoder::new(MODEL)), shows, "#{item}");
        let edit = Arc::new(rewritten.decode_by_id(30).expect("the edit decodes"));
        let mut edited = EntityDecoder::new(MODEL);
        edited.inject_shared_cache(&FxHashMap::from_iter([(30, edit)]));
        assert_eq!(reads_with_added(MODEL, &[30], &mut edited), expected, "#{item}");
    }
}
