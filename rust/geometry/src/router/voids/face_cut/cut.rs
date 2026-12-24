// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Solid minus solid, written down face by face.
//!
//! 1. Find where edges of one solid pass through faces of the other. Each such
//!    crossing is one new point, known to both faces that share the edge.
//! 2. On the line where a host face and a cutter face meet, the crossings pair
//!    up into seams: new edges, used one way by each of the two faces.
//! 3. A host face keeps its edge pieces outside the cutter and gains its seams;
//!    a cutter face, turned over, keeps its pieces inside the host.
//!
//! Every edge piece and every seam is handed to exactly two faces in opposite
//! directions, so the result is closed because the operands were.

use super::gate::{explained, flush, same, NEAR};
use super::intervals::{pair, pieces, settle, Event, Touches};
use super::polygon::{contains, crossed_inside};
use super::ties::Growing;
use super::{edge_bounds, near, reached, Budget, Edge, Face, Reached, Refuse, Solid};
use crate::math::v3::{add, cross, dot, norm, scale, sub, V3};
use rustc_hash::FxHashMap;
use std::collections::BTreeMap;

/// The new state of a solid after a cut; nothing is applied before every body
/// of the host has been cut without a refusal.
pub(super) struct Change {
    pub(super) faces: Vec<Redrawn>,
    pub(super) pts: Vec<V3>,
}

/// A face the cut has touched. `face.edges` holds only what the cutter could
/// reach, so the work on a face does not grow with its other openings.
pub(super) struct Redrawn {
    /// The face it replaces; `None` for a new one, looking into the opening.
    pub place: Option<u32>,
    pub face: Face,
    /// Its edges out of reach: still in the outline, unchanged.
    pub far: Vec<Edge>,
}

/// A crossing on the line where a host face meets a cutter face.
struct Mark {
    starts: bool,
    id: u32,
}

struct Cut<'a> {
    host: &'a Solid,
    grow: &'a Growing<'a>,
    budget: &'a Budget,
    /// Host faces the cutter's box reaches, and their edges it reaches.
    faces: Vec<u32>,
    near: Reached,
    host_events: Vec<Vec<Event>>,
    cutter_events: Vec<Vec<Event>>,
    host_touches: Vec<Touches>,
    cutter_touches: Vec<Touches>,
    lines: BTreeMap<(u32, u32), Vec<Mark>>,
    /// Points after the host's own: the cutter's corners, then the crossings.
    pts: Vec<V3>,
}

/// `Ok(None)` when no crossing was found. That rests on the faces' planes, so
/// [`super::clear`] has to agree.
pub(super) fn subtract(host: &Solid, cutter: &Solid, budget: &Budget) -> Result<Option<Change>, Refuse> {
    if !near(&host.bounds, &cutter.bounds, NEAR) {
        return Ok(None);
    }
    let faces: Vec<u32> = (0..host.faces.len() as u32)
        .filter(|&f| near(&host.faces[f as usize].bounds, &cutter.bounds, NEAR))
        .collect();
    // Every corner and every face the cutter reaches is held against its planes.
    budget.spend(cutter.faces.len() + faces.len(), cutter.pts.len())?;
    budget.spend(2, faces.iter().map(|&f| host.faces[f as usize].edges.len()).sum())?;
    let flush = flush(host, &faces, cutter, budget)?;
    let grow = Growing::new(host, &flush, cutter)?;
    let near = reached(host, &faces, &cutter.bounds, NEAR).ok_or(Refuse::Chain)?;
    let mut cut = Cut {
        host,
        grow: &grow,
        budget,
        faces,
        host_events: vec![Vec::new(); near.seams.len()],
        cutter_events: vec![Vec::new(); grow.seams.len()],
        host_touches: vec![Touches::default(); near.seams.len()],
        cutter_touches: vec![Touches::default(); grow.seams.len()],
        near,
        lines: BTreeMap::new(),
        pts: cutter.pts.clone(),
    };
    budget.spend(cut.near.seams.len(), cutter.faces.len())?;
    budget.spend(grow.seams.len(), cut.faces.len())?;
    cut.cross_host_edges()?;
    cut.cross_cutter_edges()?;
    let host_in = cut.host_corners()?;
    let cutter_in = cut.cutter_corners()?;
    cut.assemble(&host_in, &cutter_in)
}

/// Where `a -> b` meets the plane `n . x = d`, at an end when that end is the
/// one in contact, as a fraction of the way.
fn meet(a: V3, b: V3, n: V3, d: f64) -> f64 {
    let (da, db) = (dot(n, a) - d, dot(n, b) - d);
    let t = da / (da - db);
    // Both ends on one side by the numbers: the nearer one was moved across
    // by the contact rule.
    if da * db >= 0.0 || !t.is_finite() {
        return if da.abs() <= db.abs() { 0.0 } else { 1.0 };
    }
    t.clamp(0.0, 1.0)
}

/// The point at `t` from [`meet`], but where the contact rule moved an end
/// across, on the plane itself: a host face stays flat, and the opening ends on
/// it instead of just before it.
fn on_plane(a: V3, b: V3, n: V3, d: f64, t: f64) -> V3 {
    let (da, db) = (dot(n, a) - d, dot(n, b) - d);
    let at = |t: f64| add(a, scale(sub(b, a), t));
    let (end, beyond) = (at(t), at(da / (da - db)));
    if same(end, beyond) == Ok(true) { beyond } else { end }
}

/// How far along `a -> b` the point `p` lies, `None` past its ends. It was met
/// in contact with that line, so beside it there is only the same place.
fn stretch(a: V3, b: V3, p: V3) -> Result<Option<f64>, Refuse> {
    let length = norm(sub(b, a));
    let along = scale(sub(b, a), 1.0 / length);
    let at = dot(sub(p, a), along);
    let nearest = add(a, scale(along, at.clamp(0.0, length)));
    match same(p, nearest)? {
        true => Ok(Some(at)),
        false if (0.0..=length).contains(&at) => Err(Refuse::Unsure),
        false => Ok(None),
    }
}

/// How far two of these points on a line along `dir` can be from each other and
/// still be one: at the place where storing them moves them least.
fn same_along(points: impl IntoIterator<Item = V3>, dir: V3) -> f64 {
    points.into_iter().map(|p| explained(p, p, dir)).fold(f64::INFINITY, f64::min)
}

impl Cut<'_> {
    fn point(&mut self, p: V3) -> u32 {
        self.pts.push(p);
        (self.host.pts.len() + self.pts.len()) as u32 - 1
    }

    fn cross_host_edges(&mut self) -> Result<(), Refuse> {
        let cutter = self.grow.solid;
        for e in 0..self.near.seams.len() {
            crate::progress::tick();
            let seam = self.near.seams[e];
            let ends = [seam.ends.0, seam.ends.1];
            let [a, b] = ends.map(|v| self.host.pts[v as usize]);
            let reach = edge_bounds(&self.host.pts, &[seam.ends, (seam.ends.1, seam.ends.0)]);
            for (g, face) in cutter.faces.iter().enumerate() {
                if !near(&reach, &face.bounds, NEAR) {
                    continue;
                }
                let g = g as u32;
                let from_inside = self.grow.holds(ends[0], a, g)?;
                if from_inside == self.grow.holds(ends[1], b, g)? {
                    continue;
                }
                self.budget.spend(1, face.edges.len())?;
                let t = meet(a, b, face.n, face.d);
                let p = add(a, scale(sub(b, a), t));
                let hit = crossed_inside(p, face, &cutter.pts, |(u, v)| {
                    let k = self.grow.index[&(u.min(v), u.max(v))];
                    let (left, contact) = self.grow.passes(a, b, k)?;
                    Ok(((left == (u < v)) != from_inside, contact))
                })?;
                let Some(met) = hit else {
                    continue;
                };
                let id = self.point(p);
                for (u, v) in met {
                    let (u, v) = (u.min(v), u.max(v));
                    if let Some(at) = stretch(cutter.pts[u as usize], cutter.pts[v as usize], p)? {
                        self.cutter_touches[self.grow.index[&(u, v)] as usize].add(at, id);
                    }
                }
                let at = t * norm(sub(b, a));
                self.host_events[e].push(Event { at, enters: !from_inside, id });
                self.lines.entry((seam.left, g)).or_default().push(Mark { starts: !from_inside, id });
                self.lines.entry((seam.right, g)).or_default().push(Mark { starts: from_inside, id });
            }
        }
        Ok(())
    }

    fn cross_cutter_edges(&mut self) -> Result<(), Refuse> {
        let cutter = self.grow.solid;
        for k in 0..self.grow.seams.len() {
            crate::progress::tick();
            let seam = self.grow.seams[k];
            let [c, d] = [seam.ends.0, seam.ends.1].map(|v| cutter.pts[v as usize]);
            let reach = edge_bounds(&cutter.pts, &[seam.ends, (seam.ends.1, seam.ends.0)]);
            for i in 0..self.faces.len() {
                let f = self.faces[i];
                let face = &self.host.faces[f as usize];
                if !near(&reach, &face.bounds, NEAR) {
                    continue;
                }
                let from_above = self.grow.above(seam.ends.0, f, face)?;
                if from_above == self.grow.above(seam.ends.1, f, face)? {
                    continue;
                }
                self.budget.spend(1, face.edges.len())?;
                let t = meet(c, d, face.n, face.d);
                let p = on_plane(c, d, face.n, face.d, t);
                let hit = crossed_inside(p, face, &self.host.pts, |(u, v)| {
                    let (a, b) = (self.host.pts[u as usize], self.host.pts[v as usize]);
                    // Asked low to high, like the host edge's own question.
                    let (left, contact) = if u < v {
                        self.grow.passes(a, b, k as u32)?
                    } else {
                        let (left, contact) = self.grow.passes(b, a, k as u32)?;
                        (!left, contact)
                    };
                    Ok((left == from_above, contact))
                })?;
                let Some(met) = hit else {
                    continue;
                };
                let id = self.point(p);
                for (u, v) in met {
                    let (u, v) = (u.min(v), u.max(v));
                    let on = stretch(self.host.pts[u as usize], self.host.pts[v as usize], p)?;
                    if let (Some(at), Some(&e)) = (on, self.near.index.get(&(u, v))) {
                        self.host_touches[e as usize].add(at, id);
                    }
                }
                let at = t * norm(sub(d, c));
                self.cutter_events[k].push(Event { at, enters: from_above, id });
                self.lines.entry((f, seam.left)).or_default().push(Mark { starts: !from_above, id });
                self.lines.entry((f, seam.right)).or_default().push(Mark { starts: from_above, id });
            }
        }
        Ok(())
    }

    /// Which reached host corners are inside the cutter.
    fn host_corners(&self) -> Result<FxHashMap<u32, bool>, Refuse> {
        let cutter = self.grow.solid;
        let mut known = FxHashMap::default();
        for v in self.near.seams.iter().flat_map(|s| [s.ends.0, s.ends.1]) {
            let p = self.host.pts[v as usize];
            if (0..3).any(|k| p[k] < cutter.bounds.min[k] - NEAR || p[k] > cutter.bounds.max[k] + NEAR) {
                known.insert(v, false);
            } else if self.grow.convex {
                let mut inside = true;
                for g in 0..cutter.faces.len() as u32 {
                    inside = inside && self.grow.holds(v, p, g)?;
                }
                known.insert(v, inside);
            }
        }
        settle(&self.near.seams, &self.host_events, known, |v| {
            self.budget.spend(3, cutter.edge_count())?;
            Ok(contains(cutter, self.host.pts[v as usize]))
        })
    }

    /// Which cutter corners are inside the host.
    fn cutter_corners(&self) -> Result<FxHashMap<u32, bool>, Refuse> {
        let mut known = FxHashMap::default();
        for (v, p) in self.grow.solid.pts.iter().enumerate() {
            let bounds = &self.host.bounds;
            if (0..3).any(|k| p[k] < bounds.min[k] - NEAR || p[k] > bounds.max[k] + NEAR) {
                known.insert(v as u32, false);
            }
        }
        settle(&self.grow.seams, &self.cutter_events, known, |v| {
            self.budget.spend(3, self.host.edge_count())?;
            Ok(contains(self.host, self.grow.solid.pts[v as usize]))
        })
    }

    /// The kept pieces of an edge from `a` to `b`, low to high end, with every
    /// point that touches them as a corner.
    fn kept(&self, ends: Edge, line: [V3; 2], inside: (bool, bool), events: &[Event], touches: &Touches, keep: bool) -> Result<Vec<Edge>, Refuse> {
        let whole = sub(line[1], line[0]);
        let length = norm(whole);
        let same = same_along(line, scale(whole, 1.0 / length));
        touches.split(pieces(ends, inside, events, keep, same)?, ends, length, events, same)
    }

    /// The seams of host face `f`, in the direction `f` runs them.
    fn joins(&self, f: u32, g: u32, marks: &[Mark]) -> Result<Vec<Edge>, Refuse> {
        let (nf, ng) = (self.host.faces[f as usize].n, self.grow.solid.faces[g as usize].n);
        let along = cross(ng, nf);
        let along = scale(along, 1.0 / norm(along).max(f64::MIN_POSITIVE));
        let base = self.host.pts.len();
        let at = |m: &Mark| self.pts[m.id as usize - base];
        let place = |m: &Mark| (dot(along, at(m)), m.id);
        let pick = |starts: bool| marks.iter().filter(|m| m.starts == starts).map(place).collect();
        pair(pick(true), pick(false), same_along(marks.iter().map(at), along))
    }

    fn assemble(
        self,
        host_in: &FxHashMap<u32, bool>,
        cutter_in: &FxHashMap<u32, bool>,
    ) -> Result<Option<Change>, Refuse> {
        let base = self.host.pts.len() as u32;
        let mut gained: BTreeMap<u32, Vec<Edge>> = BTreeMap::new();
        let mut lined: Vec<Vec<Edge>> = vec![Vec::new(); self.grow.solid.faces.len()];
        for (&(f, g), marks) in &self.lines {
            for (a, b) in self.joins(f, g, marks)? {
                gained.entry(f).or_default().push((a, b));
                lined[g as usize].push((b, a));
            }
        }
        let mut faces = Vec::new();
        for (&f, places) in self.faces.iter().zip(&self.near.places) {
            let face = &self.host.faces[f as usize];
            let mut edges = Vec::with_capacity(places.len() + 4);
            let mut touched = false;
            for &(a, b) in places.iter().map(|&i| &face.edges[i as usize]) {
                let e = self.near.index[&(a.min(b), a.max(b))] as usize;
                let (seam, events) = (self.near.seams[e], &self.host_events[e]);
                let inside = (host_in[&seam.ends.0], host_in[&seam.ends.1]);
                let touches = &self.host_touches[e];
                touched |= !events.is_empty() || !touches.is_empty() || inside.0;
                let line = [seam.ends.0, seam.ends.1].map(|v| self.host.pts[v as usize]);
                let kept = self.kept(seam.ends, line, inside, events, touches, false)?;
                edges.extend(kept.into_iter().map(|(p, q)| if a < b { (p, q) } else { (q, p) }));
            }
            if let Some(joins) = gained.remove(&f) {
                edges.extend(joins);
                touched = true;
            }
            if touched {
                let mut skip = places.iter().copied().peekable();
                let out_of_reach = |i: &usize| skip.next_if_eq(&(*i as u32)).is_none();
                let far = (0..face.edges.len()).filter(out_of_reach).map(|i| face.edges[i]).collect();
                let face = Face { n: face.n, d: face.d, edges, tris: Vec::new(), changed: true, bounds: face.bounds, stray: face.stray };
                faces.push(Redrawn { place: Some(f), face, far });
            }
        }
        for (g, face) in self.grow.solid.faces.iter().enumerate() {
            let mut edges = std::mem::take(&mut lined[g]);
            for &(a, b) in &face.edges {
                let k = self.grow.index[&(a.min(b), a.max(b))] as usize;
                let ends = self.grow.seams[k].ends;
                let inside = (cutter_in[&ends.0], cutter_in[&ends.1]);
                let line = [ends.0, ends.1].map(|v| self.grow.solid.pts[v as usize]);
                let ends = (ends.0 + base, ends.1 + base);
                let kept = self.kept(ends, line, inside, &self.cutter_events[k], &self.cutter_touches[k], true)?;
                // Turned over: the reveal looks into the opening.
                edges.extend(kept.into_iter().map(|(p, q)| if a < b { (q, p) } else { (p, q) }));
            }
            if !edges.is_empty() {
                let n = face.n.map(|x| -x);
                let face = Face { n, d: -face.d, edges, tris: Vec::new(), changed: true, bounds: face.bounds, stray: face.stray };
                faces.push(Redrawn { place: None, face, far: Vec::new() });
            }
        }
        if faces.is_empty() {
            return Ok(None);
        }
        let mut change = Change { faces, pts: self.pts };
        change.tidy(self.host, self.grow.solid.pts.len())?;
        Ok(Some(change))
    }
}

impl Solid {
    fn edge_count(&self) -> usize {
        self.faces.iter().map(|face| face.edges.len()).sum()
    }

    pub(super) fn apply(&mut self, change: Change) {
        self.pts.extend(change.pts);
        let mut emptied = false;
        for Redrawn { place, mut face, far } in change.faces {
            face.edges.extend(far);
            emptied |= place.is_some() && face.edges.is_empty();
            match place {
                Some(f) => self.faces[f as usize] = face,
                None if face.edges.is_empty() => {}
                None => self.faces.push(face),
            }
        }
        if emptied {
            self.faces.retain(|face| !face.edges.is_empty());
        }
    }
}
