// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression for #15035: `IfcWall` #179109 and #179122 in `Viadotto_Acerno.ifc`
//! are inward-authored `IfcPolygonalFaceSet` solids whose duplicate corners
//! sit ~1 µm apart (1 f32 ULP). Both must close and orient outward regardless
//! of where they stand relative to the 10 µm weld grid.

use ifc_lite_processing::{process_geometry, MeshData};

const FIXTURE: &str = "buildingsmart/Viadotto_Acerno.ifc";

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// AABB-centred signed volume so large coordinates do not lose precision.
fn signed_volume(mesh: &MeshData) -> f64 {
    if mesh.indices.len() < 3 {
        return 0.0;
    }
    let at = |i: u32| [0, 1, 2].map(|k| f64::from(mesh.positions[i as usize * 3 + k]));
    let origin = at(mesh.indices[0]);
    let rel = |i: u32| {
        let p = at(i);
        [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]]
    };
    mesh.indices
        .chunks_exact(3)
        .map(|t| dot(rel(t[0]), cross(rel(t[1]), rel(t[2]))) / 6.0)
        .sum()
}

struct LocalFrameGuard;

impl LocalFrameGuard {
    fn enable() -> Self {
        ifc_lite_geometry::local_frame_set_enabled_override(Some(true));
        Self
    }
}

impl Drop for LocalFrameGuard {
    fn drop(&mut self) {
        ifc_lite_geometry::local_frame_set_enabled_override(None);
    }
}

#[test]
fn viadotto_acerno_walls_179109_and_179122_both_orient_outward_15035() {
    let Some(content) = ifc_lite_testkit::fixture_text(FIXTURE) else {
        return;
    };
    let _local_frame = LocalFrameGuard::enable();
    let result = process_geometry(&content);
    for id in [179109u32, 179122u32] {
        let meshes: Vec<&MeshData> =
            result.meshes.iter().filter(|m| m.express_id == id).collect();
        assert!(!meshes.is_empty(), "expected mesh for IfcWall #{id}");
        let total_vol: f64 = meshes.iter().map(|m| signed_volume(m)).sum();
        assert!(
            (70.0..85.0).contains(&total_vol),
            "IfcWall #{id} must face outward (~+76.56 m³), got {total_vol:.3} m³"
        );
        for mesh in meshes {
            let at = |i: u32| [0, 1, 2].map(|k| f64::from(mesh.positions[i as usize * 3 + k]));
            for t in mesh.indices.chunks_exact(3) {
                let (a, b, c) = (at(t[0]), at(t[1]), at(t[2]));
                let face = cross(
                    [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
                    [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
                );
                if dot(face, face) == 0.0 {
                    continue;
                }
                for &idx in t {
                    let n = [0, 1, 2].map(|k| f64::from(mesh.normals[idx as usize * 3 + k]));
                    assert!(
                        dot(n, face) > 0.0,
                        "IfcWall #{id} vertex normal {n:?} opposes triangle winding {face:?}"
                    );
                }
            }
        }
    }
    // #15035: six IfcMember instances of IfcPolygonalFaceSet #159065 combine
    // internally reversed face pairs with a 10 µm grid-split corner and must
    // orient outward (~+0.0014 m³) like their 195 siblings, not -0.0137 m³.
    for id in [228_842u32, 229_527, 232_267, 237_473, 240_624, 249_940] {
        let meshes: Vec<&MeshData> =
            result.meshes.iter().filter(|m| m.express_id == id).collect();
        assert!(!meshes.is_empty(), "expected mesh for IfcMember #{id}");
        let total_vol: f64 = meshes.iter().map(|m| signed_volume(m)).sum();
        assert!(
            (5.0e-4..5.0e-3).contains(&total_vol),
            "IfcMember #{id} must face outward (~+0.0014 m³), got {total_vol:.6} m³"
        );
    }
}
