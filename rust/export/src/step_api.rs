// SPDX-License-Identifier: MPL-2.0
//! The STEP exporter's public vocabulary: what a caller asks for
//! ([`StepOptions`] and the three mutation kinds) and what it gets told
//! afterwards ([`StepStats`]).
//!
//! Split out of `step.rs` for the module-size ratchet
//! (`rust/processing/tests/module_size_ratchet.rs`), the same way the text
//! primitives went to `step_text.rs` and the copy-on-write pass to
//! `step_cow.rs`. `step.rs` was 399 lines against a 400-line limit, so the next
//! change to it had to move something out, and these five declaration-only
//! types were the coherent thing to move: no behaviour, no dependency on the
//! export loop, and one theme between them.
//!
//! No CALLER can see the split, and the header does not claim otherwise:
//! `step.rs` re-exports all five (so `crate::step::StepOptions` and every other
//! existing path still resolves) and `lib.rs` already exported them from the
//! crate root. The benefit is to the ratchet and to whoever next reads
//! `step.rs`, not to the interface.

/// A single root-attribute edit: replace the top-level attribute at `index` of entity
/// `express_id` with `value` (already STEP-serialized, e.g. `'New Name'` or `$`).
/// This is the wasm-bridge form of a `MutablePropertyView` UPDATE_ATTRIBUTE mutation.
pub struct AttrMutation {
    pub express_id: u32,
    pub index: usize,
    pub value: String,
}

/// A property create/update: attach (or overwrite) `prop_name` in `pset_name` on
/// `express_id` with `value` — the STEP-serialized nominal value, e.g. `IFCLABEL('2HR')`
/// or `IFCREAL(42.)`. The wasm-bridge form of a `MutablePropertyView` CREATE/UPDATE_PROPERTY.
/// Synthesizes fresh `IfcPropertySingleValue` / `IfcPropertySet` / `IfcRelDefinesByProperties`
/// entities appended to DATA (new psets; merge-into-existing is a follow-on).
pub struct PropMutation {
    pub express_id: u32,
    pub pset_name: String,
    pub prop_name: String,
    pub value: String,
}

/// Replace one attribute of a record that other records share, by copying the
/// record and repointing a single referrer at the copy.
///
/// The reason this is a writer job rather than a caller one is the id. A copy
/// needs a number no record holds, and the writer is what knows `max_id`; a
/// caller that allocates its own has to agree with `PropMutation`'s synthesis
/// about which numbers are free, and two allocators sharing one space is a
/// collision waiting for the first export that uses both.
///
/// Doing it here also keeps the copy inside the emit path, so it is counted in
/// [`StepStats::written`] and converted when the export targets another schema.
/// A record spliced into the output afterwards is neither.
///
/// Property sets are the case this exists for. IFC exporters routinely give
/// each element its own `IfcPropertySet` and point them all at one
/// `IfcPropertySingleValue` per distinct value, so editing that value in place
/// changes it for every element sharing it. Copying first changes one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopyOnWriteMutation {
    /// The record to copy.
    pub express_id: u32,
    /// Which attribute of the copy to replace, zero-based.
    pub index: usize,
    /// The replacement, STEP-serialized, e.g. `IFCLABEL('2HR')`.
    pub value: String,
    /// The record that should point at the copy instead of the original.
    pub referrer_id: u32,
    /// Which attribute of the referrer holds that reference. A list attribute
    /// is rewritten with the one reference substituted and the rest untouched.
    pub referrer_index: usize,
}

/// Options for STEP export.
#[derive(Default)]
pub struct StepOptions {
    /// FILE_SCHEMA label to write (e.g. `IFC4`, `IFC4X3`, `IFC4X3_ADD2`, `IFC5`).
    /// `None` ⇒ preserve the source schema verbatim. When `Some`, the label must
    /// name a supported target schema family or standard revision; unsupported
    /// explicit targets fail with [`std::io::ErrorKind::InvalidInput`] before
    /// any output is written. When the target family differs from the source,
    /// entity types/attributes are converted (P2).
    pub schema: Option<String>,
    /// Express ids to include. `None` ⇒ the whole model. When set, the forward
    /// reference closure is added so every emitted `#ref` resolves.
    pub included: Option<Vec<u32>>,
    /// Root-attribute edits to apply during serialization (P3 mutation bridge).
    /// A `value` that is not one STEP value is refused and counted in
    /// [`StepStats::attribute_edits_refused`].
    pub attribute_mutations: Vec<AttrMutation>,
    /// Property create/update edits — synthesized as new pset entities appended to DATA.
    pub property_mutations: Vec<PropMutation>,
    /// Copy-then-edit mutations for records other records share.
    pub copy_on_write: Vec<CopyOnWriteMutation>,
    /// `FILE_DESCRIPTION` item. `None` ⇒ keep the source file's items, and
    /// fall back to the generic view-definition default only when the source
    /// carried none.
    pub description: Option<String>,
    /// `FILE_NAME` author. `None` ⇒ keep the source file's.
    pub author: Option<String>,
    /// `FILE_NAME` organization. `None` ⇒ keep the source file's.
    pub organization: Option<String>,
    /// `FILE_NAME` preprocessor_version — the tool writing this file.
    /// `None` ⇒ `ifc-lite`.
    pub application: Option<String>,
    /// `FILE_NAME` name. `None` ⇒ `export.ifc`.
    pub filename: Option<String>,
    /// `FILE_NAME` time_stamp. `None` ⇒ the source file's stamp, or
    /// `1970-01-01T00:00:00` when it has none. There is no
    /// clock fallback: `SystemTime::now` is unavailable on the
    /// `wasm32-unknown-unknown` target this exporter ships to, so a caller that
    /// wants "now" states it.
    pub time_stamp: Option<String>,
}

/// Coverage stats for a STEP export.
pub struct StepStats {
    /// Entities in the source model.
    pub total: usize,
    /// Entities written (after filtering + reference closure).
    pub written: usize,
    /// Copy-on-write mutations the file could not express, so none was made.
    /// Non-zero means an edit the caller asked for is not in the output, and
    /// the caller is the only one who can say what to do about it.
    pub copies_refused: usize,
    /// `#<digits>` references above `u32::MAX` refused (issue #3421) while
    /// resolving a filtered export's reference closure. The referenced record
    /// could never itself be a real entity, so this excludes nothing
    /// reachable — it only says the source has an id ifc-lite can't hold (#3752).
    pub refused_refs: usize,
    /// Records with a root-attribute edit that could not be applied: the
    /// record's own argument list did not scan into slots, so the line was
    /// emitted as the source wrote it (issue #4125), or an edit's `index` is
    /// past the record's arity, so that edit was dropped and the others kept.
    /// Non-zero means an edit the caller asked for is not in the output.
    /// Counted rather than left as an unchanged line, because a refusal that
    /// looks like a successful no-op is the failure this whole family is
    /// about: writing by index into a mis-scanned list lands on the wrong
    /// attribute and reports success.
    pub attribute_edits_refused: usize,
    /// Records written to an IFC2X3 downgrade with `$` in `OwnerHistory`,
    /// which IFC2X3 requires, because the export writes no `IfcOwnerHistory`
    /// to point it at (#4686). Non-zero means the file is not valid IFC2X3.
    /// Records the source gave `$` are otherwise pointed at the first owner
    /// history the export writes; none is invented.
    pub owner_history_unfilled: usize,
    /// SLOTS other than `OwnerHistory` written to an IFC2X3 export with `$`
    /// where IFC2X3 requires a value and the schema offers no default that
    /// claims nothing (#4714): measures, labels, identifiers, entity
    /// references, and enums with no `NOTDEFINED` member such as
    /// `IfcBuildingStorey.CompositionType`. Non-zero means the file is not
    /// valid IFC2X3. Counted per slot, not per record: one record can leave
    /// several. Slots whose IFC2X3 declaration DOES offer such a default take
    /// `.NOTDEFINED.` or `.F.` and are not counted.
    pub required_slots_unfilled: usize,
    /// SLOTS written to an IFC4X3/IFC5 -> IFC4 downgrade with `$` where IFC4
    /// requires a value (#5307, the Rust twin of #5202). The converter never
    /// invents one: no measure, label, identifier, reference, flag or enum.
    /// Non-zero means the file is not valid IFC4. Counted per slot, not per
    /// record. Applies to structural upgrades from IFC2X3 as well as IFC4X3 downgrades.
    /// IFC4 only: an IFC2X3 -> IFC4X3 upgrade's unfilled IFC4X3 slots are named
    /// in the warnings, not here (#11135).
    pub ifc4_required_slots_unfilled: usize,
    /// Enum values the target schema does not define that a conversion wrote
    /// as `.NOTDEFINED.` or `$`, or as `.USERDEFINED.` without room for the
    /// member name (#5365). Non-zero means information was lost.
    pub enum_values_lost: usize,
    /// Enum values the target schema does not define and offers no valid
    /// replacement for, so they were kept as written (#5365), plus records
    /// written with PredefinedType `.USERDEFINED.` and the label their type's
    /// rule requires unset (#10780). Non-zero means the file is not valid
    /// against its header.
    pub enum_values_refused: usize,
    /// Non-`$` source attribute values a schema conversion had no slot for in
    /// the target, so they are not in the output (#7683): the tail trimmed
    /// where the target only lacks trailing attributes (IFC4's
    /// `IfcQuantity*.Formula` on a downgrade to IFC2X3, IFC2X3's
    /// `IfcDistributionControlElement.ControlElementId` on an upgrade), an
    /// IFC4X3 alignment product's attributes past IfcProduct's when it becomes
    /// an `IFCPROXY` (its `PredefinedType`), and by-name remap sources with no
    /// same-named target attribute, and an upgraded IfcDocumentReference Name
    /// that WR1 forbids beside its ReferencedDocument, and a tessellated face
    /// set's Normals and an IFC4X3 point list's TagList on a downgrade to
    /// IFC2X3 (#12565). Counted per value. Non-zero means
    /// information was lost; the TypeScript twin reports the same losses per
    /// type in `schema-conversion-loss-report.ts`.
    pub attribute_values_dropped: usize,
    /// [`PropMutation`]s that are not in the output (#7682, EXPORT-STEP-10),
    /// counted per mutation: its target is not in the export, its `value` is
    /// not one STEP value, or the file has no express ids left for the
    /// property set its group needed (a group that does not fit is refused
    /// whole). Non-zero means an edit the caller asked for is not in the output.
    pub property_mutations_refused: usize,
    /// Source records dropped because a later record in the file has their
    /// express id (#7682, EXPORT-STEP-11). The LAST record with an id is
    /// written, the one core's index (and so every ifc-lite reader) resolves
    /// it to; each earlier one is counted here. Non-zero means the source was
    /// invalid and the output does not carry everything it said.
    pub duplicate_records_dropped: usize,
}
