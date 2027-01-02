// SPDX-License-Identifier: MPL-2.0
//! Native source set record bindings for whole-set deletions (#15076).
//! Twin of `packages/mutations/src/deleted-set-records.ts`.

use std::collections::{HashMap, HashSet};

/// `entityId -> setName -> Set<recordId>`.
pub(crate) type DeletedSetRecords = HashMap<u32, HashMap<String, HashSet<u32>>>;

/// Mirror of `isSetRecordDeleted`: checks `record_id` first when present,
/// falling back to name-based `deleted_sets` when no record binding exists for `set_name`.
pub(crate) fn is_set_record_deleted(
    deleted_sets: &HashSet<(u32, String)>,
    deleted_records: &DeletedSetRecords,
    entity: u32,
    set_name: &str,
    record_id: Option<u32>,
) -> bool {
    if let (Some(id), Some(by_name)) = (record_id, deleted_records.get(&entity)) {
        if by_name.values().any(|ids| ids.contains(&id)) {
            return true;
        }
        if by_name.contains_key(set_name) {
            return false;
        }
    }
    deleted_sets.contains(&(entity, set_name.to_string()))
}

/// Bind `record_ids` to `(entity, set_name)`. Returns `true` when every deleted
/// base set had a native record id (and `base_ids` is non-empty); otherwise
/// clears any prior binding for `(entity, set_name)` and returns `false`.
pub(crate) fn record_deleted_set_ids(
    deleted_records: &mut DeletedSetRecords,
    entity: u32,
    set_name: &str,
    base_ids: &[Option<u32>],
) -> bool {
    if base_ids.is_empty() {
        return false;
    }
    let mut valid = Vec::with_capacity(base_ids.len());
    for id in base_ids {
        let Some(id) = *id else {
            if let Some(by_name) = deleted_records.get_mut(&entity) {
                by_name.remove(set_name);
                if by_name.is_empty() {
                    deleted_records.remove(&entity);
                }
            }
            return false;
        };
        valid.push(id);
    }
    deleted_records
        .entry(entity)
        .or_default()
        .entry(set_name.to_string())
        .or_default()
        .extend(valid);
    true
}

/// Record explicit `deletedRecordIds` carried by `setOverlay.after`.
pub(crate) fn add_deleted_set_record_ids(
    deleted_records: &mut DeletedSetRecords,
    entity: u32,
    set_name: &str,
    ids: &[u32],
) {
    if ids.is_empty() {
        return;
    }
    deleted_records
        .entry(entity)
        .or_default()
        .entry(set_name.to_string())
        .or_default()
        .extend(ids.iter().copied());
}
