// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The SI prefix of a unit declaration, split out of `units.rs` to keep that
//! module inside its module-size budget.

use crate::schema_gen::DecodedEntity;
use crate::slot;
use crate::unit_labels::si_prefix_ignore_ascii_case;

/// The SI-prefix multiplier of an `IFCSIUNIT` (attr 2), in any case: absent or
/// `$` means the base unit.
///
/// A prefix that is not an `IfcSIPrefix` member (`.BANANA.`) also gives the
/// base unit, so the file still loads, but it is a guess and is reported
/// (#14565) through the crate's report sink. The TypeScript twin,
/// `siPrefixScale` in packages/parser/src/unit-extractor.ts, does the same.
pub(super) fn si_prefix_scale(unit: &DecodedEntity) -> f64 {
    let Some(prefix) = unit.enum_at(slot::IfcSIUnit::PREFIX) else {
        return 1.0;
    };
    si_prefix_ignore_ascii_case(prefix).map_or_else(
        || {
            crate::parser::emit_report(&format!(
                "units: Unrecognized SI prefix \"{}\" on unit #{}, reading the unit without a prefix",
                prefix.to_ascii_uppercase(),
                unit.id
            ));
            1.0
        },
        |row| row.factor,
    )
}
