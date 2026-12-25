// SPDX-License-Identifier: MPL-2.0
//! Fixed-point cascade over records withheld by the reference filter (#15065):
//! any record withheld during source/created filtering counts as missing for
//! every surviving record that names it, over arbitrary chain lengths and
//! cycles, with a reverse-reference index and a worklist of omitted ids.
//!
//! Twin of `packages/export/src/step-withheld-cascade.ts`.

#[path = "cascade_filter.rs"]
mod filter;

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use crate::step_text::ref_spans;

use super::ledger::Delivery;
use super::pass::Pass;
use super::refilter::{filter_log_line, Filtered};
use super::source::Source;

use filter::{args_tail, filter_for_withheld, is_withholdable_type, record_type_upper};

#[derive(Clone, Copy)]
enum Origin {
    SourceUnedited,
    SourceMutated,
    Generated(usize),
    Rewritten(usize),
    Georef(usize),
    Created(usize),
    Split(u32, usize),
}

struct LiveEntry {
    id: u32,
    upper: String,
    origin: Origin,
    line: Option<String>,
    withheld: bool,
    warning: Option<String>,
}

/// Evaluate unedited withholdable source lines and cascade every withheld
/// record across all surviving source, generated, rewritten, georef and
/// created records before conversion and emission (#15065).
pub(super) fn settle_withheld(pass: &mut Pass<'_, '_>, src: &Source<'_>) {
    let any_excluded = !pass.overlay.tombstones.is_empty()
        || !pass.left_out.is_empty()
        || !pass.withheld_by_filter.is_empty()
        || !pass.overlay.retypes.is_empty()
        || !pass.splits.is_empty()
        || !pass.skip.is_empty()
        || pass.mutated_lines.values().any(|(r, _)| r.is_err());
    if !any_excluded {
        return;
    }

    let initial_withheld = collect_initial_withheld(pass, src);
    if initial_withheld.is_empty() {
        return;
    }

    let (mut entries, referrers) = build_live_index(pass, src);
    run_worklist(pass, src, &mut entries, &referrers, initial_withheld);
    commit_entries(pass, entries);
}

fn collect_initial_withheld(pass: &mut Pass<'_, '_>, src: &Source<'_>) -> HashSet<u32> {
    let mut initial: HashSet<u32> = pass.withheld_by_filter.clone();
    for (&id, (res, _)) in &pass.mutated_lines {
        if res.is_err() {
            initial.insert(id);
        }
    }
    initial.extend(&pass.skip);
    initial.extend(&pass.left_out);
    for &id in &src.order {
        if pass.skip.contains(&id)
            || pass.rewritten.contains(&id)
            || pass.is_deleted(id)
            || pass.mutated_lines.contains_key(&id)
        {
            continue;
        }
        let Some(upper) = pass.type_of(id) else { continue };
        let split = pass.splits.contains_key(&id);
        if !split && !is_withholdable_type(&upper) {
            continue;
        }
        let Some(raw) = src.line(id) else { continue };
        let raw_owned = raw.into_owned();
        let Some(after_cow) = super::relation_splits::narrow(pass, id, raw_owned.clone(), false) else {
            pass.skip.insert(id);
            initial.insert(id);
            continue;
        };
        match filter_log_line(pass, after_cow, id, &upper) {
            Ok(filtered) => {
                if filtered != raw_owned {
                    pass.mutated_lines.insert(id, (Ok(filtered), Delivery::default()));
                }
            }
            Err(warning) => {
                initial.insert(id);
                pass.mutated_lines.insert(id, (Err(warning), Delivery::default()));
            }
        }
    }
    initial
}

fn index_line_refs(referrers: &mut HashMap<u32, Vec<usize>>, idx: usize, line: &str) {
    for span in ref_spans(args_tail(line).as_bytes()) {
        let Some(ref_id) = span.id else { continue };
        let list = referrers.entry(ref_id).or_default();
        if list.last() != Some(&idx) {
            list.push(idx);
        }
    }
}

fn build_live_index(pass: &Pass<'_, '_>, src: &Source<'_>) -> (Vec<LiveEntry>, HashMap<u32, Vec<usize>>) {
    let mut entries: Vec<LiveEntry> = Vec::new();
    let mut referrers: HashMap<u32, Vec<usize>> = HashMap::new();

    for &id in &src.order {
        if pass.skip.contains(&id) || pass.rewritten.contains(&id) || pass.is_deleted(id) {
            continue;
        }
        match pass.mutated_lines.get(&id) {
            Some((Err(_), _)) => continue,
            Some((Ok(text), _)) => {
                let idx = entries.len();
                index_line_refs(&mut referrers, idx, text);
                entries.push(LiveEntry {
                    id,
                    upper: pass.type_of(id).unwrap_or_else(|| record_type_upper(text)),
                    origin: Origin::SourceMutated,
                    line: Some(text.clone()),
                    withheld: false,
                    warning: None,
                });
            }
            None => {
                let Some(raw) = src.line(id) else { continue };
                let idx = entries.len();
                index_line_refs(&mut referrers, idx, &raw);
                entries.push(LiveEntry {
                    id,
                    upper: pass.type_of(id).unwrap_or_else(|| record_type_upper(&raw)),
                    origin: Origin::SourceUnedited,
                    line: None,
                    withheld: false,
                    warning: None,
                });
            }
        }
    }
    for &source in &src.order {
        if let Some(parts) = pass.split_lines.get(&source) {
            push_appended(&mut entries, &mut referrers, parts, |pos| Origin::Split(source, pos));
        }
    }
    push_appended(&mut entries, &mut referrers, &pass.generated, Origin::Generated);
    push_appended(&mut entries, &mut referrers, &pass.rewritten_lines, Origin::Rewritten);
    push_appended(&mut entries, &mut referrers, &pass.georef_lines, Origin::Georef);
    push_appended(&mut entries, &mut referrers, &pass.created_lines, Origin::Created);
    (entries, referrers)
}

fn push_appended(
    entries: &mut Vec<LiveEntry>,
    referrers: &mut HashMap<u32, Vec<usize>>,
    lines: &[(u32, String)],
    origin: impl Fn(usize) -> Origin,
) {
    for (pos, (id, text)) in lines.iter().enumerate() {
        let idx = entries.len();
        index_line_refs(referrers, idx, text);
        entries.push(LiveEntry {
            id: *id,
            upper: record_type_upper(text),
            origin: origin(pos),
            line: Some(text.clone()),
            withheld: false,
            warning: None,
        });
    }
}

fn run_worklist(
    pass: &mut Pass<'_, '_>,
    src: &Source<'_>,
    entries: &mut [LiveEntry],
    referrers: &HashMap<u32, Vec<usize>>,
    mut withheld: HashSet<u32>,
) {
    let mut queue: Vec<u32> = withheld.iter().copied().collect();
    queue.sort_unstable();
    let mut cursor = 0usize;
    while cursor < queue.len() {
        let missing = queue[cursor];
        cursor += 1;
        let Some(users) = referrers.get(&missing) else { continue };
        for &idx in users {
            if entries[idx].withheld {
                continue;
            }
            let id = entries[idx].id;
            let upper = entries[idx].upper.clone();
            let current: Cow<'_, str> = match &entries[idx].line {
                Some(s) => Cow::Borrowed(s.as_str()),
                None => {
                    let Some(raw) = src.line(id) else { continue };
                    let raw_owned = raw.into_owned();
                    match filter_log_line(pass, raw_owned.clone(), id, &upper) {
                        Ok(base) => {
                            if base != raw_owned {
                                entries[idx].line = Some(base.clone());
                            }
                            Cow::Owned(base)
                        }
                        Err(warning) => {
                            entries[idx].withheld = true;
                            entries[idx].warning = Some(warning);
                            if withheld.insert(id) {
                                queue.push(id);
                            }
                            continue;
                        }
                    }
                }
            };
            match filter_for_withheld(&current, id, &upper, pass.schema, &withheld) {
                Filtered::Keep => {}
                Filtered::Rewrite(rewritten) => entries[idx].line = Some(rewritten),
                Filtered::Withhold(warning) => {
                    entries[idx].withheld = true;
                    entries[idx].warning = Some(warning);
                    if withheld.insert(id) {
                        queue.push(id);
                    }
                }
            }
        }
    }
}

fn commit_entries(pass: &mut Pass<'_, '_>, entries: Vec<LiveEntry>) {
    let (mut drop_gen, mut drop_rew, mut drop_geo, mut drop_cre) =
        (HashSet::new(), HashSet::new(), HashSet::new(), HashSet::new());
    let mut dropped_parts = HashSet::new();
    for entry in entries {
        match entry.origin {
            Origin::SourceUnedited => {
                if entry.withheld {
                    let warning = entry.warning.unwrap_or_default();
                    pass.withheld_by_filter.insert(entry.id);
                    pass.mutated_lines.insert(entry.id, (Err(warning), Delivery::default()));
                } else if let Some(line) = entry.line {
                    pass.mutated_lines.insert(entry.id, (Ok(line), Delivery::default()));
                }
            }
            Origin::SourceMutated => {
                if entry.withheld {
                    let warning = entry.warning.unwrap_or_default();
                    pass.withheld_by_filter.insert(entry.id);
                    pass.ledger.revoke_in_place(entry.id);
                    pass.mutated_lines.insert(entry.id, (Err(warning), Delivery::default()));
                } else if let Some(line) = entry.line {
                    if let Some((slot, _)) = pass.mutated_lines.get_mut(&entry.id) {
                        *slot = Ok(line);
                    }
                }
            }
            Origin::Generated(pos) => {
                if entry.withheld {
                    drop_gen.insert(pos);
                    pass.withheld_by_filter.insert(entry.id);
                    pass.new_entity_count = pass.new_entity_count.saturating_sub(1);
                    if let Some(w) = entry.warning { pass.warnings.push(w); }
                } else if let Some(line) = entry.line {
                    pass.generated[pos].1 = line;
                }
            }
            Origin::Rewritten(pos) => {
                if entry.withheld {
                    drop_rew.insert(pos);
                    pass.withheld_by_filter.insert(entry.id);
                    pass.ledger.revoke_in_place(entry.id);
                    if let Some(w) = entry.warning { pass.warnings.push(w); }
                } else if let Some(line) = entry.line {
                    pass.rewritten_lines[pos].1 = line;
                }
            }
            Origin::Georef(pos) => {
                if entry.withheld {
                    drop_geo.insert(pos);
                    pass.withheld_by_filter.insert(entry.id);
                    pass.new_entity_count = pass.new_entity_count.saturating_sub(1);
                    if let Some(w) = entry.warning { pass.warnings.push(w); }
                } else if let Some(line) = entry.line {
                    pass.georef_lines[pos].1 = line;
                }
            }
            Origin::Created(pos) => {
                if entry.withheld {
                    drop_cre.insert(pos);
                    pass.withheld_by_filter.insert(entry.id);
                    pass.new_entity_count = pass.new_entity_count.saturating_sub(1);
                    if !pass.left_out.is_empty() {
                        pass.withheld_created.push(entry.id);
                    }
                    if let Some(w) = entry.warning { pass.warnings.push(w); }
                } else if let Some(line) = entry.line {
                    pass.created_lines[pos].1 = line;
                }
            }
            Origin::Split(source, pos) => {
                if entry.withheld {
                    dropped_parts.insert(entry.id);
                    pass.withheld_by_filter.insert(entry.id);
                    pass.new_entity_count = pass.new_entity_count.saturating_sub(1);
                    if let Some(w) = entry.warning { pass.warnings.push(w); }
                } else if let Some(line) = entry.line {
                    if let Some(parts) = pass.split_lines.get_mut(&source) {
                        parts[pos].1 = line;
                    }
                }
            }
        }
    }
    if !dropped_parts.is_empty() {
        for parts in pass.split_lines.values_mut() {
            parts.retain(|(id, _)| !dropped_parts.contains(id));
        }
    }
    if !drop_gen.is_empty() {
        let mut next = 0;
        let positions: Vec<Option<usize>> = (0..pass.generated.len())
            .map(|old| {
                if drop_gen.contains(&old) {
                    None
                } else {
                    let position = next;
                    next += 1;
                    Some(position)
                }
            })
            .collect();
        for anchors in pass.anchored_generated.values_mut() {
            anchors.retain_mut(|old| match positions[*old] {
                Some(position) => { *old = position; true }
                None => false,
            });
        }
        pass.anchored_generated_set = pass.anchored_generated.values().flatten().copied().collect();
    }
    retain_not_dropped(&mut pass.generated, &drop_gen);
    retain_not_dropped(&mut pass.rewritten_lines, &drop_rew);
    retain_not_dropped(&mut pass.georef_lines, &drop_geo);
    retain_not_dropped(&mut pass.created_lines, &drop_cre);
    pass.rounded.retain(|c| !pass.withheld_by_filter.contains(&c.record));
    pass.changed.retain(|c| !pass.withheld_by_filter.contains(&c.record));
}

fn retain_not_dropped<T>(vec: &mut Vec<T>, dropped: &HashSet<usize>) {
    if dropped.is_empty() {
        return;
    }
    let mut i = 0usize;
    vec.retain(|_| {
        let keep = !dropped.contains(&i);
        i += 1;
        keep
    });
}
