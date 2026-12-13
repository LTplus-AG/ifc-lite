// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_geometry::triangulate_terrain_pslg;

// #13243: the initial super-triangle must enclose even the extreme hull vertices.
#[test]
fn terrain_cdt_covers_the_full_translated_rectangle() {
    let points = [[100., -20.], [108., -20.], [108., -17.], [100., -17.]];
    let mesh = triangulate_terrain_pslg(&points, &[(0, 2)]).expect("valid diagonal");
    assert_eq!(mesh.indices.len(), 6);
    let mut area = 0.;
    for face in mesh.indices.chunks_exact(3) {
        assert!(face.contains(&0) && face.contains(&2), "missing diagonal");
        let [a, b, c] = [face[0], face[1], face[2]].map(|i| mesh.points[i]);
        area += ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).abs() / 2.;
    }
    assert_eq!(area, 24.);
}
