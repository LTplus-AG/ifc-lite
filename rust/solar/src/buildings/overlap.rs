// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::ops::RangeInclusive;

use super::{area, charge, cross, edges, Bounds, Point, Ring};

const LEAF_SIZE: usize = 8;

type Item = (Bounds, [Point; 3], RangeInclusive<f64>);

enum Node {
    Leaf {
        bounds: Bounds,
        start: usize,
        end: usize,
    },
    Branch {
        bounds: Bounds,
        left: usize,
        right: usize,
    },
}

impl Node {
    fn bounds(&self) -> Bounds {
        match *self {
            Self::Leaf { bounds, .. } | Self::Branch { bounds, .. } => bounds,
        }
    }
}

fn build_node(
    items: &[Item],
    order: &mut [usize],
    start: usize,
    end: usize,
    nodes: &mut Vec<Node>,
) -> usize {
    let mut bounds = items[order[start]].0;
    for &idx in &order[start + 1..end] {
        bounds = bounds.union(items[idx].0);
    }
    let count = end - start;
    if count <= LEAF_SIZE {
        let node_idx = nodes.len();
        nodes.push(Node::Leaf { bounds, start, end });
        return node_idx;
    }
    let axis = usize::from((bounds.max[1] - bounds.min[1]) > (bounds.max[0] - bounds.min[0]));
    let mid = start + count / 2;
    let slice = &mut order[start..end];
    slice.select_nth_unstable_by(mid - start, |&a, &b| {
        items[a]
            .0
            .center()[axis]
            .total_cmp(&items[b].0.center()[axis])
            .then_with(|| a.cmp(&b))
    });
    let node_idx = nodes.len();
    nodes.push(Node::Leaf { bounds, start, end });
    let left = build_node(items, order, start, mid, nodes);
    let right = build_node(items, order, mid, end, nodes);
    nodes[node_idx] = Node::Branch {
        bounds,
        left,
        right,
    };
    node_idx
}

#[derive(Default)]
pub(super) struct Footprints {
    items: Vec<Item>,
    order: Vec<usize>,
    nodes: Vec<Node>,
}

impl Footprints {
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    pub fn finish(&mut self) {
        self.nodes.clear();
        if self.items.is_empty() {
            self.order.clear();
            return;
        }
        self.order = (0..self.items.len()).collect();
        build_node(
            &self.items,
            &mut self.order,
            0,
            self.items.len(),
            &mut self.nodes,
        );
    }

    pub fn add_polygon(
        &mut self,
        polygon: &super::Polygon,
        input: &super::Input,
        remaining: &mut usize,
    ) -> Result<(), String> {
        let n = polygon.outer.len() + polygon.holes.iter().map(Vec::len).sum::<usize>();
        charge(remaining, n.saturating_mul(n))?;
        let mesh = super::mesh::RoofMesh::new(polygon)?;
        for [a, mut b, mut c] in mesh.projected_triangles(input) {
            if cross(a, b, c) < 0. {
                std::mem::swap(&mut b, &mut c);
            }
            let triangle = [a, b, c];
            self.items.push((
                Bounds::of(&triangle),
                triangle,
                f64::NEG_INFINITY..=f64::INFINITY,
            ));
        }
        Ok(())
    }
    pub fn new(input: &super::Input, remaining: &mut usize) -> Result<Self, String> {
        let mut items = Vec::new();
        for ((coords, &base), &top) in input
            .footprints
            .iter()
            .zip(&input.footprint_bases)
            .zip(&input.footprint_tops)
        {
            let points: Ring = coords.chunks_exact(2).map(|p| [p[0], p[1]]).collect();
            if area(&points).abs() <= 1.0e-8 {
                continue;
            }
            // Account for ear clipping's quadratic work on complex rings.
            charge(remaining, points.len().saturating_mul(points.len()))?;
            let indices = earcutr::earcut(coords, &[], 2).unwrap_or_default();
            for indices in indices.chunks_exact(3) {
                let [a, mut b, mut c] = std::array::from_fn(|i| points[indices[i]]);
                let signed = cross(a, b, c);
                if signed == 0.0 {
                    continue;
                }
                if signed < 0.0 {
                    std::mem::swap(&mut b, &mut c);
                }
                let triangle = [a, b, c];
                items.push((Bounds::of(&triangle), triangle, base..=top));
            }
        }
        // Process lower storeys first so a gap cannot be bridged later.
        items.sort_by(|a, b| a.2.start().total_cmp(b.2.start()));
        let mut footprints = Self {
            items,
            order: Vec::new(),
            nodes: Vec::new(),
        };
        footprints.finish();
        Ok(footprints)
    }

    fn candidates_for(
        &self,
        bounds: Bounds,
        required: &RangeInclusive<f64>,
        remaining: &mut usize,
    ) -> Result<Vec<usize>, String> {
        let mut candidates = Vec::new();
        if self.nodes.is_empty() {
            for (idx, (fb, _, span)) in self.items.iter().enumerate() {
                charge(remaining, 1)?;
                if span.start() < required.end()
                    && span.end() > required.start()
                    && bounds.intersects(*fb)
                {
                    candidates.push(idx);
                }
            }
            return Ok(candidates);
        }
        let mut stack = vec![0usize];
        while let Some(node_idx) = stack.pop() {
            charge(remaining, 1)?;
            match self.nodes[node_idx] {
                Node::Leaf {
                    bounds: node_bounds,
                    start,
                    end,
                } => {
                    if !bounds.intersects(node_bounds) {
                        continue;
                    }
                    charge(remaining, end - start)?;
                    for &idx in &self.order[start..end] {
                        let (fb, _, span) = &self.items[idx];
                        if span.start() < required.end()
                            && span.end() > required.start()
                            && bounds.intersects(*fb)
                        {
                            candidates.push(idx);
                        }
                    }
                }
                Node::Branch {
                    bounds: node_bounds,
                    left,
                    right,
                } => {
                    if !bounds.intersects(node_bounds) {
                        continue;
                    }
                    if bounds.intersects(self.nodes[left].bounds()) {
                        stack.push(left);
                    }
                    if bounds.intersects(self.nodes[right].bounds()) {
                        stack.push(right);
                    }
                }
            }
        }
        // Restore ascending span.start() order so layered storeys cannot bridge gaps.
        candidates.sort_unstable();
        Ok(candidates)
    }

    pub fn covers(
        &self,
        triangles: impl Iterator<Item = [Point; 3]>,
        required: RangeInclusive<f64>,
        remaining: &mut usize,
    ) -> Result<bool, String> {
        if self.is_empty() {
            return Ok(false);
        }
        let mut total = 0.0;
        let mut uncovered = 0.0;
        for triangle in triangles {
            let size = area(&triangle).abs();
            if size == 0.0 {
                continue;
            }
            total += size;
            let bounds = Bounds::of(&triangle);
            let candidates = self.candidates_for(bounds, &required, remaining)?;
            if candidates.is_empty() {
                uncovered += size;
                continue;
            }
            // Each piece tracks continuous coverage upwards from the requested base.
            let mut pieces = vec![(triangle.to_vec(), *required.start())];
            for idx in candidates {
                if pieces.is_empty() {
                    break;
                }
                let (_, footprint, span) = &self.items[idx];
                let mut next = Vec::new();
                for (piece, top) in pieces {
                    charge(remaining, 1)?;
                    if *span.start() > top || *span.end() <= top {
                        next.push((piece, top));
                        continue;
                    }
                    let mut outside = Vec::new();
                    let inside = subtract(piece, footprint, &mut outside, remaining)?;
                    next.extend(outside.into_iter().map(|part| (part, top)));
                    if let Some(inside) = inside {
                        if span.end() < required.end() {
                            next.push((inside, *span.end()));
                        }
                    }
                }
                pieces = next;
            }
            uncovered += pieces.iter().map(|(piece, _)| area(piece).abs()).sum::<f64>();
        }
        // Allow projection and clipping roundoff only. Even a narrow extension can cast shadows.
        Ok(total > 0.0 && uncovered <= total * 1e-7)
    }
}

// Partition a convex piece by each clip edge. The outside pieces are disjoint,
// so successive subtractions measure the union even for overlapping IFC faces.
fn subtract(
    piece: Ring,
    triangle: &[Point; 3],
    outside: &mut Vec<Ring>,
    remaining: &mut usize,
) -> Result<Option<Ring>, String> {
    let start = outside.len();
    let mut inside = piece.clone();
    for (a, b) in edges(triangle) {
        charge(remaining, inside.len())?;
        let (mut kept, mut removed) = (Vec::new(), Vec::new());
        for (p, q) in edges(&inside) {
            let (u, v) = (cross(a, b, p), cross(a, b, q));
            if u >= 0.0 {
                kept.push(p);
            }
            if u <= 0.0 {
                removed.push(p);
            }
            if (u < 0.0 && v > 0.0) || (u > 0.0 && v < 0.0) {
                let t = u / (u - v);
                let point = std::array::from_fn(|i| p[i] + t * (q[i] - p[i]));
                kept.push(point);
                removed.push(point);
            }
        }
        if kept.len() < 3 || area(&kept) == 0.0 {
            outside.truncate(start);
            outside.push(piece);
            return Ok(None);
        }
        if removed.len() >= 3 && area(&removed) != 0.0 {
            outside.push(removed);
        }
        inside = kept;
    }
    Ok(Some(inside))
}
