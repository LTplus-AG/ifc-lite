/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

use crate::{
    xml::{attr, error, required, Attributes, Result},
    LandXmlDiagnosticCode as Code, LandXmlLimits, LandXmlUnits,
};

pub(crate) fn positive_id(value: &str) -> Result<String> {
    let unsigned = value.strip_prefix('+').unwrap_or(value);
    if unsigned.is_empty() || !unsigned.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(error(Code::InvalidSemantic, "invalid positive integer id"));
    }
    let canonical = unsigned.trim_start_matches('0');
    if canonical.is_empty() {
        return Err(error(Code::InvalidSemantic, "invalid positive integer id"));
    }
    Ok(canonical.to_owned())
}

pub(crate) fn triple(text: &str, context: &str) -> Result<[f64; 3]> {
    let values: Vec<f64> = text
        .split_ascii_whitespace()
        .map(|part| part.parse::<f64>().ok())
        .collect::<Option<_>>()
        .ok_or_else(|| {
            error(
                Code::InvalidSemantic,
                format!("{context} contains non-numeric coordinate"),
            )
        })?;
    if values.len() != 3 || values.iter().any(|value| !value.is_finite()) {
        return Err(error(
            Code::InvalidSemantic,
            format!("{context} must contain three finite coordinates"),
        ));
    }
    Ok([values[0], values[1], values[2]])
}

pub(crate) struct PlanCoordinate {
    pub(crate) northing: f64,
    pub(crate) easting: f64,
    pub(crate) elevation: Option<f64>,
}

pub(crate) fn finite(value: &str, context: &str) -> Result<f64> {
    let parsed = value.parse::<f64>().map_err(|_| {
        error(
            Code::InvalidSemantic,
            format!("{context} has invalid numeric value"),
        )
    })?;
    if parsed.is_finite() {
        Ok(parsed)
    } else {
        Err(error(
            Code::InvalidSemantic,
            format!("{context} requires a finite numeric value"),
        ))
    }
}

pub(crate) fn plan_coordinate(text: &str) -> Result<PlanCoordinate> {
    let values: Vec<f64> = text
        .split_ascii_whitespace()
        .map(|value| finite(value, "coordinate"))
        .collect::<Result<_>>()?;
    match values.as_slice() {
        [northing, easting] => Ok(PlanCoordinate {
            northing: *northing,
            easting: *easting,
            elevation: None,
        }),
        [northing, easting, elevation] => Ok(PlanCoordinate {
            northing: *northing,
            easting: *easting,
            elevation: Some(*elevation),
        }),
        _ => Err(error(
            Code::InvalidSemantic,
            "coordinate requires northing easting [elevation]",
        )),
    }
}

pub(crate) fn references(text: &str) -> Result<[String; 3]> {
    let values: Vec<String> = text
        .split_ascii_whitespace()
        .map(positive_id)
        .collect::<Result<_>>()?;
    values.try_into().map_err(|_| {
        error(
            Code::InvalidSemantic,
            "face must reference exactly three points",
        )
    })
}

pub(crate) fn units(attributes: &Attributes) -> Result<LandXmlUnits> {
    let linear = required(attributes, "linearUnit", "Units")?.to_owned();
    let elevation = attr(attributes, "elevationUnit")
        .filter(|unit| !unit.trim().is_empty())
        .unwrap_or("meter")
        .to_owned();
    Ok(LandXmlUnits {
        linear_scale_to_meters: scale(&linear)?,
        elevation_scale_to_meters: scale(&elevation)?,
        linear_unit: linear,
        elevation_unit: elevation,
        assumed: false,
    })
}

/// Square meters per square linear unit: the area scale of a document whose
/// `<Units>` declare no `areaUnit`, or whose linear unit is assumed.
pub(crate) fn square_scale(units: &LandXmlUnits) -> f64 {
    units.linear_scale_to_meters.powi(2)
}

fn scale(unit: &str) -> Result<f64> {
    match unit {
        "millimeter" => Ok(0.001),
        "centimeter" => Ok(0.01),
        "meter" => Ok(1.0),
        "kilometer" => Ok(1000.0),
        "inch" => Ok(0.0254),
        "foot" | "feet" => Ok(0.3048),
        "USSurveyFoot" => Ok(1200.0 / 3937.0),
        "mile" | "miles" => Ok(1609.344),
        _ => Err(error(Code::InvalidSemantic, "unsupported LandXML unit")),
    }
}

/// #5175: resolve a caller-supplied assumed linear unit token into a units
/// record, reusing the identical [`scale`] table a declared `<Units>`
/// element uses. An unknown token is the exact same "unsupported LandXML
/// unit" refusal a bad declared element would get; it never falls back to
/// meters silently.
///
/// The assumed unit applies to elevations too, deliberately unlike a
/// declared `<Units>` element without `elevationUnit`, whose elevations
/// default to meters ([`units`], LandXML 1.2). That default belongs to a
/// producer's declaration; a source with no `<Units>` declares nothing, and
/// the operator's one assumption is that its numbers are in that unit. A
/// meter default would mix systems the operator never chose (#5229 pins
/// this; EDGE-LXMATH-11, #7693).
fn assumed_units(linear_unit: &str) -> Result<LandXmlUnits> {
    let linear_scale_to_meters = scale(linear_unit)?;
    Ok(LandXmlUnits {
        linear_unit: linear_unit.to_owned(),
        elevation_unit: linear_unit.to_owned(),
        linear_scale_to_meters,
        elevation_scale_to_meters: linear_scale_to_meters,
        assumed: true,
    })
}

/// #5175: validate `limits.assumed_linear_unit` once, up front, so a bad
/// override token is refused before any XML is read rather than discovered
/// partway through a parse. Absent by default. Every parse entry point that
/// accepts [`LandXmlLimits`] calls this before constructing its parser: TIN,
/// plan, alignment and pipe networks, and the stream session once for all
/// four (EDGE-LXPARSE-7, #7693).
pub(crate) fn resolve_assumed_units(limits: &LandXmlLimits) -> Result<Option<LandXmlUnits>> {
    limits
        .assumed_linear_unit
        .as_deref()
        .map(assumed_units)
        .transpose()
}
