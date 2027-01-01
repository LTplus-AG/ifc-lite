// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Ordered layer stages: lazy eligibility, actual voided host, late frame,
//! then slicing. Each stage owns its parameters and geometry; source services
//! are touched only where a stage takes the decoder.
use super::stack::{merge_thin_layers, VisualLayer};
use super::{planes, slice, source};
use crate::material_layer_index::{LayerAxis, LayerBuildup};
use crate::rect_fast::own_planes::{self, Left, OnGrid};
use crate::{GeometryRouter, Mesh, Point3, SubMeshCollection};
use ifc_lite_core::{DecodedEntity, EntityDecoder};

/// Admitted layer parameters. Nothing has touched the host yet.
#[derive(Clone)]
pub(crate) struct LayerProgram {
    layers: Vec<VisualLayer>,
    axis: LayerAxis,
    direction_sense: f64,
    offset: f64,
}

/// Why a sliceable element keeps its single solid; `reason` is the recorded
/// diagnostic string.
pub(crate) enum LayerSkip {
    TooFewLayers,
    RotatedOrMultipleItems,
    ThinLayersCollapsed,
    EmptyHost,
    PlacementUnresolved,
    NoPlanes,
}

impl LayerSkip {
    pub(crate) fn reason(&self) -> &'static str {
        match self {
            Self::TooFewLayers => "skip:fewer-than-2-layers",
            Self::RotatedOrMultipleItems => "skip:not-single-unrotated-item",
            Self::ThinLayersCollapsed => "skip:thin-layers-collapsed-to-1",
            Self::EmptyHost => "skip:empty-base-mesh",
            Self::PlacementUnresolved => "skip:placement-unresolved",
            Self::NoPlanes => "skip:no-interface-planes",
        }
    }
}

impl LayerProgram {
    #[cfg(feature = "retained-runtime")]
    pub(crate) fn retained_parameters(self) -> (Vec<(u32, f64)>, LayerAxis, f64, f64) {
        (self.layers.into_iter().map(|l| (l.material_id, l.thickness_m)).collect(),
            self.axis, self.direction_sense, self.offset)
    }
    /// Eligibility, evaluated before any host callback runs. `Ok(None)` means
    /// the buildup is not sliceable at all (no diagnostic).
    pub(crate) fn admit(
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
        buildup: &LayerBuildup,
        unit_scale: f64,
    ) -> Result<Option<Self>, LayerSkip> {
        let LayerBuildup::Sliceable {
            layers,
            axis,
            direction_sense,
            offset_from_reference_line,
        } = buildup
        else {
            return Ok(None);
        };
        if layers.len() < 2 {
            return Err(LayerSkip::TooFewLayers);
        }
        // Layer planes are built from the element placement alone, so the
        // representation must be one item whose Position does not rotate.
        if !source::element_is_single_unrotated_item(element, decoder) {
            return Err(LayerSkip::RotatedOrMultipleItems);
        }
        // Merge sub-mm layers before any geometry work so planes never sit on
        // degenerate interfaces.
        let layers = merge_thin_layers(layers, unit_scale);
        if layers.len() < 2 {
            return Err(LayerSkip::ThinLayersCollapsed);
        }
        Ok(Some(Self {
            layers,
            axis: *axis,
            direction_sense: *direction_sense,
            offset: *offset_from_reference_line,
        }))
    }

    /// Take ownership of the actual (opening-cut) host. An empty host skips.
    pub(crate) fn accept_host(self, host: Mesh) -> Result<LayerPlaneRequest, LayerSkip> {
        if host.is_empty() {
            return Err(LayerSkip::EmptyHost);
        }
        Ok(LayerPlaneRequest {
            program: self,
            host,
        })
    }
}

/// Exists only after the original host succeeded and is nonempty. It owns the
/// host, whose origin determines the layer frame.
pub(crate) struct LayerPlaneRequest {
    program: LayerProgram,
    host: Mesh,
}

impl LayerPlaneRequest {
    /// Placement admission happens only after the host, so a host callback
    /// that updates the decoder is observed rather than a stale read.
    pub(crate) fn admit_frame(
        self,
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
        router: &GeometryRouter,
    ) -> Result<ReadyLayerPlanes, LayerSkip> {
        let frame =
            source::admit_frame(element, decoder, router).ok_or(LayerSkip::PlacementUnresolved)?;
        Ok(ReadyLayerPlanes {
            request: self,
            frame,
        })
    }
}

pub(crate) struct ReadyLayerPlanes {
    request: LayerPlaneRequest,
    frame: planes::LayerFrame,
}

impl ReadyLayerPlanes {
    /// Decoder-free: evaluate the interface planes in the host's mesh frame.
    pub(crate) fn execute(self) -> Result<ReadyLayerSlice, LayerSkip> {
        let LayerPlaneRequest { program, host } = self.request;
        let planes = self
            .frame
            .evaluate(
                &program.layers,
                program.axis,
                program.direction_sense,
                program.offset,
                host.origin,
            )
            .ok_or(LayerSkip::PlacementUnresolved)?;
        if planes.is_empty() {
            return Err(LayerSkip::NoPlanes);
        }
        Ok(ReadyLayerSlice {
            host,
            layers: program.layers,
            planes,
        })
    }
}

/// Complete numerical input; no decoder or router is retained.
pub(crate) struct ReadyLayerSlice {
    host: Mesh,
    layers: Vec<VisualLayer>,
    pub(super) planes: Vec<crate::csg::Plane>,
}

impl ReadyLayerSlice {
    pub(crate) fn execute(mut self) -> LayerSliceResult {
        // A brep, face set or surface model can still be wound inward here, wholly
        // or in part. The per-element pass that turns it leaves open surfaces such
        // as the slabs alone, so it has to happen before the cut.
        crate::orient_mesh_outward(&mut self.host);
        let collection = slice::slice_mesh_into_layers(&self.host, &self.layers, &self.planes);
        // The other layers may only touch the host: then one slab is all of it.
        let sliced = match collection.sub_meshes.len() {
            0 => false,
            1 => slice::touches_interface(&self.host, &self.planes, 1),
            _ => true,
        };
        LayerSliceResult { collection, sliced }
    }

    /// Whether the cut host may be split where it left the grid: no corner is so near to a
    /// boundary that it could be split in another way than on the grid, and the corners that
    /// the boundaries add can't make it the worse one.
    pub(crate) fn may_leave(&self, left: &Left) -> Result<(), OnGrid> {
        let least = own_planes::from_layer(&self.host);
        let near = self.host.positions.chunks_exact(3).any(|p| {
            let corner = Point3::new(f64::from(p[0]), f64::from(p[1]), f64::from(p[2]));
            self.planes.iter().any(|plane| plane.signed_distance(&corner).abs() < least)
        });
        if near {
            return Err("a corner is too near to the boundary of two layers");
        }
        left.stays_nearer(&self.host, &self.planes)
    }
}

/// Unpublished result; the diagnostic is recorded only by `publish`.
pub(crate) struct LayerSliceResult {
    collection: SubMeshCollection,
    sliced: bool,
}

impl LayerSliceResult {
    /// Whether the slabs stand for the host; if not, it keeps its single solid.
    pub(crate) fn sliced(&self) -> bool {
        self.sliced
    }

    /// [`own_planes::finished`] for the slabs as they will be cleaned.
    pub(crate) fn finished(&self) -> Result<(), OnGrid> {
        let mut slabs: Vec<Mesh> = self.collection.sub_meshes.iter().map(|sub| sub.mesh.clone()).collect();
        slabs.iter_mut().for_each(Mesh::drop_collapsed_triangles);
        own_planes::finished(&slabs.iter().collect::<Vec<_>>())
    }

    pub(crate) fn publish(self, router: &GeometryRouter, element_id: u32) -> SubMeshCollection {
        router.push_layer_slice_diag(
            element_id,
            if self.sliced {
                "ok:sliced"
            } else {
                "skip:cut-produced-<2"
            },
        );
        self.collection
    }
}
