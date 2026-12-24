// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cutting a host's openings one after another in solid form.
//!
//! Overlapping and touching openings need no special care: the second one
//! meets a host that already has the first. It is all or nothing: a host with
//! one opening this cut cannot decide is left as it was.

use super::clear;
use super::cut::subtract;
use super::emit::emit;
use super::{intake, Budget, Refuse, Solid};
use crate::mesh::Mesh;
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use crate::router::voids::{CutterKind, VoidContext};

/// For a whole host: a cutter with many thousand facets must not hold up the
/// model.
const MAX_COMPARISONS: usize = 1 << 27;

pub(in crate::router::voids) struct Outcome {
    pub mesh: Mesh,
    /// How many openings took something out of the host. The others, unless
    /// listed in `small`, are proven clear of it.
    pub cut: usize,
    /// Openings under the volume floor, left alone: indices into
    /// `merged_openings`.
    pub small: Vec<usize>,
    /// Upper bound on what the cut openings can have removed.
    pub cutter_volume: f64,
}

/// One host while its openings are cut.
struct Work<'a> {
    mesh: &'a Mesh,
    host: Vec<Solid>,
    /// Cutters whose space no body reaches into any more.
    earlier: Vec<Solid>,
    budget: Budget,
}

impl Work<'_> {
    /// Cut one opening out of every body. `Ok(false)` when it is proven clear of
    /// all of them. An `Err` may leave the host half cut.
    fn cut_out(&mut self, cutters: Vec<Solid>) -> Result<bool, Refuse> {
        let mut met = false;
        for cutter in cutters {
            self.budget.spend(1, self.host.iter().map(|body| body.faces.len()).sum())?;
            for body in &mut self.host {
                let change = subtract(body, &cutter, &self.budget)?;
                let same = change.as_ref().is_none_or(|change| change.keeps(body));
                if same && clear::proven(body, &cutter, self.mesh, &self.earlier, &self.budget)? {
                    continue;
                }
                body.apply(change.ok_or(Refuse::Unproven)?);
                met = true;
            }
            self.host.retain(|body| !body.faces.is_empty());
            self.earlier.push(cutter);
        }
        Ok(met)
    }
}

/// Every directed edge of the stored mesh has its partner, corner for corner
/// and bit for bit. Nothing else leaves this cut.
pub(in crate::router::voids) fn closed(mesh: &Mesh) -> bool {
    let ledger = EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
    !ledger.is_empty() && ledger.directed_closed()
}

/// Whether each of `openings` is shown to lie where `mesh` has no material.
pub(in crate::router::voids) fn all_empty<'a>(mesh: &Mesh, mut openings: impl Iterator<Item = &'a CutterKind>) -> bool {
    let Some(host) = intake::outward(mesh) else { return false };
    let budget = Budget::new(MAX_COMPARISONS);
    let empty = |cutter: &Solid| host.iter().all(|body| clear::proven(body, cutter, mesh, &[], &budget) == Ok(true));
    openings.all(|op| {
        crate::progress::tick();
        intake::cutter(op, mesh).is_some_and(|cutters| cutters.iter().all(empty))
    })
}

/// Cut every opening of at least `min_volume`. `None` when one of them cannot
/// be decided, or when the result would be empty or no closed solid.
pub(in crate::router::voids) fn cut(mesh: &Mesh, ctx: &VoidContext, min_volume: f64) -> Option<Outcome> {
    let mut work =
        Work { mesh, host: intake::outward(mesh)?, earlier: Vec::new(), budget: Budget::new(MAX_COMPARISONS) };
    let (mut cut, mut small, mut cutter_volume) = (0, Vec::new(), 0.0);
    for (i, op) in ctx.merged_openings.iter().enumerate() {
        crate::progress::tick();
        let bodies = intake::cutter(op, mesh)?;
        let volume = bodies.iter().map(|s| s.volume).sum::<f64>();
        if volume < min_volume {
            small.push(i);
        } else if work.cut_out(bodies).ok()? {
            cut += 1;
            cutter_volume += volume;
        }
    }
    if work.host.is_empty() {
        return None;
    }
    let mesh = if cut == 0 { mesh.clone() } else { emit(&work.host, mesh).filter(closed)? };
    Some(Outcome { mesh, cut, small, cutter_volume })
}
