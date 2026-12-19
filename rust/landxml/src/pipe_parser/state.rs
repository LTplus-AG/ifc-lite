// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::{HashMap, HashSet};

use crate::{
    xml::{Budget, Meter},
    LandXmlCapabilityDiagnostic, LandXmlLimits, LandXmlPipeFeature,
    LandXmlPipeNetwork, LandXmlPipeNetworkCollection, LandXmlPipeProperties, LandXmlPipeRefusal,
    LandXmlSourceId,
};

/// The pipe family's records (a [`crate::xml::FamilyHandler`]); pull and the
/// stream drive this one handler through the one driver.
pub(crate) struct PipeHandler<'a> {
    pub(super) limits: LandXmlLimits,
    pub(super) require_pipe_networks: bool,
    /// The document's `work` budget, shared with the driver; finalization
    /// charges it per record (D73).
    pub(super) meter: Meter<'a>,
    pub(super) capability_diagnostics_seen: Budget,
    pub(super) root_units: Option<RawUnits>,
    pub(super) schema: String,
    pub(super) version: String,
    pub(super) capability_diagnostics: Vec<LandXmlCapabilityDiagnostic>,
    pub(super) network: Option<NetworkBuilder>,
    pub(super) structure: Option<StructureBuilder>,
    pub(super) pipe: Option<PipeBuilder>,
    pub(super) capture: Option<PositionCapture>,
    pub(super) features_open: Vec<FeatureBuilder>,
    pub(super) networks: Vec<LandXmlPipeNetwork>,
    pub(super) collections: Vec<LandXmlPipeNetworkCollection>,
    pub(super) features: Vec<LandXmlPipeFeature>,
    pub(super) pending_networks: Vec<NetworkBuilder>,
    pub(super) refusals: Vec<LandXmlPipeRefusal>,
    /// Per-retained-network indexes into `refusals` for cursor-only geometry
    /// probes. The stream emits the referenced refusal immediately before its
    /// network, while the normal semantic refusal record keeps source order.
    pub(super) preflight_refusal_batches: Vec<Vec<usize>>,
    pub(super) refusal_keys: HashSet<(LandXmlSourceId, String)>,
    pub(super) pipe_networks_seen: Budget,
    pub(super) structures_seen: Budget,
    pub(super) pipes_seen: Budget,
    pub(super) inverts_seen: Budget,
    pub(super) flows_seen: Budget,
    pub(super) points_seen: Budget,
    pub(super) references_seen: Budget,
    pub(super) pipe_network_collections: usize,
    pub(super) network_ordinal: usize,
    pub(super) feature_ordinals: HashMap<LandXmlSourceId, usize>,
}

/// Record properties are the element's attributes without namespace
/// declarations, as in the terrain and plan families (#7784 drift 9). Only
/// `xmlns` and `xmlns:*` declare one; `xmlnsTag` is data (#14048).
pub(super) fn properties(attributes: &[(String, String)]) -> LandXmlPipeProperties {
    attributes
        .iter()
        .filter(|(name, _)| name != "xmlns" && !name.starts_with("xmlns:"))
        .cloned()
        .collect()
}

pub(super) struct NetworkBuilder {
    pub(super) source_id: LandXmlSourceId,
    pub(super) source_path: String,
    pub(super) name: Option<String>,
    pub(super) pipe_network_type: Option<String>,
    pub(super) properties: LandXmlPipeProperties,
    pub(super) structure_units: Option<RawUnits>,
    pub(super) pipe_units: Option<RawUnits>,
    pub(super) structures: Vec<StructureBuilder>,
    pub(super) pipes: Vec<PipeBuilder>,
    pub(super) structure_ordinal: usize,
    pub(super) pipe_ordinal: usize,
    pub(super) structure_collection: usize,
    pub(super) pipe_collection: usize,
    pub(super) structures_in_collection: usize,
    pub(super) pipes_in_collection: usize,
    pub(super) saw_structs: bool,
    pub(super) saw_pipes: bool,
    pub(super) features: Vec<crate::LandXmlPipeFeature>,
}

pub(super) struct FeatureBuilder {
    pub(super) source_id: LandXmlSourceId,
    pub(super) source_path: String,
    pub(super) owner_source_id: LandXmlSourceId,
    pub(super) properties: LandXmlPipeProperties,
    /// Stack depth of this exact Feature frame. Nested or foreign Features
    /// must never close the feature below them.
    pub(super) depth: usize,
}

#[derive(Clone)]
pub(super) struct RawUnits {
    pub(super) properties: LandXmlPipeProperties,
    /// `true` only for root units synthesized from
    /// `LandXmlLimits::assumed_linear_unit` (#5175, EDGE-LXPARSE-7 #7693).
    pub(super) assumed: bool,
}

impl RawUnits {
    /// The root units an assumed linear unit stands for: the token applies
    /// to elevations too, and diameters, widths and heights default to the
    /// linear unit exactly as for a declared element (`semantics::units`).
    pub(super) fn assumed(linear_unit: &str) -> Self {
        let properties = ["linearUnit", "elevationUnit"]
            .into_iter()
            .map(|key| (key.to_owned(), linear_unit.to_owned()))
            .collect();
        Self {
            properties,
            assumed: true,
        }
    }
}

pub(super) struct PositionInput {
    pub(super) text: String,
    pub(super) pnt_ref: Option<String>,
}

pub(super) struct StructureBuilder {
    pub(super) source_id: LandXmlSourceId,
    pub(super) source_path: String,
    pub(super) name: Option<String>,
    pub(super) properties: LandXmlPipeProperties,
    pub(super) units: Option<RawUnits>,
    pub(super) center: Option<PositionInput>,
    pub(super) part: Option<PartInput>,
    pub(super) inverts: Vec<InvertInput>,
    pub(super) flow: Option<FlowInput>,
    pub(super) invert_ordinal: usize,
    pub(super) invalid_reason: Option<String>,
}

pub(super) struct PipeBuilder {
    pub(super) source_id: LandXmlSourceId,
    pub(super) source_path: String,
    pub(super) name: Option<String>,
    pub(super) start_ref: Option<String>,
    pub(super) end_ref: Option<String>,
    pub(super) properties: LandXmlPipeProperties,
    pub(super) units: Option<RawUnits>,
    pub(super) part: Option<PartInput>,
    pub(super) center: Option<PositionInput>,
    pub(super) flow: Option<FlowInput>,
    pub(super) invalid_reason: Option<String>,
}

pub(super) enum PartInput {
    Circ { properties: LandXmlPipeProperties },
    Elli { properties: LandXmlPipeProperties },
    Egg { properties: LandXmlPipeProperties },
    Rect { properties: LandXmlPipeProperties },
    Channel,
    StructCirc { properties: LandXmlPipeProperties },
    StructRect { properties: LandXmlPipeProperties },
    Inlet { properties: LandXmlPipeProperties },
    Outlet { properties: LandXmlPipeProperties },
    Connection { properties: LandXmlPipeProperties },
}

pub(super) struct InvertInput {
    pub(super) source_id: LandXmlSourceId,
    pub(super) source_path: String,
    pub(super) pipe_ref: Option<String>,
    pub(super) flow_direction: Option<String>,
    pub(super) elevation: Option<String>,
    pub(super) properties: LandXmlPipeProperties,
}

pub(super) struct FlowInput {
    pub(super) kind: FlowKind,
    pub(super) source_id: LandXmlSourceId,
    pub(super) source_path: String,
    pub(super) flow_in: Option<String>,
    pub(super) loss_in: Option<String>,
    pub(super) loss_out: Option<String>,
    pub(super) properties: LandXmlPipeProperties,
}

pub(super) enum FlowKind {
    Structure,
    Pipe,
}

pub(super) enum CaptureOwner {
    Structure,
    Pipe,
}

pub(super) struct PositionCapture {
    pub(super) depth: usize,
    pub(super) owner: CaptureOwner,
    pub(super) input: PositionInput,
    /// Coordinate elements are text-only. Keep this refusal local to the
    /// owning pipe/structure so one bad record cannot discard a network.
    pub(super) invalid_reason: Option<String>,
}
