// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Data model DTO structs shared by the extractor submodules.

use serde::{Deserialize, Serialize};

/// Complete data model extracted from IFC file.
#[derive(Debug, Clone)]
pub struct DataModel {
    /// Entity metadata for all entities.
    pub entities: Vec<EntityMetadata>,
    /// Property sets (pset_id -> PropertySet).
    pub property_sets: Vec<PropertySet>,
    /// Quantity sets (qset_id -> QuantitySet).
    pub quantity_sets: Vec<QuantitySet>,
    /// Relationships (type, relating, related[]).
    pub relationships: Vec<Relationship>,
    /// Classification references associated with elements
    /// (`IfcRelAssociatesClassification`).
    pub classifications: Vec<ClassificationAssociation>,
    /// Materials / material layers associated with elements
    /// (`IfcRelAssociatesMaterial`).
    pub materials: Vec<MaterialAssociation>,
    /// Documents associated with elements (`IfcRelAssociatesDocument`).
    pub documents: Vec<DocumentAssociation>,
    /// Spatial hierarchy data with nodes and lookup maps.
    pub spatial_hierarchy: SpatialHierarchyData,
    /// Set when a table hit its size budget and extraction stopped filling it
    /// (#7675: material rows grow as elements x layers). Such a model cannot
    /// be served: `serialize_data_model_to_parquet`, the one way every route
    /// sends a data model, refuses it with this reason rather than ship the
    /// truncated table.
    pub refused: Option<String>,
}

/// What [`extract_data_model_with`](super::extract_data_model_with) returns:
/// the data model, plus the number of STEP instances the scan saw.
///
/// `total_entities` is NOT `model.entities.len()` whenever the table was
/// narrowed (`DataModelEntities::Rooted`): over `various/O-S1-BWK-BIM
/// architectural` a rooted table holds 211,716 rows for 4,411,807 instances.
/// The parse routes' `DataModelStats.entity_count` describes the model, not
/// the variant served (#6034); with the narrowing moved ahead of extraction
/// (#9582) there is no "before" to read `entities.len()` from, so the count
/// comes out of the scan alongside the model.
///
/// It lives here rather than on [`DataModel`] because `DataModel` is a
/// published struct with all-public fields: a new field there breaks every
/// downstream struct literal. This type is new and `#[non_exhaustive]`, so
/// it can grow without that cost.
#[derive(Debug, Clone)]
#[non_exhaustive]
pub struct DataModelExtraction {
    /// The extracted data model, already narrowed to the requested variant.
    pub model: DataModel,
    /// STEP instances the scan saw, before any narrowing.
    pub total_entities: usize,
    /// A project with unreadable units. A cache writer cannot represent
    /// this refusal, even when it omits the material and spatial tables.
    pub unreadable_length_project: Option<u32>,
}

/// Metadata for a single IFC entity.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntityMetadata {
    /// IFC entity ID.
    pub entity_id: u32,
    /// IFC type name (e.g., "IfcWall").
    pub type_name: String,
    /// GlobalId attribute (if present).
    pub global_id: Option<String>,
    /// Name attribute (if present).
    pub name: Option<String>,
    /// Description attribute at the schema-registry position (issue #1765).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// ObjectType attribute (IfcObject subtypes only; None for IfcTypeObject,
    /// whose attr 4 is ApplicableOccurrence).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub object_type: Option<String>,
    /// Tag attribute (IfcElement / IfcTypeProduct layouts; None for spatial
    /// elements, whose attr 7 is LongName).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    /// PredefinedType enum token, dots stripped (e.g. "SOLIDWALL").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub predefined_type: Option<String>,
    /// Whether entity has geometry.
    pub has_geometry: bool,
}

/// Property set with its properties.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PropertySet {
    /// PropertySet entity ID.
    pub pset_id: u32,
    /// PropertySet name.
    pub pset_name: String,
    /// Properties in this set (property_name -> value).
    pub properties: Vec<Property>,
}

/// Single property value.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[non_exhaustive]
pub struct Property {
    /// Property name.
    pub property_name: String,
    /// Resolved property value in its canonical string form (a decoded string,
    /// `"true"`/`"false"`, or a number rendered as text — NOT JSON-quoted). The
    /// client re-materialises the native value using `property_type`.
    pub property_value: String,
    /// Value KIND: `"string"` | `"boolean"` | `"logical"` | `"integer"` |
    /// `"real"` | `"null"`. Mirrors the WASM path's `parsePropertyValue` so the
    /// client can reconstruct the same `PropertyValueType` and JS value.
    pub property_type: String,
    /// Raw IFC measure/value type tag (e.g. `"IFCLENGTHMEASURE"`, `"IFCLABEL"`),
    /// when the STEP value was a typed wrapper. Drives display-unit conversion
    /// (issue #1573) — the client maps it onto the property entry's `dataType`.
    /// `None` for untyped values.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_type: Option<String>,
    /// `IfcPropertyTableValue`: its columns differ in type by design, so there
    /// is no single `data_type`. The client carries this as `dataTypeMixed`,
    /// the one explicit exemption from an IDS dataType check; an absent
    /// `data_type` anywhere else means "unknown" and fails one (#5224).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub data_type_mixed: bool,
    /// Candidate value list for multi-valued properties (enumerated / bounded /
    /// list / table), mirroring the WASM `parsePropertyValue().values` — IDS
    /// facet checks pass when ANY candidate matches (issue #1766). `None` for
    /// single/reference values and when the list filters down to empty (the
    /// client treats empty as absent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub values: Option<Vec<String>>,
    /// SI scale of this property's unit, when convertible by scale.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit_scale: Option<f64>,
    /// `declared`, `undeclared`, `unreadable`, `unknown`, or `not_convertible`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit_status: Option<String>,
    /// Display symbol of the unit, including offset units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit_symbol: Option<String>,
    /// Own `IfcProperty*.Unit` express id, filled during extraction.
    #[serde(skip, default)]
    pub(crate) unit_ref: Option<u32>,
    /// Own Unit slot was present but not an entity reference.
    #[serde(skip, default)]
    pub(crate) invalid_unit_ref: bool,
}

impl Property {
    /// Construct a property value with optional metadata and unit fields unset.
    pub fn new(
        property_name: impl Into<String>,
        property_value: impl Into<String>,
        property_type: impl Into<String>,
    ) -> Self {
        Self {
            property_name: property_name.into(),
            property_value: property_value.into(),
            property_type: property_type.into(),
            data_type: None,
            data_type_mixed: false,
            values: None,
            unit_scale: None,
            unit_status: None,
            unit_symbol: None,
            unit_ref: None,
            invalid_unit_ref: false,
        }
    }
}

/// Quantity set (IfcElementQuantity).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuantitySet {
    /// QuantitySet entity ID.
    pub qset_id: u32,
    /// QuantitySet name.
    pub qset_name: String,
    /// Method of measurement (optional).
    pub method_of_measurement: Option<String>,
    /// Quantities in this set.
    pub quantities: Vec<Quantity>,
}

/// Single quantity value.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[non_exhaustive]
pub struct Quantity {
    /// Quantity name.
    pub quantity_name: String,
    /// Quantity numeric value.
    pub quantity_value: f64,
    /// Quantity type (length, area, volume, count, weight, time).
    pub quantity_type: String,
    /// SI scale of this quantity's unit, when convertible by scale.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit_scale: Option<f64>,
    /// `declared`, `undeclared`, `unreadable`, `unknown`, or `not_convertible`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit_status: Option<String>,
    /// Display symbol of the unit, including offset units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit_symbol: Option<String>,
    /// Own `IfcPhysicalSimpleQuantity.Unit` express id.
    #[serde(skip, default)]
    pub(crate) unit_ref: Option<u32>,
    /// Own Unit slot was present but not an entity reference.
    #[serde(skip, default)]
    pub(crate) invalid_unit_ref: bool,
}

impl Quantity {
    /// Construct a quantity value with optional unit fields unset.
    pub fn new(
        quantity_name: impl Into<String>,
        quantity_value: f64,
        quantity_type: impl Into<String>,
    ) -> Self {
        Self {
            quantity_name: quantity_name.into(),
            quantity_value,
            quantity_type: quantity_type.into(),
            unit_scale: None,
            unit_status: None,
            unit_symbol: None,
            unit_ref: None,
            invalid_unit_ref: false,
        }
    }
}

/// Relationship between entities.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Relationship {
    /// Relationship type (e.g., "IfcRelDefinesByProperties").
    pub rel_type: String,
    /// Express id of the `IfcRel*` entity this row came from. `0` for the
    /// synthetic `TYPEHASPROPERTYSETS` edges, which no IFC entity declares.
    pub rel_id: u32,
    /// Relating entity ID.
    pub relating_id: u32,
    /// Related entity ID (one Relationship per related entity).
    pub related_id: u32,
}

/// A classification reference associated with one element, flattened from
/// `IfcRelAssociatesClassification` → `IfcClassificationReference`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClassificationAssociation {
    /// Element the classification is assigned to.
    pub element_id: u32,
    /// Classification system name (`IfcClassification.Name`), resolved by
    /// walking `ReferencedSource`. `None` when not resolvable.
    pub system_name: Option<String>,
    /// Code / `IfcClassificationReference.Identification`
    /// (`ItemReference` in IFC2x3).
    pub identification: Option<String>,
    /// Human-readable reference name (`IfcClassificationReference.Name`).
    pub name: Option<String>,
    /// Location / URI of the reference.
    pub location: Option<String>,
}

/// A material (or one material layer) associated with an element, flattened
/// from `IfcRelAssociatesMaterial`. Non-exhaustive so a later field is additive.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[non_exhaustive]
pub struct MaterialAssociation {
    /// Element the material is assigned to.
    pub element_id: u32,
    /// IfcRelAssociatesMaterial express id, preserving separate associations.
    pub association_id: u32,
    /// RelatingMaterial definition express id.
    pub definition_id: u32,
    /// Number of members in this definition, repeated for completeness checks.
    pub member_count: u32,
    /// Effective resolved definition kind. For an IfcMaterialLayerSetUsage or
    /// IfcMaterialProfileSetUsage, this names its referenced set rather than
    /// the usage entity at `definition_id`.
    pub kind: String,
    /// Set name (`IfcMaterialLayerSet.LayerSetName`,
    /// `IfcMaterialProfileSet.Name`, or `IfcMaterialConstituentSet.Name`).
    /// `None` for a single material or list.
    pub set_name: Option<String>,
    /// 0-based member index within its set or list (0 for a single material).
    pub layer_index: u32,
    /// Start or End for a tapered profile. Indices restart at each end.
    #[serde(default)]
    pub profile_position: Option<String>,
    /// Referenced IfcProfileDef express id, ProfileName and entity type.
    #[serde(default)]
    pub profile_id: Option<u32>,
    #[serde(default)]
    pub profile_name: Option<String>,
    #[serde(default)]
    pub profile_type: Option<String>,
    /// Material name (`IfcMaterial.Name`).
    pub material_name: String,
    /// True when `IfcMaterial.Name` is an authored string, including an empty
    /// string. False for a missing/STEP null name.
    pub material_name_present: bool,
    /// Referenced IfcMaterial express id, including unnamed list members.
    pub material_id: Option<u32>,
    /// Name of the layer, constituent, or profile member.
    pub member_name: Option<String>,
    /// IfcMaterial.Category, distinct from the member's Category.
    pub material_category: Option<String>,
    /// IfcMaterialConstituent.Fraction.
    pub fraction: Option<f64>,
    /// Layer thickness in **metres** (already unit-scaled). `None` for
    /// non-layered materials.
    pub thickness: Option<f64>,
    /// `IfcMaterialLayer.IsVentilated` (`None` when unknown / not a layer).
    pub is_ventilated: Option<bool>,
    /// Material/layer category (`IfcMaterialLayer.Category` / `IfcMaterial.Category`).
    pub category: Option<String>,
}

/// A document associated with an element, flattened from
/// `IfcRelAssociatesDocument` → `IfcDocumentReference` / `IfcDocumentInformation`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentAssociation {
    /// Element the document is assigned to.
    pub element_id: u32,
    /// `Identification` (`ItemReference`/`DocumentId` in older schemas).
    pub identification: Option<String>,
    /// Document name.
    pub name: Option<String>,
    /// Location / URI.
    pub location: Option<String>,
    /// Description.
    pub description: Option<String>,
}

/// Spatial hierarchy node.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpatialNode {
    /// Entity ID.
    pub entity_id: u32,
    /// Parent entity ID (0 for root).
    pub parent_id: u32,
    /// Hierarchy depth (0 for root).
    pub level: u16,
    /// Path from root (e.g., "Project/Site/Building").
    pub path: String,
    /// IFC type name (e.g., "IFCPROJECT", "IFCBUILDINGSTOREY").
    pub type_name: String,
    /// Entity name (if present).
    pub name: Option<String>,
    /// Elevation for IFCBUILDINGSTOREY entities.
    pub elevation: Option<f64>,
    /// Direct child spatial nodes (spatial containment).
    pub children_ids: Vec<u32>,
    /// Contained elements (non-spatial entities like walls, doors, etc.).
    pub element_ids: Vec<u32>,
}

/// Spatial hierarchy data with lookup maps.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpatialHierarchyData {
    /// All spatial nodes.
    pub nodes: Vec<SpatialNode>,
    /// Project entity ID (root).
    pub project_id: u32,
    /// Element to storey mapping (element_id -> storey_id).
    pub element_to_storey: Vec<(u32, u32)>,
    /// Element to building mapping (element_id -> building_id).
    pub element_to_building: Vec<(u32, u32)>,
    /// Element to site mapping (element_id -> site_id).
    pub element_to_site: Vec<(u32, u32)>,
    /// Element to space mapping (element_id -> space_id).
    pub element_to_space: Vec<(u32, u32)>,
}

/// Job for processing an entity during data extraction.
#[derive(Clone, Copy)]
pub(crate) struct EntityJob<'a> {
    pub(crate) id: u32,
    /// Borrowed from the scanned content (#7676, SERVER-11): one `String`
    /// per entity was millions of allocations on a large model, for a name
    /// every extractor only compares.
    pub(crate) type_name: &'a str,
    pub(crate) start: usize,
    pub(crate) end: usize,
}
