// SPDX-License-Identifier: MPL-2.0
//! The two synthetic IFC files from #15465. The reporter saw zero
//! failures even when the extension changed the solid being subtracted.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::mesh_check::{
    is_watertight, signed_volume, Degenerate, EdgeLedger, VertexKey,
};
use ifc_lite_geometry::{void_index_from_content, GeometryRouter, Mesh};

const TOL: f64 = 1e-4; // 0.1 mm, allowing for the kernel grid.

fn cut(content: &str) -> Mesh {
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let voids = void_index_from_content(content, &mut decoder);
    let host = decoder.decode_by_id(50).unwrap();
    let router = GeometryRouter::with_scale(1.0);
    let mesh = router
        .process_element_with_voids(&host, &mut decoder, &voids)
        .unwrap();
    assert!(router.take_csg_failures().is_empty());
    let exact = EdgeLedger::build(&mesh, VertexKey::BitsZeroFolded, Degenerate::Reject);
    assert!(
        !exact.is_empty() && exact.strictly_paired(),
        "unpaired mesh at stored positions"
    );
    assert!(is_watertight(&mesh));
    mesh
}

// Use only referenced vertices. Both hosts have identity placement, in metres.
fn corners(mesh: &Mesh) -> impl Iterator<Item = [f64; 3]> + '_ {
    mesh.indices.iter().map(move |&i| {
        std::array::from_fn(|k| mesh.origin[k] + f64::from(mesh.positions[3 * i as usize + k]))
    })
}

fn check_top(mesh: &Mesh, top: f64, plane: impl Fn(f64, f64) -> f64) {
    let mut highest = f64::NEG_INFINITY;
    for [x, y, z] in corners(mesh) {
        assert!(
            z <= plane(x, y) + TOL,
            "material above the cut at ({x}, {y}, {z})"
        );
        highest = highest.max(z);
    }
    assert!((highest - top).abs() < TOL, "top {highest}, expected {top}");
}

fn expect_corner(mesh: &Mesh, [x, y, z]: [f64; 3]) {
    assert!(
        corners(mesh)
            .any(|[a, b, c]| (a - x).abs() < TOL && (b - y).abs() < TOL && (c - z).abs() < TOL),
        "missing cut corner ({x}, {y}, {z})"
    );
}

#[test]
fn hollow_tube_keeps_both_rims_15465() {
    let mesh = cut(include_str!("fixtures/issue_15465_hollow_tube.ifc"));
    // The linear fall cancels across the concentric squares. Mean height 2 m.
    let volume = signed_volume(&mesh);
    let expected = (0.2 * 0.2 - 0.18 * 0.18) * 2.0;
    assert!((volume - expected).abs() < 3e-5, "tube volume {volume}");
    check_top(&mesh, 2.010, |_, y| 2.0 + 0.1 * y);
    for r in [0.09, 0.10] {
        for x in [-r, r] {
            for y in [-r, r] {
                expect_corner(&mesh, [x, y, 2.0 + 0.1 * y]);
            }
        }
    }
}

#[test]
fn slope_across_the_wall_survives_15465() {
    let mesh = cut(include_str!("fixtures/issue_15465_sloped_wall.ifc"));
    // A pivot about mid-thickness preserves the 2.3 m mean height.
    let volume = signed_volume(&mesh);
    assert!(
        (volume - 3.0 * 0.3 * 2.3).abs() < 1e-4,
        "wall volume {volume}"
    );
    check_top(&mesh, 2.6, |x, y| 2.0 + 0.1 * x + y);
    for point in [[0., 0., 2.], [3., 0., 2.3], [0., 0.3, 2.3], [3., 0.3, 2.6]] {
        expect_corner(&mesh, point);
    }
}
