// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Two walls of ISSUE_098 come out as they did before #14980. Their door openings
//! end inside the wall's height, as a pocket does in a slab. Taken for pockets,
//! they kept the unmerged cut: here 480 instead of 344 triangles on #617457, and in
//! the whole model whole faces moved by a step of the snap grid (820 cm³ of
//! 27.6 m³). No other gate would see it: the census does not list this model.

#[path = "common/host_volume.rs"]
mod host_volume;

use ifc_lite_processing::{process, ProcessingRequest};
use ifc_lite_testkit::mesh::{open_edges, Key};

const FIXTURE: &str = include_str!("fixtures/issue_098_walls.ifc");

#[test]
fn door_openings_of_issue_098_are_not_pockets_14980() {
    let result = process(FIXTURE.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    // Volume in m³ and triangles as before #14980.
    for (wall, before, triangles) in [(617_457, 27.637_247, 344), (756_496, 2.217_974, 86)] {
        let volume = host_volume::volume(&result, wall);
        assert!((volume - before).abs() < 1.0e-6, "wall #{wall}: volume {volume}, before {before}");
        let meshes = || result.meshes.iter().filter(|m| m.express_id == wall);
        assert_eq!(meshes().map(|m| m.indices.len() / 3).sum::<usize>(), triangles, "wall #{wall}: triangles");
        let open: usize = meshes().map(|m| open_edges(&m.positions, &m.indices, Key::Bits)).sum();
        assert_eq!(open, 0, "wall #{wall}: open edges");
    }
}
