// SPDX-License-Identifier: MPL-2.0
//! Flat shell tables. Sort indices with one comparator-independent heap
//! loop so each key and payload type need not bring its own sort to WASM.
use super::{key, Buffers, Key3, P};
use std::cmp::Ordering;

type Compare<'a> = dyn Fn(usize, usize) -> Ordering + 'a;

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn sort_ids(ids: &mut [usize], cmp: &Compare<'_>) {
    // Build the max heap, then move its root to the end of each prefix.
    let mut start = ids.len() / 2;
    let mut end = ids.len();
    while end > 1 {
        if start > 0 {
            start -= 1;
        } else {
            end -= 1;
            ids.swap(0, end);
        }
        let mut root = start;
        while root < end / 2 {
            let mut child = 2 * root + 1;
            if child + 1 < end && cmp(ids[child], ids[child + 1]).is_lt() {
                child += 1;
            }
            if !cmp(ids[root], ids[child]).is_lt() {
                break;
            }
            ids.swap(root, child);
            root = child;
        }
    }
}

pub(super) fn order(len: usize, cmp: &Compare<'_>) -> Vec<usize> {
    let mut ids: Vec<_> = (0..len).collect();
    sort_ids(&mut ids, cmp);
    ids
}

// Membership tolerates repeated points. Locations used for splitting or
// reconstructing the original ring must have exactly one source index.
pub(super) struct PointIndex {
    keys: Vec<Key3>,
    ids: Vec<usize>,
}

impl PointIndex {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn new(points: &[P]) -> Self {
        let keys: Vec<_> = points.iter().copied().map(key).collect();
        let ids = order(keys.len(), &|i, j| keys[i].cmp(&keys[j]));
        Self { keys, ids }
    }

    pub(super) fn unique(points: &[P]) -> Option<Self> {
        let table = Self::new(points);
        if table
            .ids
            .windows(2)
            .any(|w| table.keys[w[0]] == table.keys[w[1]])
        {
            return None;
        }
        Some(table)
    }

    pub(super) fn find(&self, p: P) -> Option<usize> {
        let k = key(p);
        let pos = self.ids.binary_search_by_key(&k, |&i| self.keys[i]).ok()?;
        Some(self.ids[pos])
    }
}

pub(super) type Step = (Key3, Key3);

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn ordered_steps(steps: Vec<Step>) -> Vec<Step> {
    let ids = order(steps.len(), &|i, j| steps[i].cmp(&steps[j]));
    ids.into_iter().map(|i| steps[i]).collect()
}

pub(super) fn perimeter(pts: &[P]) -> Vec<Step> {
    let mut steps = Vec::with_capacity(pts.len());
    for (a, b) in pts.iter().zip(pts.iter().cycle().skip(1)) {
        steps.push((key(*a), key(*b)));
    }
    // The expected perimeter is a set, just like the ledger's unbalanced edges.
    let mut steps = ordered_steps(steps);
    steps.dedup();
    steps
}

// At most 16 patches of six edges each. Keep sparse face IDs in ascending
// order without allocating a second table the size of the entire model.
pub(super) type Edits = Vec<(usize, Buffers)>;
pub(super) type Rims = Vec<(usize, Vec<Vec<P>>)>;

pub(super) fn add_rim(rims: &mut Rims, face: usize, chain: &[P]) {
    match rims.binary_search_by_key(&face, |r| r.0) {
        Ok(i) => rims[i].1.push(chain.to_vec()),
        Err(i) => rims.insert(i, (face, vec![chain.to_vec()])),
    }
}

pub(super) fn stage(edits: &mut Edits, face: usize, buf: Buffers) -> Option<()> {
    let i = edits.binary_search_by_key(&face, |e| e.0).err()?;
    edits.insert(i, (face, buf));
    Some(())
}

pub(super) fn split_target<'a>(
    edits: &'a mut Edits,
    face: usize,
    mate: &Buffers,
) -> &'a mut Buffers {
    let i = match edits.binary_search_by_key(&face, |e| e.0) {
        Ok(i) => i,
        Err(i) => {
            edits.insert(i, (face, mate.clone()));
            i
        }
    };
    &mut edits[i].1
}
