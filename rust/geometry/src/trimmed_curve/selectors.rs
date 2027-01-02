// SPDX-License-Identifier: MPL-2.0

//! Keep the authored trim lists intact. Each bound can contain both a point
//! and a parameter. The consumer chooses how to handle a malformed member.

use crate::placement::note_substitution;
use ifc_lite_core::{slot::IfcTrimmedCurve, AttributeValue, DecodedEntity};

pub(crate) struct TrimSelectors<'a> {
    pub(crate) first: Option<&'a AttributeValue>,
    pub(crate) second: Option<&'a AttributeValue>,
    pub(crate) cartesian: bool,
    pub(crate) sense: bool,
}

impl<'a> TrimSelectors<'a> {
    pub(crate) fn read(curve: &'a DecodedEntity) -> Self {
        Self {
            first: curve.attr(IfcTrimmedCurve::TRIM1),
            second: curve.attr(IfcTrimmedCurve::TRIM2),
            cartesian: curve.enum_at(IfcTrimmedCurve::MASTER_REPRESENTATION) == Some("CARTESIAN"),
            sense: curve
                .logical_at(IfcTrimmedCurve::SENSE_AGREEMENT)
                .unwrap_or_else(|| {
                    note_substitution();
                    true
                }),
        }
    }
}
