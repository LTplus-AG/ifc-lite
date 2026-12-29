// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{system_name, EntityDecoder, SystemMemo};
use ifc_lite_core::build_entity_index;
use std::fmt::Write;

#[test]
fn a_long_system_name_is_shared_across_the_chain_14106() {
    // Check the allocation itself. A short chain keeps a regression cheap
    // even when the implementation copies the full 64 KiB name per hop.
    let name = "X".repeat(64 * 1024);
    let mut text = format!("DATA;\n#1=IFCCLASSIFICATION($,$,$,'{name}',$,$,$);\n");
    for id in 2..=257 {
        writeln!(text, "#{id}=IFCCLASSIFICATIONREFERENCE($,$,$,#{},$,$);", id - 1).unwrap();
    }
    text.push_str("ENDSEC;\n");
    let bytes = text.as_bytes();
    let mut decoder = EntityDecoder::with_index(bytes, build_entity_index(bytes));
    let mut memo = SystemMemo::new();
    for start in [257, 128] {
        let resolved = system_name(&mut decoder, &mut memo, start).unwrap();
        assert_eq!(resolved.as_str(), name);
        assert_eq!(memo.len(), 257);
        let terminal = memo[&1].as_deref().unwrap();
        assert!(memo.values().all(|entry| std::ptr::eq(entry.as_deref().unwrap(), terminal)),
            "the split should retain a single copy of the terminal name");
    }
}
