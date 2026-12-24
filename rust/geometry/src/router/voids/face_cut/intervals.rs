// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The one-dimensional half of a cut: which stretches of an edge or of a
//! face-to-face line are inside, read from the crossings on it.

use super::gate::{one, NEAR};
use super::{Edge, Refuse, Seam};
use rustc_hash::FxHashMap;

/// A crossing on an edge, `at` metres from the edge's lower end.
#[derive(Clone, Copy)]
pub(super) struct Event {
    pub at: f64,
    pub enters: bool,
    pub id: u32,
}

/// Join the i-th start to the i-th end along a line. Crossings at one place,
/// no more than `same` apart, may come in either order; any others are apart.
pub(super) fn pair(mut starts: Vec<(f64, u32)>, mut ends: Vec<(f64, u32)>, same: f64) -> Result<Vec<Edge>, Refuse> {
    if starts.len() != ends.len() {
        return Err(Refuse::Chain);
    }
    let order = |a: &(f64, u32), b: &(f64, u32)| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1));
    starts.sort_by(order);
    ends.sort_by(order);
    let mut places: Vec<f64> = starts.iter().chain(&ends).map(|(at, _)| *at).collect();
    places.sort_by(f64::total_cmp);
    for next in places.windows(2) {
        one(next[1] - next[0], same)?;
    }
    let forward = starts.iter().zip(&ends).all(|(s, e)| e.0 >= s.0 - same);
    let apart = starts.iter().skip(1).zip(&ends).all(|(s, e)| s.0 >= e.0 - same);
    if !forward || !apart {
        return Err(Refuse::Chain);
    }
    Ok(starts.into_iter().zip(ends).map(|(s, e)| (s.1, e.1)).collect())
}

/// The parts of an edge inside (`keep`) or outside the other solid.
pub(super) fn pieces(
    ends: Edge,
    inside: (bool, bool),
    events: &[Event],
    keep: bool,
    same: f64,
) -> Result<Vec<Edge>, Refuse> {
    if events.is_empty() {
        return if inside.0 != inside.1 {
            Err(Refuse::Chain)
        } else if inside.0 == keep {
            Ok(vec![ends])
        } else {
            Ok(Vec::new())
        };
    }
    let pick = |enters: bool| events.iter().filter(move |e| e.enters == enters).map(|e| (e.at, e.id));
    let mut starts: Vec<(f64, u32)> = pick(keep).collect();
    let mut stops: Vec<(f64, u32)> = pick(!keep).collect();
    if inside.0 == keep {
        starts.push((f64::NEG_INFINITY, ends.0));
    }
    if inside.1 == keep {
        stops.push((f64::INFINITY, ends.1));
    }
    pair(starts, stops, same)
}

/// Points of other edges that lie on an edge, in contact with it.
#[derive(Clone, Default)]
pub(super) struct Touches(Vec<(f64, u32)>);

impl Touches {
    pub fn add(&mut self, at: f64, id: u32) {
        self.0.push((at, id));
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Make the points on each kept piece corners of it, so that an outline
    /// running back along the piece uses the same edges and cancels. One at
    /// the end of a piece gives a step of no size, which `tidy` takes out.
    /// `length` is the edge's, `same` as for [`pair`].
    pub fn split(&self, kept: Vec<Edge>, ends: Edge, length: f64, events: &[Event], same: f64) -> Result<Vec<Edge>, Refuse> {
        if self.0.is_empty() {
            return Ok(kept);
        }
        let place = |id: u32| match events.iter().find(|e| e.id == id) {
            Some(event) => event.at,
            None if id == ends.0 => 0.0,
            None => length,
        };
        let mut on: Vec<(f64, u32)> = self.0.clone();
        on.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        let mut out = Vec::with_capacity(kept.len() + on.len());
        for (a, b) in kept {
            let (from, to) = (place(a), place(b));
            for (at, _) in &on {
                one(at - from, same)?;
                one(at - to, same)?;
            }
            let (from, to) = (from - same, to + same);
            let mut last = a;
            for &(_, id) in on.iter().filter(|(at, _)| *at >= from && *at <= to) {
                out.push((last, id));
                last = id;
            }
            out.push((last, b));
        }
        Ok(out)
    }
}

/// What one edge says about its two ends: known states, or that they agree.
enum Says {
    Ends(bool, bool),
    Same,
}

/// Crossings closer than [`NEAR`] are one place here, or [`pair`] refuses them.
fn read(events: &[Event]) -> Result<Says, Refuse> {
    let first = |enters: bool| {
        events.iter().filter(|e| e.enters == enters).map(|e| e.at).fold(f64::INFINITY, f64::min)
    };
    let entries = events.iter().filter(|e| e.enters).count();
    match (entries, events.len() - entries) {
        (0, 0) => Ok(Says::Same),
        (i, o) if i == o + 1 => Ok(Says::Ends(false, true)),
        (i, o) if i + 1 == o => Ok(Says::Ends(true, false)),
        (i, o) if i != o => Err(Refuse::Chain),
        _ if first(true) + NEAR <= first(false) => Ok(Says::Ends(false, false)),
        _ if first(false) + NEAR <= first(true) => Ok(Says::Ends(true, true)),
        _ => Ok(Says::Same),
    }
}

/// Inside or outside for every corner of `seams`: from the crossings, carried
/// along the edges, and only for a part without either from `probe`.
pub(super) fn settle(
    seams: &[Seam],
    events: &[Vec<Event>],
    mut known: FxHashMap<u32, bool>,
    probe: impl Fn(u32) -> Result<Option<bool>, Refuse>,
) -> Result<FxHashMap<u32, bool>, Refuse> {
    // Corners joined by an edge that says they agree.
    let mut agree: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    for (seam, events) in seams.iter().zip(events) {
        match read(events)? {
            Says::Ends(a, b) => {
                note(&mut known, seam.ends.0, a)?;
                note(&mut known, seam.ends.1, b)?;
            }
            Says::Same => {
                agree.entry(seam.ends.0).or_default().push(seam.ends.1);
                agree.entry(seam.ends.1).or_default().push(seam.ends.0);
            }
        }
    }
    let corners = || seams.iter().flat_map(|s| [s.ends.0, s.ends.1]);
    let carry = |known: &mut FxHashMap<u32, bool>, mut from: Vec<u32>| -> Result<(), Refuse> {
        while let Some(v) = from.pop() {
            let state = known[&v];
            for &next in agree.get(&v).into_iter().flatten() {
                if note(known, next, state)? {
                    from.push(next);
                }
            }
        }
        Ok(())
    };
    let given = corners().filter(|v| known.contains_key(v)).collect();
    carry(&mut known, given)?;
    for v in corners() {
        if known.contains_key(&v) {
            continue;
        }
        // On the surface, or no probe misses every edge: a corner it is joined
        // to may still say.
        if let Some(state) = probe(v)? {
            known.insert(v, state);
            carry(&mut known, vec![v])?;
        }
    }
    if corners().all(|v| known.contains_key(&v)) { Ok(known) } else { Err(Refuse::Tie) }
}

/// Write down one corner's state; whether that was news.
fn note(known: &mut FxHashMap<u32, bool>, v: u32, state: bool) -> Result<bool, Refuse> {
    match known.insert(v, state) {
        Some(before) if before != state => Err(Refuse::Chain),
        before => Ok(before.is_none()),
    }
}
