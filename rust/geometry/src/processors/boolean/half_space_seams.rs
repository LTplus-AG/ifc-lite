// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Reconnect open section paths without enlarging complete sections.
use super::{contact_section, groups, host_spacing, nearby, owner_range, sort_u64_u32, Cut, Section};
use crate::csg::Plane;
use crate::{Mesh, UnionFind};
use rustc_hash::FxHashMap;

#[inline]
fn edge_key(a: u32, b: u32) -> u64 { (u64::from(a) << 32) | u64::from(b) }

#[inline]
fn next_idx(i: usize, len: usize) -> usize { if i + 1 < len { i + 1 } else { 0 } }

// Store one source vertex for each end of each local boundary edge.
// After merging, the capper's own weld maps these to the joint IDs.
pub(super) struct Fragment {
    // (vertex offset, original cut) in the local probe mesh. Keep
    // original cuts separate for ledge retries and final source order.
    spans: Vec<(usize, usize)>,
    loose: Vec<(usize, usize)>,
    intact: Vec<Vec<usize>>,
    aliases: Vec<(usize, usize)>,
}

impl Fragment {
    #[cold] #[inline(never)]
    pub(super) fn new(part: usize, mesh: &Mesh, section: &Section) -> Option<Self> {
        if section.complete() {
            return None;
        }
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
        let intact = rings
            .iter()
            .map(|r| r.iter().map(|&v| source[v as usize]).collect())
            .collect();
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
                if *p != points[rep] && closed[id as usize] != u32::MAX {
                    aliases.push((rep, i));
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

    pub(super) fn first(&self) -> usize { self.spans[0].1 }

    pub(super) fn loose(&self) -> &[(usize, usize)] { &self.loose }

    pub(super) fn source(&self, vertex: usize) -> (usize, usize) {
        if self.spans.len() == 1 {
            return (self.spans[0].1, vertex - self.spans[0].0);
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
        (part, vertex - start)
    }

    // A local ring may close just one tower or one side of a shaft.
    // Its edges are now intact, but the other paths still need a probe.
    #[cold] #[inline(never)]
    fn remaining(parts: &[Cut], pieces: &[Self], ids: &[usize], shape: &Section) -> Option<Self> {
        if shape.complete() {
            return None;
        }
        let mut joint = Mesh::new();
        let mut spans = Vec::with_capacity(ids.len());
        for &id in ids {
            let part = pieces[id].first();
            spans.push((joint.vertex_count(), part));
            joint.merge(&parts[part].mesh);
        }
        let mut fragment = Self::new(pieces[ids[0]].first(), &joint, shape)?;
        fragment.spans = spans;
        Some(fragment)
    }

    // Every old rim must still form a distinct directed cycle. Removing
    // successors as we match forbids repeated vertices and reused rings.
    #[cold] #[inline(never)]
    fn retains(&self, section: &Section) -> bool {
        if self.intact.is_empty() {
            return true;
        }
        let n = section.weld_count();
        let mut next = vec![u32::MAX; n];
        for r in section.ring_ids() {
            for i in 0..r.len() {
                next[r[i] as usize] = r[next_idx(i, r.len())];
            }
        }
        // A local corner may split. If its representative is now on a
        // loose tail, use a point from that same weld on the host rim.
        let mut alternate = if self.aliases.is_empty() {
            Vec::new()
        } else {
            vec![u32::MAX; section.vertex_count()]
        };
        let mut is_alias = vec![false; n];
        for &(rep, v) in &self.aliases {
            let id = section.weld_id(v);
            is_alias[id as usize] = true;
            if next[section.weld_id(rep) as usize] == u32::MAX && next[id as usize] != u32::MAX {
                alternate[rep] = id;
            }
        }
        let host = |&v: &usize| {
            alternate
                .get(v)
                .copied()
                .filter(|&id| id != u32::MAX)
                .unwrap_or_else(|| section.weld_id(v))
        };
        for ring in &self.intact {
            let mut ids: Vec<u32> = ring.iter().map(host).collect();
            ids.dedup();
            if ids.first() == ids.last() {
                ids.pop();
            }
            if ids.len() < 3 {
                return false;
            }
            // A split corner can also add an intermediate host rim vertex.
            // Only points from this fragment's local rim welds may intervene.
            for i in 0..ids.len() {
                let mut a = ids[i];
                let b = ids[next_idx(i, ids.len())];
                loop {
                    let v = std::mem::replace(&mut next[a as usize], u32::MAX);
                    if v == b {
                        break;
                    }
                    if v != u32::MAX && is_alias[v as usize] {
                        a = v;
                    } else {
                        return false;
                    }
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
                joint.merge(&parts[part].mesh);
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
        let next = Self::new(first, mesh, &section);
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
    ids: &[usize],
    plane: &Plane,
    eps: f64,
    spacing: Option<f64>,
) -> Option<(Section, Vec<Vec<usize>>)> {
    let mut mesh = Mesh::new();
    // Local groups can interleave. Reproduce finish's exact merge order
    // so that each cell chooses the same representative in both passes.
    let mut sources: Vec<u32> = ids
        .iter()
        .flat_map(|&id| fragments[id].spans.iter().map(|&(_, part)| part as u32))
        .collect();
    sources.sort_unstable();
    let mut offsets = vec![0usize; parts.len()];
    for part in sources {
        let part = part as usize;
        offsets[part] = mesh.vertex_count();
        mesh.merge(&parts[part].mesh);
    }
    let section = contact_section(&mesh, plane, eps, spacing)?;
    // 1 = ring edge, 2 = already claimed by an intact rim.
    let mut ring_state = FxHashMap::<u64, u8>::default();
    for r in section.ring_ids() {
        for k in 0..r.len() {
            ring_state.insert(edge_key(r[k], r[next_idx(k, r.len())]), 1);
        }
    }
    let mut loose_edges: Vec<(u64, u32)> = Vec::new();
    for (i, &id) in ids.iter().enumerate() {
        let joint = |v: usize| {
            let (part, vertex) = fragments[id].source(v);
            section.weld_id(offsets[part] + vertex)
        };
        for r in &fragments[id].intact {
            for k in 0..r.len() {
                let edge = edge_key(joint(r[k]), joint(r[next_idx(k, r.len())]));
                match ring_state.get_mut(&edge) {
                    Some(state) if *state == 1 => *state = 2,
                    _ => return None,
                }
            }
        }
        for &(a, b) in &fragments[id].loose {
            loose_edges.push((edge_key(joint(a), joint(b)), i as u32));
        }
    }
    sort_u64_u32(&mut loose_edges);
    let mut sets = UnionFind::new(ids.len());
    let mut used = vec![false; ids.len()];
    let mut support = vec![0usize; ids.len()];
    'rings: for ring in section.ring_ids() {
        let mut rows = Vec::with_capacity(ring.len());
        for k in 0..ring.len() {
            let edge = edge_key(ring[k], ring[next_idx(k, ring.len())]);
            if ring_state.get(&edge) == Some(&2) {
                continue 'rings;
            }
            let Some(range) = owner_range(&loose_edges, edge) else {
                continue 'rings;
            };
            rows.push(range);
        }
        support.fill(0);
        for range in &rows {
            for &(_, owner) in &loose_edges[range.clone()] {
                support[owner as usize] += 1;
            }
        }
        let mut first = None;
        for range in rows {
            let mut best = loose_edges[range.start].1 as usize;
            for &(_, cand) in &loose_edges[range.start + 1..range.end] {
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
                let first = fragments[ids[0]].first();
                record(first, shape);
                for id in ids {
                    let part = fragments[id].first();
                    joined_locally[id] = true;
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
        if remaining.len() > 1 {
            let mut order: Vec<u64> = remaining
                .iter()
                .enumerate()
                .map(|(idx, f)| ((f.first() as u64) << 32) | idx as u64)
                .collect();
            order.sort_unstable();
            let mut slots: Vec<Option<Fragment>> = remaining.into_iter().map(Some).collect();
            remaining = order
                .into_iter()
                .map(|k| slots[k as u32 as usize].take().expect("unique slot"))
                .collect();
        }
        fragments = remaining;
        if fragments.is_empty() {
            break;
        }
    }
}
