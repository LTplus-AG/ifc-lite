// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Reconnect open section paths without enlarging complete sections.
use super::super::super::halfspace_cap::weld_spacing;
use super::{contact_section, host_spacing, Cut, Section};
use crate::csg::Plane;
use crate::{Mesh, UnionFind};
use rustc_hash::{FxHashMap, FxHashSet};

fn cycle<T: Copy>(ring: &[T]) -> impl Iterator<Item = (T, T)> + '_ {
    let vertices = ring.iter().copied();
    vertices.clone().zip(vertices.cycle().skip(1))
}

// Store one source vertex for each end of each local boundary edge.
// After merging, the capper's own weld maps these to the joint IDs.
pub(super) struct Fragment {
    // (vertex offset, original cut) in the local probe mesh. Keep
    // original cuts separate for ledge retries and final source order.
    spans: smallvec::SmallVec<[(usize, usize); 1]>,
    loose: Vec<(usize, usize)>,
    intact: Vec<Vec<usize>>,
    aliases: Vec<(usize, usize)>,
}

impl Fragment {
    pub(super) fn new(part: usize, mesh: &Mesh, section: &Section) -> Option<Self> {
        if section.complete() {
            return None;
        }
        let source = section.representatives(mesh);
        let rings = section.ring_ids();
        let closed: FxHashMap<_, _> = rings.iter().flat_map(|r| cycle(r)).collect();
        let vertex = |v: &u32| source[*v as usize];
        let intact = rings
            .iter()
            .map(|r| r.iter().map(vertex).collect())
            .collect();
        let mut loose = Vec::new();
        for (a, b) in section.boundary_edges(mesh)? {
            if closed.get(&a) != Some(&b) {
                loose.push((vertex(&a), vertex(&b)));
            }
        }
        let mut aliases = Vec::new();
        if !closed.is_empty() {
            let points = mesh.positions.as_chunks::<3>().0;
            for (i, p) in points.iter().enumerate() {
                let id = section.weld_id(i);
                let rep = source[id as usize];
                if *p != points[rep] && closed.contains_key(&id) {
                    aliases.push((rep, i));
                }
            }
        }
        (!loose.is_empty()).then_some(Self {
            spans: smallvec::smallvec![(0, part)],
            loose,
            intact,
            aliases,
        })
    }

    fn first(&self) -> usize {
        self.spans[0].1
    }

    fn source(&self, vertex: usize) -> (usize, usize) {
        let end = self.spans.partition_point(|&(start, _)| start <= vertex);
        let (start, part) = self.spans[end - 1];
        (part, vertex - start)
    }

    // A local ring may close just one tower or one side of a shaft.
    // Its edges are now intact, but the other paths still need a probe.
    fn remaining(parts: &[Cut], pieces: &[Self], ids: &[usize], shape: &Section) -> Option<Self> {
        if shape.complete() {
            return None;
        }
        let mut joint = Mesh::new();
        let mut spans = smallvec::SmallVec::new();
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
    fn retains(&self, section: &Section) -> bool {
        if self.intact.is_empty() {
            return true;
        }
        let mut next: FxHashMap<_, _> = section.ring_ids().iter().flat_map(|r| cycle(r)).collect();
        // A local corner may split. If its representative is now on a
        // loose tail, use a point from that same weld on the host rim.
        let mut alternate = FxHashMap::default();
        let mut aliases = FxHashSet::default();
        for &(rep, v) in &self.aliases {
            let id = section.weld_id(v);
            aliases.insert(id);
            if !next.contains_key(&section.weld_id(rep)) && next.contains_key(&id) {
                alternate.insert(rep, id);
            }
        }
        let host = |&v: &usize| alternate.get(&v).copied().unwrap_or(section.weld_id(v));
        for ring in &self.intact {
            let mut ids: Vec<_> = ring.iter().map(host).collect();
            ids.dedup();
            if ids.first() == ids.last() {
                ids.pop();
            }
            if ids.len() < 3 {
                return false;
            }
            // A split corner can also add an intermediate host rim vertex.
            // Only points from this fragment's local rim welds may intervene.
            for (mut a, b) in cycle(&ids) {
                loop {
                    match next.remove(&a) {
                        Some(v) if v == b => break,
                        Some(v) if aliases.contains(&v) => a = v,
                        _ => return false,
                    }
                }
            }
        }
        true
    }

    // Short diagonals can disappear without opening a rim. Refresh
    // loose and intact edges on the grid used for the joint probe.
    fn on_host(
        self,
        parts: &mut [Cut],
        plane: &Plane,
        eps: f64,
        spacing: f64,
        record: &mut impl FnMut(usize, &Section),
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

fn groups(sets: &mut UnionFind, ids: &[usize], keep: impl Fn(usize) -> bool) -> Vec<Vec<usize>> {
    let mut slots = FxHashMap::default();
    let mut out = Vec::<Vec<usize>>::new();
    for (i, &index) in ids.iter().enumerate() {
        if !keep(i) {
            continue;
        }
        let slot = slots.entry(sets.find(i as u32)).or_insert_with(|| {
            out.push(Vec::new());
            out.len() - 1
        });
        out[*slot].push(index);
    }
    out
}

// Only unfinished paths whose ends are close enough to share a weld
// need a joint probe. The sweep is a broad phase, never a weld. Use
// local scales first, then the clipped host grid for unresolved paths.
fn nearby(parts: &[Cut], fragments: &[Fragment], spacing: Option<f64>) -> Vec<Vec<usize>> {
    if spacing.is_none() && fragments.len() < 2 {
        return Vec::new();
    }
    let mut ends = Vec::new();
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    for (i, fragment) in fragments.iter().enumerate() {
        let mesh = &parts[fragment.first()].mesh;
        let pad = 2.0 * spacing.unwrap_or_else(|| weld_spacing(mesh));
        let mut balance = FxHashMap::<usize, isize>::default();
        for &(a, b) in &fragment.loose {
            *balance.entry(a).or_default() += 1;
            *balance.entry(b).or_default() -= 1;
        }
        for (id, degree) in balance {
            if degree == 0 {
                continue;
            }
            let (part, vertex) = fragment.source(id);
            let p = parts[part].mesh.positions.as_chunks::<3>().0[vertex].map(f64::from);
            for k in 0..3 {
                low[k] = low[k].min(p[k]);
                high[k] = high[k].max(p[k]);
            }
            ends.push((p, pad, i));
        }
    }
    let span = |k: usize| high[k] - low[k];
    let axis = (0..3)
        .max_by(|&a, &b| span(a).total_cmp(&span(b)))
        .unwrap_or(0);
    ends.sort_unstable_by(|(a, r, i), (b, s, j)| {
        (a[axis] - r).total_cmp(&(b[axis] - s)).then(i.cmp(j))
    });
    let mut sets = UnionFind::new(fragments.len());
    for (i, &(a, r, x)) in ends.iter().enumerate() {
        for &(b, s, y) in &ends[i + 1..] {
            if b[axis] - s > a[axis] + r {
                break;
            }
            if x != y && (0..3).all(|k| (a[k] - b[k]).abs() <= r + s) {
                sets.union(x as u32, y as u32);
            }
        }
    }
    let indices: Vec<_> = (0..fragments.len()).collect();
    let mut clusters = groups(&mut sets, &indices, |_| true);
    if spacing.is_none() {
        clusters.retain(|ids| ids.len() > 1);
    }
    clusters
}

// A probe can close several independent rings, or leave a tail on a
// newly closed ring. Join only the owners of that ring's directed edges.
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
    let mut sources: Vec<_> = ids
        .iter()
        .flat_map(|&id| fragments[id].spans.iter().map(|&(_, part)| part))
        .collect();
    sources.sort_unstable();
    let mut offsets = FxHashMap::default();
    for part in sources {
        offsets.insert(part, mesh.vertex_count());
        mesh.merge(&parts[part].mesh);
    }
    let section = contact_section(&mesh, plane, eps, spacing)?;
    let mut owners = FxHashMap::<_, smallvec::SmallVec<[usize; 1]>>::default();
    let mut preserved = FxHashSet::default();
    let rings: FxHashSet<_> = section.ring_ids().iter().flat_map(|r| cycle(r)).collect();
    for (i, &id) in ids.iter().enumerate() {
        let joint = |v: usize| {
            let (part, vertex) = fragments[id].source(v);
            section.weld_id(offsets[&part] + vertex)
        };
        for (a, b) in fragments[id].intact.iter().flat_map(|r| cycle(r)) {
            let edge = (joint(a), joint(b));
            if !rings.contains(&edge) || !preserved.insert(edge) {
                return None;
            }
        }
        for &(a, b) in &fragments[id].loose {
            let edge = (joint(a), joint(b));
            owners.entry(edge).or_default().push(i);
        }
    }
    let mut sets = UnionFind::new(ids.len());
    let mut used = vec![false; ids.len()];
    for ring in section.ring_ids() {
        if cycle(ring).any(|edge| preserved.contains(&edge)) {
            continue;
        }
        // The ledger keeps one copy of co-directed edges. Prefer an
        // owner already needed elsewhere on this ring, so a coincident
        // sheet cannot claim the edge instead of the full panel.
        let Some(rows) = cycle(ring)
            .map(|edge| owners.get(&edge))
            .collect::<Option<Vec<_>>>()
        else {
            continue;
        };
        let mut support = FxHashMap::<usize, usize>::default();
        for &i in rows.iter().flat_map(|row| row.iter()) {
            *support.entry(i).or_default() += 1;
        }
        let mut first = None;
        for row in rows {
            // Input order breaks ties, independently of hash iteration.
            let &i = row
                .iter()
                .max_by_key(|&&i| (support[&i], std::cmp::Reverse(i)))?;
            used[i] = true;
            sets.union(*first.get_or_insert(i as u32), i as u32);
        }
    }
    Some((section, groups(&mut sets, ids, |i| used[i])))
}

pub(super) fn join(
    parts: &mut [Cut],
    mut fragments: Vec<Fragment>,
    plane: &Plane,
    eps: f64,
    sets: &mut UnionFind,
    mut record: impl FnMut(usize, &Section),
) {
    if fragments.is_empty() {
        return;
    }
    for spacing in [None, host_spacing(parts)] {
        if let Some(grid) = spacing {
            fragments = fragments
                .into_iter()
                .filter_map(|f| f.on_host(parts, plane, eps, grid, &mut record))
                .collect();
        }
        let mut joined_locally = vec![false; fragments.len()];
        let mut remaining = Vec::new();
        for cluster in nearby(parts, &fragments, spacing) {
            let Some((joint, joined)) = probe(parts, &fragments, &cluster, plane, eps, spacing)
            else {
                continue;
            };
            for ids in joined {
                // Recheck on the final grid without any bystanders. A
                // single loose component can close on the wider grid.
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
        remaining.sort_unstable_by_key(Fragment::first);
        fragments = remaining;
        if fragments.is_empty() {
            break;
        }
    }
}
