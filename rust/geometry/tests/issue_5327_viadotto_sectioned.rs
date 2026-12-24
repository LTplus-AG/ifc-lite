// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #5327: the buildingSMART Viadotto Acerno IFC4x3 bridge has 638
//! sectioned solids whose cross-section positions are linear placements.
//! The source and SHA-256 are pinned in tests/models/manifest.json.

use ifc_lite_core::{build_entity_index, EntityDecoder, EntityScanner};
use ifc_lite_geometry::GeometryRouter;

/// Catalogued fixture, relative to `tests/models/` (gate: `ifc_lite_testkit`).
const FIXTURE: &str = "buildingsmart/Viadotto_Acerno.ifc";

/// Twelve Span-4 intermediate diaphragms (`Diaphragm_SP04_P02/P03/P04_RC01..RC04`)
/// in `Viadotto_Acerno.ifc` author `CrossSectionPositions[1]` at `l3 + 0.20 m`
/// (`0.695–0.705 m`) past the end of their `0.495–0.505 m` `IfcPolyline`
/// directrices. Per #15022 / IFC 4.3.2.0 §8.9.3.10, bounded-curve stations
/// beyond the directrix length are refused rather than silently extrapolated.
const OUT_OF_RANGE_DIAPHRAGMS: [u32; 12] = [
    169_529, 169_559, 169_589, 169_619,
    169_651, 169_681, 169_711, 169_741,
    169_773, 169_803, 169_833, 169_863,
];

#[test]
fn viadotto_acerno_sectioned_solids_follow_deck_grade() {
    let source = ifc_lite_testkit::fixture_text_or_skip!(FIXTURE);
    let ids: Vec<u32> = {
        let mut scanner = EntityScanner::new(&source);
        std::iter::from_fn(|| scanner.next_entity())
            .filter(|(_, name, _, _)| name.eq_ignore_ascii_case("IFCSECTIONEDSOLIDHORIZONTAL"))
            .map(|(id, _, _, _)| id)
            .collect()
    };
    assert_eq!(ids.len(), 638, "Viadotto source changed; inspect the fixture and oracle");

    let index = build_entity_index(&source);
    let mut decoder = EntityDecoder::with_index(&source, index);
    let router = GeometryRouter::new();
    let mut min_z = f32::INFINITY;
    let mut max_z = f32::NEG_INFINITY;
    let mut lofted = 0usize;
    let mut refused = Vec::new();
    for id in ids {
        let entity = decoder.decode_by_id(id).expect("decode sectioned solid");
        match router.process_representation_item(&entity, &mut decoder) {
            Ok(mesh) => {
                assert!(!mesh.positions.is_empty(), "sectioned solid #{id} produced no geometry");
                lofted += 1;
                for point in mesh.positions.chunks_exact(3) {
                    min_z = min_z.min(point[2]);
                    max_z = max_z.max(point[2]);
                }
            }
            Err(error) => {
                assert!(
                    error
                        .to_string()
                        .contains("Distance must be within the geometric horizontal length"),
                    "sectioned solid #{id} failed with unexpected error: {error}",
                );
                refused.push(id);
            }
        }
    }
    assert_eq!(refused, OUT_OF_RANGE_DIAPHRAGMS, "unexpected out-of-range refusal set");
    assert_eq!(lofted, 626, "every in-range Viadotto sectioned solid must loft");
    // Deck spans roughly 50–55 m above origin. Wide bounds allow valid
    // mesh refinement while detecting the former z≈0 placement failure.
    assert!(min_z > 45.0 && min_z < 52.0, "unexpected deck min z {min_z}");
    assert!(max_z > 55.0 && max_z < 60.0, "unexpected deck max z {max_z}");
}
