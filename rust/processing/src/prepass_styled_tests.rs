// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use ifc_lite_core::{build_entity_index, EntityScanner};
use std::collections::BTreeMap;
use std::fmt::Debug;
use std::fmt::Write;
use std::sync::Arc;

/// Enough styled items and relations for the side-by-side path: 3,000 walls,
/// each voided once, styled directly or through its material, plus records a
/// strict decoder refuses.
fn model() -> String {
    let mut ifc = String::from(
        "ISO-10303-21;\nDATA;\n#1=IFCCOLOURRGB($,0.2,0.4,0.6);\n#2=IFCCOLOURRGB($,0.9,0.1,0.1);\n\
         #3=IFCSURFACESTYLERENDERING(#1,0.,$,$,$,$,$,$,.FLAT.);\n#4=IFCSURFACESTYLERENDERING(#2,0.5,$,$,$,$,$,$,.FLAT.);\n\
         #5=IFCSURFACESTYLE('blue',.BOTH.,(#3));\n#6=IFCSURFACESTYLE('red',.BOTH.,(#4));\n\
         #7=IFCSTYLEDITEM($,(#6),$);\n#8=IFCSTYLEDREPRESENTATION($,$,$,(#7));\n\
         #9=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#8),#10);\n#10=IFCMATERIAL('Brick',$,$);\n\
         #11=IFCMATERIALLIST((#10,#10));\n#12=IFCWALLTYPE('t',$,'T',$,$,$,$,$,$,.STANDARD.);\n\
         #13=IFCRELASSOCIATESMATERIAL('m',$,$,$,(#12),#11);\n",
    );
    for n in 0..3000u32 {
        let id = 100 + n * 10;
        let number = if n % 700 == 699 { "1.E400" } else { "0.1" };
        writeln!(ifc, "#{id}=IFCSTYLEDITEM(#{},(#{}),$);", 50_000 + n / 2, 5 + n % 2).unwrap();
        writeln!(ifc, "#{}=IFCRELDEFINESBYTYPE('d{n}',$,$,$,(#{}),#12);", id + 1, 60_000 + n).unwrap();
        writeln!(ifc, "#{}=IFCRELVOIDSELEMENT('v{n}',$,$,{number},#{},#{});", id + 2, 60_000 + n, 70_000 + n).unwrap();
        writeln!(ifc, "#{}=IFCRELFILLSELEMENT('f{n}',$,$,$,#{},#{});", id + 3, 70_000 + n, 80_000 + n).unwrap();
        writeln!(ifc, "#{}=IFCRELAGGREGATES('a{n}',$,$,$,#{},(#{}));", id + 4, 60_000 + n, 90_000 + n).unwrap();
    }
    ifc + "ENDSEC;\nEND-ISO-10303-21;\n"
}

fn sorted<V: Debug>(map: &FxHashMap<u32, V>) -> String {
    format!("{:?}", map.iter().collect::<BTreeMap<_, _>>())
}

/// Every map, the deferred spans and the refused records are the same on one
/// thread (the serial path) and on several.
#[test]
fn the_native_prepass_does_not_depend_on_the_thread_count() {
    let ifc = model();
    let content = ifc.as_bytes();
    let index = Arc::new(build_entity_index(content));
    let mut spans = PrepassSpans::default();
    let mut scanner = EntityScanner::new(content);
    while let Some((id, name, start, end)) = scanner.next_entity() {
        spans.stash(name, id, start, end);
    }
    let run = |threads: usize, defer: bool| {
        let decoder = || EntityDecoder::with_arc_index(content, Arc::clone(&index)).with_strict_reals();
        let mut shared = decoder();
        let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap();
        let out = pool.install(|| resolve_prepass_native(&spans, &mut shared, defer, decoder));
        let mut refused = shared.refused_record_ids();
        refused.sort_unstable();
        assert_eq!(out.void_index.len(), 2 * (3000 - 4), "a refused relation voids nothing");
        assert_eq!(out.element_material_colors.get(&60_000).map(Vec::len), Some(2), "both list members");
        [
            sorted(&out.geometry_style_index),
            sorted(&out.orphan_styled_items),
            sorted(&out.indexed_colour_index),
            sorted(&out.material_def_reprs),
            sorted(&out.element_to_material),
            sorted(&out.element_material_colors),
            sorted(&out.void_index),
            sorted(&out.filling_by_opening),
            format!("{:?}", out.deferred_attached_styled_spans),
            format!("{refused:?}"),
        ]
    };
    for defer in [false, true] {
        let serial = run(1, defer);
        assert_eq!(serial[9], "[7092, 14092, 21092, 28092]");
        assert_eq!(serial, run(2, defer), "defer={defer}");
        assert_eq!(serial, run(6, defer), "defer={defer}");
    }
}
