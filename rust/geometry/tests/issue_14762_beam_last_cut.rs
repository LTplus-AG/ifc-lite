// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14762: the last of eight cuts turned a closed beam into an open one.
//! The fixture is that beam alone: 10.5 x 0.25 x 0.9 m, in millimetres.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{local_frame_set_enabled_override, GeometryRouter, Mesh};

const FIXTURE: &str = include_str!("fixtures/issue_14762_beam.ifc");
const BEAM: u32 = 23211;
/// The block less the union of its cuts, worked out by hand from the file, in m3.
const VOLUME: f64 = 2.351_763;

fn beam(own_origin: bool) -> Mesh {
    local_frame_set_enabled_override(Some(own_origin));
    let mut decoder = EntityDecoder::with_index(FIXTURE, build_entity_index(FIXTURE));
    let router = GeometryRouter::with_units(FIXTURE, &mut decoder);
    let beam = decoder.decode_by_id(BEAM).expect("decode the beam");
    let mesh = router.process_element_with_voids(&beam, &mut decoder, &Default::default());
    local_frame_set_enabled_override(None);
    mesh.expect("mesh the beam")
}

fn volume(mesh: &Mesh) -> f64 {
    let first: [f64; 3] = std::array::from_fn(|k| f64::from(mesh.positions[k]));
    let corner = |i: u32| -> [f64; 3] { std::array::from_fn(|k| f64::from(mesh.positions[i as usize * 3 + k]) - first[k]) };
    mesh.indices
        .chunks_exact(3)
        .map(|t| {
            let [a, b, c] = [t[0], t[1], t[2]].map(corner);
            a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])
        })
        .sum::<f64>()
        / 6.
}

#[test]
fn issue_14762_the_last_cut_leaves_the_beam_closed() {
    let mut results = Vec::new();
    for own_origin in [false, true] {
        let mesh = beam(own_origin);
        let edges = EdgeLedger::build(&mesh, VertexKey::BitsZeroFolded, Degenerate::SkipEdge);
        let open = edges.unbalanced().count();
        let volume = volume(&mesh);
        println!("own origin {own_origin}: {open} open edges, {volume} m3");
        results.push((own_origin, open, volume));
    }
    for (own_origin, open, volume) in results {
        assert_eq!(open, 0, "open edges, own origin {own_origin}");
        assert!((volume - VOLUME).abs() < 5e-5, "{volume} m3, own origin {own_origin}");
    }
}
