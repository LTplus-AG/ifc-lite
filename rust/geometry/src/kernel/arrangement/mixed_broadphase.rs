// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Conservative candidate enumeration for implicit constraint segments (#7292).
//! Only disjoint interval boxes are omitted. Uncertain coordinates retain every
//! candidate, and sorted source indices preserve the original crossing order.
use super::Supported;
use crate::kernel::{DropAxis, ImplicitPoint, broadphase::{Aabb, Bvh}, interval::{IvLam, RnInterval, ilambda_cached, next_down, next_up}};

/// Bounds of `n / d`, rounded outward. `None` if `d` may be zero or an end is not finite.
pub(in crate::kernel::arrangement) fn coordinate(n: RnInterval, d: RnInterval) -> Option<(f64, f64)> {
    if ![n.lo,n.hi,d.lo,d.hi].iter().all(|x| x.is_finite()) || n.lo>n.hi || d.lo>d.hi
        || !(d.lo > 0.0 || d.hi < 0.0) { return None; }
    let quotients = [n.lo/d.lo,n.lo/d.hi,n.hi/d.lo,n.hi/d.hi];
    if !quotients.iter().all(|x| x.is_finite()) { return None; }
    let lo = next_down(quotients.iter().copied().fold(f64::INFINITY, f64::min));
    let hi = next_up(quotients.iter().copied().fold(f64::NEG_INFINITY, f64::max));
    (lo.is_finite() && hi.is_finite()).then_some((lo,hi))
}

fn segment_bounds(a: &IvLam, b: &IvLam) -> Option<Aabb> {
    let (mut lo,mut hi)=([0.;3],[0.;3]);
    for k in 0..3 {
        let aa=coordinate(a.0[k],a.1)?;
        let bb=coordinate(b.0[k],b.1)?;
        lo[k]=aa.0.min(bb.0);hi[k]=aa.1.max(bb.1);
    }
    Some((lo,hi))
}

pub(in crate::kernel::arrangement) struct Candidates {
    tree: Bvh,
    known_indices: Vec<usize>,
    unknown_indices: Vec<usize>,
    boxes: Vec<Option<Aabb>>,
}
impl Candidates {
    pub(super) fn unvalidated(segments: &[Supported]) -> Self {
        Self::from_boxes(Self::segment_boxes(segments))
    }
    /// Each segment's interval box, `None` where an endpoint is uncertain.
    pub(super) fn segment_boxes(segments: &[Supported]) -> Vec<Option<Aabb>> {
        segments.iter().map(|s| {
            let c = &s.constraint;
            if !super::finite(&c.a) || !super::finite(&c.b) { return None; }
            segment_bounds(&ilambda_cached(&c.a), &ilambda_cached(&c.b))
        }).collect()
    }
    pub(super) fn from_point_boxes(boxes: Vec<Option<Aabb>>) -> Self {
        Self::from_boxes(boxes)
    }
    pub(super) fn point_box(p: &ImplicitPoint, lambda: &IvLam) -> Option<Aabb> {
        if !super::finite(p) { return None; }
        segment_bounds(lambda, lambda)
    }
    /// The segments of one triangle by their extent in its projection (#14931). The dropped
    /// axis is left out: a point welded onto the plane may lie a little off it.
    pub(in crate::kernel::arrangement) fn projected(ends: &[(IvLam, IvLam)], axis: DropAxis) -> Self {
        Self::from_boxes(ends.iter().map(|(a, b)| {
            let mut bb = segment_bounds(a, b)?;
            (bb.0[axis as usize], bb.1[axis as usize]) = (0.0, 0.0);
            Some(bb)
        }).collect())
    }
    #[cfg(test)]
    fn from_lambdas<'a>(segments: impl Iterator<Item=(&'a IvLam,&'a IvLam)>) -> Self {
        Self::from_boxes(segments.map(|(a,b)|segment_bounds(a,b)).collect())
    }
    fn from_boxes(boxes: Vec<Option<Aabb>>) -> Self {
        let mut known_indices=Vec::new();let mut unknown_indices=Vec::new();let mut known=Vec::new();
        for (i,bb) in boxes.iter().enumerate() {
            if let Some(bb)=bb {known_indices.push(i);known.push(*bb);}else{unknown_indices.push(i);}
        }
        Self {tree:Bvh::from_aabbs(&known),known_indices,unknown_indices,boxes}
    }
    /// [`Self::bounds_of`] over this tree's own boxes.
    #[cfg(test)]
    pub(super) fn bounds(&self) -> Option<Aabb> {
        Self::bounds_of(&self.boxes)
    }
    /// Union the actual constraints, never their carrier triangle. An unknown
    /// endpoint makes the union unknown too, retaining every point candidate.
    pub(super) fn bounds_of(boxes: &[Option<Aabb>]) -> Option<Aabb> {
        let mut bounds = *boxes.first()?.as_ref()?;
        for bb in &boxes[1..] {
            let bb = bb.as_ref()?;
            for k in 0..3 {
                bounds.0[k] = bounds.0[k].min(bb.0[k]);
                bounds.1[k] = bounds.1[k].max(bb.1[k]);
            }
        }
        Some(bounds)
    }
    #[cfg(test)]
    pub(super) fn at(&self, p: &IvLam) -> Vec<usize> {
        self.overlapping(segment_bounds(p, p))
    }
    pub(super) fn overlapping(&self, bb: Option<Aabb>) -> Vec<usize> {
        let Some(bb) = bb else { return (0..self.boxes.len()).collect(); };
        let mut hits=Vec::new();self.tree.query(&bb,&mut hits);
        let mut result:Vec<_>=hits.into_iter().map(|i|self.known_indices[i as usize])
            .chain(self.unknown_indices.iter().copied()).collect();
        result.sort_unstable();result.dedup();result
    }
    pub(in crate::kernel::arrangement) fn after(&self,k:usize)->Vec<usize> {
        let mut result = self.overlapping(self.boxes[k]);
        result.retain(|&i| i > k); result
    }
}

#[cfg(test)]
#[path = "mixed_broadphase_tests.rs"]
mod tests;
