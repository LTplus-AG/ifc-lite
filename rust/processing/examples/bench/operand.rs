// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/// Both benchmarks accept paths and option values, but a following flag
/// is never a value. A path starting with a dash can use a ./ prefix.
pub(super) fn parse(value: String) -> Result<String, String> {
    if value.starts_with('-') {
        return Err(format!("expected an argument, got flag {value:?}"));
    }
    Ok(value)
}
