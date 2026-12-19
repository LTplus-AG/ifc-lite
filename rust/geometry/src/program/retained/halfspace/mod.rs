// SPDX-License-Identifier: MPL-2.0
//! Shared dispatch; M5 owns plain planes and M6 owns bounded/boxed semantics.
mod plane;
mod bounded;
#[cfg(feature = "retained-runtime")]
mod bounded_projection;
pub(in crate::program) mod plane_source;
use super::{cutter::CutterStep, failure::{FailureHandle, FailureSite, OriginCause}, LogicalRetainedValue};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcType};
pub(in crate::program) struct Context<'a, 'b> {
    pub host: &'a LogicalRetainedValue,
    pub second: &'a DecodedEntity,
    pub operator: crate::BoolOp,
    pub decoder: &'a mut EntityDecoder<'b>,
    pub failure: &'a FailureHandle,
}
pub(in crate::program) fn step(ctx: Context<'_, '_>) -> crate::Result<CutterStep> {
    match ctx.second.ifc_type {
        // A boxed half-space's Enclosure is a computation hint, never geometry
        // (#7955, #7688): the Round 2 sequencing ruling delegates the whole
        // outcome to the plane path, including CUT-0's refusal until M5
        // qualifies plain-plane clipping.
        IfcType::IfcHalfSpaceSolid | IfcType::IfcBoxedHalfSpace => plane::step(ctx),
        IfcType::IfcPolygonalBoundedHalfSpace => bounded::step(ctx),
        _ => refuse(ctx),
    }
}
fn refuse(ctx: Context<'_, '_>) -> crate::Result<CutterStep> {
    let refusal = crate::document::RetainedRefusal::UnsupportedSource(ctx.second.ifc_type.to_string());
    let error = crate::Error::geometry(refusal.to_string());
    ctx.failure.record(FailureSite::BooleanSecondOperand, Some(ctx.second.id), OriginCause::Recipe(refusal));
    Err(error)
}
