// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Beam #315763 of ISSUE_129 (`IfcBooleanClippingResult`, four half-spaces, no
//! opening) is closed. The first version of the #14980 fold repair also ran on
//! the operands of such a chain and left the beam with 29 open edges, 6 of them
//! still open at 1 mm. No gate saw it: the census lists hosts with openings only.
//!
//! The fixture is that beam alone, with its placements and all lengths as they
//! were authored. `kernel/mesh_bridge/beam_315763_tests.rs` holds the one
//! boolean step that failed.

#[path = "common/host_volume.rs"]
mod host_volume;

use ifc_lite_processing::{process, ProcessingRequest};
use ifc_lite_testkit::mesh::{open_edges, Key};

const FIXTURE: &str = include_str!("fixtures/issue_129_beam_315763.ifc");
const BEAM: u32 = 315_763;

#[test]
fn beam_315763_of_issue_129_is_closed() {
    let result = process(FIXTURE.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    let volume = host_volume::volume(&result, BEAM);
    // 32 triangles and 0.471865 m3 before #14980 and with its final version.
    assert!((volume - 0.471_865).abs() < 1.0e-5, "beam volume {volume}");
    let beam = result.meshes.iter().filter(|m| m.express_id == BEAM);
    let open: usize = beam.map(|m| open_edges(&m.positions, &m.indices, Key::Bits)).sum();
    assert_eq!(open, 0, "open edges in beam #{BEAM}");
}
