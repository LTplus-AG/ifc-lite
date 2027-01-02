// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Per-shell burial detection for disconnected multi-shell meshes (#15596).
//! Faithful port of `packages/clash/src/engine-ts/shells.ts`: union-find order,
//! exact coordinate welding, probe order, and AABB bounds match bit-for-bit.

use std::cell::OnceCell;
use std::cmp::Ordering;
use std::collections::hash_map::Entry;
use std::collections::HashMap;

use crate::aabb::{aabb_contains, Aabb};
use crate::depth::{clearly_inside, surface_clearance};
use crate::tri_mesh::TriMesh;
use crate::vec3::Vec3;

#[inline]
fn point_in_aabb(b: &Aabb, p: Vec3) -> bool {
    (b.min[0]..=b.max[0]).contains(&p[0])
        && (b.min[1]..=b.max[1]).contains(&p[1])
        && (b.min[2]..=b.max[2]).contains(&p[2])
}

#[inline]
fn canon_bits(v: f64) -> u64 {
    if v == 0.0 {
        0.0f64.to_bits()
    } else {
        v.to_bits()
    }
}

fn uf_find(parent: &mut [u32], mut x: u32) -> u32 {
    while parent[x as usize] != x {
        let gp = parent[parent[x as usize] as usize];
        parent[x as usize] = gp;
        x = gp;
    }
    x
}

fn uf_union(parent: &mut [u32], a: u32, b: u32) {
    let ra = uf_find(parent, a);
    let rb = uf_find(parent, b);
    match ra.cmp(&rb) {
        Ordering::Less => parent[rb as usize] = ra,
        Ordering::Greater => parent[ra as usize] = rb,
        Ordering::Equal => {}
    }
}

struct ShellComponent {
    bounds: Aabb,
    sum: Vec3,
    vertices: Vec<u32>,
}

/// The shells of one [`TriMesh`], split on first use and kept with the mesh, so
/// a mesh that meets many hosts is welded once. Mirrors the TS `shellCache`.
#[derive(Default)]
pub(crate) struct ShellCache(OnceCell<Vec<ShellComponent>>);

impl ShellCache {
    /// Heap bytes held by the split; `0` until it has run.
    pub(crate) fn mem_bytes(&self) -> usize {
        let Some(shells) = self.0.get() else { return 0; };
        let vertices: usize = shells.iter().map(|s| s.vertices.capacity()).sum();
        shells.capacity() * std::mem::size_of::<ShellComponent>()
            + vertices * std::mem::size_of::<u32>()
    }
}

fn extract_shells(mesh: &TriMesh) -> Vec<ShellComponent> {
    let n_verts = mesh.vertex_count();
    let mut parent: Vec<u32> = (0..n_verts as u32).collect();
    let mut by_pos: HashMap<(u64, u64, u64), u32> = HashMap::new();
    for i in 0..n_verts {
        let v = mesh.vertex(i as u32);
        if v[0].is_nan() || v[1].is_nan() || v[2].is_nan() {
            continue;
        }
        let key = (canon_bits(v[0]), canon_bits(v[1]), canon_bits(v[2]));
        match by_pos.entry(key) {
            Entry::Occupied(e) => uf_union(&mut parent, *e.get(), i as u32),
            Entry::Vacant(e) => {
                e.insert(i as u32);
            }
        }
    }

    let mut used = vec![0u8; n_verts];
    for t in 0..mesh.count {
        let [i0, i1, i2] = mesh.tri_indices(t);
        if (i0 as usize) < n_verts && (i1 as usize) < n_verts && (i2 as usize) < n_verts {
            used[i0 as usize] = 1;
            used[i1 as usize] = 1;
            used[i2 as usize] = 1;
            uf_union(&mut parent, i0, i1);
            uf_union(&mut parent, i1, i2);
        }
    }

    let mut root_to_shell: HashMap<u32, usize> = HashMap::new();
    let mut shells: Vec<ShellComponent> = Vec::new();
    for (i, &is_used) in used.iter().enumerate() {
        if is_used == 0 {
            continue;
        }
        let v = mesh.vertex(i as u32);
        let root = uf_find(&mut parent, i as u32);
        let idx = *root_to_shell.entry(root).or_insert_with(|| {
            let next_idx = shells.len();
            shells.push(ShellComponent {
                bounds: Aabb::new([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]),
                sum: [0.0; 3],
                vertices: Vec::new(),
            });
            next_idx
        });
        let shell = &mut shells[idx];
        for (((&c, lo), hi), sum) in v
            .iter()
            .zip(&mut shell.bounds.min)
            .zip(&mut shell.bounds.max)
            .zip(&mut shell.sum)
        {
            if c < *lo {
                *lo = c;
            }
            if c > *hi {
                *hi = c;
            }
            *sum += c;
        }
        shell.vertices.push(i as u32);
    }
    for shell in &mut shells {
        shell.vertices.shrink_to_fit();
    }
    shells
}

/// The shells of `mesh`, or none when no vertex lies in `outer_bounds`: then no
/// shell fits inside either, and the split is not worth running. Once the split
/// exists, the per-shell AABB test alone decides and no vertex is read.
fn shells_near<'m>(mesh: &'m TriMesh, outer_bounds: &Aabb) -> &'m [ShellComponent] {
    if let Some(shells) = mesh.shells.0.get() {
        return shells;
    }
    let n_verts = mesh.vertex_count();
    if !(0..n_verts).any(|i| point_in_aabb(outer_bounds, mesh.vertex(i as u32))) {
        return &[];
    }
    mesh.shells.0.get_or_init(|| extract_shells(mesh))
}

fn shell_is_buried(
    shell: &ShellComponent,
    inner: &TriMesh,
    outer: &TriMesh,
    aabb_a: &Aabb,
    aabb_b: &Aabb,
) -> bool {
    let n = shell.vertices.len();
    if n == 0 {
        return false;
    }
    let nf = n as f64;
    let centroid = [shell.sum[0] / nf, shell.sum[1] / nf, shell.sum[2] / nf];
    let use_centroid = inner.contains_point(centroid);

    if use_centroid && clearly_inside(outer, centroid, aabb_a, aabb_b) {
        return true;
    }
    for &vi in &shell.vertices {
        if clearly_inside(outer, inner.vertex(vi), aabb_a, aabb_b) {
            return true;
        }
    }

    // All-on-surface fallback: only a centroid that lies inside `inner` may
    // decide when no candidate is clearly inside `outer`, never an on-surface
    // vertex whose ray parity is a coin flip (e.g. a hollow host's inner
    // cavity shell matching a solid that exactly fills the cavity).
    if !use_centroid {
        return false;
    }
    if surface_clearance(outer, centroid, aabb_a, aabb_b).1 {
        return false;
    }
    for &vi in &shell.vertices {
        if surface_clearance(outer, inner.vertex(vi), aabb_a, aabb_b).1 {
            return false;
        }
    }
    outer.contains_point(centroid)
}

/// Find the combined AABB of any disconnected shell of `inner` whose own AABB
/// lies inside `outer_bounds` and whose solid is buried inside `outer` (#15596).
pub(crate) fn find_buried_shell_bounds(
    inner: &TriMesh,
    outer: &TriMesh,
    outer_bounds: &Aabb,
    aabb_a: &Aabb,
    aabb_b: &Aabb,
) -> Option<Aabb> {
    if inner.count == 0 || outer.count == 0 {
        return None;
    }
    let mut buried: Option<Aabb> = None;
    for shell in shells_near(inner, outer_bounds) {
        if !aabb_contains(outer_bounds, &shell.bounds) {
            continue;
        }
        if !shell_is_buried(shell, inner, outer, aabb_a, aabb_b) {
            continue;
        }
        buried = Some(match buried {
            None => shell.bounds,
            Some(prev) => Aabb::new(
                [
                    prev.min[0].min(shell.bounds.min[0]),
                    prev.min[1].min(shell.bounds.min[1]),
                    prev.min[2].min(shell.bounds.min[2]),
                ],
                [
                    prev.max[0].max(shell.bounds.max[0]),
                    prev.max[1].max(shell.bounds.max[1]),
                    prev.max[2].max(shell.bounds.max[2]),
                ],
            ),
        });
    }
    buried
}

#[cfg(test)]
#[path = "shells_tests.rs"]
mod tests;
