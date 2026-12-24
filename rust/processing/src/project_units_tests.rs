// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

#[path = "../tests/common/mixed_units_14634.rs"]
mod mixed_units;

use super::*;
use ifc_lite_core::build_entity_index;
use mixed_units::{id, model, with_a_refused_unit, BEAM, METRE, MILLIMETRE_DEGREE, WALL};

/// The log names a later project whose elements are missing, and only then.
#[test]
fn the_log_says_that_a_later_project_is_refused() {
    let elements = [id(0, BEAM), id(1, BEAM), id(1, WALL)];
    let notes_of = |file: &str| {
        let content = file.as_bytes();
        let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
        let units = units_of_file(content, &mut decoder).expect("the units differ");
        notes(&units, &elements, &mut decoder).into_iter().filter(|note| note.contains("not drawn")).collect::<Vec<_>>()
    };
    assert_eq!(
        notes_of(&with_a_refused_unit()),
        ["A later project of this file has an unusable length unit (factor #2107), so 2 of its elements are not drawn."]
    );
    assert!(notes_of(&model([METRE, MILLIMETRE_DEGREE])).is_empty());
}
