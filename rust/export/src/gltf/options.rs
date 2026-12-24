// SPDX-License-Identifier: MPL-2.0
//! Public glTF/GLB export options, coverage stats, and mesh visibility filter.

use crate::error::ExportError;
use ifc_lite_processing::{ElementFilter, MeshData, ProcessingRequest, TessellationQuality};
use std::sync::Arc;

/// Options for glTF/GLB export.
///
/// ```
/// # use ifc_lite_export::{GltfOptions, TessellationQuality};
/// let opts = GltfOptions::default().with_tessellation_quality(TessellationQuality::Low);
/// ```
///
/// `#[non_exhaustive]` plus builders, for the reason [`ModelOptions`] gives:
/// this will grow, and `non_exhaustive` forbids EVERY struct expression from
/// outside this crate, `..Default::default()` included. Builders are the shape
/// that keeps an external caller compiling when a field is added. The fields
/// stay public, so reading one or assigning to one still works.
///
/// [`ModelOptions`]: crate::ModelOptions
#[non_exhaustive]
pub struct GltfOptions {
    /// Attach `asset.extras` (counts) and per-node `extras.expressId`.
    pub include_metadata: bool,
    /// Restrict to these express ids (isolation allowlist). `None` ⇒ no filter,
    /// every mesh is a candidate; `Some(empty)` ⇒ the filter is ACTIVE and
    /// matched nothing, so every mesh is excluded.
    pub isolated: Option<Vec<u32>>,
    /// Exclude these express ids (hidden in the viewer).
    pub hidden: Vec<u32>,
    /// Exclude meshes whose IFC type is in this set (class-level visibility toggle).
    pub hidden_types: Vec<String>,
    /// Emit standard (lit) PBR materials so external viewers shade the model from
    /// its normals. When `false`, materials are tagged `KHR_materials_unlit`. Default `true`. (#1321)
    pub lit: bool,
    /// Make every material self-illuminating by setting `emissiveFactor` to its
    /// base colour (Google Earth / no-IBL viewers, #1427). Default `false`.
    pub emissive: bool,
    /// Per-model id stamped into every node's `extras.modelId`. Requires `include_metadata`.
    pub model_id: Option<String>,
    /// Quantize geometry with `KHR_mesh_quantization` (16-bit SHORT positions + normals).
    pub quantize: bool,
    /// Tessellation density. `Medium` is the golden-output identity.
    pub tessellation_quality: TessellationQuality,
    /// Opt into material-layer wall slicing; default false.
    pub layer_slicing: bool,
    /// Without effect: every GLB export meshes the model once.
    #[deprecated(note = "every GLB export meshes the model once; this has no effect")]
    pub single_pass_budget_bytes: u64,
    /// Export IFC surface textures (#7955 J5). GLB only, and not with `quantize`.
    pub textures: bool,
    /// Group each element's part nodes under one node per IFC element named by `GlobalId` (#9011).
    pub name_by_global_id: bool,
}

#[allow(deprecated)] // `single_pass_budget_bytes`
impl Default for GltfOptions {
    fn default() -> Self {
        Self {
            include_metadata: false,
            isolated: None,
            hidden: Vec::new(),
            hidden_types: Vec::new(),
            lit: true,
            emissive: false,
            model_id: None,
            quantize: false,
            tessellation_quality: TessellationQuality::Medium,
            layer_slicing: false,
            single_pass_budget_bytes: 0,
            textures: false,
            name_by_global_id: false,
        }
    }
}

impl GltfOptions {
    /// Opt into the native material-layer wall slicing path.
    #[must_use]
    pub fn with_layer_slicing(mut self, on: bool) -> Self {
        self.layer_slicing = on;
        self
    }

    /// Without effect: every GLB export meshes the model once.
    #[deprecated(note = "every GLB export meshes the model once; this has no effect")]
    #[allow(deprecated)]
    #[must_use]
    pub fn with_single_pass_budget_bytes(mut self, bytes: u64) -> Self {
        self.single_pass_budget_bytes = bytes;
        self
    }

    /// See [`GltfOptions::include_metadata`].
    #[must_use]
    pub fn with_include_metadata(mut self, yes: bool) -> Self {
        self.include_metadata = yes;
        self
    }

    /// See [`GltfOptions::isolated`]. `None` ⇒ no filter; `Some(ids)` (empty or
    /// not) ⇒ an active allowlist.
    #[must_use]
    pub fn with_isolated(mut self, ids: Option<Vec<u32>>) -> Self {
        self.isolated = ids;
        self
    }

    /// See [`GltfOptions::hidden`].
    #[must_use]
    pub fn with_hidden(mut self, ids: Vec<u32>) -> Self {
        self.hidden = ids;
        self
    }

    /// See [`GltfOptions::hidden_types`].
    #[must_use]
    pub fn with_hidden_types(mut self, types: Vec<String>) -> Self {
        self.hidden_types = types;
        self
    }

    /// See [`GltfOptions::lit`].
    #[must_use]
    pub fn with_lit(mut self, yes: bool) -> Self {
        self.lit = yes;
        self
    }

    /// See [`GltfOptions::emissive`].
    #[must_use]
    pub fn with_emissive(mut self, yes: bool) -> Self {
        self.emissive = yes;
        self
    }

    /// See [`GltfOptions::model_id`].
    #[must_use]
    pub fn with_model_id(mut self, id: Option<String>) -> Self {
        self.model_id = id;
        self
    }

    /// See [`GltfOptions::quantize`].
    #[must_use]
    pub fn with_quantize(mut self, yes: bool) -> Self {
        self.quantize = yes;
        self
    }

    /// See [`GltfOptions::tessellation_quality`].
    #[must_use]
    pub fn with_tessellation_quality(mut self, quality: TessellationQuality) -> Self {
        self.tessellation_quality = quality;
        self
    }

    /// See [`GltfOptions::textures`].
    #[must_use]
    pub fn with_textures(mut self, yes: bool) -> Self {
        self.textures = yes;
        self
    }

    /// See [`GltfOptions::name_by_global_id`].
    #[must_use]
    pub fn with_name_by_global_id(mut self, yes: bool) -> Self {
        self.name_by_global_id = yes;
        self
    }

    fn element_filter(&self) -> ElementFilter {
        ElementFilter::new(&self.hidden, self.isolated.as_deref(), &self.hidden_types)
    }

    /// `base` with what every from-bytes assembler asks of the pass: these
    /// options' detail, and no meshing of the products they exclude.
    pub(super) fn request(&self, base: ProcessingRequest) -> ProcessingRequest {
        let filter = self.element_filter();
        base.quality(self.tessellation_quality)
            .layer_slicing(self.layer_slicing)
            .element_filter((!filter.keeps_everything()).then(|| Arc::new(filter)))
    }

    /// For the assemblers that cannot carry textures.
    pub(super) fn refuse_textures(&self, assembler: &'static str) -> Result<(), ExportError> {
        match self.textures {
            true => Err(ExportError::UnsupportedOption { option: "textures", detail: assembler }),
            false => Ok(()),
        }
    }
}

/// Coverage stats for a GLB export.
#[allow(deprecated)] // the derives read `unverified_instance_groups`
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct GltfStats {
    pub meshes: usize,
    pub vertices: usize,
    pub triangles: usize,
    pub materials: usize,
    /// Always 0: a copy that was meshed is compared with its shape, and one that
    /// was not is drawn from it.
    #[deprecated(note = "always 0")]
    pub unverified_instance_groups: usize,
}

/// Precomputed visibility filter: the shared id/type filters
/// ([`ElementFilter`], the one the pass skips products by) plus glTF's
/// geometry sanity gate.
pub(super) struct VisibilityFilter {
    ids: ElementFilter,
}

impl VisibilityFilter {
    pub(super) fn new(opts: &GltfOptions) -> Self {
        Self { ids: opts.element_filter() }
    }

    /// The options' choice of products alone.
    pub(super) fn keeps(&self, express_id: u32, ifc_type: &str) -> bool {
        self.ids.keeps(express_id, ifc_type)
    }

    pub(super) fn visible(&self, mesh: &MeshData) -> bool {
        if mesh.geometry_class == crate::mesh_input::GEOM_CLASS_INSTANCED_TYPE {
            return false; // instanced type library duplicates occurrence geometry
        }
        if !self.keeps(mesh.express_id, &mesh.ifc_type) {
            return false;
        }
        // Geometry sanity: matching, non-empty, triangulated.
        !mesh.indices.is_empty()
            && mesh.positions.len() >= 9
            && mesh.positions.len().is_multiple_of(3)
            && mesh.normals.len() == mesh.positions.len()
    }
}

/// Convenience wrapper that builds a one-shot [`VisibilityFilter`] for unit tests.
#[cfg(test)]
pub(super) fn mesh_visible(mesh: &MeshData, opts: &GltfOptions) -> bool {
    VisibilityFilter::new(opts).visible(mesh)
}
