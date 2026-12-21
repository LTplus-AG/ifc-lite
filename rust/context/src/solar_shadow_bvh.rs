// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Recursive median-split BVH and ray-box / Möller–Trumbore ray-triangle
//! intersection primitives for solar shadow analysis.

use super::ShadowCasterRole;

pub(crate) const RAY_EPS: f64 = 1e-4;
const BVH_LEAF_MAX: usize = 8;
const BVH_MAX_DEPTH: usize = 48;

struct BvhNode {
    bmin: [f64; 3],
    bmax: [f64; 3],
    /// Leaf (`count > 0`): start index into `tris`. Internal (`count == 0`): left child index.
    left_or_first: u32,
    right: u32,
    count: u32,
}

pub(crate) type Tri = [[f64; 3]; 3];

pub(crate) struct AccelMesh {
    tris: Vec<Tri>,
    nodes: Vec<BvhNode>,
}

/// One BVH per caster role, however many meshes the role came from, so a ray
/// tests each role with one lookup and one traversal.
pub(crate) struct RoleAccel([Option<AccelMesh>; 3]);

fn slot(role: ShadowCasterRole) -> usize {
    match role {
        ShadowCasterRole::Subject => 0,
        ShadowCasterRole::Terrain => 1,
        ShadowCasterRole::Neighbor => 2,
    }
}

/// Triangles collected per role, in input order, before any BVH is built.
#[derive(Default)]
pub(crate) struct RoleBuckets([Vec<Tri>; 3]);

impl RoleBuckets {
    pub(crate) fn bucket(&mut self, role: ShadowCasterRole) -> &mut Vec<Tri> {
        &mut self.0[slot(role)]
    }

    pub(crate) fn build(self) -> RoleAccel {
        RoleAccel(self.0.map(|tris| (!tris.is_empty()).then(|| AccelMesh::new(tris))))
    }
}

impl RoleAccel {
    pub(crate) fn hit(&self, role: ShadowCasterRole, orig: [f64; 3], dir: [f64; 3], inv_dir: [f64; 3]) -> bool {
        self.0[slot(role)].as_ref().is_some_and(|mesh| mesh.hit(orig, dir, inv_dir))
    }

    /// How many BVHs were built: at most one per role.
    #[cfg(test)]
    pub(crate) fn built(&self) -> usize {
        self.0.iter().flatten().count()
    }
}

fn build_bvh_node(
    tris: &mut [Tri],
    start: usize,
    end: usize,
    depth: usize,
    nodes: &mut Vec<BvhNode>,
) -> u32 {
    let mut bmin = [f64::INFINITY; 3];
    let mut bmax = [f64::NEG_INFINITY; 3];
    let mut cmin = [f64::INFINITY; 3];
    let mut cmax = [f64::NEG_INFINITY; 3];
    for tri in &tris[start..end] {
        for a in 0..3 {
            let tmin = tri[0][a].min(tri[1][a]).min(tri[2][a]);
            let tmax = tri[0][a].max(tri[1][a]).max(tri[2][a]);
            bmin[a] = bmin[a].min(tmin);
            bmax[a] = bmax[a].max(tmax);
            let c = (tri[0][a] + tri[1][a] + tri[2][a]) / 3.0;
            cmin[a] = cmin[a].min(c);
            cmax[a] = cmax[a].max(c);
        }
    }
    let node_idx = nodes.len() as u32;
    let count = end - start;
    nodes.push(BvhNode { bmin, bmax, left_or_first: start as u32, right: 0, count: count as u32 });
    if count <= BVH_LEAF_MAX || depth >= BVH_MAX_DEPTH {
        return node_idx;
    }
    let extents = [cmax[0] - cmin[0], cmax[1] - cmin[1], cmax[2] - cmin[2]];
    let axis = if extents[0] >= extents[1] && extents[0] >= extents[2] {
        0
    } else if extents[1] >= extents[2] {
        1
    } else {
        2
    };
    if extents[axis] < 1e-12 {
        return node_idx;
    }
    let mid_rel = count / 2;
    tris[start..end].select_nth_unstable_by(mid_rel, |a, b| {
        let ca = a[0][axis] + a[1][axis] + a[2][axis];
        let cb = b[0][axis] + b[1][axis] + b[2][axis];
        ca.total_cmp(&cb)
    });
    let mid = start + mid_rel;
    let left = build_bvh_node(tris, start, mid, depth + 1, nodes);
    let right = build_bvh_node(tris, mid, end, depth + 1, nodes);
    nodes[node_idx as usize].left_or_first = left;
    nodes[node_idx as usize].right = right;
    nodes[node_idx as usize].count = 0;
    node_idx
}

impl AccelMesh {
    pub(crate) fn new(mut tris: Vec<Tri>) -> Self {
        let mut nodes = Vec::with_capacity((tris.len() / (BVH_LEAF_MAX / 2)).max(1) * 2);
        if !tris.is_empty() {
            let len = tris.len();
            build_bvh_node(&mut tris, 0, len, 0, &mut nodes);
        }
        Self { tris, nodes }
    }

    pub(crate) fn hit(&self, orig: [f64; 3], dir: [f64; 3], inv_dir: [f64; 3]) -> bool {
        if self.nodes.is_empty() {
            return false;
        }
        let mut stack = [0u32; 64];
        let mut sp = 1usize;
        while sp > 0 {
            sp -= 1;
            let node = &self.nodes[stack[sp] as usize];
            if !ray_aabb_hit(orig, dir, inv_dir, node.bmin, node.bmax) {
                continue;
            }
            if node.count > 0 {
                let start = node.left_or_first as usize;
                let end = start + node.count as usize;
                for tri in &self.tris[start..end] {
                    if ray_triangle_hit(orig, dir, tri[0], tri[1], tri[2]) {
                        return true;
                    }
                }
            } else {
                stack[sp] = node.left_or_first;
                stack[sp + 1] = node.right;
                sp += 2;
            }
        }
        false
    }
}

pub(crate) fn ray_aabb_hit(
    orig: [f64; 3],
    dir: [f64; 3],
    inv_dir: [f64; 3],
    bmin: [f64; 3],
    bmax: [f64; 3],
) -> bool {
    let mut tmin = RAY_EPS;
    let mut tmax = f64::INFINITY;
    for a in 0..3 {
        if dir[a].abs() < 1e-12 {
            if orig[a] < bmin[a] || orig[a] > bmax[a] {
                return false;
            }
            continue;
        }
        let t0 = (bmin[a] - orig[a]) * inv_dir[a];
        let t1 = (bmax[a] - orig[a]) * inv_dir[a];
        let (lo, hi) = if t0 < t1 { (t0, t1) } else { (t1, t0) };
        tmin = tmin.max(lo);
        tmax = tmax.min(hi);
        if tmax < tmin {
            return false;
        }
    }
    true
}

fn ray_triangle_hit(orig: [f64; 3], dir: [f64; 3], v0: [f64; 3], v1: [f64; 3], v2: [f64; 3]) -> bool {
    let e1 = [v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]];
    let e2 = [v2[0] - v0[0], v2[1] - v0[1], v2[2] - v0[2]];
    let h = [
        dir[1] * e2[2] - dir[2] * e2[1],
        dir[2] * e2[0] - dir[0] * e2[2],
        dir[0] * e2[1] - dir[1] * e2[0],
    ];
    let det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
    if det.abs() < 1e-12 {
        return false;
    }
    let inv_det = 1.0 / det;
    let s = [orig[0] - v0[0], orig[1] - v0[1], orig[2] - v0[2]];
    let u = inv_det * (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]);
    if !(0.0..=1.0).contains(&u) {
        return false;
    }
    let q = [
        s[1] * e1[2] - s[2] * e1[1],
        s[2] * e1[0] - s[0] * e1[2],
        s[0] * e1[1] - s[1] * e1[0],
    ];
    let v = inv_det * (dir[0] * q[0] + dir[1] * q[1] + dir[2] * q[2]);
    if v < 0.0 || u + v > 1.0 {
        return false;
    }
    let t = inv_det * (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]);
    t > RAY_EPS
}
