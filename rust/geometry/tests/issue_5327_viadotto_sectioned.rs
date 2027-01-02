// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #5327: the buildingSMART Viadotto Acerno IFC4x3 bridge has 638
//! sectioned solids whose cross-section positions are linear placements.
//! The source and SHA-256 are pinned in tests/models/manifest.json.

use ifc_lite_core::{build_entity_index, EntityDecoder, EntityScanner};
use ifc_lite_geometry::GeometryRouter;
use rustc_hash::FxHashMap;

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

/// #16102: the twelve diaphragms are straight beams of 2.5 x 2 m that start at the
/// beginning of their line and end 0.20 m past it. Each is its beam's only solid,
/// and no opening relates to one, so a load draws them as far as the line goes.
#[test]
fn viadotto_acerno_diaphragms_past_their_line_are_drawn_to_its_end() {
    let source = ifc_lite_testkit::fixture_text_or_skip!(FIXTURE);
    let mut decoder = EntityDecoder::with_index(&source, build_entity_index(&source));
    let router = GeometryRouter::new();
    let beams: Vec<u32> = {
        let mut scanner = EntityScanner::new(&source);
        std::iter::from_fn(|| scanner.next_entity())
            .filter(|(_, name, _, _)| name.eq_ignore_ascii_case("IFCBEAM"))
            .map(|(id, _, _, _)| id)
            .collect()
    };
    let mut drawn = Vec::new();
    for id in beams {
        let beam = decoder.decode_by_id(id).expect("decode beam");
        let parts = router.process_element_with_voids_parts(&beam, &mut decoder, &FxHashMap::default());
        let (_, reports) = router.take_budget_refusal_report();
        let Some(report) = reports.first() else { continue };
        let parts = parts.expect("a reported beam is drawn");
        assert_eq!((reports.len(), parts.len()), (1, 1), "#{id}");
        let (mesh, solid) = (&parts[0], report.source_id);
        // Each corner from the line's own two points: 1.25 m to either side, from the
        // line to 2 m below it, upright although the line falls by 1.3 %.
        let line = decoder.decode_by_id(solid).unwrap().get_ref(0).unwrap();
        let points: Vec<u32> = decoder.decode_by_id(line).unwrap().get_list(0).unwrap()
            .iter().filter_map(|p| p.as_entity_ref()).collect();
        let ends: Vec<[f64; 3]> = points.into_iter().map(|p| {
            let point = decoder.decode_by_id(p).unwrap();
            std::array::from_fn(|i| point.get_list(0).unwrap()[i].as_float().unwrap())
        }).collect();
        assert_eq!(ends.len(), 2, "#{solid}");
        let run = [ends[1][0] - ends[0][0], ends[1][1] - ends[0][1]];
        let plan = f64::hypot(run[0], run[1]);
        let corners: Vec<[f64; 3]> = ends.iter().flat_map(|end| {
            [(-1.25, 0.), (1.25, 0.), (1.25, -2.), (-1.25, -2.)]
                .map(|(x, y)| [end[0] - x * run[1] / plan, end[1] + x * run[0] / plan, end[2] + y])
        }).collect();
        let near = |p: &[f32], corner: &[f64; 3]| {
            (0..3).map(|k| (mesh.origin[k] + f64::from(p[k]) - corner[k]).powi(2)).sum::<f64>().sqrt() < 1e-4
        };
        let vertices = mesh.positions.chunks_exact(3);
        assert!(vertices.clone().all(|p| corners.iter().any(|corner| near(p, corner))), "#{solid}: a stray vertex");
        assert!(corners.iter().all(|corner| vertices.clone().any(|p| near(p, corner))), "#{solid}: a missing corner");
        let volume = ifc_lite_testkit::mesh::signed_volume(&mesh.positions, &mesh.indices);
        assert!((volume - 5. * plan).abs() < 1e-3, "#{solid}: {volume} m3 over {plan} m");
        // 0.20 m, and the drawn length rounded down while the authored one is rounded up.
        assert_eq!(report.reached - u64::from(report.limit), 201, "#{solid}: {report:?}");
        drawn.push(solid);
    }
    assert_eq!(drawn, OUT_OF_RANGE_DIAPHRAGMS);
}
