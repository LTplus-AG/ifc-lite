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

/// One binary search for every key table here. `at` reads an entry's key words,
/// which compare in order. `Ok` is a match, `Err` the place to insert one.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn search<'a>(
    len: usize,
    at: &dyn Fn(usize) -> &'a [i64],
    want: &[i64],
) -> Result<usize, usize> {
    let (mut low, mut high) = (0, len);
    while low < high {
        let middle = low + (high - low) / 2;
        match compare(at(middle), want) {
            Ordering::Less => low = middle + 1,
            Ordering::Greater => high = middle,
            Ordering::Equal => return Ok(middle),
        }
    }
    Err(low)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn compare(a: &[i64], b: &[i64]) -> Ordering {
    a.cmp(b)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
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
        let keys: Vec<_> = points.iter().map(key).collect();
        let ids = order(keys.len(), &|i, j| compare(&keys[i], &keys[j]));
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

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn find(&self, p: &P) -> Option<usize> {
        let k = key(p);
        let pos = search(self.ids.len(), &|i| &self.keys[self.ids[i]], &k).ok()?;
        Some(self.ids[pos])
    }
}

pub(super) type Step = [Key3; 2];

/// The set of `steps` in order. A ledger's unbalanced edges are distinct already.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn ordered_steps(steps: Vec<Step>) -> Vec<Step> {
    let words = |i: usize| steps[i].as_flattened();
    let ids = order(steps.len(), &|i, j| compare(words(i), words(j)));
    let mut set: Vec<Step> = Vec::new();
    for i in ids {
        if set.last() != Some(&steps[i]) {
            set.push(steps[i]);
        }
    }
    set
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn perimeter(pts: &[P]) -> Vec<Step> {
    let mut steps = Vec::new();
    for (i, a) in pts.iter().enumerate() {
        steps.push([key(a), key(&pts[(i + 1) % pts.len()])]);
    }
    // The expected perimeter is a set, just like the ledger's unbalanced edges.
    ordered_steps(steps)
}

// At most 16 patches of six edges each. Keep sparse face IDs in ascending
// order without allocating a second table the size of the entire model.
pub(super) type Edits = Vec<(usize, Buffers)>;
pub(super) type Rims = Vec<(usize, Vec<Vec<P>>)>;

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn add_rim(rims: &mut Rims, face: usize, chain: &[P]) {
    let i = match rims.binary_search_by_key(&face, |r| r.0) {
        Ok(i) => i,
        Err(i) => {
            rims.insert(i, (face, Vec::new()));
            i
        }
    };
    rims[i].1.push(chain.to_vec());
}

/// Where a face's replacement is, or where it would go.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn slot(edits: &[(usize, Buffers)], face: usize) -> Result<usize, usize> {
    edits.binary_search_by_key(&face, |e| e.0)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn stage(edits: &mut Edits, face: usize, buf: Buffers) -> Option<()> {
    let i = slot(edits, face).err()?;
    edits.insert(i, (face, buf));
    Some(())
}

pub(super) fn split_target<'a>(
    edits: &'a mut Edits,
    face: usize,
    mate: &Buffers,
) -> Option<&'a mut Buffers> {
    if slot(edits, face).is_err() {
        stage(edits, face, mate.clone())?;
    }
    let i = slot(edits, face).ok()?;
    Some(&mut edits[i].1)
}
