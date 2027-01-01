// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The plates of a layered slab, each with the recesses of every layer subtracted.
//! Most of those recesses are apart from the plate or only touch it. The touching
//! ones used to spend the work limit of the element, and the recess in the plate
//! itself was then refused: the plates were 239 to 363 litres too big (#16102).

use ifc_lite_geometry::kernel::budget;
use ifc_lite_processing::{process, ProcessingRequest};
use ifc_lite_testkit::mesh::{open_edges, signed_volume, Key};
use std::sync::Arc;

/// Litres. Corners are stored as `f32`, each rounded where it lies. #458857 and #469706
/// have the same volume in the file, to a hundredth of a litre, and come out 0.016 litres
/// apart, so a closer limit would measure the rounding.
const TOLERANCE: f64 = 0.02;

/// One test only: the work limit belongs to the whole process. Without the model it is
/// skipped, and fails where fixtures are required.
#[test]
fn every_plate_of_a_layered_slab_gets_its_own_recess() {
    let bytes = ifc_lite_testkit::fixture_bytes_or_skip!("ara3d/S_Office_Integrated Design Archi.ifc");
    // The second pass has to manage with three quarters of the limit, so that another
    // triangulation of the same plate doesn't bring the fault back.
    for limit in [budget::DEFAULT_ELEMENT_CAP, budget::DEFAULT_ELEMENT_CAP / 4 * 3] {
        budget::set_element_cap(Some(limit));
        // Litres, calculated from the profiles and depths in the file.
        for (plate, expected) in [(448_019, 5_446.18), (458_857, 8_169.27), (469_706, 8_169.27)] {
            let request = ProcessingRequest::full_pass().ids(Some(Arc::new([plate].into())));
            let result = process(&bytes, &request, &mut ());
            let litres: f64 = result.meshes.iter().filter(|m| m.express_id == plate)
                .map(|m| signed_volume(&m.positions, &m.indices) * 1000.0)
                .sum();
            assert!((litres - expected).abs() < TOLERANCE, "#{plate}, {limit}: {litres} instead of {expected} litres");
            let open: usize = result.meshes.iter().filter(|m| m.express_id == plate)
                .map(|m| open_edges(&m.positions, &m.indices, Key::Bits))
                .sum();
            assert_eq!(open, 0, "#{plate}, {limit}");
            // A solid apart from the plate is on record as well, and is no refused cut.
            let refused: Vec<_> = result.stats.geometry_diagnostics.iter().flat_map(|d| &d.failures_by_reason)
                .filter(|r| r.reason != "NoBoundsOverlap")
                .collect();
            assert!(refused.is_empty(), "#{plate}, {limit}: {refused:?}");
        }
    }
}
