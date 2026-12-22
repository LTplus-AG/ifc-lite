// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Finding faces by place. Slope faces are long, thin and slanting, and the box
//! around such a face is mostly empty. So it is indexed, and asked for, in short
//! sections with a small box each.

use crate::earthworks_work::ClipBudget;
use crate::geom2d::cross_2d;
use crate::geom2d_clip::bounds_2d;
use crate::plan_check::Bins;

type P2 = [f64; 2];
type Area = [f64; 4];

/// Scratch memory for one index.
const MAX_INDEX_BYTES: usize = 256 * 1024 * 1024;

/// Most sections for one face, and most that one index adds in all.
const MAX_SECTIONS: f64 = 32.0;
const MAX_ADDED: usize = 1_000_000;

/// How far around a place to look, in metres. Far above f64 noise.
pub(crate) const AROUND: f64 = 1e-6;

/// Faces that can be found by place.
pub(crate) struct PlaceIndex {
    bins: Bins,
    /// The face that each indexed box belongs to.
    face: Vec<u32>,
}

impl PlaceIndex {
    /// `outline` gives the convex outline of every face.
    pub(crate) fn new(count: usize, outline: impl Fn(usize) -> Vec<P2>) -> Result<Self, String> {
        let whole = (0..count).fold(bounds_2d([]), |all, i| union(all, bounds_2d(outline(i))));
        let per_side = (count as f64).sqrt();
        let (mut boxes, mut face, mut spare) = (Vec::with_capacity(count), Vec::with_capacity(count), MAX_ADDED);
        for i in 0..count {
            let outline = outline(i);
            let place = bounds_2d(outline.iter().copied());
            let cells = [0, 1].map(|k| (place[k + 2] - place[k]) / (whole[k + 2] - whole[k]) * per_side);
            let mut sections = sections(&outline, cells);
            if sections.len() > spare { sections = vec![place]; }
            spare -= sections.len() - 1;
            face.extend(sections.iter().map(|_| i as u32));
            boxes.extend(sections);
        }
        let bins = Bins::new(boxes.len(), |i| boxes[i], MAX_INDEX_BYTES).map_err(|_| "surface is too complex to index")?;
        Ok(Self { bins, face })
    }

    /// Every face whose sections may touch `area`, once and in order.
    pub(crate) fn near(&self, area: Area, budget: &mut ClipBudget) -> Result<Vec<usize>, String> {
        self.gather(|| self.bins.cells(wider(area, AROUND)), budget)
    }

    /// Every face whose sections may touch a convex outline.
    pub(crate) fn over(&self, outline: &[P2], budget: &mut ClipBudget) -> Result<Vec<usize>, String> {
        let [x0, y0, x1, y1] = bounds_2d(outline.iter().copied());
        let cells = [[x0, y0, x1, y0], [x0, y0, x0, y1]].map(|side| self.spread(side) as f64);
        let boxes: Vec<Area> = sections(outline, cells).into_iter().map(|b| wider(b, AROUND)).collect();
        self.gather_all(&boxes, budget)
    }

    /// Every face whose sections may touch the line from `a` to `b`, or lie `aside` of it.
    pub(crate) fn along(&self, a: P2, b: P2, aside: f64, budget: &mut ClipBudget) -> Result<Vec<usize>, String> {
        self.gather_all(&self.beside(a, b, aside), budget)
    }

    /// Boxes along the line from `a` to `b`, one for each cell that it crosses.
    fn beside(&self, a: P2, b: P2, aside: f64) -> Vec<Area> {
        let crossed = |to: P2| self.spread(bounds_2d([a, to]));
        let steps = crossed([b[0], a[1]]).max(crossed([a[0], b[1]]));
        let at = |i: usize| mix(a, b, i as f64 / steps as f64);
        (0..steps).map(|i| wider(bounds_2d([at(i), at(i + 1)]), aside)).collect()
    }

    /// How many cells an area touches.
    fn spread(&self, area: Area) -> usize {
        let [x0, y0, x1, y1] = area;
        self.bins.cells([x0, y0, x1, y0]).count() * self.bins.cells([x0, y0, x0, y1]).count()
    }

    /// The faces in the cells of several areas. The areas may share most of their
    /// cells, so their list is limited to the area around them all, and paid for
    /// before it is written.
    fn gather_all(&self, boxes: &[Area], budget: &mut ClipBudget) -> Result<Vec<usize>, String> {
        let whole = boxes.iter().fold(bounds_2d([]), |all, b| union(all, *b));
        let most = self.spread(whole);
        let mut listed = 0;
        if !boxes.iter().all(|b| { listed += self.spread(*b); listed < most }) {
            return self.gather(|| self.bins.cells(whole), budget);
        }
        budget.charge(listed.div_ceil(4), 1)?;
        let mut cells: Vec<usize> = boxes.iter().flat_map(|b| self.bins.cells(*b)).collect();
        cells.sort_unstable();
        cells.dedup();
        self.gather(|| cells.iter().copied(), budget)
    }

    /// The faces in some cells. A large face is in many of them, and all of its
    /// entries are walked and sorted. That is less work than a clip, so four of them
    /// count as one.
    fn gather<I: Iterator<Item = usize>>(&self, cells: impl Fn() -> I, budget: &mut ClipBudget) -> Result<Vec<usize>, String> {
        let walked: usize = cells().map(|cell| 1 + self.bins.at(cell).len()).sum();
        budget.charge(walked.div_ceil(4), 1)?;
        let mut found: Vec<usize> =
            cells().flat_map(|cell| self.bins.at(cell)).map(|&i| self.face[i as usize] as usize).collect();
        found.sort_unstable();
        found.dedup();
        Ok(found)
    }
}

/// Boxes that hold a convex outline together, as many as it takes to follow it.
/// `cells` is how many cells of the index it spans along each axis.
fn sections(outline: &[P2], cells: P2) -> Vec<Area> {
    let whole = bounds_2d(outline.iter().copied());
    let size = [whole[2] - whole[0], whole[3] - whole[1]];
    let doubled = (2..outline.len()).map(|i| cross_2d(outline[0], outline[i - 1], outline[i])).sum::<f64>().abs();
    // An upright right triangle fills half of its box, and one box is enough for it.
    let count = (size[0] * size[1] / doubled - 1e-6).min(cells[0]).min(cells[1]).min(MAX_SECTIONS).ceil() as usize;
    if count < 2 { return vec![whole]; }
    let k = usize::from(size[1] > size[0]);
    let cut = |i: usize| if i == count { whole[k + 2] } else { whole[k] + size[k] * i as f64 / count as f64 };
    (0..count).map(|i| {
        let ends = [cut(i), cut(i + 1)];
        let sides = outline.iter().zip(outline.iter().cycle().skip(1));
        let mut part = bounds_2d(sides.flat_map(|(&p, &q)| {
            let corner = (p[k] >= ends[0] && p[k] <= ends[1]).then_some(p);
            let crossed = ends.map(|end| ((p[k] < end) != (q[k] < end)).then(|| mix(p, q, (end - p[k]) / (q[k] - p[k]))));
            corner.into_iter().chain(crossed.into_iter().flatten())
        }));
        (part[k], part[k + 2]) = (ends[0], ends[1]);
        part
    }).collect()
}

fn mix(a: P2, b: P2, t: f64) -> P2 {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

/// A box with `by` more on every side.
fn wider(area: Area, by: f64) -> Area {
    [area[0] - by, area[1] - by, area[2] + by, area[3] + by]
}

fn union(a: Area, b: Area) -> Area {
    [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])]
}

#[cfg(test)]
#[path = "earthworks_index_tests.rs"]
mod tests;
