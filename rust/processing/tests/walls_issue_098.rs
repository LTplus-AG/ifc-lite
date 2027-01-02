// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Two walls of ISSUE_098 come out as they did before #14980. Their door openings
//! end inside the wall's height, as a pocket does in a slab. Taken for pockets,
//! they kept the unmerged cut, and whole faces moved by a step of the snap grid:
//! 820 cm³ of 27.6 m³ on #617457 in the browser. No other gate would see it, as
//! the census does not list this model.

#[path = "common/host_volume.rs"]
mod host_volume;

use ifc_lite_geometry::local_frame_set_enabled_override;
use ifc_lite_processing::{process, ProcessingRequest};
use ifc_lite_testkit::mesh::{open_edges, Key};

/// In a folder of its own: `result_cache.rs` takes every file beside it and also
/// compares the hits of the point cache. Each worker has one, so with two walls
/// sharing points the count depends on who cuts which.
const FIXTURE: &str = include_str!("fixtures/walls_14980/issue_098.ifc");
/// The direction each wall runs in.
const AUTHORED: [&str; 2] = [
    "#617434=IFCDIRECTION((0.84121956496144,-0.540693668842244,0.));",
    "#756458=IFCDIRECTION((0.141815379141334,0.989893124654879,0.));",
];

/// The fixture as authored, or with both walls turned to run along `[x, y]`.
fn walls(run: Option<[f64; 2]>) -> String {
    let Some([x, y]) = run else { return FIXTURE.into() };
    AUTHORED.iter().fold(FIXTURE.to_string(), |text, line| {
        assert!(text.contains(line));
        let (id, _) = line.split_once('=').unwrap();
        text.replace(line, &format!("{id}=IFCDIRECTION(({x:?},{y:?},0.));"))
    })
}

/// Along an axis a wall is cut in the building's frame. Turned in plan it is cut in
/// its own, where its thickness lies along Z and it looks like a slab. `local` is
/// the browser's way: each element relative to its own origin. That switch is
/// global, so this stays one test.
#[test]
fn door_openings_of_issue_098_are_not_pockets_14980() {
    // Volume in m³ and triangles as before #14980.
    let before = [
        (false, None, [(617_457, 27.637_375_616, 418), (756_496, 2.217_981_115, 184)]),
        (false, Some([1.0, 0.0]), [(617_457, 27.637_318_056, 212), (756_496, 2.217_960_347, 90)]),
        (false, Some([0.8660254037844386, 0.5]), [(617_457, 27.637_415_289, 414), (756_496, 2.217_928_087, 96)]),
        (false, Some([0.6, 0.8]), [(617_457, 27.637_406_909, 408), (756_496, 2.217_952_864, 126)]),
        (true, None, [(617_457, 27.637_247_286, 344), (756_496, 2.217_973_654, 84)]),
        (true, Some([1.0, 0.0]), [(617_457, 27.637_422_025, 212), (756_496, 2.217_895_830, 82)]),
        (true, Some([0.8660254037844386, 0.5]), [(617_457, 27.637_289_315, 426), (756_496, 2.217_960_280, 162)]),
        (true, Some([0.6, 0.8]), [(617_457, 27.637_250_930, 330), (756_496, 2.217_918_481, 106)]),
    ];
    let mut wrong = Vec::new();
    for (local, run, rows) in before {
        local_frame_set_enabled_override(Some(local));
        let result = process(walls(run).as_bytes(), &ProcessingRequest::full_pass(), &mut ());
        for (wall, volume, triangles) in rows {
            let meshes = || result.meshes.iter().filter(|m| m.express_id == wall);
            let found = host_volume::volume(&result, wall);
            let count = meshes().map(|m| m.indices.len() / 3).sum::<usize>();
            let open: usize = meshes().map(|m| open_edges(&m.positions, &m.indices, Key::Bits)).sum();
            if (found - volume).abs() >= 1.0e-6 || count != triangles || open != 0 {
                wrong.push(format!(
                    "wall #{wall} along {run:?}, own origin {local}: {found:.9} m³, {count} triangles, {open} open edges; before {volume} and {triangles}",
                ));
            }
        }
    }
    local_frame_set_enabled_override(None);
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}
