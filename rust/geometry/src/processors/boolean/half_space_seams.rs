// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Reconnect open section paths without enlarging complete sections.
use super::{contact_section, groups, host_spacing, nearby, owner_range, sort_u64_u32, Cut, Section};
use crate::csg::Plane;
use crate::{Mesh, UnionFind};

#[inline]
fn edge_key(a: u32, b: u32) -> u64 { (u64::from(a) << 32) | u64::from(b) }

#[inline]
fn next_idx(i: usize, len: usize) -> usize { if i + 1 < len { i + 1 } else { 0 } }

// Store one source vertex for each end of each local boundary edge.
// After merging, the capper's own weld maps these to the joint IDs.
pub(super) struct Fragment {
    // (vertex offset, original cut) in the local probe mesh. Keep
    // original cuts separate for ledge retries and final source order.
    spans: Vec<(u32, u32)>,
    loose: Vec<(u32, u32)>,
    intact: Vec<Vec<u32>>,
    aliases: Vec<(u32, u32)>,
}

impl Fragment {
    #[cold] #[inline(never)]
    pub(super) fn new(part: u32, mesh: &Mesh, section: &Section) -> Option<Self> {
        if section.complete() { return None; }
        let source = section.representatives(mesh);
        let rings = section.ring_ids();
        let mut closed = vec![u32::MAX; source.len()];
        let mut has_closed = false;
        for r in rings {
            for i in 0..r.len() {
                closed[r[i] as usize] = r[next_idx(i, r.len())];
                has_closed = true;
            }
        }
        let mut intact = Vec::with_capacity(rings.len());
        for r in rings {
            let mut mapped = Vec::with_capacity(r.len());
            for &v in r {
                mapped.push(source[v as usize]);
            }
            intact.push(mapped);
        }
        let mut loose = Vec::new();
        for (a, b) in section.boundary_edges(mesh)? {
            if closed[a as usize] != b {
                loose.push((source[a as usize], source[b as usize]));
            }
        }
        let mut aliases = Vec::new();
        if has_closed {
            let points = mesh.positions.as_chunks::<3>().0;
            for (i, p) in points.iter().enumerate() {
                let id = section.weld_id(i);
                let rep = source[id as usize];
                if *p != points[rep as usize] && closed[id as usize] != u32::MAX {
                    aliases.push((rep, i as u32));
                }
            }
        }
        (!loose.is_empty()).then_some(Self {
            spans: vec![(0, part)],
            loose,
            intact,
            aliases,
        })
    }

    pub(super) fn first(&self) -> usize { self.spans[0].1 as usize }
    pub(super) fn loose(&self) -> &[(u32, u32)] { &self.loose }

    pub(super) fn source(&self, vertex: u32) -> (usize, usize) {
        if self.spans.len() == 1 {
            return (self.spans[0].1 as usize, (vertex - self.spans[0].0) as usize);
        }
        let (mut lo, mut hi) = (0, self.spans.len());
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            if self.spans[mid].0 <= vertex {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        let (start, part) = self.spans[lo - 1];
        (part as usize, (vertex - start) as usize)
    }

    // A local ring may close just one tower or one side of a shaft.
    // Its edges are now intact, but the other paths still need a probe.
    #[cold] #[inline(never)]
    fn remaining(parts: &[Cut], pieces: &[Self], ids: &[u32], shape: &Section) -> Option<Self> {
        if shape.complete() { return None; }
        let mut joint = Mesh::new();
        let mut spans = Vec::with_capacity(ids.len());
        for &id in ids {
            let part = pieces[id as usize].first();
            spans.push((joint.vertex_count() as u32, part as u32));
            joint.merge(&parts[part].mesh);
        }
        let mut fragment = Self::new(pieces[ids[0] as usize].spans[0].1, &joint, shape)?;
        fragment.spans = spans;
        Some(fragment)
    }

    // Every old rim must still form a distinct directed cycle. Removing
    // successors as we match forbids repeated vertices and reused rings.
    #[cold] #[inline(never)]
    fn retains(&self, section: &Section) -> bool {
        if self.intact.is_empty() { return true; }
        let n = section.weld_count();
        let mut next = vec![u32::MAX; n];
        for r in section.ring_ids() {
            for i in 0..r.len() {
                next[r[i] as usize] = r[next_idx(i, r.len())];
            }
        }
        // A local corner may split. If its representative is now on a
        // loose tail, use a point from that same weld on the host rim.
        let mut alternate = if self.aliases.is_empty() { Vec::new() } else { vec![u32::MAX; section.vertex_count()] };
        let mut is_alias = vec![false; n];
        for &(rep, v) in &self.aliases {
            let id = section.weld_id(v as usize);
            is_alias[id as usize] = true;
            if next[section.weld_id(rep as usize) as usize] == u32::MAX && next[id as usize] != u32::MAX {
                alternate[rep as usize] = id;
            }
        }
        let host = |v: u32| {
            let vu = v as usize;
            alternate.get(vu).copied().filter(|&id| id != u32::MAX).unwrap_or_else(|| section.weld_id(vu))
        };
        for ring in &self.intact {
            let mut ids: Vec<u32> = Vec::with_capacity(ring.len());
            for &v in ring { ids.push(host(v)); }
            ids.dedup();
            if ids.first() == ids.last() { ids.pop(); }
            if ids.len() < 3 { return false; }
            // A split corner can also add an intermediate host rim vertex.
            // Only points from this fragment's local rim welds may intervene.
            for i in 0..ids.len() {
                let (mut a, b) = (ids[i], ids[next_idx(i, ids.len())]);
                loop {
                    let v = std::mem::replace(&mut next[a as usize], u32::MAX);
                    if v == b { break; }
                    if v != u32::MAX && is_alias[v as usize] { a = v; } else { return false; }
                }
            }
        }
        true
    }

    // Short diagonals can disappear without opening a rim. Refresh
    // loose and intact edges on the grid used for the joint probe.
    #[cold] #[inline(never)]
    fn on_host(
        self,
        parts: &mut [Cut],
        plane: &Plane,
        eps: f64,
        spacing: f64,
        record: &mut dyn FnMut(usize, &Section),
    ) -> Option<Self> {
        let first = self.first();
        let mut joint = Mesh::new();
        let mesh = if self.spans.len() == 1 {
            &parts[first].mesh
        } else {
            for &(_, part) in &self.spans {
                joint.merge(&parts[part as usize].mesh);
            }
            &joint
        };
        let Some(section) = contact_section(mesh, plane, eps, Some(spacing)) else {
            return Some(self);
        };
        let count = section.ring_ids().len();
        if count < self.intact.len() || !self.retains(&section) {
            // Keep the local edges as a veto against losing a whole rim.
            return Some(self);
        }
        let next = Self::new(first as u32, mesh, &section);
        // Switch the final cap grid only for an actual gain. A loose fin
        // beside an already closed wall must not widen its weld.
        if count > self.intact.len() {
            parts[first].spacing = Some(spacing);
            record(first, &section);
        }
        let mut fragment = next?;
        fragment.spans = self.spans;
        Some(fragment)
    }
}

// A probe can close several independent rings, or leave a tail on a
// newly closed ring. Join only the owners of that ring's directed edges.
#[cold] #[inline(never)]
fn probe(
    parts: &[Cut],
    fragments: &[Fragment],
    ids: &[u32],
    plane: &Plane,
    eps: f64,
    spacing: Option<f64>,
) -> Option<(Section, Vec<Vec<u32>>)> {
    let mut mesh = Mesh::new();
    // Local groups can interleave. Reproduce finish's exact merge order
    // so that each cell chooses the same representative in both passes.
    let mut sources: Vec<u32> = Vec::new();
    for &id in ids {
        for &(_, part) in &fragments[id as usize].spans {
            sources.push(part);
        }
    }
    sources.sort_unstable();
    let mut offsets = vec![0u32; parts.len()];
    for part in sources {
        let pu = part as usize;
        offsets[pu] = mesh.vertex_count() as u32;
        mesh.merge(&parts[pu].mesh);
    }
    let section = contact_section(&mesh, plane, eps, spacing)?;
    // 1 = ring edge, 2 = already claimed by an intact rim.
    let mut ring_state: Vec<(u64, u32)> = Vec::new();
    for r in section.ring_ids() {
        for k in 0..r.len() {
            ring_state.push((edge_key(r[k], r[next_idx(k, r.len())]), 1));
        }
    }
    sort_u64_u32(&mut ring_state);
    let mut loose_edges: Vec<(u64, u32)> = Vec::new();
    for (i, &id) in ids.iter().enumerate() {
        let frag = &fragments[id as usize];
        let joint = |v: u32| {
            let (part, vertex) = frag.source(v);
            section.weld_id(offsets[part] as usize + vertex)
        };
        for r in &frag.intact {
            for k in 0..r.len() {
                let edge = edge_key(joint(r[k]), joint(r[next_idx(k, r.len())]));
                let (lo, _) = owner_range(&ring_state, edge)?;
                if ring_state[lo as usize].1 != 1 {
                    return None;
                }
                ring_state[lo as usize].1 = 2;
            }
        }
        for &(a, b) in &frag.loose {
            loose_edges.push((edge_key(joint(a), joint(b)), i as u32));
        }
    }
    sort_u64_u32(&mut loose_edges);
    let mut sets = UnionFind::new(ids.len());
    let mut used = vec![false; ids.len()];
    let mut support = vec![0u32; ids.len()];
    'rings: for ring in section.ring_ids() {
        let mut rows: Vec<(u32, u32)> = Vec::with_capacity(ring.len());
        for k in 0..ring.len() {
            let edge = edge_key(ring[k], ring[next_idx(k, ring.len())]);
            if owner_range(&ring_state, edge).is_some_and(|(lo, _)| ring_state[lo as usize].1 == 2) {
                continue 'rings;
            }
            let Some(range) = owner_range(&loose_edges, edge) else {
                continue 'rings;
            };
            rows.push(range);
        }
        support.fill(0);
        for &(lo, hi) in &rows {
            for &(_, owner) in &loose_edges[lo as usize..hi as usize] {
                support[owner as usize] += 1;
            }
        }
        let mut first = None;
        for (lo, hi) in rows {
            let mut best = loose_edges[lo as usize].1 as usize;
            for &(_, cand) in &loose_edges[lo as usize + 1..hi as usize] {
                let cand = cand as usize;
                if support[cand] > support[best]
                    || (support[cand] == support[best] && cand < best)
                {
                    best = cand;
                }
            }
            used[best] = true;
            sets.union(*first.get_or_insert(best as u32), best as u32);
        }
    }
    Some((section, groups(&mut sets, ids, Some(&used))))
}

#[cold] #[inline(never)]
pub(super) fn join(
    parts: &mut [Cut],
    mut fragments: Vec<Fragment>,
    plane: &Plane,
    eps: f64,
    sets: &mut UnionFind,
    record: &mut dyn FnMut(usize, &Section),
) {
    if fragments.is_empty() {
        return;
    }
    for spacing in [None, host_spacing(parts)] {
        if let Some(grid) = spacing {
            let mut next = Vec::with_capacity(fragments.len());
            for f in fragments {
                if let Some(updated) = f.on_host(parts, plane, eps, grid, record) {
                    next.push(updated);
                }
            }
            fragments = next;
        }
        let mut joined_locally = vec![false; fragments.len()];
        let mut remaining = Vec::new();
        for cluster in nearby(parts, &fragments, spacing) {
            let Some((joint, joined)) = probe(parts, &fragments, &cluster, plane, eps, spacing)
            else {
                continue;
            };
            for ids in joined {
                let local;
                let shape = if ids.len() == cluster.len() {
                    &joint
                } else {
                    let Some((section, verified)) =
                        probe(parts, &fragments, &ids, plane, eps, spacing)
                    else {
                        continue;
                    };
                    if verified.len() != 1 || verified[0] != ids {
                        continue;
                    }
                    local = section;
                    &local
                };
                if spacing.is_none() {
                    remaining.extend(Fragment::remaining(parts, &fragments, &ids, shape));
                }
                let first = fragments[ids[0] as usize].first();
                record(first, shape);
                for id in ids {
                    let part = fragments[id as usize].first();
                    joined_locally[id as usize] = true;
                    parts[part].spacing = spacing;
                    sets.union(first as u32, part as u32);
                }
            }
        }
        if spacing.is_some() {
            break;
        }
        for (id, fragment) in fragments.into_iter().enumerate() {
            if !joined_locally[id] {
                remaining.push(fragment);
            }
        }
        for i in 1..remaining.len() {
            let mut j = i;
            while j > 0 && remaining[j - 1].first() > remaining[j].first() {
                remaining.swap(j - 1, j);
                j -= 1;
            }
        }
        fragments = remaining;
        if fragments.is_empty() {
            break;
        }
    }
}
