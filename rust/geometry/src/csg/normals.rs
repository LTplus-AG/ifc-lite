// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::math::tol;
use crate::mesh::Mesh;
use nalgebra::{Point3, Vector3};

/// Calculate smooth normals for a mesh.
///
/// One real implementation on every target. This used to be a no-op on
/// native (a leftover of the decommissioned desktop IPC path, which
/// recomputed normals in JS): the server silently shipped EMPTY normal
/// buffers for brep/surface/swept meshes, which the parquet writer
/// zero-padded and the glTF exporter dropped — while the same model loaded
/// via wasm had real normals (alignment audit).
///
/// A triangle with a non-finite cross product (a NaN or infinite position)
/// is left out of its vertices' sums: added in, it made each of them NaN and
/// so poisoned the normals of its healthy neighbours too. The plain pass is
/// unchanged; only when its norms do not sum to a finite value are the
/// affected vertices recomputed, from their finite faces.
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn calculate_normals(mesh: &mut Mesh) {
    let vertex_count = mesh.vertex_count();
    if vertex_count == 0 {
        return;
    }

    let positions_len = mesh.positions.len();

    // Initialize normals to zero
    let mut normals = vec![Vector3::zeros(); vertex_count];

    // Accumulate face normals
    for i in (0..mesh.indices.len()).step_by(3) {
        // Bounds check for indices array
        if i + 2 >= mesh.indices.len() {
            break;
        }

        let i0 = mesh.indices[i] as usize;
        let i1 = mesh.indices[i + 1] as usize;
        let i2 = mesh.indices[i + 2] as usize;

        // Bounds check for vertex indices - skip invalid triangles
        if i0 >= vertex_count || i1 >= vertex_count || i2 >= vertex_count {
            continue;
        }
        if i0 * 3 + 2 >= positions_len || i1 * 3 + 2 >= positions_len || i2 * 3 + 2 >= positions_len
        {
            continue;
        }

        // Get triangle vertices
        let v0 = Point3::new(
            mesh.positions[i0 * 3] as f64,
            mesh.positions[i0 * 3 + 1] as f64,
            mesh.positions[i0 * 3 + 2] as f64,
        );
        let v1 = Point3::new(
            mesh.positions[i1 * 3] as f64,
            mesh.positions[i1 * 3 + 1] as f64,
            mesh.positions[i1 * 3 + 2] as f64,
        );
        let v2 = Point3::new(
            mesh.positions[i2 * 3] as f64,
            mesh.positions[i2 * 3 + 1] as f64,
            mesh.positions[i2 * 3 + 2] as f64,
        );

        // Calculate face normal
        let edge1 = v1 - v0;
        let edge2 = v2 - v0;
        let normal = edge1.cross(&edge2);

        // Accumulate normal for each vertex
        normals[i0] += normal;
        normals[i1] += normal;
        normals[i2] += normal;
    }

    // Normalize and write back
    mesh.normals.clear();
    mesh.normals.reserve(vertex_count * 3);

    // Every norm summed: one add per vertex instead of a test, and NaN or
    // infinity in any sum carries through to the total.
    let mut total = 0.0_f64;
    for normal in &normals {
        let norm = normal.norm();
        total += norm;
        let normalized = unit_or_up(normal, norm);
        mesh.normals.push(normalized.x as f32);
        mesh.normals.push(normalized.y as f32);
        mesh.normals.push(normalized.z as f32);
    }
    if !total.is_finite() {
        recompute_poisoned(mesh, &normals);
    }
}

/// `try_normalize(COARSE_DIRECTION_MIN_LEN)` given the norm, or `+Z`.
#[inline(always)]
fn unit_or_up(sum: &Vector3<f64>, norm: f64) -> Vector3<f64> {
    if norm <= tol::COARSE_DIRECTION_MIN_LEN {
        Vector3::new(0.0, 0.0, 1.0)
    } else {
        sum.unscale(norm)
    }
}

/// Recompute every vertex whose sum is not finite from its faces with a
/// finite cross product only.
#[cold]
fn recompute_poisoned(mesh: &mut Mesh, sums: &[Vector3<f64>]) {
    let poisoned: Vec<bool> = sums.iter().map(|n| !n.norm().is_finite()).collect();
    let point = |i: usize| {
        let p = &mesh.positions[i * 3..i * 3 + 3];
        Point3::new(p[0] as f64, p[1] as f64, p[2] as f64)
    };
    let mut fixed = vec![Vector3::zeros(); sums.len()];
    for tri in mesh.indices.chunks_exact(3) {
        let corners = [tri[0], tri[1], tri[2]].map(|i| i as usize);
        // Same skip as the plain pass; `vertex_count` bounds the reads.
        if corners.iter().any(|&i| i >= sums.len()) || !corners.iter().any(|&i| poisoned[i]) {
            continue;
        }
        let v0 = point(corners[0]);
        let normal = (point(corners[1]) - v0).cross(&(point(corners[2]) - v0));
        // A NaN or infinite component makes the component sum non-finite.
        if !(normal.x + normal.y + normal.z).is_finite() {
            continue;
        }
        for i in corners {
            fixed[i] += normal;
        }
    }
    for (v, sum) in fixed.iter().enumerate() {
        if poisoned[v] {
            let normal = unit_or_up(sum, sum.norm());
            mesh.normals[v * 3..v * 3 + 3].copy_from_slice(&[normal.x as f32, normal.y as f32, normal.z as f32]);
        }
    }
}

#[cfg(test)]
#[path = "normals_tests.rs"]
mod tests;
