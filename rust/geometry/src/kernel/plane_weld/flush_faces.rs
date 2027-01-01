// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Move a flush cutter FACE onto the host plane as a whole.
//!
//! [`super::promotion`] decides per corner, and three of its rules can part the
//! corners of one face: an admitted Q20 lift reaches one plane and leaves the
//! corner's second plane a snap step away, a lift out of range of the first
//! coplanar host triangle is dropped, and the transversal veto reads a cap's
//! internal diagonals. On a mitred steel section, cut by a brep of the same
//! section a snap step slimmer, some corners of a flange face then lie on the
//! host's flange and others beside it. The tilted face is no longer the host's
//! face, and a loose sheet of the flange stays behind.
//!
//! An axis-aligned face needs no lift. Setting one coordinate is exact, and
//! every triangle that shares a corner follows it, so a closed cutter stays closed.

use super::contact_stability::{edge_contact_escapes, section_escapes};
use super::finite::Edges;
use super::incidence::ExactFaceIncidences;
use super::separate_incidence::{key, Key};
use crate::kernel::{
    arrangement::{exact_seg_touches_tri, Tri},
    broadphase::{tri_aabb, Bvh},
    budget::{self, incidence_work::OP_LIMIT},
    near_band::NearBand,
    retriangulate::projection_axis,
    tritri::{tri_tri_intersection_with_band, TriTri},
};
use rustc_hash::{FxHashMap, FxHashSet};

/// Is `t` a nondegenerate triangle with one coordinate along `axis`?
fn is_flat(t: &Tri, axis: usize) -> bool {
    t[0][axis] == t[1][axis] && t[0][axis] == t[2][axis] && projection_axis(t).is_some()
}

/// Local deterministic work cap for operand flush-face checks. Separate from
/// `budget::incidence_work`, which is reserved for opening admission (#7024).
struct FlushWork(u64);
impl FlushWork {
    fn spend(&mut self, units: usize) -> bool {
        let n = u64::try_from(units).unwrap_or(u64::MAX);
        match self.0.checked_sub(n) {
            Some(left) => { self.0 = left; true }
            None => { self.0 = 0; false }
        }
    }
}

/// Check every original use of a moving corner, including faces outside the
/// flush patch. A real edge may cross a different host triangle from the one
/// nearest the corner. A diagonal inside a planar cap is not a boundary edge.
struct Crossings {
    edges: Edges,
    tree: Bvh,
    hits: Vec<u32>,
    work: FlushWork,
}

impl Crossings {
    fn new(source: &[Tri], host: &[Tri], limit: u64) -> Option<Self> {
        let mut work = FlushWork(limit);
        let edges = Edges::new_bounded(source.iter(), |n| work.spend(n))?;
        Some(Self { edges, tree: Bvh::build(host), hits: Vec::new(), work })
    }

    fn loses_contact(
        &mut self, source: &Tri, propose: impl Fn(Tri) -> Tri, axis: usize, plane: f64, host: &[Tri], band: &NearBand,
    ) -> Option<bool> {
        // Query the complete original facet, even when neither endpoint of
        // its plane section lies within the host triangle (#14475, #7292).
        self.hits.clear();
        self.tree.query(&tri_aabb(source), &mut self.hits);
        if !self.work.spend(self.hits.len()) { return None; }
        self.hits.sort_unstable();
        let changed = propose(*source);
        let boundary = [0, 1, 2].map(|i| {
            let j = (i + 1) % 3;
            let (a, b) = (source[i], source[j]);
            if !(a[axis].min(b[axis]) < plane && plane < a[axis].max(b[axis])) {
                return None;
            }
            if self.edges.closed_edge_incidence() && !self.edges.is_arris(&a, &b) {
                return None;
            }
            if changed[i] != a { Some((a, b)) }
            else if changed[j] != b { Some((b, a)) }
            else { None }
        });
        let (edges, hits, work) = (&self.edges, &self.hits, &mut self.work);
        for &index in hits {
            let face = &host[index as usize];
            if face[0][axis] != plane || !is_flat(face, axis) { continue; }
            // Keep the boundary-edge veto for point contacts as well as
            // sections. A triangulation diagonal supplies no edge witness.
            for &(a, b) in boundary.iter().flatten() {
                if exact_seg_touches_tri(a, b, face) && edge_contact_escapes(a, b, axis, plane, band) {
                    return Some(true);
                }
            }
            if let TriTri::Segment(section) = tri_tri_intersection_with_band(source, face, band) {
                if section_escapes(&section, source, &propose, axis, plane, edges, band, &mut |n| work.spend(n)) {
                    return Some(true);
                }
            }
            if budget::tripped() { return Some(true); }
        }
        Some(false)
    }
}

/// Leave a face that is flush but not flat to the corner rules.
///
/// The file can hold a face a fraction of a snap step out of plane, so the grid
/// puts some of its corners one step beside the others. Its flat triangles alone
/// would move, and the face would fold along their rim. With a hole in the
/// face, the cut then keeps a loose sheet around it.
fn leave_uneven_faces(
    cutter: &[Tri], axis: usize, planes: &[f64], band2: f64, sources: &mut [f64], moving: &mut FxHashMap<Key, usize>,
) {
    for t in cutter {
        for corner in t {
            let Some(&i) = moving.get(&key(corner)) else { continue };
            let flush = t.iter().all(|p| {
                let d = p[axis] - planes[i];
                d * d <= band2
            });
            if flush && t.iter().any(|p| p[axis] != sources[i]) {
                sources[i] = f64::NAN;
            }
        }
    }
    moving.retain(|_, i| !sources[*i].is_nan());
}

/// Move every axis-aligned cutter face that lies within the weld band of a
/// parallel host plane onto that plane. Returns the number of vertices moved.
///
/// The gate is the plane and the band [`super::promotion`] already uses. A face
/// stays put when it is exactly on a host plane, when one of its corners is a
/// host vertex (#3353), when a corner would leave another face it shares exactly
/// with the host, such as a chamfer, when an incident edge would lose a
/// finite crossing (#7292), when two coordinates target the same plane, or when
/// the face is not flat as a whole, see [`leave_uneven_faces`].
/// A finite-contact veto also protects the patch during corner promotion.
/// As with the corner rules, a cutter thinner than the band can flatten
/// when its other side is on the plane already.
///
/// One axis at a time, each against the ORIGINAL cutter: a corner that stays on a
/// shared plane along each of its axes stays on it along all of them. Plain loops
/// over containers the engine already has, because this step is also a download.
pub(super) fn align(cutter: &mut [Tri], host: &[Tri], protected: &mut FxHashSet<Key>) -> usize {
    align_with_work_limit(cutter, host, protected, OP_LIMIT)
}

fn align_with_work_limit(
    cutter: &mut [Tri], host: &[Tri], protected: &mut FxHashSet<Key>, work_limit: u64,
) -> usize {
    let mut vetoed = FxHashSet::default();
    let band = NearBand::from_operands(cutter, host);
    // Commit all axes together so an exhausted guard cannot leave a partial weld.
    let original = &*cutter;
    let mut aligned = original.to_vec();
    // Built for the first face in reach of a plane. Most cutters have none.
    let mut kept = None;
    let mut crossings = None;
    for axis in 0..3 {
        let mut planes: Vec<f64> = Vec::new();
        for t in host {
            if is_flat(t, axis) {
                planes.push(t[0][axis]);
            }
        }
        planes.sort_by(f64::total_cmp);
        planes.dedup();
        let mut normal = [0.0; 3];
        normal[axis] = 1.0;
        let band2 = band.scaled_band2(normal, 1.0);
        // The place in `planes` of the nearest plane, unless `value` is on it or out
        // of its reach. On a tie the lower plane wins, whatever the face order.
        let nearest = |value: f64| -> Option<usize> {
            let above = planes.partition_point(|&v| v < value);
            let below = above.saturating_sub(1);
            let offset = |i: usize| planes.get(i).map_or(f64::INFINITY, |plane| (plane - value).abs());
            let i = if offset(below) <= offset(above) { below } else { above };
            let reach = offset(i);
            (reach != 0.0 && reach * reach <= band2).then_some(i)
        };
        // Per host plane, the one cutter coordinate that may move onto it. The plane
        // itself while there is none. NaN, which equals nothing, once a second
        // coordinate or a corner that must stay forbids the move.
        let mut sources = planes.clone();
        for t in original {
            if !is_flat(t, axis) {
                continue;
            }
            let value = t[0][axis];
            let Some(i) = nearest(value) else { continue };
            let (vertices, shared) = kept.get_or_insert_with(|| {
                let vertices: FxHashSet<Key> = host.iter().flatten().map(key).collect();
                (vertices, ExactFaceIncidences::new(original, host))
            });
            if sources[i] == planes[i] {
                sources[i] = value;
            }
            for corner in t {
                let mut foot = *corner;
                foot[axis] = planes[i];
                if sources[i] != value
                    || vertices.contains(&key(corner))
                    || !shared.admits(*corner, foot, host)
                {
                    sources[i] = f64::NAN;
                }
            }
        }
        let mut moving = FxHashMap::<Key, usize>::default();
        for t in original {
            let value = t[0][axis];
            if !is_flat(t, axis) { continue; }
            let Some(i) = nearest(value) else { continue };
            if sources[i] == value {
                for corner in t {
                    moving.insert(key(corner), i);
                }
            }
        }
        leave_uneven_faces(original, axis, &planes, band2, &mut sources, &mut moving);
        if moving.is_empty() { continue; }
        // Veto the entire source plane before writing any copy of a corner.
        // As in #7292, a facet wholly inside the normal band is near-flush.
        for t in original {
            for (index, &a) in t.iter().enumerate() {
                let Some(&i) = moving.get(&key(&a)) else { continue };
                if t[..index].iter().any(|p| moving.get(&key(p)) == Some(&i)) { continue; }
                let plane = planes[i];
                if sources[i] != a[axis] || t.iter().all(|p| {
                    let d = p[axis] - plane;
                    d * d <= band2
                }) { continue; }
                if !t.iter().any(|b| a[axis].min(b[axis]) < plane && plane < a[axis].max(b[axis])) {
                    continue;
                }
                // Test the proposed face move as a unit. Two of this facet's
                // corners can belong to the same patch.
                let propose = |facet: Tri| facet.map(|mut p| {
                    if moving.get(&key(&p)) == Some(&i) { p[axis] = plane; }
                    p
                });
                let guard = crossings.get_or_insert_with(|| Crossings::new(original, host, work_limit));
                let Some(guard) = guard else {
                    sources[i] = f64::NAN;
                    continue;
                };
                let Some(lost) = guard.loses_contact(t, propose, axis, plane, host, &band) else {
                    sources[i] = f64::NAN;
                    continue;
                };
                if budget::tripped() { return 0; }
                if lost { sources[i] = f64::NAN; }
            }
        }
        for (t, from) in aligned.iter_mut().zip(original) {
            for (corner, from) in t.iter_mut().zip(from) {
                if let Some(&i) = moving.get(&key(from)) {
                    if sources[i] == from[axis] {
                        corner[axis] = planes[i];
                    } else {
                        // This group passed the initial gates but lost finite
                        // coverage. The corner pass must not retry its weld.
                        vetoed.insert(key(from));
                    }
                }
            }
        }
    }
    let mut moved = 0;
    for (t, from) in aligned.iter().zip(original) {
        for (corner, from) in t.iter().zip(from) {
            if !vetoed.is_empty() && vetoed.contains(&key(from)) {
                protected.insert(key(corner));
            }
            moved += usize::from(corner != from);
        }
    }
    if moved != 0 { cutter.copy_from_slice(&aligned); }
    moved
}

#[cfg(test)]
#[path = "flush_faces_tests.rs"]
mod tests;
