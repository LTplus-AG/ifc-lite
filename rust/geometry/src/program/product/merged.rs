// SPDX-License-Identifier: MPL-2.0
//! The product walk's numerical accumulation, finish and placement. Nothing
//! here reads source: placement arrives already resolved.
use super::{ProductOutput, Sink};
use crate::router::frame_parts::{frames_mergeable, merge_admitted, mesh_bounds, union_bounds, FrameParts};
use crate::router::processing::SourceHygiene;
use crate::router::transforms::{instancing_enabled, ObjectPlacement};
use crate::{GeometryRouter, InstanceMeta, Mesh, Result, styled_parts::StyledParts};

/// The merged walk's accumulators.
#[derive(Default)]
pub(in crate::program) struct Merged {
    combined: Mesh,
    rebased: Mesh,
    bounds: Option<[f32; 6]>,
    /// #6349: items too far from `combined`'s frame, and the RTC-frame items' own bounds.
    far: FrameParts,
    rebased_bounds: Option<[f32; 6]>,
    /// Instancing: an element is cleanly shareable only when its whole body is
    /// exactly ONE representation item that itself carried instance metadata
    /// (a mapped item). `Mesh::merge` does not propagate the side-channel, so
    /// the single item's metadata is captured here and re-attached at finish;
    /// any second item disqualifies the element (left as None -> rendered flat).
    single_instance_meta: Option<InstanceMeta>,
    instanceable_items: usize,
}

impl Merged {
    /// Merge one item's meshes in order. `false` when a merge was refused,
    /// which ends the walk: the refusal only records the account's sticky
    /// stop, surfaced at finish before hygiene or placement run.
    pub(super) fn merge(&mut self, parts: Vec<Mesh>) -> bool {
        for mesh in parts {
            if mesh.positions.is_empty() {
                continue; // Mesh::merge would ignore it too
            }
            let bounds = mesh.local_bounds.unwrap_or_else(|| mesh_bounds(&mesh));
            if instancing_enabled() {
                self.instanceable_items += 1;
                self.single_instance_meta =
                    if self.instanceable_items == 1 { mesh.instance_meta.clone() } else { None };
            }
            // #5684: early f64 processors and ordinary f32 processors can
            // return different RTC frames. Merge only like frames until
            // placement has brought both into the world/RTC frame.
            if mesh.rtc_applied {
                if !merge_admitted(&mut self.rebased, &mesh) {
                    return false;
                }
                union_bounds(&mut self.rebased_bounds, bounds);
                continue;
            } else if self.combined.positions.is_empty() || frames_mergeable(self.combined.origin, mesh.origin) {
                if !merge_admitted(&mut self.combined, &mesh) {
                    return false;
                }
            } else {
                self.far.merge(&mesh, bounds);
                continue;
            }
            union_bounds(&mut self.bounds, bounds);
        }
        true
    }

    /// Unpack into `(primary, far, rebased)` matching [`finish`] before source
    /// hygiene and placement run (#14427).
    pub(in crate::program) fn into_raw(mut self) -> (Mesh, FrameParts, (Mesh, Option<[f32; 6]>)) {
        if self.combined.positions.is_empty() {
            std::mem::swap(&mut self.combined, &mut self.rebased);
            self.bounds = self.rebased_bounds.take();
        }
        if instancing_enabled() {
            self.combined.instance_meta = self.single_instance_meta;
        }
        self.combined.local_bounds = self.bounds;
        (self.combined, self.far, (self.rebased, self.rebased_bounds))
    }
}

/// Pre-hygiene, pre-placement host geometry for a voided element (#14427).
/// Hygiene (`Watertight` vs `BooleanOperand`) and placement run per component
/// once the element's openings are classified.
pub(in crate::program) struct UnfinishedHost {
    pub(in crate::program) sink: Sink,
    pub(in crate::program) placement: ObjectPlacement,
    /// Whether any geometry survives source hygiene (or is an instance-only
    /// placeholder). Checked only when a fallback representation tier exists.
    has_geometry: bool,
}

impl UnfinishedHost {
    pub(in crate::program) fn new(
        sink: Sink,
        placement: ObjectPlacement,
        check_fallback: bool,
        router: &GeometryRouter,
    ) -> Self {
        let has_geometry = !check_fallback || sink_has_surviving_geometry(&sink, router);
        Self { sink, placement, has_geometry }
    }

    pub(in crate::program) fn is_empty(&self) -> bool {
        !self.has_geometry
    }

    /// Raw pre-placement meshes for cut-frame outgrowth checks.
    pub(in crate::program) fn raw_meshes(&self) -> Vec<&Mesh> {
        match &self.sink {
            Sink::Merged(merged) => {
                let mut out = Vec::with_capacity(2);
                out.push(&merged.combined);
                for (part, _) in merged.far.iter() {
                    out.push(part);
                }
                if !merged.rebased.positions.is_empty() {
                    out.push(&merged.rebased);
                }
                out
            }
            Sink::Styled(parts) => parts.parts.iter().map(|part| &part.sub.mesh).collect(),
            Sink::Retained(..) => Vec::new(),
        }
    }
}

/// Check whether `sink` keeps any geometry after the applicable source hygiene,
/// preserving the styled instance-only placeholder exception (#14427).
fn sink_has_surviving_geometry(sink: &Sink, router: &GeometryRouter) -> bool {
    let survives = |mesh: &Mesh, hygiene: SourceHygiene| {
        if mesh.indices.is_empty() {
            return false;
        }
        let mut probe = mesh.clone();
        hygiene.for_router(router).apply(&mut probe);
        !probe.indices.is_empty()
    };
    match sink {
        Sink::Retained(..) => true,
        Sink::Merged(merged) => {
            let mut non_empty: Vec<&Mesh> = Vec::new();
            if !merged.combined.indices.is_empty() {
                non_empty.push(&merged.combined);
            }
            for (part, _) in merged.far.iter() {
                if !part.indices.is_empty() {
                    non_empty.push(part);
                }
            }
            if !merged.rebased.indices.is_empty() {
                non_empty.push(&merged.rebased);
            }
            if non_empty.is_empty() {
                return false;
            }
            let single = non_empty.len() == 1
                && crate::program::voids::reach::is_single_component(non_empty[0]);
            let hygiene = if single { SourceHygiene::BooleanOperand } else { SourceHygiene::Watertight };
            non_empty.into_iter().any(|mesh| survives(mesh, hygiene))
        }
        Sink::Styled(parts) => {
            // Preserve the styled instance-only placeholder exception (accept.rs).
            if parts.parts.iter().any(|part| {
                let mesh = &part.sub.mesh;
                mesh.indices.is_empty() && mesh.positions.is_empty() && mesh.instance_meta.is_some()
            }) {
                return true;
            }
            let non_empty: Vec<_> = parts
                .parts
                .iter()
                .filter(|part| !part.sub.mesh.indices.is_empty())
                .collect();
            if non_empty.is_empty() {
                return false;
            }
            let single = non_empty.len() == 1
                && crate::program::voids::reach::is_single_component(&non_empty[0].sub.mesh);
            let default_hygiene =
                if single { SourceHygiene::BooleanOperand } else { SourceHygiene::Watertight };
            non_empty.into_iter().any(|part| {
                let hygiene = if part.sub.uvs.is_some() { SourceHygiene::IndexOnly } else { default_hygiene };
                survives(&part.sub.mesh, hygiene)
            })
        }
    }
}

/// Finished geometry awaiting its placement.
pub(in crate::program) enum Prepared {
    Merged { primary: Mesh, far: FrameParts, rebased: (Mesh, Option<[f32; 6]>), hygiene: SourceHygiene },
    /// An `IfcAlignment`'s axis: placed alone, with no source hygiene.
    Alignment(Mesh),
    Styled(StyledParts),
}

/// Close the accumulators. Source-triangle hygiene runs before placement
/// (rigid transforms preserve degeneracy, while the element-local frame
/// retains more f32 precision). This is the walks' choke point: downstream
/// facet weld / refinement passes canonicalize geometry but do not replace
/// this input cleanup or promise hygienic output. See `SourceHygiene`
/// (#5313); cut-created candidates require path-specific handling (#4797).
pub(super) fn finish(sink: Sink, hygiene: SourceHygiene) -> Result<Prepared> {
    match sink {
        Sink::Retained(..) => Err(crate::Error::geometry("retained sink cannot enter exact finish")),
        Sink::Merged(merged) => {
            // A refused merge only records the account's sticky stop; surface it
            // before hygiene or placement run over partial output.
            if crate::resource::is_active() {
                crate::resource::check_current()?;
            }
            let (mut primary, far, rebased) = merged.into_raw();
            hygiene.apply(&mut primary);
            Ok(Prepared::Merged { primary, far, rebased, hygiene })
        }
        Sink::Styled(mut sub_meshes) => {
            // Positions are never removed, so unreferenced ones may remain. A
            // textured sub-mesh stays `IndexOnly` because an appended apex
            // vertex would desynchronise its parallel UV array. The layered
            // early-return channel cleans at its own site (#5313).
            for sub in sub_meshes.subs_mut(0) {
                let own = if sub.uvs.is_some() { SourceHygiene::IndexOnly } else { hygiene };
                own.apply(&mut sub.mesh);
            }
            Ok(Prepared::Styled(sub_meshes))
        }
    }
}

impl Prepared {
    /// Place the finished geometry by the product's resolved placement.
    pub(super) fn place(self, placement: &ObjectPlacement, router: &GeometryRouter) -> Result<ProductOutput> {
        match self {
            Self::Merged { mut primary, far, rebased, hygiene } => {
                router.place_mesh(&mut primary, placement);
                router.place_frame_parts(placement, hygiene, primary, far, rebased).map(ProductOutput::Parts)
            }
            Self::Alignment(mut mesh) => {
                router.place_mesh(&mut mesh, placement);
                Ok(ProductOutput::Parts(vec![mesh]))
            }
            Self::Styled(mut sub_meshes) => {
                router.place_sub_meshes(&mut sub_meshes, placement);
                Ok(ProductOutput::Styled(sub_meshes))
            }
        }
    }
}
