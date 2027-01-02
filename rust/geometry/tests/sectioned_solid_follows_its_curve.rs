// SPDX-License-Identifier: MPL-2.0

//! Sectioned solids on an `IfcGradientCurve` must stand square to the plan
//! curve itself, not to the chords it is sampled to. Expected points: the
//! plan's arcs and clothoids integrated from the file by a separate program
//! (16-point Gauss per 5 m), sections upright. The source and SHA-256 are
//! pinned in tests/models/manifest.json.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::GeometryRouter;

/// Catalogued fixture, relative to `tests/models/` (gate: `ifc_lite_testkit`).
const FIXTURE: &str = "buildingsmart/Viadotto_Acerno.ifc";

/// `RCSlab_Span18`, 26.18 m long at a plan radius near 600 m.
const SLAB: u32 = 161_035;

/// Outer corners of its first and last section.
const ENDS: [[f64; 3]; 8] = [
    [-28.672521, 444.983216, 50.654385],
    [-28.672521, 444.983216, 51.116885],
    [-16.673056, 444.869863, 50.854385],
    [-16.673056, 444.869863, 50.654385],
    [-27.879779, 471.352347, 50.355783],
    [-27.879779, 471.352347, 50.555783],
    [-15.890985, 470.833852, 50.555783],
    [-15.890985, 470.833852, 50.355783],
];

/// One 32-bit step at 470 m is 0.03 mm.
const STORED_M: f64 = 5.0e-5;

#[test]
fn a_deck_slab_ends_square_to_the_plan_curve() {
    let source = ifc_lite_testkit::fixture_text_or_skip!(FIXTURE);
    let mut decoder = EntityDecoder::with_index(&source, build_entity_index(&source));
    let solid = decoder.decode_by_id(SLAB).expect("decode sectioned solid");
    let mesh = GeometryRouter::new().process_representation_item(&solid, &mut decoder).expect("mesh");
    for corner in ENDS {
        let off = mesh
            .positions
            .chunks_exact(3)
            .map(|p| (0..3).map(|k| (f64::from(p[k]) + mesh.origin[k] - corner[k]).powi(2)).sum::<f64>().sqrt())
            .fold(f64::INFINITY, f64::min);
        // Before: up to 3.5 mm here, because a section took its chord's heading.
        assert!(off < STORED_M, "{corner:?} is {:.3} mm from the mesh", off * 1e3);
    }
}
