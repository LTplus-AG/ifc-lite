// SPDX-License-Identifier: MPL-2.0
//! The mutation log, as `MutablePropertyView.exportMutations()` writes it.
//!
//! ONE definition of the wire shape, serde-compatible with the TypeScript
//! `{ modelId, mutations, exportedAt }` object (`@ifc-lite/mutations`'
//! `Mutation` interface, field for field). Two optional members extend it,
//! because the history alone cannot carry them:
//!
//! - `newEntities`: the `NewEntity` payloads (`getNewEntities()`). A
//!   `CREATE_ENTITY` record carries only the express id, which is why
//!   `importMutations` cannot rebuild the entity either; a host that wants its
//!   created entities written sends their payloads here, the same thing
//!   `restoreNewEntity()` receives on the TypeScript side.
//! - `georefMutations`: `StepExportOptions.georefMutations`, which never was a
//!   mutation record at all.
//!
//! Unknown MEMBERS are ignored, so a newer producer's extra fields do not
//! break an older writer. An unknown mutation `type` is different: it may be
//! an edit, so the export refuses the log rather than write a file without it
//! (`applyMutationsBatch` warns and skips; a native save must not).

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

/// `Some(Value::Null)` for an explicit JSON `null`, `None` only when the key
/// is absent. The TypeScript replay distinguishes the two (`newValue !==
/// undefined` admits `null`), and plain `Option<Value>` would collapse them.
fn present<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(d).map(Some)
}

/// What `exportMutations()` returns, plus the two members above.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct MutationLog {
    /// The model the history was recorded against. Informational only.
    #[serde(default)]
    pub model_id: String,
    /// The history, in the order it was recorded.
    #[serde(default)]
    pub mutations: Vec<LogMutation>,
    /// `Date.now()` at export. Informational only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exported_at: Option<f64>,
    /// Payloads for the entities the session created (see the module doc).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub new_entities: Vec<LogNewEntity>,
    /// Georeferencing edits (`StepExportOptions.georefMutations`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub georef_mutations: Option<GeorefMutations>,
}

impl MutationLog {
    /// Parse the JSON `exportMutations()` produced, with or without the two
    /// extension members. Non-finite numbers arrive as
    /// `{ "__nonFiniteNumber": "NaN" }` markers and are read as such where a
    /// number is expected.
    pub fn from_json(json: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str(json)
    }

    /// A log holding exactly `mutations`, for callers building one in Rust.
    pub fn new(mutations: Vec<LogMutation>) -> Self {
        MutationLog { mutations, ..MutationLog::default() }
    }

    /// Attach the created-entity payloads.
    pub fn with_new_entities(mut self, entities: Vec<LogNewEntity>) -> Self {
        self.new_entities = entities;
        self
    }

    /// Attach georeferencing edits.
    pub fn with_georef_mutations(mut self, georef: GeorefMutations) -> Self {
        self.georef_mutations = Some(georef);
        self
    }

    /// Rows still in effect. Raw getMutations() also contains undone rows.
    pub(crate) fn active_mutations(&self) -> impl Iterator<Item = &LogMutation> {
        self.mutations.iter().filter(|row| row.undone != Some(true))
    }

    /// Whether the log asks for nothing at all.
    pub fn is_empty(&self) -> bool {
        self.active_mutations().next().is_none() && self.new_entities.is_empty() && self.georef_mutations.is_none()
    }
}

/// `Mutation['type']`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[non_exhaustive]
pub enum MutationKind {
    CreateProperty,
    UpdateProperty,
    DeleteProperty,
    CreatePropertySet,
    DeletePropertySet,
    CreateQuantity,
    UpdateQuantity,
    DeleteQuantity,
    DeleteQuantitySet,
    UpdateAttribute,
    UpdatePositionalAttribute,
    UpdateEntityType,
    CreateEntity,
    DeleteEntity,
    /// A type this writer does not know. The export refuses the log.
    #[serde(other)]
    Unknown,
}

/// One `Mutation` record. Values are kept as JSON because that is what they
/// are on the wire: `PropertyValue` is `string | number | boolean | null |
/// PropertyValue[]`, and a positional value may carry the `{ real }` /
/// `{ typed }` write markers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct LogMutation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) undone: Option<bool>,
    #[serde(default)]
    pub id: String,
    #[serde(rename = "type")]
    pub kind: MutationKind,
    #[serde(default)]
    pub timestamp: f64,
    #[serde(default)]
    pub model_id: String,
    pub entity_id: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pset_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prop_name: Option<String>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub old_value: Option<Value>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub new_value: Option<Value>,
    /// `PropertyValueType` (0 = String … 10 = List).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value_type: Option<f64>,
    /// Explicit `IfcValue` wrapper (e.g. `"IfcText"`), when declared on the wire.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) data_type: Option<String>,
    /// `QuantityType` (0 = Length … 6 = Number).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quantity_type: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) unit_removed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) unit_from_file: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) unit_si_scale: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attribute_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entity_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub predefined_type: Option<String>,
    /// Present when a rename/move produced or flagged this property record.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) property_rename: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) rename_removal: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) renamed_path: Option<Value>,
    /// Set-level overlay snapshot (`setOverlay.after.deletedRecordIds`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) set_overlay: Option<LogSetOverlay>,
}

/// Minimal view of `Mutation.setOverlay` needed to bind whole-set deletions to source record IDs.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LogSetOverlay {
    #[serde(default)]
    pub(crate) after: Option<LogSetOverlaySide>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LogSetOverlaySide {
    #[serde(default)]
    pub(crate) entity_id: Option<u32>,
    #[serde(default)]
    pub(crate) deleted_record_ids: Vec<u32>,
}

impl LogMutation {
    /// A record of `kind` against `entity_id`, every optional member unset.
    pub fn new(kind: MutationKind, entity_id: u32) -> Self {
        LogMutation {
            undone: None,
            id: String::new(),
            kind,
            timestamp: 0.0,
            model_id: String::new(),
            entity_id,
            pset_name: None,
            prop_name: None,
            old_value: None,
            new_value: None,
            value_type: None,
            data_type: None,
            quantity_type: None,
            unit: None,
            unit_removed: None,
            unit_from_file: None,
            unit_si_scale: None,
            attribute_name: None,
            entity_type: None,
            predefined_type: None,
            property_rename: None,
            rename_removal: None,
            renamed_path: None,
            set_overlay: None,
        }
    }

    pub(crate) fn deleted_record_ids(&self) -> Option<&[u32]> {
        let after = self.set_overlay.as_ref()?.after.as_ref()?;
        if after.entity_id.is_some_and(|id| id != self.entity_id) || after.deleted_record_ids.is_empty() {
            return None;
        }
        Some(&after.deleted_record_ids)
    }
}

/// `NewEntity`: an entity the session created, as `getNewEntities()` returns
/// it. `attributes` is the positional STEP argument list in the
/// `IfcAttributeValue` shape (`"#42"` for a reference, `".AREA."` for an
/// enum, `"$"` for unset, `{ "real": 5 }` for a forced REAL).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct LogNewEntity {
    pub express_id: u32,
    #[serde(rename = "type")]
    pub entity_type: String,
    #[serde(default)]
    pub attributes: Vec<Value>,
    /// The `id` of the `CREATE_ENTITY` row that created it; absent on older payloads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) creation_id: Option<String>,
}

impl LogNewEntity {
    pub fn new(express_id: u32, entity_type: impl Into<String>, attributes: Vec<Value>) -> Self {
        LogNewEntity { express_id, entity_type: entity_type.into(), attributes, creation_id: None }
    }
}

/// `StepExportOptions.georefMutations`: partial `ProjectedCRS` /
/// `MapConversion` edits. Each member is kept as its JSON value so an explicit
/// `null` stays distinguishable from an absent key, which the TypeScript
/// exporter tests with `!== undefined`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct GeorefMutations {
    #[serde(default, rename = "projectedCRS", skip_serializing_if = "Option::is_none")]
    pub projected_crs: Option<serde_json::Map<String, Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub map_conversion: Option<serde_json::Map<String, Value>>,
    /// The contexts a created conversion may convert from, in the planner's order; the first still a context wins.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub source_crs: Vec<u32>,
}

impl GeorefMutations {
    pub fn new(
        projected_crs: Option<serde_json::Map<String, Value>>,
        map_conversion: Option<serde_json::Map<String, Value>>,
    ) -> Self {
        GeorefMutations { projected_crs, map_conversion, source_crs: Vec::new() }
    }
}
