// SPDX-License-Identifier: MPL-2.0
//! One patch applied to one object: its rename, property and quantity
//! writes, placement move and (with a geometry patch) new body, collected
//! into the outputs [`super::resolve`] settles once every patch has run.

use std::collections::{BTreeMap, HashMap, HashSet};

use crate::step_ids::IdAllocator;
use crate::step_text::quoted;

use super::attribution::Histories;
use super::index::FileIndex;
use super::removal::RemovalReason;
use super::types::{Disposition, DroppedRepresentation, ObjectRef, Patch, PropScope, PropWrite, PsetKind, Refusal};
use super::{attrs, geometry, placement, props, props_target};

pub(super) struct PatchOutput<'a, 'h> {
    pub(super) edits_by_id: &'a mut HashMap<u32, BTreeMap<usize, String>>,
    pub(super) appended: &'a mut Vec<(u32, String)>,
    pub(super) refusals: &'a mut Vec<Refusal>,
    pub(super) removed: &'a mut HashSet<u32>,
    pub(super) detach_requests: &'a mut Vec<(u32, usize, u32)>,
    pub(super) list_edits: &'a mut HashMap<(u32, usize), attrs::ListEdit>,
    /// Objects a patch has already moved. Patches of one object compose, but
    /// only one may move it: a second placement would repoint past the first
    /// one's new records and leave them unreferenced.
    pub(super) moved: &'a mut HashSet<u32>,
    /// `(edited record, patched object)` for every in-place edit and set
    /// member change, checked once the deletes settle.
    pub(super) edited: &'a mut HashSet<(u32, u32)>,
    pub(super) object: u32,
    /// Where the owner history of a record a patch adds comes from.
    pub(super) history: &'a mut Histories<'h>,
    /// Objects a patch has already given a new body, for the same reason:
    /// a second body would leave the first one's records unreferenced.
    pub(super) reshaped: &'a mut HashSet<u32>,
    pub(super) geometry_cuts: &'a mut Vec<(u32, u32)>,
    pub(super) body_context: &'a mut geometry::BodyContext,
    pub(super) dropped_representations: &'a mut Vec<DroppedRepresentation>,
    /// What earlier patches of this plan did that a later one builds on.
    pub(super) so_far: &'a mut SoFar,
    /// Why the plan's deletes remove each record they do, before any patch.
    pub(super) deleted: &'a HashMap<u32, RemovalReason>,
}

/// What the patches of one plan share as they run: the occurrence writes of
/// objects several patches write to, the member each property was folded
/// into a set as, and the referrers placement moves and deletes have taken
/// from each record.
pub(super) struct SoFar {
    batches: HashMap<u32, Batch>,
    folded: HashMap<(u32, String), u32>,
    /// A type member may be replaced through a different occurrence. Its
    /// effective unit then comes from the last successful explicit write.
    type_units: HashMap<(u32, Option<u32>, String), String>,
    released: placement::Released,
}

/// The occurrence-scoped property writes of an object that more than one
/// patch writes them to, in plan order. The first of those patches to run
/// resolves them all as one batch, so they meet on each set as one patch's
/// writes do (one new set, one clone, one member per property) and a later
/// write wins. Resolved patch by patch instead, each would read the file as
/// if the others had not run: two new sets of one name, two clones of one
/// shared set, one property folded in twice.
///
/// A type-scoped write is not batched: it never starts a set or a clone,
/// and the type's set is one other occurrences' patches write to as well,
/// so it is resolved at its own patch's turn, in plan order.
enum Batch {
    /// Every write, and how many each patch brought, not resolved yet.
    Pending { writes: Vec<PropWrite>, sizes: Vec<usize> },
    /// Whether any write of each patch landed, and the next patch to ask.
    Resolved { landed: Vec<bool>, next: usize },
}

/// What a patch's occurrence writes come to in a batch: the whole batch to
/// resolve first, or whether its share of a resolved batch landed.
enum Turn {
    First { writes: Vec<PropWrite>, sizes: Vec<usize> },
    Later(bool),
}

fn occurrence(write: &&PropWrite) -> bool {
    write.scope == PropScope::Occurrence
}

impl SoFar {
    pub(super) fn new(resolved: &[(u32, &Disposition)]) -> Self {
        let writing = |d: &Disposition| matches!(d, Disposition::Patch(patch) if patch.psets.iter().any(|w| occurrence(&w)));
        let mut patches: HashMap<u32, usize> = HashMap::new();
        for &(id, disposition) in resolved {
            if writing(disposition) {
                *patches.entry(id).or_default() += 1;
            }
        }
        let mut batches: HashMap<u32, Batch> = HashMap::new();
        for &(id, disposition) in resolved {
            let Disposition::Patch(patch) = disposition else { continue };
            let mine: Vec<&PropWrite> = patch.psets.iter().filter(occurrence).collect();
            if mine.is_empty() || patches.get(&id).copied().unwrap_or(0) < 2 {
                continue;
            }
            if let Batch::Pending { writes, sizes } = batches.entry(id).or_insert_with(|| Batch::Pending { writes: Vec::new(), sizes: Vec::new() }) {
                sizes.push(mine.len());
                writes.extend(mine.into_iter().cloned());
            }
        }
        Self { batches, folded: HashMap::new(), type_units: HashMap::new(), released: placement::Released::default() }
    }

    /// `object`'s turn to resolve its occurrence writes in its batch, or
    /// `None` when it has no batch.
    fn turn(&mut self, object: u32) -> Option<Turn> {
        Some(match self.batches.get_mut(&object)? {
            Batch::Pending { writes, sizes } => Turn::First { writes: std::mem::take(writes), sizes: std::mem::take(sizes) },
            Batch::Resolved { landed, next } => {
                let this = landed.get(*next).copied().unwrap_or(false);
                *next += 1;
                Turn::Later(this)
            }
        })
    }

    /// Whether an earlier patch already resolved `object`'s writes.
    fn resolved(&self, object: u32) -> bool {
        matches!(self.batches.get(&object), Some(Batch::Resolved { .. }))
    }
}

impl PatchOutput<'_, '_> {
    fn edit(&mut self, edits: Vec<(u32, usize, String)>) {
        for (id, idx, value) in edits {
            self.edits_by_id.entry(id).or_default().insert(idx, value);
            self.edited.insert((id, self.object));
        }
    }

    /// The member-list change on `set`'s attribute `idx`, recorded as a
    /// write of the patched object.
    fn list_edit(&mut self, set: u32, idx: usize) -> &mut attrs::ListEdit {
        self.edited.insert((set, self.object));
        self.list_edits.entry((set, idx)).or_default()
    }
}

/// Apply `patch` to `object_id`, returning whether it wrote anything: a
/// patch whose every part is refused leaves the object unmodified, and one
/// that asks for nothing is refused as such rather than dropped silently.
pub(super) fn apply_patch(
    index: &FileIndex,
    schema: &str,
    object_id: u32,
    patch: &Patch,
    ids: &mut IdAllocator,
    out: &mut PatchOutput<'_, '_>,
) -> bool {
    let refused_before = out.refusals.len();
    // Writes an earlier patch's batch already wrote or refused were heard.
    let heard = patch.psets.iter().any(|w| occurrence(&w)) && out.so_far.resolved(object_id);
    let wrote = write_patch(index, schema, object_id, patch, ids, out);
    if !wrote && !heard && out.refusals.len() == refused_before {
        out.refusals.push(Refusal { object: ObjectRef::Id(object_id), reason: "patch changes nothing".into() });
    }
    wrote
}

fn write_patch(
    index: &FileIndex,
    schema: &str,
    object_id: u32,
    patch: &Patch,
    ids: &mut IdAllocator,
    out: &mut PatchOutput<'_, '_>,
) -> bool {
    let mut wrote = false;
    if let Some(name) = &patch.name {
        let entity_type = index.type_of(object_id).unwrap_or_default();
        match attrs::attribute_index(schema, &entity_type, "Name") {
            Some(idx) => {
                out.edit(vec![(object_id, idx, quoted(name))]);
                wrote = true;
            }
            None => out.refusals.push(Refusal {
                object: ObjectRef::Id(object_id),
                reason: format!("{entity_type} has no Name attribute in {schema}"),
            }),
        }
    }

    if !patch.psets.is_empty() {
        wrote |= write_patch_psets(index, schema, object_id, patch, ids, out);
    }

    if let Some(placement_patch) = &patch.placement {
        let result = if out.moved.contains(&object_id) {
            Err("object is already moved by another patch in this plan; the first placement wins".to_string())
        } else {
            placement::resolve_placement_in(index, schema, object_id, placement_patch, ids, (out.removed, &mut out.so_far.released))
        };
        match result {
            Ok(placement::PlacementWrite { new_records, repoint, orphaned }) => {
                out.appended.extend(new_records);
                out.edit(vec![repoint]);
                out.removed.extend(orphaned);
                out.moved.insert(object_id);
                wrote = true;
            }
            Err(reason) => out.refusals.push(Refusal { object: ObjectRef::Id(object_id), reason }),
        }
    }

    if let Some(geometry_patch) = &patch.geometry {
        let result = if out.reshaped.contains(&object_id) {
            Err("object already gets a new body from another patch in this plan; the first wins".to_string())
        } else {
            geometry::resolve_geometry(index, schema, object_id, geometry_patch, ids, out.removed, out.body_context)
        };
        match result {
            Ok(geometry::GeometryWrite { new_records, repoint, old_shape, dropped }) => {
                wrote = true;
                out.reshaped.insert(object_id);
                out.appended.extend(new_records);
                out.edit(vec![repoint]);
                out.geometry_cuts.extend(old_shape.map(|shape| (object_id, shape)));
                out.dropped_representations.extend(dropped.into_iter().map(|(representation, identifier)| {
                    DroppedRepresentation { object: ObjectRef::Id(object_id), representation, identifier }
                }));
            }
            Err(reason) => out.refusals.push(Refusal { object: ObjectRef::Id(object_id), reason: format!("geometry: {reason}") }),
        }
    }
    wrote
}

/// `patch`'s property writes, returning whether any landed. With no batch
/// they are resolved together; otherwise its type-scoped writes are, and its
/// occurrence writes come to its share of the batch (see [`Batch`]).
fn write_patch_psets(index: &FileIndex, schema: &str, object_id: u32, patch: &Patch, ids: &mut IdAllocator, out: &mut PatchOutput<'_, '_>) -> bool {
    if !out.so_far.batches.contains_key(&object_id) {
        let all: Vec<&PropWrite> = patch.psets.iter().collect();
        return write_psets(index, schema, object_id, &all, ids, out).contains(&true);
    }
    let typed: Vec<&PropWrite> = patch.psets.iter().filter(|w| !occurrence(w)).collect();
    let mut wrote = write_psets(index, schema, object_id, &typed, ids, out).contains(&true);
    if !patch.psets.iter().any(|w| occurrence(&w)) {
        return wrote;
    }
    wrote |= match out.so_far.turn(object_id) {
        Some(Turn::First { writes, sizes }) => {
            let writes: Vec<&PropWrite> = writes.iter().collect();
            let landed = write_psets(index, schema, object_id, &writes, ids, out);
            let mut rest = landed.as_slice();
            let landed: Vec<bool> = sizes
                .iter()
                .map(|&n| {
                    let (mine, after) = rest.split_at(n.min(rest.len()));
                    rest = after;
                    mine.contains(&true)
                })
                .collect();
            let first = landed.first().copied().unwrap_or(false);
            out.so_far.batches.insert(object_id, Batch::Resolved { landed, next: 1 });
            first
        }
        Some(Turn::Later(landed)) => landed,
        None => false,
    };
    wrote
}

/// The group a write joins in [`write_psets`]: its set, else (its set name,
/// whether it is a property set), and whether it is occurrence-scoped.
type GroupKey<'a> = (Option<u32>, Option<(&'a str, bool)>, bool);

/// `writes` to `object_id`'s sets, recorded on `out`; for each write,
/// whether it landed (was not refused).
/// Writes to one set are resolved together, in the order the set is first
/// named. A write is grouped by the set it lands on, so two sets of one name
/// stay apart and a targeted and an untargeted write to one set meet; writes
/// that land on no set yet group by the set they will start.
fn write_psets(index: &FileIndex, schema: &str, object_id: u32, writes: &[&PropWrite], ids: &mut IdAllocator, out: &mut PatchOutput<'_, '_>) -> Vec<bool> {
    let target = props_target::WriteTarget::read(index, schema, object_id).with_deletes(out.deleted);
    let mut landed = vec![true; writes.len()];
    let mut groups: Vec<Vec<props_target::ResolvedWrite<'_>>> = Vec::new();
    // One set can be both the object's and its type's: an occurrence and a
    // type-scoped write to it stay apart.
    let mut group_of: HashMap<GroupKey<'_>, usize> = HashMap::new();
    for (i, &w) in writes.iter().enumerate() {
        let resolved = match props_target::resolve_write(&target, w) {
            Ok(resolved) => props_target::ResolvedWrite { index: i, ..resolved },
            Err(reason) => {
                landed[i] = false;
                out.refusals.push(Refusal { object: ObjectRef::Id(object_id), reason: format!("{}.{}: {reason}", w.pset, w.prop) });
                continue;
            }
        };
        let key = (resolved.set, resolved.set.is_none().then_some((w.pset.as_str(), w.kind == PsetKind::Property)), occurrence(&w));
        let g = *group_of.entry(key).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[g].push(resolved);
    }
    for group in &groups {
        for refused in apply_set_writes(&target, group, ids, out) {
            landed[refused] = false;
        }
        for w in group {
            if w.write.scope == PropScope::Type && landed[w.index] {
                if let (Some(set), Some(unit)) = (w.set, &w.write.unit) {
                    out.so_far.type_units.insert((set, w.record, w.write.prop.clone()), unit.clone());
                }
            }
        }
    }
    landed
}

/// The outcomes of resolving one set's writes, recorded on `out`; where
/// each write refused stands in the caller's list.
fn apply_set_writes<'w>(
    target: &props_target::WriteTarget<'_>,
    group: &[props_target::ResolvedWrite<'w>],
    ids: &mut IdAllocator,
    out: &mut PatchOutput<'_, '_>,
) -> Vec<usize> {
    let (history, removed) = (&*out.history, &*out.removed);
    let units = &out.so_far.type_units;
    let mut adjusted;
    let writes = if !units.is_empty() && group[0].write.scope == PropScope::Type {
        adjusted = group.to_vec();
        for w in &mut adjusted {
            if let Some(set) = w.set {
                w.inherited_unit = units.get(&(set, w.record, w.write.prop.clone())).map(String::as_str);
            }
        }
        &adjusted[..]
    } else {
        group
    };
    let result = props::resolve_set_writes(target, writes, ids, &|ids: &mut IdAllocator| history.take(ids, removed));
    let mut refused = Vec::with_capacity(result.refused.len());
    for (resolved, reason) in result.refused {
        let write = resolved.write;
        out.refusals.push(Refusal { object: ObjectRef::Id(target.object_id), reason: format!("{}.{}: {reason}", write.pset, write.prop) });
        refused.push(resolved.index);
    }
    if let Some(settles) = result.history {
        out.history.commit(settles);
    }
    for outcome in result.outcomes {
        match outcome {
            props::PropOutcome::InPlace(edits) => out.edit(edits),
            props::PropOutcome::Append { new_records } => out.appended.extend(new_records),
            props::PropOutcome::Fold { new_records, append: (set, idx, value), prop } => {
                out.appended.extend(new_records);
                // A later patch folding the same property into the same set
                // (a type's, through another occurrence) replaces the
                // earlier member, which then names nothing.
                if let Some(earlier) = out.so_far.folded.insert((set, prop), value) {
                    out.appended.retain(|(id, _)| *id != earlier);
                    out.list_edit(set, idx).append.retain(|&v| v != earlier);
                }
                out.list_edit(set, idx).append.push(value);
            }
            props::PropOutcome::CopyOnWrite { new_records, detach } => {
                out.appended.extend(new_records);
                out.detach_requests.push(detach);
            }
            props::PropOutcome::LeafCopyOnWrite { new_records, replace: (set, idx, old, new) } => {
                out.appended.extend(new_records);
                // A later patch repointing the same leaf replaces the
                // earlier copy, which then names nothing.
                if let Some(earlier) = out.list_edit(set, idx).substitute.insert(old, new) {
                    out.appended.retain(|(id, _)| *id != earlier);
                }
            }
        }
    }
    refused
}
