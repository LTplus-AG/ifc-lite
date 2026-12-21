// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Result transport contains row indices, never copied adapter references.
use crate::DocumentValue as Value;
// Fixed protocol vocabulary is immutable. Share its UTF-16 storage across rows.
macro_rules! text {
    ($value:literal) => {{
        static VALUE: std::sync::OnceLock<crate::JsString> = std::sync::OnceLock::new();
        VALUE.get_or_init(|| $value.into()).clone()
    }};
}
use crate::{engine::ModelDiff,model::{DiffScope,DiffState,DiffChangeKind},content_types::{ContentMatchKind,ContentMatchTier},
    split_types::{SplitMergeKind,SplitConfidence},successor::SuccessorConfidence};
// Rows are built as ordered documents directly. None of these keys is an
// array index, so appending keeps JavaScript own-key order.
fn number(value: f64) -> Value { Value::Number(value) }
fn count(value: usize) -> Value { Value::Number(value as f64) }
fn references(entities: &[&crate::model::EntityFingerprint<usize>]) -> Value {
    Value::Array(entities.iter().map(|e| count(e.reference)).collect())
}
pub fn result_to_document(diff: &ModelDiff<'_,usize>) -> Value {
    result_document(diff, Value::Array(diff.core.entries.iter().map(entry_document).collect()))
}

/// Metadata for the packed facade writer, which streams entries directly.
pub fn result_metadata(diff: &ModelDiff<'_, usize>) -> Value {
    result_document(diff, Value::Array(Vec::new()))
}

fn result_document(diff: &ModelDiff<'_, usize>, entries: Value) -> Value {
    let core=&diff.core;
    let scope=match core.scope {DiffScope::Data=>text!("data"),DiffScope::Geometry=>text!("geometry"),DiffScope::Both=>text!("both")};
    // Already-built documents must move into the envelope. Serializing them
    // through serde again re-allocates every row, key and UTF-16 value (#8042).
    let mut result = vec![
        (text!("scope"), Value::String(scope)),
        (text!("excludedTypes"), strings(&core.excluded_types)),
        (text!("entries"), entries),
        (text!("counts"), Value::Object(vec![(text!("added"),count(core.counts.added)),(text!("modified"),count(core.counts.modified)),
            (text!("deleted"),count(core.counts.deleted)),(text!("unchanged"),count(core.counts.unchanged))])),
    ];
    if let Some(aliases)=&core.applied_key_aliases {
        result.push((text!("appliedKeyAliases"), Value::Array(aliases.iter()
            .map(|(from,to)| Value::Array(vec![Value::String(from.clone()),Value::String(to.clone())])).collect())));
    }
    if let Some(matches)=&diff.content_matches {
        result.push((text!("contentMatches"), Value::Array(matches.iter().map(|m|{
            let kind=match m.kind {ContentMatchKind::Renamed=>text!("renamed"),ContentMatchKind::Moved=>text!("moved"),ContentMatchKind::Reshaped=>text!("reshaped"),ContentMatchKind::Respecified=>text!("respecified"),ContentMatchKind::Duplicated=>text!("duplicated"),ContentMatchKind::Deduplicated=>text!("deduplicated"),ContentMatchKind::Ambiguous=>text!("ambiguous")};
            let tier=match m.tier {ContentMatchTier::GeometryHash=>text!("geometry-hash"),ContentMatchTier::GeometryOnly=>text!("geometry-only"),ContentMatchTier::ResidueOneToOne=>text!("residue-1-1"),ContentMatchTier::Positional=>text!("positional"),ContentMatchTier::Unresolved=>text!("unresolved")};
            let mut v=vec![(text!("kind"),Value::String(kind)),(text!("tier"),Value::String(tier)),(text!("dataHash"),Value::String(m.data_hash.clone())),
                (text!("base"),references(&m.base)),(text!("head"),references(&m.head))];
            if let Some(hash)=&m.geometry_hash {v.push((text!("geometryHash"),Value::String(hash.clone())));}
            if let Some(keys)=&m.changed_components {v.push((text!("changedComponents"),strings(keys)));}
            if let Some(distance)=m.distance {v.push((text!("distance"),number(distance)));}
            Value::Object(v)
        }).collect())));
    }
    if let Some(claims)=&diff.split_merges {
        result.push((text!("splitMerges"), Value::Array(claims.iter().map(|c|{
            let kind=match c.kind {SplitMergeKind::Split=>text!("split"),SplitMergeKind::Merge=>text!("merge")};
            let confidence=match c.confidence {SplitConfidence::Verified=>text!("verified"),SplitConfidence::Extent=>text!("extent"),SplitConfidence::Displaced=>text!("displaced")};
            let mut v=vec![(text!("kind"),Value::String(kind)),(text!("confidence"),Value::String(confidence)),
                (text!("whole"),count(c.whole.reference)),(text!("pieces"),references(&c.pieces))];
            for (key,n) in [(text!("wholeVolume"),c.whole_volume),(text!("piecesVolume"),c.pieces_volume),(text!("volumeResidual"),c.volume_residual)] {if let Some(n)=n {v.push((key,number(n)));}}
            if let Some(e)=c.excluded {v.push((text!("excluded"),count(e.reference)));}
            if c.cross_class {v.push((text!("crossClass"),Value::Bool(true)));}
            Value::Object(v)
        }).collect())));
    }
    if let Some(claims)=&diff.successors {
        result.push((text!("successors"), Value::Array(claims.iter().map(|c|{
            let confidence=match c.confidence {SuccessorConfidence::Footprint=>text!("footprint"),SuccessorConfidence::Position=>text!("position")};
            let mut v=vec![(text!("confidence"),Value::String(confidence)),(text!("base"),count(c.base.reference)),(text!("head"),count(c.head.reference)),
                (text!("overlap"),number(c.overlap)),(text!("distance"),number(c.distance))];
            if let Some(keys)=&c.agreeing_components {v.push((text!("agreeingComponents"),strings(keys)));}
            if c.cross_class {v.push((text!("crossClass"),Value::Bool(true)));}
            Value::Object(v)
        }).collect())));
    }
    Value::Object(result)
}

fn strings(values: &[crate::JsString]) -> Value {
    Value::Array(values.iter().cloned().map(Value::String).collect())
}

fn entry_document(entry: &crate::model::DiffEntry<'_, usize>) -> Value {
    let state = match entry.state {
        DiffState::Added => text!("added"), DiffState::Deleted => text!("deleted"),
        DiffState::Modified => text!("modified"), DiffState::Unchanged => text!("unchanged"),
    };
    let kinds = entry.change_kinds.iter().map(|kind| Value::String(match kind {
        DiffChangeKind::Data => text!("data"), DiffChangeKind::Geometry => text!("geometry"),
        DiffChangeKind::Container => text!("container"),
    })).collect();
    let mut fields = Vec::with_capacity(6);
    fields.push((text!("key"), Value::String(entry.key.clone())));
    fields.push((text!("state"), Value::String(state)));
    fields.push((text!("changeKinds"), Value::Array(kinds)));
    if let Some(base) = entry.base { fields.push((text!("base"), Value::Number(base.reference as f64))); }
    if let Some(head) = entry.head { fields.push((text!("head"), Value::Number(head.reference as f64))); }
    if let Some(keys) = &entry.changed_components { fields.push((text!("changedComponents"), strings(keys))); }
    Value::Object(fields)
}
