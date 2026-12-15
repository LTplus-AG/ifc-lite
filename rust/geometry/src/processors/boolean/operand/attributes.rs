// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Read a boolean node's operator and resolve its second operand.

use super::BooleanClippingProcessor;
use crate::diagnostics::{BoolFailureReason, BoolOp};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

/// The node's operator. `Err` carries what the `UnknownBooleanOperator`
/// record names: the keyword as authored when it is none of the three, or
/// `<unreadable>` when the attribute is not an enum (`$`, `*`, a string) on
/// an `IfcBooleanResult`, where UNION and INTERSECTION are as legal as
/// DIFFERENCE and defaulting would execute a subtraction the file never
/// asked for. An `IfcBooleanClippingResult` has DIFFERENCE as its only legal
/// operator, so there the default is what the schema says.
pub(crate) fn boolean_operator(entity: &DecodedEntity) -> std::result::Result<BoolOp, &str> {
    let Some(keyword) = entity.enum_at(slot::IfcBooleanResult::OPERATOR) else {
        return match entity.ifc_type {
            IfcType::IfcBooleanClippingResult => Ok(BoolOp::Difference),
            _ => Err("<unreadable>"),
        };
    };
    match keyword.trim_matches('.') {
        "DIFFERENCE" => Ok(BoolOp::Difference),
        "UNION" => Ok(BoolOp::Union),
        "INTERSECTION" => Ok(BoolOp::Intersection),
        _ => Err(keyword),
    }
}

impl BooleanClippingProcessor {
    /// The DIFFERENCE step's SecondOperand, or `None` with the dropped step on
    /// record when the reference does not resolve. A `?` here returned `Err`
    /// and deleted the HOST with its unreadable cutter (#7688, the PROC-S17
    /// shape): the caller keeps the mesh it has, like any dropped operand.
    pub(crate) fn second_operand_or_record(
        &self,
        op: BoolOp,
        node: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<DecodedEntity> {
        self.second_operand_result_or_record(op, node, decoder).ok().flatten()
    }

    /// Preserve the actual decoder result for retained admission. The exact
    /// wrapper still recovers with None, and both callers record the same loss.
    pub(crate) fn second_operand_result_or_record(
        &self,
        op: BoolOp,
        node: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> ifc_lite_core::Result<Option<DecodedEntity>> {
        let resolved = match node.attr(slot::IfcBooleanResult::SECOND_OPERAND) {
            Some(attr) => decoder.resolve_ref(attr),
            None => Ok(None),
        };
        if !matches!(resolved, Ok(Some(_))) {
            self.record_failure(op, BoolFailureReason::EmptyOperand);
        }
        resolved
    }
}
