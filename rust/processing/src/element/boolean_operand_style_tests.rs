// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounds of the boolean `FirstOperand` style walk. The chain is
//! file-supplied, so a malformed file controls its length and may close it
//! into a cycle; the walk must end either way. End-to-end colours live in
//! `tests/boolean_operand_style.rs`.

use super::*;
use crate::style::GeometryStyleInfo;

const HEADER: &str = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
    FILE_NAME('b.ifc','2026-11-28T00:00:00',(''),(''),'','','');\n\
    FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
    #2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,$,$);\n\
    #3=IFCHALFSPACESOLID(#4,.F.);\n#4=IFCPLANE(#5);\n#5=IFCAXIS2PLACEMENT3D(#6,$,$);\n\
    #6=IFCCARTESIANPOINT((0.,0.,0.));\n";
const FOOTER: &str = "ENDSEC;\nEND-ISO-10303-21;\n";
const RED: [f32; 4] = [0.8, 0.1, 0.1, 1.0];

/// `#200` heads a chain of `results` nested clipping results whose innermost
/// `FirstOperand` is `#99`, the styled leaf, `results` steps below `#200`.
fn clipping_chain(results: usize) -> String {
    let mut s = String::from(HEADER);
    for i in 0..results {
        let first = if i + 1 == results { 99 } else { 200 + i + 1 };
        s.push_str(&format!("#{}=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#{first},#3);\n", 200 + i));
    }
    s.push_str("#99=IFCBLOCK(#5,1.,1.,1.);\n");
    s.push_str(FOOTER);
    s
}

fn red_leaf() -> FxHashMap<u32, GeometryStyleInfo> {
    let mut styles = FxHashMap::default();
    styles.insert(99, GeometryStyleInfo::from_color(RED));
    styles
}

#[test]
fn a_deep_acyclic_chain_resolves() {
    let ifc = clipping_chain(2048);
    let mut decoder = EntityDecoder::new(&ifc);
    assert_eq!(find_geometry_item_color(200, &red_leaf(), &mut decoder), Some(RED));
}

#[test]
fn a_cyclic_first_operand_chain_terminates() {
    // #200 -> #201 -> #200, and a self-referential #300.
    let ifc = format!(
        "{HEADER}#200=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#201,#3);\n\
         #201=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#200,#3);\n\
         #300=IFCBOOLEANRESULT(.UNION.,#300,#3);\n{FOOTER}"
    );
    let mut decoder = EntityDecoder::new(&ifc);
    let cache = BooleanOperandStyles::default();
    let seen = std::cell::RefCell::new(rustc_hash::FxHashSet::default());
    let unstyled = |id| {
        assert!(seen.borrow_mut().insert(id), "style lookup revisited #{id}");
        assert!(id == 201, "cycle traversed past its first repeat: #{id}");
        false
    };
    let result = decoder.decode_by_id(200).unwrap();
    assert_eq!(cache.source(&result, &unstyled, &mut decoder), None);
    let result = decoder.decode_by_id(300).unwrap();
    assert_eq!(cache.source(&result, &unstyled, &mut decoder), None);
    assert_eq!(seen.borrow().len(), 1);
}

#[test]
fn a_boolean_under_a_mapped_item_resolves_its_operand() {
    // IfcMappedItem #100 -> map #101 -> representation #102 -> clipping #200.
    let ifc = format!(
        "{HEADER}#100=IFCMAPPEDITEM(#101,$);\n#101=IFCREPRESENTATIONMAP(#5,#102);\n\
         #102=IFCSHAPEREPRESENTATION(#2,'Body','Clipping',(#200));\n\
         #200=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#99,#3);\n\
         #99=IFCBLOCK(#5,1.,1.,1.);\n{FOOTER}"
    );
    let mut decoder = EntityDecoder::new(&ifc);
    assert_eq!(find_geometry_item_color(100, &red_leaf(), &mut decoder), Some(RED));
}

#[test]
fn only_decoded_boolean_operands_can_supply_a_style() {
    let ifc = format!(
        "{HEADER}#200=IFCBOOLEANRESULT(.UNION.,#99,#3);\n\
         #201=IFCBOOLEANRESULT(.UNION.,#98,#3);\n\
         #202=IFCBOOLEANRESULT(.UNION.,#3,#99);\n\
         #98=IFCMATERIAL('Invalid operand',$,$);\n{FOOTER}"
    );
    let mut decoder = EntityDecoder::new(&ifc);
    let cache = BooleanOperandStyles::default();
    for (result, expected) in [(200, None), (201, None), (202, Some(3))] {
        let item = decoder.decode_by_id(result).unwrap();
        assert_eq!(
            cache.source(&item, &|_| true, &mut decoder),
            expected,
            "result #{result}"
        );
    }
}

#[test]
fn the_cache_reuses_both_style_hits_and_misses_at_every_suffix() {
    let ifc = clipping_chain(2048);
    let mut decoder = EntityDecoder::new(&ifc);
    for style in [None, Some(99)] {
        let cache = BooleanOperandStyles::default();
        let lookups = std::cell::Cell::new(0);
        let has_style = |id| {
            lookups.set(lookups.get() + 1);
            style == Some(id)
        };
        for id in 200..2248 {
            let item = decoder.decode_by_id(id).unwrap();
            assert_eq!(cache.source(&item, &has_style, &mut decoder), style);
        }
        assert_eq!(lookups.get(), 2048, "each operand was queried once");
    }
}
