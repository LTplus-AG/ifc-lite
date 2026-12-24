// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What is read off a finished product, in the product's own frame.

use super::case::Site;
use ifc_lite_geometry::mesh_check::{directed_closed, is_watertight, signed_volume, VertexKey};
use ifc_lite_geometry::Mesh;
use ifc_lite_processing::ProcessingResult;
use ifc_lite_testkit::mesh::{open_edges, Key};
use std::collections::HashSet;

/// The measures of one product; lengths in metres.
#[derive(Debug)]
pub struct Measured {
    /// Signed: negative when the surface faces inwards.
    pub volume: f64,
    pub area: f64,
    /// In the product's own frame.
    pub bounds: ([f64; 3], [f64; 3]),
    pub triangles: usize,
    /// Vertices minus edges plus faces. For `p` closed pieces with `h`
    /// through holes in all, `2p - 2h`: it counts holes as a whole number.
    pub euler: i64,
    /// Edges not shared by exactly two triangles, vertices compared exactly.
    pub open_edges: usize,
    /// Each edge used once each way, vertices 0.1 mm apart taken as one.
    pub watertight: bool,
    /// Each edge used as often one way as the other.
    pub balanced: bool,
}

/// All vertices of product `id`, in its own frame.
pub fn vertices(result: &ProcessingResult, id: u32, site: &Site) -> Vec<[f64; 3]> {
    let to_world = result.frame.world_mapper();
    let meshes = result.meshes.iter().filter(|m| m.express_id == id);
    meshes
        .flat_map(|m| m.positions.chunks_exact(3).map(|p| (m.origin, p)))
        .map(|(o, p)| site.to_local(to_world([0, 1, 2].map(|k| f64::from(p[k]) + o[k]))))
        .collect()
}

/// The one of `corners` that lies farthest from the nearest vertex of product
/// `id`, and how far.
pub fn farthest_corner(
    result: &ProcessingResult,
    id: u32,
    site: &Site,
    corners: &[[f64; 3]],
) -> Option<([f64; 3], f64)> {
    let vertices = vertices(result, id, site);
    let distance = |a: &[f64; 3], b: &[f64; 3]| {
        let d = [0, 1, 2].map(|k| a[k] - b[k]);
        (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt()
    };
    corners
        .iter()
        .map(|corner| {
            let nearest = vertices
                .iter()
                .fold(f64::INFINITY, |least, v| least.min(distance(v, corner)));
            (*corner, nearest)
        })
        .max_by(|a, b| a.1.total_cmp(&b.1))
}

/// The product `id`, all its meshes together, or `None` when it has no
/// triangles. `site` is where the case placed it.
pub fn measure(result: &ProcessingResult, id: u32, site: &Site) -> Option<Measured> {
    let to_world = result.frame.world_mapper();
    let mut mesh = Mesh::new();
    let mut bounds = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    let mut origin = None;
    for part in result
        .meshes
        .iter()
        .filter(|m| m.express_id == id && !m.indices.is_empty())
    {
        // Parts are joined relative to the first one's origin, so a single
        // mesh keeps its exact bits.
        let origin = *origin.get_or_insert(part.origin);
        let first = (mesh.positions.len() / 3) as u32;
        for p in part.positions.chunks_exact(3) {
            mesh.positions
                .extend([0, 1, 2].map(|k| (f64::from(p[k]) + (part.origin[k] - origin[k])) as f32));
        }
        mesh.indices.extend(part.indices.iter().map(|i| i + first));
        for &i in &part.indices {
            let p = &part.positions[i as usize * 3..][..3];
            let local = site.to_local(to_world(
                [0, 1, 2].map(|k| f64::from(p[k]) + part.origin[k]),
            ));
            for (k, v) in local.into_iter().enumerate() {
                bounds.0[k] = bounds.0[k].min(v);
                bounds.1[k] = bounds.1[k].max(v);
            }
        }
    }
    origin?;
    assert!(
        mesh.positions.iter().all(|v| v.is_finite()),
        "#{id} has a vertex that is not a number"
    );
    Some(Measured {
        volume: signed_volume(&mesh),
        area: area(&mesh),
        bounds,
        triangles: mesh.indices.len() / 3,
        euler: euler(&mesh),
        open_edges: open_edges(&mesh.positions, &mesh.indices, Key::Bits),
        watertight: is_watertight(&mesh),
        balanced: directed_closed(&mesh),
    })
}

fn corner(mesh: &Mesh, i: u32) -> [f32; 3] {
    let b = i as usize * 3;
    [
        mesh.positions[b],
        mesh.positions[b + 1],
        mesh.positions[b + 2],
    ]
}

fn area(mesh: &Mesh) -> f64 {
    let doubled = mesh.indices.chunks_exact(3).map(|t| {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| corner(mesh, i).map(f64::from));
        let (u, v) = (
            [0, 1, 2].map(|k| b[k] - a[k]),
            [0, 1, 2].map(|k| c[k] - a[k]),
        );
        let n = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ];
        n.iter().map(|x| x * x).sum::<f64>().sqrt()
    });
    doubled.sum::<f64>() / 2.0
}

/// On a closed surface every triangle has three half edges, so
/// `V - E + F = V - F / 2`. Triangles with a repeated corner are left out.
fn euler(mesh: &Mesh) -> i64 {
    let key = |i| {
        VertexKey::BitsZeroFolded
            .point(corner(mesh, i))
            .expect("a position key")
    };
    let (mut vertices, mut faces) = (HashSet::new(), 0i64);
    for t in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [key(t[0]), key(t[1]), key(t[2])];
        if a != b && b != c && c != a {
            vertices.extend([a, b, c]);
            faces += 1;
        }
    }
    vertices.len() as i64 - faces / 2
}
