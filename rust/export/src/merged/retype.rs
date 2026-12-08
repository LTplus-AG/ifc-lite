// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A later model's edited type takes the occurrences it types (#12741). The
//! TypeScript twin is `packages/export/src/merged-retype.ts`.
//!
//! An occurrence keeps one typing relation (IsTypedBy is SET [0:1], #5471),
//! and the one-parent claim keeps the first model's. When a later model's
//! relation names a type written apart as an edited copy (#12648), that
//! relation wins instead: the edit is what the later model says about the
//! occurrence. The earlier relation is already written by then, so
//! [`ParentClaims::claim`] records each such [`Retype`], and
//! [`ParentClaims::apply_retypes`] takes the occurrence out of the earlier
//! relation once the output is final, dropping a relation left with none.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::EntityScanner;

use super::super::line_edit::{decide_line, LineDecision};
use super::ParentClaims;

/// One occurrence a later typing relation took from an earlier one, by final id.
pub(in crate::merged) struct Retype {
    pub(in crate::merged) occurrence: u32,
    /// The edited type the later relation names.
    pub(in crate::merged) ty: u32,
    /// The later relation, which keeps the occurrence.
    pub(in crate::merged) rel: u32,
    /// The earlier relation it is taken from.
    pub(in crate::merged) from: u32,
    /// False once the later relation, its type or the occurrence is not written.
    live: bool,
}

impl Retype {
    pub(in crate::merged) fn new(occurrence: u32, ty: u32, rel: u32, from: u32) -> Self {
        Self { occurrence, ty, rel, from, live: true }
    }
}

impl ParentClaims {
    /// Cancel each retype whose later relation, type or occurrence is not
    /// written; the occurrence goes back to the relation it was taken from.
    pub(super) fn release_retypes(&mut self, omitted: &HashSet<u32>, dropped: &dyn Fn(&u32) -> bool) {
        let inverse = super::rules_of("IFCRELDEFINESBYTYPE", self.schema)[0].inverse;
        for retype in self.retyped.iter_mut().rev().filter(|r| r.live) {
            if !(omitted.contains(&retype.occurrence) || omitted.contains(&retype.ty) || dropped(&retype.rel)) {
                continue;
            }
            retype.live = false;
            if !dropped(&retype.from) && !omitted.contains(&retype.occurrence) {
                self.claimed.entry(inverse).or_default().entry(retype.occurrence).or_insert(retype.from);
            }
        }
    }

    /// Each retyped occurrence with the type and relation that type it in the
    /// output: the last live retype of it.
    fn winners(&self) -> HashMap<u32, &Retype> {
        self.retyped.iter().filter(|r| r.live).map(|r| (r.occurrence, r)).collect()
    }

    /// Take every retyped occurrence out of the earlier relations in the DATA
    /// section of `out` (from `data`), dropping a relation left with no
    /// occurrence, and lower `written` by the relations dropped. Returns
    /// (occurrence, type, relation) per retyped occurrence, by occurrence.
    pub(in crate::merged) fn apply_retypes(&self, out: &mut String, data: usize, written: &mut usize) -> Vec<(u32, u32, u32)> {
        let winners = self.winners();
        let mut strips: HashMap<u32, HashSet<u32>> = HashMap::new();
        for retype in &self.retyped {
            if winners.get(&retype.occurrence).is_some_and(|win| win.rel != retype.from) {
                strips.entry(retype.from).or_default().insert(retype.occurrence);
            }
        }
        if !strips.is_empty() {
            let mut rebuilt = String::with_capacity(out.len());
            let mut copied = 0;
            let mut scanner = EntityScanner::new_at(out.as_bytes(), data);
            while let Some((id, _, start, end)) = scanner.next_entity() {
                let Some(strip) = strips.get(&id) else { continue };
                rebuilt.push_str(&out[copied..start]);
                copied = end;
                match decide_line(&out[start..end], strip) {
                    LineDecision::Keep => copied = start,
                    LineDecision::Rewrite(text) => rebuilt.push_str(&text),
                    LineDecision::Skip => {
                        *written -= 1;
                        copied += out[end..].strip_prefix("\r\n").map_or(usize::from(out[end..].starts_with('\n')), |_| 2);
                    }
                }
            }
            rebuilt.push_str(&out[copied..]);
            *out = rebuilt;
        }
        let mut retyped: Vec<(u32, u32, u32)> = winners.into_values().map(|r| (r.occurrence, r.ty, r.rel)).collect();
        retyped.sort_unstable();
        retyped
    }
}

#[cfg(test)]
#[path = "retype_tests.rs"]
mod tests;
