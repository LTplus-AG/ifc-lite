// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression test for issue #860 — IFC4.3's concrete stratum subtypes
//! must be recognised as geometry-bearing IfcGeotechnicalStratum even
//! though the auto-generated schema enum only exposes the abstract base.
//!
//! Pre-fix: `has_geometry_by_name("IFCSOLIDSTRATUM")` returned `false`,
//! and the wasm geometry pipeline silently skipped every stratum element
//! in the user's UT_Tin_in_MGA_56 terrain fixture.
//!
//! The three keywords are not EXPRESS entities, so `IfcType::from_str` keeps
//! them as `Unknown` (#4203): a keyword round-trip proves nothing, since any
//! unknown name round-trips. What #860 needs is the geometry predicate, for
//! exactly these aliases and not for every unknown `…STRATUM` keyword.

use ifc_lite_core::{has_geometry_by_name, is_exporter_stratum_alias};

#[test]
fn has_geometry_by_name_passes_for_all_stratum_subtypes() {
    // Uppercase as the scanner hands most keywords over, and in the mixed
    // case an exporter may write.
    for name in ["IFCSOLIDSTRATUM", "IFCVOIDSTRATUM", "IFCWATERSTRATUM", "IfcSolidStratum"] {
        assert!(
            has_geometry_by_name(name),
            "{name} must report has_geometry=true; pre-fix it returned false \
             and the wasm pipeline silently dropped every stratum element \
             from the spatial tree (issue #860)."
        );
    }
}

#[test]
fn an_unknown_stratum_keyword_is_not_geometry() {
    // The control: the override is the three aliases, not a name pattern.
    assert!(!is_exporter_stratum_alias("IFCVENDORSTRATUM"));
    assert!(!has_geometry_by_name("IFCVENDORSTRATUM"));
}
