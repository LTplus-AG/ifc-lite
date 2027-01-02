// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_processing::process_geometry;
use ifc_lite_testkit::mesh::signed_volume;

/// #14843: AC20 wall #18698 has two through doors. Each opening has a second
/// solid outside the wall, touching the first at the near face. Recess padding
/// must not switch the whole wall to a snapped cut and shrink its thickness.
#[test]
fn exterior_door_halves_preserve_the_authored_wall_volume() {
    let content = ifc_lite_testkit::fixture_bytes_or_skip!("ara3d/AC20-FZK-Haus.ifc");
    let result = process_geometry(&content);
    let actual: f64 = result
        .meshes
        .iter()
        .filter(|mesh| mesh.express_id == 18698)
        .map(|mesh| signed_volume(&mesh.positions, &mesh.indices))
        .sum();

    // Profile #18662 spans x = 0.30..7.41 m. Only the two 885 × 2010 mm
    // door footprints remove material. Allow 35 ml for coordinate rounding.
    let expected = ((7.41 - 0.30) * 2.50 - 2.0 * 0.885 * 2.01) * 0.24;
    assert!(
        (actual - expected).abs() <= 3.5e-5,
        "AC20 wall #18698: {actual:.9} m³, expected {expected:.9} m³"
    );
}
