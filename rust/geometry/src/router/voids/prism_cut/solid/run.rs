// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cutting a host's openings one after another in solid form.
//!
//! Overlapping and touching openings need no special care: the second one
//! meets a host that already has the first. An opening this cut cannot take
//! is left to the exact kernel together with every opening that touches it,
//! so the kernel never has to land on a face made here.

use super::cut::subtract;
use super::emit::emit;
use super::intake;
use super::ties::Band;
use super::{near, Solid};
use crate::math::aabb::Aabb3;
use crate::mesh::Mesh;
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use crate::router::voids::prism_cut::defer;
use crate::router::voids::{CutterKind, VoidContext};

/// Openings closer than this are cut by the same route.
const APART: f64 = 1.0e-3;

pub(in crate::router::voids::prism_cut) struct Outcome {
    pub mesh: Mesh,
    /// Openings not cut, as indices into `merged_openings`.
    pub left: Vec<usize>,
    /// Upper bound on what the cut openings can have removed.
    pub cutter_volume: f64,
}

struct Opening {
    bodies: Vec<Solid>,
    bounds: Aabb3,
    /// Left to the exact kernel, along with its neighbours.
    refused: bool,
    /// Too small, or clear of the host: left out, but in nobody's way.
    idle: bool,
}

fn bounds_in(op: &CutterKind, host: &Mesh) -> Aabb3 {
    let (lo, hi) = op.cutter().world_bounds();
    Aabb3 {
        min: std::array::from_fn(|k| lo[k] - host.origin[k]),
        max: std::array::from_fn(|k| hi[k] - host.origin[k]),
    }
}

fn read_opening(op: &CutterKind, host: &Mesh, min_volume: f64) -> Opening {
    let Some(bodies) = intake::cutter(op, host) else {
        defer(2);
        return Opening { bodies: Vec::new(), bounds: bounds_in(op, host), refused: true, idle: false };
    };
    let bounds = bodies.iter().fold(Aabb3::EMPTY, |b, s| b.union(&s.bounds));
    let idle = bodies.iter().map(|s| s.volume).sum::<f64>() < min_volume;
    if idle {
        defer(3);
    }
    Opening { bodies, bounds, refused: false, idle }
}

/// Refuse every opening that touches a refused one, and so on.
fn spread(openings: &mut [Opening]) {
    let mut queue: Vec<Aabb3> = openings.iter().filter(|o| o.refused).map(|o| o.bounds).collect();
    while let Some(bounds) = queue.pop() {
        for o in openings.iter_mut().filter(|o| !o.refused && !o.idle && near(&o.bounds, &bounds, APART)) {
            o.refused = true;
            defer(6);
            queue.push(o.bounds);
        }
    }
}

/// Cut one opening out of every body. `Ok(false)` when it meets none. An
/// `Err` may leave `host` half cut.
fn cut_opening(host: &mut Vec<Solid>, opening: &Opening) -> Result<bool, super::Refuse> {
    let mut met = false;
    for cutter in &opening.bodies {
        let changes = host
            .iter()
            .map(|body| subtract(body, cutter, Band::over(&body.bounds, &cutter.bounds)))
            .collect::<Result<Vec<_>, _>>()?;
        for (body, change) in host.iter_mut().zip(changes) {
            if let Some(change) = change {
                body.apply(change);
                met = true;
            }
        }
        host.retain(|body| !body.faces.is_empty());
    }
    Ok(met)
}

/// Every directed edge of the stored mesh has its partner, corner for corner
/// and bit for bit. Nothing else leaves this cut.
pub(super) fn closed(mesh: &Mesh) -> bool {
    let ledger = EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
    !ledger.is_empty() && ledger.directed_closed()
}

/// Cut as many of the openings as this method can. `None` when it can cut
/// none, or when the result would not be a closed solid.
pub(in crate::router::voids::prism_cut) fn cut(mesh: &Mesh, ctx: &VoidContext, min_volume: f64) -> Option<Outcome> {
    let Some(bodies) = intake::host(mesh).filter(|b| b.iter().all(|s| s.volume > 0.0)) else {
        defer(0);
        return None;
    };
    let mut openings: Vec<Opening> = ctx.merged_openings.iter().map(|op| read_opening(op, mesh, min_volume)).collect();
    spread(&mut openings);
    let host = 'attempt: loop {
        let mut host = bodies.clone();
        for i in 0..openings.len() {
            crate::progress::tick();
            if openings[i].refused || openings[i].idle {
                continue;
            }
            match cut_opening(&mut host, &openings[i]) {
                Ok(true) => {}
                Ok(false) => {
                    defer(4);
                    openings[i].idle = true;
                }
                // Each restart refuses at least one more opening.
                Err(_) => {
                    defer(7);
                    openings[i].refused = true;
                    spread(&mut openings);
                    continue 'attempt;
                }
            }
        }
        break host;
    };
    let done = |o: &&Opening| !o.refused && !o.idle;
    if openings.iter().filter(done).count() == 0 {
        return None;
    }
    if host.is_empty() {
        defer(5);
        return None;
    }
    let drawn = emit(&host, mesh);
    let Some(out) = drawn.filter(closed) else {
        defer(9);
        return None;
    };
    Some(Outcome {
        mesh: out,
        left: openings.iter().enumerate().filter(|(_, o)| o.refused || o.idle).map(|(i, _)| i).collect(),
        cutter_volume: openings.iter().filter(done).flat_map(|o| &o.bodies).map(|s| s.volume).sum(),
    })
}
