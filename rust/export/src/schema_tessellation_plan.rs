// SPDX-License-Identifier: MPL-2.0
//! The faces of one tessellated set, checked and resolved to point numbers
//! before anything is written (#12565). Twin of
//! `schema-converter-tessellation-plan.ts`.
//!
//! Every index a face names is resolved first, whether or not its loop is later
//! left out, so a set either converts whole or is left alone whole. A loop then
//! keeps one entry per point (an `IfcPolyLoop`'s points are UNIQUE and need
//! three, IFC2X3 WR21): a point repeated back to back, as a ring closed by
//! naming its first point or its coordinates again, is collapsed; any other repeat, or fewer than
//! three distinct points, leaves the loop out.

use std::collections::{HashMap, HashSet};

use crate::schema_structural_axes::list_items;
use crate::schema_structural_links::slot_unset;
use ifc_lite_core::parser::{read_step_number, skip_step_trivia, StepNumber};

/// One face: its outer loop and any inner loops, as 1-based numbers into the point list.
pub(crate) type Face = (Vec<usize>, Vec<Vec<usize>>);

pub(crate) struct Point {
    pub(crate) token: String,
    pub(crate) coords: [f64; 3],
}

pub(crate) struct Plan {
    pub(crate) faces: Vec<Face>,
    /// Faces left out for want of a valid outer loop.
    pub(crate) left: usize,
    /// Whether a loop left out, outer or inner (a dropped face's holes included), named three or more distinct points: it may have had area, so the shell is open.
    pub(crate) opened: bool,
    /// Inner loops of the faces kept that were left out for fewer than three distinct points, or a repeat: the hole is filled.
    pub(crate) inner_left: usize,
}

/// The one STEP number `token` spells, comments and whitespace around it read as space:
/// `1/* corner */` is 1, `1/* c */2` is no number.
fn step_number(token: &str) -> Option<StepNumber<'_>> {
    let bytes = token.as_bytes();
    let start = skip_step_trivia(bytes, 0)?;
    let (number, len) = read_step_number(&bytes[start..])?;
    (skip_step_trivia(bytes, start + len)? == bytes.len()).then_some(number)
}

pub(crate) fn index_list(token: &str) -> Option<Vec<usize>> {
    list_items(token)?
        .iter()
        .map(|t| match step_number(t)? {
            StepNumber::Integer(n) => usize::try_from(n).ok(),
            _ => None,
        })
        .collect()
}

fn coordinate(token: &str) -> Option<f64> {
    match step_number(token)? {
        StepNumber::Integer(value) => Some(value as f64),
        StepNumber::Real(value) => value.is_finite().then_some(value),
        _ => None,
    }
}

/// The points of an `IfcCartesianPointList3D` `CoordList`, with their STEP tuples and numeric coordinates.
pub(crate) fn read_points(coord_list: &str) -> Option<Vec<Point>> {
    let members = list_items(coord_list).filter(|m| !m.is_empty())?;
    members
        .iter()
        .map(|member| {
            let coords = list_items(member)?;
            let [x, y, z] = coords.as_slice() else {
                return None;
            };
            Some(Point {
                token: member.trim().to_string(),
                coords: [coordinate(x)?, coordinate(y)?, coordinate(z)?],
            })
        })
        .collect()
}

/// A translated triangle fan gives the signed area vector of a planar loop.
pub(crate) fn loop_area(indices: &[usize], points: &[Point]) -> [f64; 3] {
    let origin = points[indices[0] - 1].coords;
    let mut area = [0.0; 3];
    for pair in indices[1..].windows(2) {
        let a = points[pair[0] - 1].coords;
        let b = points[pair[1] - 1].coords;
        for (axis, sum) in area.iter_mut().enumerate() {
            let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
            *sum += (a[u] - origin[u]) * (b[v] - origin[v])
                - (a[v] - origin[v]) * (b[u] - origin[u]);
        }
    }
    area
}

/// Whether `hole` winds with `outer_area` (the signed area vector of its outer loop): its bound is then written `.F.`, since a hole's effective winding opposes its outer loop.
pub(crate) fn same_winding(outer_area: [f64; 3], hole: &[usize], points: &[Point]) -> bool {
    let area = loop_area(hole, points);
    outer_area[0] * area[0] + outer_area[1] * area[1] + outer_area[2] * area[2] > 0.0
}

/// How the faces of a closed set close; see [`shell`].
#[derive(PartialEq, Eq)]
pub(crate) enum Shell {
    Sealed,
    Open,
    Touching,
}

/// How the faces of a closed set close, each loop in the direction it is written (a hole winding with its outer loop is
/// reversed): `Open` unless every edge is met once each way, as the faces of an `IfcClosedShell` meet; `Touching` when a
/// point is reached by fans of faces that share no edge there, as closed parts touching at a point are, which no
/// 2-manifold `IfcClosedShell` allows.
pub(crate) fn shell(faces: &[Face], points: &[Point]) -> Shell {
    // Each directed edge, and the corner it ends at; each corner's point and the point its edge runs to.
    let mut ends: HashMap<(usize, usize), u32> = HashMap::new();
    let (mut at, mut to) = (Vec::new(), Vec::new());
    for (outer, voids) in faces {
        let outer_area = if voids.is_empty() { [0.0; 3] } else { loop_area(outer, points) };
        let loops = std::iter::once((outer, false))
            .chain(voids.iter().map(|hole| (hole, same_winding(outer_area, hole, points))));
        for (lp, reversed) in loops {
            let (first, len) = (at.len(), lp.len());
            for i in 0..len {
                let (p, q) = if reversed {
                    (lp[len - 1 - i], lp[(2 * len - 2 - i) % len])
                } else {
                    (lp[i], lp[(i + 1) % len])
                };
                if ends.insert((p, q), (first + (i + 1) % len) as u32).is_some() {
                    return Shell::Open;
                }
                at.push(p);
                to.push(q);
            }
        }
    }
    // A corner and the corner across its edge, at the same point, are one fan.
    let mut fans = ifc_lite_geometry::UnionFind::new(at.len());
    for corner in 0..at.len() {
        let Some(&twin) = ends.get(&(to[corner], at[corner])) else {
            return Shell::Open;
        };
        fans.union(corner as u32, twin);
    }
    // Keyed by the points the set uses: many small sets may share one large point list.
    let mut fan: HashMap<usize, u32> = HashMap::new();
    for (corner, &p) in at.iter().enumerate() {
        let root = fans.find(corner as u32);
        if *fan.entry(p).or_insert(root) != root {
            return Shell::Touching;
        }
    }
    Shell::Sealed
}

/// `at` without a point repeated back to back (the ring's end meeting its start included), or `None` when fewer than three distinct points, or any repeat, remain.
fn simple(at: &[usize]) -> Option<Vec<usize>> {
    let n = at.len();
    let out: Vec<usize> = (0..n)
        .filter(|&i| at[i] != at[(i + n - 1) % n])
        .map(|i| at[i])
        .collect();
    let mut seen = HashSet::new();
    (out.len() >= 3 && out.iter().all(|p| seen.insert(*p))).then_some(out)
}

/// The faces of a set over `points`, indexed through `pn_index` when it is set; `None` when the set cannot be written.
pub(crate) fn plan_faces(points: &[Point], pn_index: &str, faces: &[Face]) -> Option<Plan> {
    let pn = if slot_unset(pn_index) {
        None
    } else {
        Some(index_list(pn_index)?)
    };
    let reach = pn.as_ref().map_or(points.len(), Vec::len);
    let resolve = |indices: &[usize]| -> Option<Vec<usize>> {
        let mut at = indices
            .iter()
            .map(|&index| {
                if index < 1 || index > reach {
                    return None;
                }
                let at = pn.as_ref().map_or(index, |p| p[index - 1]);
                (1..=points.len()).contains(&at).then_some(at)
            })
            .collect::<Option<Vec<_>>>()?;
        // Remove a closing vertex at the same position, keeping the first index for edge matching.
        if let Some(&first) = at.first() {
            let first = points[first - 1].coords;
            while at.len() > 1 && points[at[at.len() - 1] - 1].coords == first {
                at.pop();
            }
        }
        Some(at)
    };
    let mut resolved: Vec<Face> = Vec::with_capacity(faces.len());
    for (outer, voids) in faces {
        let outer = resolve(outer)?;
        let voids = voids
            .iter()
            .map(|v| resolve(v))
            .collect::<Option<Vec<_>>>()?;
        resolved.push((outer, voids));
    }
    let (mut inner_left, mut opened) = (0, false);
    let mut kept: Vec<Face> = Vec::with_capacity(resolved.len());
    // A loop left out over three or more distinct points may have had area: a dropped face leaves a gap, a filled hole
    // leaves the faces that met it with an edge of their own.
    let spans = |at: &[usize]| {
        let Some(&a) = at.first() else { return false };
        let b = at.iter().find(|&&p| p != a);
        b.is_some_and(|&b| at.iter().any(|&c| c != a && c != b))
    };
    for (outer, voids) in &resolved {
        let Some(outer) = simple(outer) else {
            // The face goes with its holes, whose edges the faces of each hole's walls met too.
            opened = opened || spans(outer) || voids.iter().any(|v| spans(v));
            continue;
        };
        let mut holes: Vec<Vec<usize>> = Vec::with_capacity(voids.len());
        for void in voids {
            match simple(void) {
                Some(hole) => holes.push(hole),
                None => {
                    inner_left += 1;
                    opened = opened || spans(void);
                }
            }
        }
        kept.push((outer, holes));
    }
    (!kept.is_empty()).then(|| Plan {
        left: resolved.len() - kept.len(),
        opened,
        inner_left,
        faces: kept,
    })
}
