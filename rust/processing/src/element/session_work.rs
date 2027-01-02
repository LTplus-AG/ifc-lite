// SPDX-License-Identifier: MPL-2.0
//! Reached source/router work for one ticket: each strategy runs its router
//! work and classifies the coarse outcome; presentation happens only at
//! acceptance. A strategy that produced nothing retries the next one:
//!
//! ```text
//! Primary (voided or textured submeshes)
//!   ├─ Candidate → present; done unless nothing (not even an occurrence) came out
//!   ├─ RefusedAnnotation → terminal, empty (one refused fill counts once)
//!   └─ Retry → VoidedParts
//!                ├─ Geometry → present each non-empty frame part
//!                ├─ ConsumedByOpening → empty is the correct answer
//!                └─ Retry → PlainParts → present each non-empty frame part
//! ```
//!
//! The router's mapping, opening and extension builders stay canonical; their
//! finer command boundaries are not exposed through this protocol.
use super::assembly_types::TypePart;
use super::plan::PrimaryStrategy;
use super::session_protocol::{WorkKind, WorkPayload};
use super::*;

pub(super) enum PrimaryOutcome {
    Candidate(ifc_lite_geometry::StyledSubMeshes),
    Retry,
    RefusedAnnotation,
}

pub(super) enum PartsOutcome {
    Geometry(Vec<Mesh>),
    ConsumedByOpening,
    Retry,
}

pub(super) fn execute(
    kind: WorkKind,
    job: &ElementMeshJob<'_>,
    ctx: &MeshProductionContext<'_>,
    decoder: &mut EntityDecoder,
    router: &GeometryRouter,
) -> WorkPayload {
    if let Err(stop) = ifc_lite_geometry::resource::check_current() {
        return stopped(stop);
    }
    let payload = match kind {
        WorkKind::Primary { strategy, .. } => WorkPayload::Primary(primary(strategy, job, ctx, decoder, router)),
        WorkKind::TypeMap { map_id, .. } => WorkPayload::TypeMap(type_map(map_id, job.entity, ctx, decoder, router)),
        WorkKind::VoidedParts => match voided_parts(job, ctx, decoder, router) {
            Ok(parts) => WorkPayload::VoidedParts(parts),
            Err(stop) => return stopped(stop),
        },
        WorkKind::PlainParts => {
            WorkPayload::PlainParts(router.process_element_parts(job.entity, decoder).unwrap_or_default())
        }
    };
    // A stop reached inside the router outranks the geometry it returned.
    match ifc_lite_geometry::resource::check_current() {
        Ok(()) => payload,
        Err(stop) => stopped(stop),
    }
}

#[cold]
#[inline(never)]
fn stopped(stop: ifc_lite_geometry::resource::ProgramStop) -> WorkPayload {
    WorkPayload::Stopped(stop)
}

fn primary(
    strategy: PrimaryStrategy,
    job: &ElementMeshJob<'_>,
    ctx: &MeshProductionContext<'_>,
    decoder: &mut EntityDecoder,
    router: &GeometryRouter,
) -> PrimaryOutcome {
    let result = match strategy {
        PrimaryStrategy::VoidedSubmeshes => {
            router.process_element_with_styled_submeshes_and_voids(job.entity, decoder, ctx.void_index)
        }
        PrimaryStrategy::TexturedSubmeshes => {
            // Without openings or layers the entry that knows the openings returns
            // one thing only: a solid that reaches past its line (#16102).
            if !ctx.void_index.contains_key(&job.id) && !router.is_material_layer_sliceable(job.id) {
                let drawn = router.process_element_with_styled_submeshes_and_voids(job.entity, decoder, ctx.void_index);
                if let Some(sub_meshes) = drawn.ok().filter(|sub_meshes| !sub_meshes.is_empty()) {
                    return PrimaryOutcome::Candidate(sub_meshes);
                }
            }
            router.process_element_with_styled_submeshes_textured(job.entity, decoder, ctx.texture_index)
        }
    };
    match result {
        Ok(sub_meshes) if !sub_meshes.is_empty() => PrimaryOutcome::Candidate(sub_meshes),
        // Annotation validation failures are terminal, not another meshing
        // strategy: retrying would count one refused fill three times.
        Err(_) if strategy == PrimaryStrategy::TexturedSubmeshes && job.ifc_type == IfcType::IfcAnnotation => {
            PrimaryOutcome::RefusedAnnotation
        }
        _ => PrimaryOutcome::Retry,
    }
}

fn voided_parts(
    job: &ElementMeshJob<'_>,
    ctx: &MeshProductionContext<'_>,
    decoder: &mut EntityDecoder,
    router: &GeometryRouter,
) -> Result<PartsOutcome, ifc_lite_geometry::resource::ProgramStop> {
    // A superseding strategy is about to re-process this element's
    // representation and re-attempt the same (deterministic) cuts; discard
    // the abandoned attempt's diagnostics so re-failures aren't
    // double-counted. The voids→plain retry keeps its records: a failed or
    // emptying cut that leaves the host uncut IS the diagnostic. The drain
    // runs every processor's hook, so it belongs inside the owner epoch.
    // A terminal hook has already quarantined its reports. Propagate its stop
    // before starting another strategy, even if that strategy would fail too.
    // Its item reports stay: the retry adds none for an item already
    // reported, and may not reach it again (#14192, #14193).
    router.discard_retried_csg_failures()?;
    Ok(match router.process_element_with_voids_parts(job.entity, decoder, ctx.void_index) {
        Ok(parts) if parts.iter().any(|mesh| !mesh.is_empty()) => PartsOutcome::Geometry(parts),
        // An empty result the router did not mark consumed (no part had
        // triangles to cut, or no cut ran) re-renders un-cut. A cut that
        // emptied a host is marked consumed and stays empty, or the un-cut
        // host re-appears as a spurious solid.
        Ok(_) if router.host_consumed_by_void(job.id) => PartsOutcome::ConsumedByOpening,
        _ => PartsOutcome::Retry,
    })
}

/// Execute one planned RepresentationMap (#957), texture-aware (#961): one part
/// per output mesh, each textured face set with its own UVs and image,
/// untextured items merged into one part. `None` when nothing executed.
fn type_map(
    map_id: u32,
    product: &ifc_lite_core::DecodedEntity,
    ctx: &MeshProductionContext<'_>,
    decoder: &mut EntityDecoder,
    router: &GeometryRouter,
) -> Option<Vec<TypePart>> {
    let rep_map = decoder.decode_by_id(map_id).ok()?;
    router
        .process_representation_map_for_product(&rep_map, product, decoder, ctx.texture_index)
        .ok()
        .filter(|parts| !parts.is_empty())
}
