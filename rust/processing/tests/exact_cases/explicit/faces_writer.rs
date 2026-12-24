// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Writes a solid given by its flat faces in each way IFC has for it.

use crate::support::{real, refs, StepModel, P2, P3};

/// Corners, and faces as loops of corner numbers counted from 0: the outer
/// loop counter-clockwise seen from outside, then the holes, clockwise.
#[derive(Clone, Debug)]
pub struct Faces {
    pub corners: Vec<P3>,
    pub faces: Vec<Vec<Vec<usize>>>,
}

impl Faces {
    /// The prism over `outline` from z = `low` to `high`, with `holes` through
    /// it; every contour counter-clockwise.
    pub fn prism(outline: &[P2], holes: &[Vec<P2>], (low, high): (f64, f64)) -> Self {
        let mut solid = Self {
            corners: Vec::new(),
            faces: Vec::new(),
        };
        let mut top: Vec<Vec<usize>> = Vec::new();
        let mut bottom: Vec<Vec<usize>> = Vec::new();
        let contours = std::iter::once(outline.to_vec()).chain(
            holes
                .iter()
                .map(|hole| hole.iter().rev().copied().collect()),
        );
        for contour in contours {
            let (first, n) = (solid.corners.len(), contour.len());
            for z in [low, high] {
                solid
                    .corners
                    .extend(contour.iter().map(|p| [p[0], p[1], z]));
            }
            for i in 0..n {
                let (a, b) = (first + i, first + (i + 1) % n);
                solid.faces.push(vec![vec![a, b, b + n, a + n]]);
            }
            top.push((0..n).map(|i| first + n + i).collect());
            bottom.push((0..n).rev().map(|i| first + i).collect());
        }
        solid.faces.extend([top, bottom]);
        solid
    }

    /// The same faces seen from the other side.
    pub fn turned_round(mut self) -> Self {
        for corners in self.faces.iter_mut().flatten() {
            corners.reverse();
        }
        self
    }

    /// An `IfcClosedShell` of polygons. Every point is written once and used
    /// by all its faces, or once for each use if `repeated`.
    pub fn shell(&self, model: &mut StepModel, repeated: bool) -> u32 {
        self.shell_with(model, repeated, |_| true)
    }

    /// The same; where `forward` says no, the bound is written the other way
    /// round and its orientation flag says so, which means the same.
    pub fn shell_with(
        &self,
        model: &mut StepModel,
        repeated: bool,
        forward: impl Fn(usize) -> bool,
    ) -> u32 {
        let shared: Vec<u32> = if repeated {
            Vec::new()
        } else {
            self.corners.iter().map(|&p| model.point(p)).collect()
        };
        let mut faces = Vec::new();
        for (f, loops) in self.faces.iter().enumerate() {
            let mut bounds = Vec::new();
            for (i, corners) in loops.iter().enumerate() {
                let mut points: Vec<u32> = corners
                    .iter()
                    .map(|&c| match shared.get(c) {
                        Some(&point) => point,
                        None => model.point(self.corners[c]),
                    })
                    .collect();
                let flag = if forward(f) {
                    ".T."
                } else {
                    points.reverse();
                    ".F."
                };
                let polygon = model.add(&format!("IFCPOLYLOOP(({}))", refs(&points)));
                let kind = if i == 0 {
                    "FACEOUTERBOUND"
                } else {
                    "FACEBOUND"
                };
                bounds.push(model.add(&format!("IFC{kind}(#{polygon},{flag})")));
            }
            faces.push(model.add(&format!("IFCFACE(({}))", refs(&bounds))));
        }
        model.add(&format!("IFCCLOSEDSHELL(({}))", refs(&faces)))
    }

    fn point_list(&self, model: &mut StepModel) -> u32 {
        let points: Vec<_> = self
            .corners
            .iter()
            .map(|p| format!("({})", p.map(real).join(",")))
            .collect();
        model.add(&format!("IFCCARTESIANPOINTLIST3D(({}))", points.join(",")))
    }

    /// An `IfcPolygonalFaceSet`.
    pub fn polygons(&self, model: &mut StepModel) -> u32 {
        let points = self.point_list(model);
        let faces: Vec<u32> = self
            .faces
            .iter()
            .map(|loops| {
                let lists: Vec<_> = loops.iter().map(|corners| numbers(corners)).collect();
                let (outer, holes) = (&lists[0], lists[1..].join(","));
                if holes.is_empty() {
                    model.add(&format!("IFCINDEXEDPOLYGONALFACE({outer})"))
                } else {
                    model.add(&format!(
                        "IFCINDEXEDPOLYGONALFACEWITHVOIDS({outer},({holes}))"
                    ))
                }
            })
            .collect();
        model.add(&format!(
            "IFCPOLYGONALFACESET(#{points},.T.,({}),$)",
            refs(&faces)
        ))
    }

    /// An `IfcTriangulatedFaceSet`. Each face must be convex and without holes:
    /// it is cut into triangles from its first corner.
    pub fn triangles(&self, model: &mut StepModel) -> u32 {
        let points = self.point_list(model);
        let mut triangles = Vec::new();
        for loops in &self.faces {
            assert_eq!(loops.len(), 1, "a face with holes");
            let corners = &loops[0];
            for pair in corners[1..].windows(2) {
                triangles.push(numbers(&[corners[0], pair[0], pair[1]]));
            }
        }
        model.add(&format!(
            "IFCTRIANGULATEDFACESET(#{points},$,.T.,({}),$)",
            triangles.join(",")
        ))
    }
}

/// Corner numbers as a STEP list, counted from 1.
fn numbers(corners: &[usize]) -> String {
    let numbers: Vec<_> = corners.iter().map(|c| (c + 1).to_string()).collect();
    format!("({})", numbers.join(","))
}
