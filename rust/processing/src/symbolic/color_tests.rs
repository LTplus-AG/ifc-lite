// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The styled-item index finds wrappers and styled items in one scan
//! (PROCESSING-SYM-18) and must still unwrap a presentation-style assignment
//! authored after the styled item that names it.

use super::{build_styled_item_index, resolve_color_via_styles};
use ifc_lite_core::{build_entity_index, EntityDecoder};

macro_rules! index {
    ($step:expr) => {{
        let step: &str = $step;
        let content = step.as_bytes();
        let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
        build_styled_item_index(content, &mut decoder)
    }};
}

#[test]
fn wrappers_unwrap_in_either_file_order_and_items_keep_file_order() {
    let styled = index!(concat!(
        // Forward reference: the wrapper follows its styled item.
        "#1=IFCSTYLEDITEM(#100,(#2),$);",
        "#2=IFCPRESENTATIONSTYLEASSIGNMENT((#10,#11));",
        // A second styled item on the same item appends in file order.
        "#3=IFCSTYLEDITEM(#100,(#12),$);",
        // Backward reference, mixed with a direct style ref.
        "#4=IFCPRESENTATIONSTYLEASSIGNMENT((#13));",
        "#5=IFCSTYLEDITEM(#101,(#4,#14),$);",
        // An empty wrapper has no refs, so its raw ref stays as authored.
        "#6=IFCPRESENTATIONSTYLEASSIGNMENT(());",
        "#7=IFCSTYLEDITEM(#102,(#6),$);",
        // A styled item without styles adds nothing.
        "#8=IFCSTYLEDITEM(#103,(),$);",
    ));
    assert_eq!(styled.get(&100), Some(&vec![10, 11, 12]));
    assert_eq!(styled.get(&101), Some(&vec![13, 14]));
    assert_eq!(styled.get(&102), Some(&vec![6]));
    assert_eq!(styled.get(&103), None);
    assert_eq!(styled.len(), 3);
}

/// Styles are tried in order: one that resolves no colour is passed over, and
/// the first that resolves one wins.
#[test]
fn a_style_without_a_colour_is_passed_over_for_the_next_one() {
    const STEP: &str = concat!(
        "#1=IFCSTYLEDITEM(#100,(#10,#20,#30),$);",
        "#2=IFCSTYLEDITEM(#101,(#10),$);",
        "#10=IFCTEXTSTYLE('none',$,$,$,.F.);",
        "#20=IFCTEXTSTYLE('a',#21,$,$,.F.);",
        "#21=IFCTEXTSTYLEFORDEFINEDFONT(#22,$);",
        "#22=IFCCOLOURRGB($,0.25,0.5,0.75);",
        "#30=IFCTEXTSTYLE('b',#31,$,$,.F.);",
        "#31=IFCTEXTSTYLEFORDEFINEDFONT(#32,$);",
        "#32=IFCCOLOURRGB($,1.,0.,0.);",
    );
    let styled = index!(STEP);
    let content = STEP.as_bytes();
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let mut color = |item| resolve_color_via_styles(item, &styled, &mut decoder);
    assert_eq!(color(100), Some([0.25, 0.5, 0.75, 1.0]));
    assert_eq!(color(101), None, "no style with a colour");
    assert_eq!(color(102), None, "no styled item");
}

/// A malformed file that authors `#1` twice resolves each id canonically
/// through the active index (#13690), so the typed slot accessors in
/// `build_styled_item_index` read the canonical `IfcStyledItem` without
/// tripping the debug-build slot owner assertion (#13659) and never index
/// overwritten styled items or overwritten style-assignment wrappers.
#[test]
fn a_duplicate_id_styled_item_is_skipped_without_panicking_13659() {
    const STEP: &str = concat!(
        "#1=IFCPRESENTATIONSTYLEASSIGNMENT((#2));",
        "#1=IFCSTYLEDITEM($,(#2),$);",
    );
    assert!(index!(STEP).is_empty(), "the null-item styled item contributes no styles");
    let data = crate::symbolic::extract_symbolic_data(STEP)
        .expect("a duplicate-id file still completes symbolic extraction");
    assert!(data.is_empty(), "nothing is drawn from the skipped item");

    // When the duplicate-id styled item is canonical and names a real item, it is indexed cleanly.
    const STEP_WITH_ITEM: &str = concat!(
        "#1=IFCPRESENTATIONSTYLEASSIGNMENT((#2));",
        "#1=IFCSTYLEDITEM(#100,(#2),$);",
    );
    assert_eq!(index!(STEP_WITH_ITEM).get(&100), Some(&vec![2]));

    // Overwritten styled item: canonical #1 is IfcWall, so the earlier IfcStyledItem must not be indexed
    // (both with a fresh decoder and when the canonical wall is already cached).
    const OVERWRITTEN_STYLED: &str = concat!(
        "#1=IFCSTYLEDITEM(#100,(#2),$);",
        "#1=IFCWALL('w',$,'Wall',$,$,$,$,$,$);",
    );
    assert!(
        index!(OVERWRITTEN_STYLED).is_empty(),
        "overwritten IfcStyledItem must not be indexed"
    );
    let content = OVERWRITTEN_STYLED.as_bytes();
    let mut cached_wall = EntityDecoder::with_index(content, build_entity_index(content));
    assert_eq!(cached_wall.decode_by_id(1).unwrap().ifc_type, ifc_lite_core::IfcType::IfcWall);
    assert!(
        build_styled_item_index(content, &mut cached_wall).is_empty(),
        "overwritten IfcStyledItem must not be indexed when canonical IfcWall is cached"
    );

    // Overwritten wrapper: canonical #2 is IfcFillAreaStyle, so #1 must keep direct ref #2
    // rather than expanding the overwritten wrapper's #10.
    const OVERWRITTEN_WRAPPER: &str = concat!(
        "#2=IFCPRESENTATIONSTYLEASSIGNMENT((#10));",
        "#2=IFCFILLAREASTYLE('s',(#11));",
        "#1=IFCSTYLEDITEM(#100,(#2),$);",
    );
    assert_eq!(
        index!(OVERWRITTEN_WRAPPER).get(&100),
        Some(&vec![2]),
        "overwritten wrapper must not expand stale inner refs"
    );

    // Duplicate IfcStyledItem ids index only the canonical record once.
    const DUP_STYLED: &str = concat!(
        "#1=IFCSTYLEDITEM(#100,(#2),$);",
        "#1=IFCSTYLEDITEM(#100,(#3),$);",
    );
    assert_eq!(
        index!(DUP_STYLED).get(&100),
        Some(&vec![3]),
        "duplicate IfcStyledItem id must index only the canonical record once"
    );
}

/// Regression for #13690 (`PRRT_kwDOQ3UF-87FlwwL`): styled items must be ordered
/// by the occurrence selected by the decoder's active index rather than always
/// by the last scanned occurrence in the file.
#[test]
fn duplicate_styled_items_order_follows_active_index_occurrence_13690() {
    const STEP: &str = concat!(
        "#1=IFCSTYLEDITEM(#100,(#2),$);",
        "#3=IFCSTYLEDITEM(#100,(#4),$);",
        "#1=IFCSTYLEDITEM(#100,(#5),$);",
    );
    let content = STEP.as_bytes();
    let mut scanner = ifc_lite_core::EntityScanner::new(content);
    let (_, _, first_1_s, first_1_e) = scanner.next_entity().unwrap();
    let (_, _, item_3_s, item_3_e) = scanner.next_entity().unwrap();
    let (_, _, _last_1_s, _last_1_e) = scanner.next_entity().unwrap();

    // Default last-wins index selects #3 then the second #1 -> [#4, #5].
    assert_eq!(index!(STEP).get(&100), Some(&vec![4, 5]));

    // Custom index selecting the FIRST #1 before #3 -> [#2, #4].
    let mut first_wins_index = ifc_lite_core::EntityIndex::default();
    first_wins_index.insert(1, (first_1_s, first_1_e));
    first_wins_index.insert(3, (item_3_s, item_3_e));
    let mut decoder = EntityDecoder::with_index(content, first_wins_index);
    let styled = build_styled_item_index(content, &mut decoder);
    assert_eq!(
        styled.get(&100),
        Some(&vec![2, 4]),
        "styled items must follow the file order of the index-selected occurrences"
    );
}
