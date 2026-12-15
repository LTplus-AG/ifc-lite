// SPDX-License-Identifier: MPL-2.0

//! Convert an IFC4X3 parameter to a station in the file's length unit.
//! A length measure already denotes a station and bypasses this conversion.

use crate::{Error, Result};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

pub(super) fn parameter_distance(
    distance_along: f64,
    basis: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<f64> {
    Ok(match basis.ifc_type {
        // The parameter of a circle is a plane angle in the file's
        // PLANEANGLEUNIT, as `IfcTrimmedCurve` reads it (PROC-AL-15).
        IfcType::IfcCircle => {
            distance_along
                * decoder.plane_angle_to_radians()
                * basis
                    .real_at(slot::IfcCircle::RADIUS)
                    .ok_or_else(|| Error::geometry("IfcCircle missing Radius".to_string()))?
        }
        IfcType::IfcLine => {
            let vector = decoder.decode_by_id(
                basis
                    .ref_at(slot::IfcLine::DIR)
                    .ok_or_else(|| Error::geometry("IfcLine missing Dir".to_string()))?,
            )?;
            // `Dir`'s target type is not checked, so `.index()` keeps it tolerated.
            distance_along
                * vector
                    .real_at(slot::IfcVector::MAGNITUDE.index())
                    .ok_or_else(|| Error::geometry("IfcVector missing Magnitude".to_string()))?
        }
        _ => {
            return Err(Error::geometry(format!(
                "IfcParameterValue station on {:?} is unsupported",
                basis.ifc_type
            )))
        }
    })
}
