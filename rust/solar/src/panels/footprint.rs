// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{Surface, WorkBudget};
use crate::grid::union::{clip_rect, ConvexUnion};

type Point = [f64; 2];

#[derive(Clone, Copy)]
pub(super) struct Bounds {
    pub left: f64,
    pub bottom: f64,
    pub right: f64,
    pub top: f64,
}

impl Bounds {
    pub fn area(self) -> f64 {
        (self.right - self.left) * (self.top - self.bottom)
    }

    fn intersects(self, other: Self) -> bool {
        self.right > other.left
            && self.left < other.right
            && self.top > other.bottom
            && self.bottom < other.top
    }

    fn empty() -> Self {
        Self {
            left: f64::INFINITY,
            bottom: f64::INFINITY,
            right: f64::NEG_INFINITY,
            top: f64::NEG_INFINITY,
        }
    }

    fn union(self, other: Self) -> Self {
        Self {
            left: self.left.min(other.left),
            bottom: self.bottom.min(other.bottom),
            right: self.right.max(other.right),
            top: self.top.max(other.top),
        }
    }
}

struct Triangle {
    bounds: Bounds,
    points: [Point; 3],
}

struct Node {
    bounds: Bounds,
    contents: Contents,
}

enum Contents {
    Branch(Box<[Node; 2]>),
    Leaf(Vec<Triangle>),
}

impl Node {
    fn new(mut triangles: Vec<Triangle>) -> Self {
        let bounds = triangles.iter().fold(Bounds::empty(), |bounds, triangle| {
            bounds.union(triangle.bounds)
        });
        let contents = if triangles.len() <= 8 {
            Contents::Leaf(triangles)
        } else {
            let horizontal = bounds.right - bounds.left >= bounds.top - bounds.bottom;
            let center = |triangle: &Triangle| {
                let bounds = triangle.bounds;
                if horizontal {
                    bounds.left * 0.5 + bounds.right * 0.5
                } else {
                    bounds.bottom * 0.5 + bounds.top * 0.5
                }
            };
            triangles.sort_by(|a, b| center(a).total_cmp(&center(b)));
            let right = triangles.split_off(triangles.len() / 2);
            Contents::Branch(Box::new([Self::new(triangles), Self::new(right)]))
        };
        Self { bounds, contents }
    }

    fn accumulate(
        &self,
        bounds: Bounds,
        union: &mut ConvexUnion,
        work: &mut WorkBudget,
    ) -> Result<(), String> {
        work.spend(1)?;
        if !self.bounds.intersects(bounds) {
            return Ok(());
        }
        match &self.contents {
            Contents::Branch(children) => {
                for child in children.iter() {
                    child.accumulate(bounds, union, work)?;
                }
            }
            Contents::Leaf(triangles) => {
                for triangle in triangles {
                    work.spend(1)?;
                    if triangle.bounds.intersects(bounds) {
                        let min = [bounds.left, bounds.bottom];
                        let max = [bounds.right, bounds.top];
                        union.add(clip_rect(&triangle.points, min, max), |cost| {
                            work.spend(cost)
                        })?;
                    }
                }
            }
        }
        Ok(())
    }
}

pub(super) struct Footprint {
    root: Node,
    width: f64,
    height: f64,
}

impl Footprint {
    pub fn new(face: &Surface, work: &mut WorkBudget) -> Result<Self, String> {
        let chunks = face.triangles.chunks_exact(6);
        if !chunks.remainder().is_empty() {
            return Err(format!("Invalid triangulation for solar face {}", face.key));
        }
        let count = chunks.len();
        let levels = usize::BITS - count.saturating_sub(1).leading_zeros();
        work.spend(count.saturating_mul((levels as usize).pow(2).max(1)))?;
        let mut entries = Vec::with_capacity(count);
        for coords in chunks {
            if !coords.iter().all(|n| n.is_finite()) {
                return Err(format!(
                    "Invalid triangle coordinates for solar face {}",
                    face.key
                ));
            }
            let [ax, ay, bx, by, cx, cy] = coords.try_into().expect("six triangle coordinates");
            entries.push(Triangle {
                bounds: Bounds {
                    left: ax.min(bx).min(cx),
                    right: ax.max(bx).max(cx),
                    bottom: ay.min(by).min(cy),
                    top: ay.max(by).max(cy),
                },
                points: [[ax, ay], [bx, by], [cx, cy]],
            });
        }
        Ok(Self {
            root: Node::new(entries),
            width: face.width,
            height: face.height,
        })
    }

    pub fn contains(
        &self,
        bounds: Bounds,
        margin: f64,
        work: &mut WorkBudget,
    ) -> Result<bool, String> {
        let expanded = Bounds {
            left: bounds.left - margin,
            bottom: bounds.bottom - margin,
            right: bounds.right + margin,
            top: bounds.top + margin,
        };
        let tolerance = 16.0 * f64::EPSILON * self.width.max(self.height);
        if expanded.left < -tolerance
            || expanded.bottom < -tolerance
            || expanded.right > self.width + tolerance
            || expanded.top > self.height + tolerance
        {
            return Ok(false);
        }
        // A finite setback can overflow the area, and Infinity would then
        // match any coverage, including that of an empty face.
        let area = expanded.area();
        if !area.is_finite() || area <= 0.0 {
            return Ok(false);
        }
        let mut union = ConvexUnion::default();
        self.root.accumulate(expanded, &mut union, work)?;
        Ok((union.area() - area).abs() <= area * 1e-10)
    }
}

#[cfg(test)]
#[path = "footprint_tests.rs"]
mod tests;
