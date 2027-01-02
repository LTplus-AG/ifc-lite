// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The disjoint-batch cut: one planned group, attempted once.

use super::ExactState;
use crate::csg::{ClippingProcessor, GroupCut};
use crate::router::voids::admission::cut_retains_triangles;
use crate::router::voids::CutterKind;
use crate::{GeometryRouter, Mesh};

impl ExactState {
    /// Batched group cut, attempted ONCE, inline at the group's first member —
    /// so the relative order of batched vs sequential cutters matches the
    /// pure sequential pass. On any failure (admission, guards, or the
    /// kernel's conformity gate) the members stay unconsumed and fall back to
    /// the per-opening sequential path. Returns whether `opening_idx` is now
    /// consumed.
    pub(in crate::router::voids) fn cut_group(
        &mut self,
        result: &mut Mesh,
        all_openings: &[&CutterKind],
        clipper: &ClippingProcessor,
        opening_idx: usize,
    ) -> bool {
        if let Some(&gid) = self.group_of.get(&opening_idx) {
            let members = std::mem::take(&mut self.groups[gid]);
            // An earlier group or single may have exhausted the element since planning.
            if members.len() >= 2 && !crate::kernel::budget::element_tripped() {
                // While the host is unmutated, the admission-time extended
                // cutters (built against this exact host) are reused as-is;
                // after any cut, members are re-extended against the
                // CURRENT host — matching the sequential loop's reference,
                // which extends each cutter against the (k−1)-cut host.
                let mut extended: Vec<(usize, Mesh)> = Vec::with_capacity(members.len());
                let mut admissible = true;
                if !self.host_mutated {
                    extended = members;
                } else {
                    for &(m_idx, _) in &members {
                        let ext = all_openings[m_idx]
                            .cutter()
                            .mesh_cutter()
                            .and_then(|(m, dir)| GeometryRouter::batch_cutter(m, dir, result, self.settled[m_idx].kept));
                        let Some(ext) = ext else {
                            admissible = false;
                            break;
                        };
                        extended.push((m_idx, ext));
                    }
                }
                if admissible {
                    let cutters: Vec<&Mesh> = extended.iter().map(|(_, m)| m).collect();
                    let tri_before = self.triangles_before(result);
                    let outcome = if GeometryRouter::batch_cutters_match_sequential(result, all_openings, |i| self.settled[i].kept, &extended) {
                        clipper.subtract_mesh_many_retaining_miss(result, &cutters)
                    } else {
                        clipper.subtract_mesh_many(result, &cutters)
                    };
                    let missed = outcome.found_no_overlap();
                    // #6516: retain the group's validated consolidation on
                    // a conforming miss; keeping the original host instead
                    // can discard useful seam repairs made by the singles.
                    let keep = match outcome {
                        GroupCut::Cut(csg_result) => Some(csg_result),
                        GroupCut::Retessellated(csg_result)
                            if !crate::router::voids::geom::retessellation_degrades_multiplicity(
                                &csg_result,
                                result,
                            ) =>
                        {
                            Some(csg_result)
                        }
                        GroupCut::Retessellated(_) | GroupCut::Rejected(_) => None,
                    };
                    if let Some(csg_result) = keep {
                        if cut_retains_triangles(tri_before, &csg_result) {
                            *result = csg_result;
                            self.host_mutated = true;
                            for &(m_idx, _) in &extended {
                                self.consumed[m_idx] = true;
                                if missed {
                                    self.retained_miss(m_idx);
                                }
                            }
                        }
                    }
                }
            }
        }
        self.consumed[opening_idx]
    }
}
