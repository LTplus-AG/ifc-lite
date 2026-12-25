// SPDX-License-Identifier: MPL-2.0
//! Replay deferred conversions over the records each pass reads (#13905).
//! Preserve emission order, including additions from earlier passes. Only
//! changed rows survive a pass, and no bytes reach the writer before refusal
//! and diagnostics have been resolved.
use super::{output::Body, single_parents::ParentClaims, MergedStats};
use crate::schema_enum::ConversionChecks;
use crate::schema_ifc2x3_placements as placements;
use crate::schema_relation_sets::RelationSets;
use crate::schema_unrooted_upgrade as upgrade;
use crate::step_text::{data_scanner, ref_spans};
use std::collections::{HashMap, HashSet};

#[derive(Default)]
struct Selection {
    positions: HashMap<u32, (usize, usize)>,
    text: String,
    maximum: u32,
}

impl Selection {
    fn collect(body: &Body<'_>, mut keep: impl FnMut(u32, &str, &str) -> bool) -> Self {
        let mut selected = Self::default();
        for (pos, line) in body.rows() {
            let Some((id, ty, _, _)) = data_scanner(line.as_bytes()).next_entity() else {
                continue;
            };
            selected.maximum = selected.maximum.max(id);
            if keep(id, ty, &line) {
                selected.positions.insert(id, pos);
                selected.text.push_str(&line);
                selected.text.push('\n');
            }
        }
        selected
    }

    fn install(mut self, body: &mut Body<'_>) {
        let mut scan = data_scanner(&self.text);
        while let Some((id, _, start, end)) = scan.next_entity() {
            let record = &self.text[start..end];
            if let Some((model, row)) = self.positions.remove(&id) {
                if body.line(model, row) != record {
                    body.replace(model, row, record.to_owned());
                }
            } else {
                body.generated(record.to_owned());
            }
        }
        for (model, row) in self.positions.into_values() {
            body.replace(model, row, String::new());
        }
    }
}

impl Body<'_> {
    pub(super) fn typed(
        &mut self,
        checks: &mut ConversionChecks,
        offset: u32,
        stats: &mut MergedStats,
    ) {
        if !checks.typed_properties.defers() {
            return;
        }
        let mut selected = Selection::collect(self, |id, _, _| checks.typed_properties.pending(id));
        let max = offset.max(selected.maximum);
        if let Some((bytes, added)) = checks
            .finish_typed_properties(selected.text.as_bytes(), || {
                crate::step_ids::IdAllocator::after(max)
            })
        {
            selected.text =
                String::from_utf8(bytes).expect("typed property rewrites preserve UTF-8");
            selected.install(self);
            stats.written += added;
        }
    }

    /// One relation per property set for IFC2X3 (#14665), a new one beside its original.
    pub(super) fn relation_sets(&mut self, sets: &mut RelationSets, offset: u32, stats: &mut MergedStats) {
        if !sets.defers() {
            return;
        }
        let max = self.lines().filter_map(|line| data_scanner(line.as_bytes()).next_entity().map(|(id, ..)| id)).fold(offset, u32::max);
        let mut settled = sets.settle(
            &|visit| {
                for line in self.lines() {
                    if let Some((id, ty, _, _)) = data_scanner(line.as_bytes()).next_entity() {
                        visit(id, ty, line.as_bytes());
                    }
                }
            },
            &mut crate::step_ids::IdAllocator::after(max),
        );
        let changes: Vec<_> = self
            .rows()
            .filter_map(|(pos, line)| {
                let (id, ..) = data_scanner(line.as_bytes()).next_entity()?;
                Some((pos, settled.remove(&id)?))
            })
            .collect();
        let mut added = HashMap::new();
        for ((model, row), lines) in changes {
            stats.written = (stats.written + lines.len()).saturating_sub(1);
            let mut lines = lines.into_iter();
            self.replace(model, row, lines.next().unwrap_or_default());
            added.insert((model, row), lines.collect());
        }
        self.insert_after(added);
    }

    pub(super) fn temporal(&mut self, checks: &mut ConversionChecks, stats: &mut MergedStats) {
        if !checks.forms.defers_temporal_values() {
            return;
        }
        let collect_dates = checks.forms.needs_date_carriers();
        let mut carriers = HashSet::new();
        let mut units = HashSet::new();
        for line in self.lines() {
            let Some((id, ty, _, _)) = data_scanner(line.as_bytes()).next_entity() else {
                continue;
            };
            if collect_dates && crate::schema_value_forms::date_carrier(ty) {
                carriers.insert(id);
            }
            // Preserve the distinction between a dangling reference and
            // a present non-unit that the project-unit decoder skips.
            if checks.forms.durations.defers() && ty.eq_ignore_ascii_case("IFCUNITASSIGNMENT") {
                units.extend(references(&line));
            }
        }
        // An untouched slot can keep a date alive. Include those inbound
        // references as well as the project units used to scale durations.
        let mut selected = Selection::collect(self, |id, ty, line| {
            units.contains(&id)
                || checks.forms.pending_time(id)
                || carriers.contains(&id)
                || (checks.forms.durations.defers()
                    && crate::schema_project_time_unit::graph_type(ty))
                || (!carriers.is_empty() && references(line).any(|r| carriers.contains(&r)))
        });
        let delta = checks.finish_temporal_values(&mut selected.text, 0, selected.maximum);
        selected.install(self);
        stats.written = stats.written.saturating_add_signed(delta);
    }

    pub(super) fn relationships<T>(
        &mut self,
        parents: &ParentClaims,
        apply: impl FnOnce(&mut String) -> T,
    ) -> T {
        let pending = parents.pending_relationships();
        if pending.is_empty() {
            return apply(&mut String::new());
        }
        let mut selected = Selection::collect(self, |id, _, _| pending.contains(&id));
        let result = apply(&mut selected.text);
        selected.install(self);
        result
    }

    pub(super) fn omissions(
        &mut self,
        schema: &str,
        seeds: &HashSet<u32>,
        stats: &mut MergedStats,
    ) -> Option<HashSet<u32>> {
        if seeds.is_empty() || crate::schema_convert::canon(schema) == "IFC5" {
            return None;
        }
        let dropped = upgrade::omitted_in_body(self.lines(), seeds, schema)?;
        let quantities = crate::schema_quantity_number::warnings(|| self.lines(), seeds, schema);
        let mut losses = Vec::new();
        let changes: Vec<_> = self
            .rows()
            .filter_map(|(pos, line)| {
                upgrade::prune_record(&line, seeds, &dropped, &quantities, schema, &mut losses)
                    .map(|text| (pos, text))
            })
            .collect();
        for ((model, row), text) in changes {
            self.replace(model, row, text);
        }
        stats.written -= losses.len();
        stats.warnings.extend(losses);
        Some(dropped)
    }

    pub(super) fn varying(
        &mut self,
        checks: &mut ConversionChecks,
        eligible: &HashSet<u32>,
        stats: &mut MergedStats,
    ) -> std::io::Result<()> {
        if eligible.is_empty() {
            return Ok(());
        }
        let structural = |ty: &str| {
            ty.get(..13)
                .is_some_and(|s| s.eq_ignore_ascii_case("IFCSTRUCTURAL"))
                || ty.eq_ignore_ascii_case("IFCRELASSIGNSTOPRODUCT")
        };
        let mut links = HashSet::new();
        for line in self.lines() {
            if let Some((id, _, _, _)) = data_scanner(line.as_bytes()).next_entity() {
                if eligible.contains(&id) {
                    links.extend(references(&line));
                }
            }
        }
        // Include every competing aspect of an action's representation.
        let mut aspects = HashSet::new();
        for line in self.lines() {
            let Some((id, ty, _, _)) = data_scanner(line.as_bytes()).next_entity() else {
                continue;
            };
            if ty.eq_ignore_ascii_case("IFCSHAPEASPECT")
                && references(&line).any(|r| links.contains(&r))
            {
                aspects.insert(id);
                aspects.extend(references(&line));
            }
        }
        let mut selected = Selection::collect(self, |id, ty, _| {
            aspects.contains(&id) || structural(ty) || links.contains(&id)
        });
        if let Some((text, added)) = checks.structural.finish_varying(
            &selected.text,
            &mut checks.attribute_values_dropped,
            Some(eligible),
            selected.maximum,
        )? {
            selected.text = text;
            selected.install(self);
            stats.written += added.len();
        }
        Ok(())
    }
}

fn references(line: &str) -> impl Iterator<Item = u32> + '_ {
    ref_spans(line.as_bytes()).filter_map(|span| span.id)
}

impl Body<'_> {
    pub(super) fn placements(&mut self, stats: &mut MergedStats) {
        use crate::schema_ifc2x3_records::each_record;
        let mut found = placements::users_from_records(|visit| {
            for line in self.lines() {
                each_record(&line).flatten().for_each(&mut *visit);
            }
        });
        if !found.has_work() {
            return;
        }

        let mut ids = std::mem::take(&mut found.style_records);
        for (&placement, products) in &found.products {
            if products.len() > 1 {
                ids.insert(placement);
                ids.extend(products.iter().skip(1).copied());
            }
        }
        let mut count = 0;
        let mut grid = HashSet::new();
        for line in self.lines() {
            for rec in each_record(&line) {
                count += 1;
                let Some(rec) = rec else { continue };
                if rec.ty == "IFCGRIDPLACEMENT"
                    && !found.others.contains(&rec.id)
                    && !found.products.contains_key(&rec.id)
                {
                    grid.insert(rec.id);
                    grid.extend(found.children.get(&rec.id).into_iter().flatten().copied());
                }
            }
        }
        if !grid.is_empty() {
            self.grid_dependencies(&mut grid);
            ids.extend(grid);
        }
        let mut selected = Selection::collect(self, |id, _, _| ids.contains(&id));
        if let Some(result) =
            placements::place_subset(&selected.text, found, selected.maximum, count)
        {
            stats.written = stats
                .written
                .saturating_add_signed(result.added as isize - result.removed as isize);
            selected.text = result.body;
            selected.install(self);
        }
    }

    fn grid_dependencies(&self, ids: &mut HashSet<u32>) {
        // The longest lookup is placement -> intersection -> axis ->
        // polyline -> point. Axis ownership also reads the inverse IfcGrid.
        // Never follow arbitrary product or representation graphs.
        let mut frontier = ids.clone();
        for _ in 0..4 {
            let mut next = HashSet::new();
            for line in self.lines() {
                let Some((id, ty, _, _)) = data_scanner(line.as_bytes()).next_entity() else {
                    continue;
                };
                if ty.eq_ignore_ascii_case("IFCGRID") {
                    ids.insert(id);
                } else if frontier.contains(&id)
                    && matches!(
                        ty.to_ascii_uppercase().as_str(),
                        "IFCGRIDPLACEMENT"
                            | "IFCLOCALPLACEMENT"
                            | "IFCAXIS2PLACEMENT3D"
                            | "IFCVIRTUALGRIDINTERSECTION"
                            | "IFCGRIDAXIS"
                            | "IFCPOLYLINE"
                    )
                {
                    next.extend(references(&line).filter(|r| !ids.contains(r)));
                }
            }
            if next.is_empty() {
                break;
            }
            ids.extend(&next);
            frontier = next;
        }
    }
}
