// SPDX-License-Identifier: MPL-2.0
//! #14983: a round face of an `IfcAdvancedBrep` that ends at a sloping edge meets the
//! faces beside it. Made-up bars (`fixtures/cut_bars.rs`) and the two handles of a door
//! go through the router, as in the viewer.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{orient_mesh_outward, GeometryRouter, Mesh, TessellationQuality};

#[path = "fixtures/cut_bars.rs"]
mod cut_bars;
use cut_bars::Bar;

const LEVELS: [TessellationQuality; 5] = [
    TessellationQuality::Lowest,
    TessellationQuality::Low,
    TessellationQuality::Medium,
    TessellationQuality::High,
    TessellationQuality::Highest,
];

fn mesh(bar: &Bar, quality: TessellationQuality) -> Mesh {
    let source = bar.source();
    let mut decoder = EntityDecoder::new(&source);
    decoder.seed_unit_scales(1.0 / bar.unit, 1.0);
    let member = decoder.decode_by_id(26).unwrap();
    let mut mesh = GeometryRouter::with_quality(quality).process_element(&member, &mut decoder).expect("the bar meshes");
    orient_mesh_outward(&mut mesh);
    mesh
}

/// Each edge once each way between the stored corners, without any rounding.
fn is_closed(mesh: &Mesh) -> bool {
    !mesh.indices.is_empty() && EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::Reject).strictly_paired()
}

fn assert_closed(bar: &Bar) {
    for quality in LEVELS {
        let mesh = mesh(bar, quality);
        assert!(is_closed(&mesh), "{bar:?} at {quality:?}: an edge is not used once each way");
        let (volume, exact) = (signed_volume(&mesh), bar.volume() * bar.unit.powi(3));
        assert!(volume > 0.96 * exact && volume < exact, "{bar:?} at {quality:?}: volume {volume}, exact {exact}");
    }
}

#[test]
fn a_bar_with_legs_at_its_sloping_ends_is_closed_14983() {
    for slopes in [[0.0, 0.1], [0.0, 1.0], [-0.1, 0.1], [0.3, -0.4]] {
        assert_closed(&Bar { slopes, ..Bar::default() });
    }
}

#[test]
fn a_cut_bar_is_closed_in_every_unit_14983() {
    for unit in [1000.0, 1.0 / 0.3048] {
        assert_closed(&Bar { unit, ..Bar::default() });
    }
}

/// The bound of an end face may run either way, as long as it says so.
#[test]
fn a_cut_bar_whose_end_runs_backwards_is_closed_14983() {
    assert_closed(&Bar { backward: true, ..Bar::default() });
}

/// The file covers the place where the bar stands on the plate with a face of its own.
#[test]
fn a_cut_bar_on_a_plate_is_closed_14983() {
    assert_closed(&Bar { plate: true, ..Bar::default() });
}

/// Each corner is on the bar or on its leg. The face of the bar used to go on past the
/// cut, up to its highest point.
#[test]
fn a_cut_bar_ends_at_its_cut_14983() {
    let bar = Bar::default();
    for quality in LEVELS {
        let mesh = mesh(&bar, quality);
        for p in mesh.positions.chunks_exact(3) {
            let outside = bar.outside([0, 1, 2].map(|i| f64::from(p[i]) + mesh.origin[i] - bar.at[i]));
            assert!(outside < 1e-6, "{quality:?}: a corner {outside} m outside");
        }
    }
}

/// The two handles of the door, as the file has them: 23 faces each, and four round
/// corners with a sloping edge at both ends. At the finer levels the steps round these
/// corners are under 0.25 mm, which is too near, and the handles stay as they are.
#[test]
fn the_handles_of_a_door_are_closed_14983() {
    let source = ifc_lite_testkit::fixture_text_or_skip!("various/issue-604-door.ifc");
    let index = build_entity_index(&source);
    for quality in [TessellationQuality::Lowest, TessellationQuality::Low] {
        for solid in [1778, 2326] {
            let mut decoder = EntityDecoder::with_index(&source, index.clone());
            let solid = decoder.decode_by_id(solid).unwrap();
            let mut mesh = GeometryRouter::with_quality(quality).process_representation_item(&solid, &mut decoder).unwrap();
            orient_mesh_outward(&mut mesh);
            assert!(is_closed(&mesh), "#{} at {quality:?}: an edge is not used once each way", solid.id);
            assert!(signed_volume(&mesh) > 0.0, "#{} at {quality:?}: inside out", solid.id);
        }
    }
}
