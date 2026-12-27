// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! SI dimensional-exponent validation for wire-mode unit resolution (#15311).
//!
//! Exponents are ordered per `IfcDimensionalExponents`:
//! `[Length, Mass, Time, ElectricCurrent, ThermodynamicTemperature, AmountOfSubstance, LuminousIntensity]`.

use crate::{slot, DecodedEntity, EntityDecoder, IfcType};

pub(super) type Dim = [i32; 7];

/// Decode `IfcNamedUnit.Dimensions` (`IfcDimensionalExponents`) into 7 exponents.
pub(super) fn read_dimensional_exponents(decoder: &mut EntityDecoder, entity: &DecodedEntity) -> Option<Dim> {
    let dims_ref = entity.ref_at(slot::IfcNamedUnit::DIMENSIONS)?;
    let dims = decoder.decode_by_id(dims_ref).ok()?;
    if dims.ifc_type != IfcType::IfcDimensionalExponents {
        return None;
    }
    Some([
        i32::try_from(dims.int_at(slot::IfcDimensionalExponents::LENGTH_EXPONENT)?).ok()?,
        i32::try_from(dims.int_at(slot::IfcDimensionalExponents::MASS_EXPONENT)?).ok()?,
        i32::try_from(dims.int_at(slot::IfcDimensionalExponents::TIME_EXPONENT)?).ok()?,
        i32::try_from(dims.int_at(slot::IfcDimensionalExponents::ELECTRIC_CURRENT_EXPONENT)?).ok()?,
        i32::try_from(dims.int_at(slot::IfcDimensionalExponents::THERMODYNAMIC_TEMPERATURE_EXPONENT)?).ok()?,
        i32::try_from(dims.int_at(slot::IfcDimensionalExponents::AMOUNT_OF_SUBSTANCE_EXPONENT)?).ok()?,
        i32::try_from(dims.int_at(slot::IfcDimensionalExponents::LUMINOUS_INTENSITY_EXPONENT)?).ok()?,
    ])
}

/// Dimensions of a single `IfcNamedUnit` referenced by an `IfcDerivedUnitElement`.
pub(super) fn named_unit_dimensions(decoder: &mut EntityDecoder, unit_ref: u32) -> Option<Dim> {
    let entity = decoder.decode_by_id(unit_ref).ok()?;
    match entity.ifc_type {
        IfcType::IfcSIUnit => si_unit_dimensions(entity.enum_at(slot::IfcSIUnit::NAME)?),
        IfcType::IfcConversionBasedUnit
        | IfcType::IfcConversionBasedUnitWithOffset
        | IfcType::IfcContextDependentUnit => read_dimensional_exponents(decoder, &entity),
        _ => None,
    }
}

/// Accumulate `acc += elem * exponent` with overflow checking.
pub(super) fn add_scaled_dims(acc: &mut Dim, elem: Dim, exponent: i32) -> Option<()> {
    for (slot, dim) in acc.iter_mut().zip(elem) {
        let term = dim.checked_mul(exponent)?;
        *slot = slot.checked_add(term)?;
    }
    Some(())
}

/// SI dimensions of an `IfcSIUnitName`.
pub(super) fn si_unit_dimensions(name: &str) -> Option<Dim> {
    let n = name.trim().trim_matches('.').to_ascii_uppercase();
    Some(match n.as_str() {
        "METRE" => [1, 0, 0, 0, 0, 0, 0],
        "SQUARE_METRE" => [2, 0, 0, 0, 0, 0, 0],
        "CUBIC_METRE" => [3, 0, 0, 0, 0, 0, 0],
        "GRAM" => [0, 1, 0, 0, 0, 0, 0],
        "SECOND" => [0, 0, 1, 0, 0, 0, 0],
        "AMPERE" => [0, 0, 0, 1, 0, 0, 0],
        "KELVIN" | "DEGREE_CELSIUS" => [0, 0, 0, 0, 1, 0, 0],
        "MOLE" => [0, 0, 0, 0, 0, 1, 0],
        "CANDELA" | "LUMEN" => [0, 0, 0, 0, 0, 0, 1],
        "RADIAN" | "STERADIAN" => [0, 0, 0, 0, 0, 0, 0],
        "HERTZ" | "BECQUEREL" => [0, 0, -1, 0, 0, 0, 0],
        "NEWTON" => [1, 1, -2, 0, 0, 0, 0],
        "PASCAL" => [-1, 1, -2, 0, 0, 0, 0],
        "JOULE" => [2, 1, -2, 0, 0, 0, 0],
        "WATT" => [2, 1, -3, 0, 0, 0, 0],
        "COULOMB" => [0, 0, 1, 1, 0, 0, 0],
        "VOLT" => [2, 1, -3, -1, 0, 0, 0],
        "FARAD" => [-2, -1, 4, 2, 0, 0, 0],
        "OHM" => [2, 1, -3, -2, 0, 0, 0],
        "SIEMENS" => [-2, -1, 3, 2, 0, 0, 0],
        "WEBER" => [2, 1, -2, -1, 0, 0, 0],
        "TESLA" => [0, 1, -2, -1, 0, 0, 0],
        "HENRY" => [2, 1, -2, -2, 0, 0, 0],
        "LUX" => [-2, 0, 0, 0, 0, 0, 1],
        "GRAY" | "SIEVERT" => [2, 0, -2, 0, 0, 0, 0],
        _ => return None,
    })
}

/// Whether `dims` agrees with a declared `IfcUnitEnum` / `IfcDerivedUnitEnum`.
pub(super) fn dimensions_match_kind(kind: &str, dims: Dim) -> bool {
    match kind {
        "USERDEFINED" => true,
        // IFC2x3/IFC4 use THERMALCONDUCTANCEUNIT for both W/(m·K) and W/(m²·K).
        "THERMALCONDUCTANCEUNIT" => dims == [1, 1, -3, 0, -1, 0, 0] || dims == [0, 1, -3, 0, -1, 0, 0],
        "MODULUSOFROTATIONALSUBGRADEREACTIONUNIT" => {
            dims == [1, 1, -2, 0, 0, 0, 0] || dims == [0, 1, -2, 0, 0, 0, 0]
        }
        "IONCONCENTRATIONUNIT" => dims == [-3, 1, 0, 0, 0, 0, 0] || dims == [-3, 0, 0, 0, 0, 1, 0],
        "MOISTUREDIFFUSIVITYUNIT" => dims == [2, 0, -1, 0, 0, 0, 0] || dims == [3, 0, -1, 0, 0, 0, 0],
        _ => expected_dimensions(kind).is_some_and(|expected| expected == dims),
    }
}

fn expected_dimensions(kind: &str) -> Option<Dim> {
    Some(match kind {
        "LENGTHUNIT" => [1, 0, 0, 0, 0, 0, 0],
        "AREAUNIT" => [2, 0, 0, 0, 0, 0, 0],
        "VOLUMEUNIT" | "SECTIONMODULUSUNIT" => [3, 0, 0, 0, 0, 0, 0],
        "MASSUNIT" => [0, 1, 0, 0, 0, 0, 0],
        "TIMEUNIT" | "VAPORPERMEABILITYUNIT" => [0, 0, 1, 0, 0, 0, 0],
        "ELECTRICCURRENTUNIT" => [0, 0, 0, 1, 0, 0, 0],
        "THERMODYNAMICTEMPERATUREUNIT" => [0, 0, 0, 0, 1, 0, 0],
        "AMOUNTOFSUBSTANCEUNIT" => [0, 0, 0, 0, 0, 1, 0],
        "LUMINOUSINTENSITYUNIT" | "LUMINOUSFLUXUNIT" => [0, 0, 0, 0, 0, 0, 1],
        "PLANEANGLEUNIT"
        | "SOLIDANGLEUNIT"
        | "COMPOUNDPLANEANGLEUNIT"
        | "LUMINOUSINTENSITYDISTRIBUTIONUNIT"
        | "PHUNIT"
        | "SOUNDPOWERLEVELUNIT"
        | "SOUNDPRESSURELEVELUNIT" => [0, 0, 0, 0, 0, 0, 0],
        "FREQUENCYUNIT"
        | "RADIOACTIVITYUNIT"
        | "ANGULARVELOCITYUNIT"
        | "INTEGERCOUNTRATEUNIT"
        | "ROTATIONALFREQUENCYUNIT" => [0, 0, -1, 0, 0, 0, 0],
        "FORCEUNIT" | "LINEARMOMENTUNIT" => [1, 1, -2, 0, 0, 0, 0],
        "PRESSUREUNIT"
        | "MODULUSOFELASTICITYUNIT"
        | "MODULUSOFLINEARSUBGRADEREACTIONUNIT"
        | "PLANARFORCEUNIT"
        | "SHEARMODULUSUNIT"
        | "SOUNDPRESSUREUNIT" => [-1, 1, -2, 0, 0, 0, 0],
        "ENERGYUNIT" | "TORQUEUNIT" | "ROTATIONALSTIFFNESSUNIT" => [2, 1, -2, 0, 0, 0, 0],
        "POWERUNIT" | "SOUNDPOWERUNIT" => [2, 1, -3, 0, 0, 0, 0],
        "ELECTRICCHARGEUNIT" => [0, 0, 1, 1, 0, 0, 0],
        "ELECTRICVOLTAGEUNIT" => [2, 1, -3, -1, 0, 0, 0],
        "ELECTRICCAPACITANCEUNIT" => [-2, -1, 4, 2, 0, 0, 0],
        "ELECTRICRESISTANCEUNIT" => [2, 1, -3, -2, 0, 0, 0],
        "ELECTRICCONDUCTANCEUNIT" => [-2, -1, 3, 2, 0, 0, 0],
        "MAGNETICFLUXUNIT" => [2, 1, -2, -1, 0, 0, 0],
        "MAGNETICFLUXDENSITYUNIT" => [0, 1, -2, -1, 0, 0, 0],
        "INDUCTANCEUNIT" => [2, 1, -2, -2, 0, 0, 0],
        "ILLUMINANCEUNIT" => [-2, 0, 0, 0, 0, 0, 1],
        "ABSORBEDDOSEUNIT" | "DOSEEQUIVALENTUNIT" | "HEATINGVALUEUNIT" => [2, 0, -2, 0, 0, 0, 0],
        "ACCELERATIONUNIT" => [1, 0, -2, 0, 0, 0, 0],
        "AREADENSITYUNIT" => [-2, 1, 0, 0, 0, 0, 0],
        "CURVATUREUNIT" => [-1, 0, 0, 0, 0, 0, 0],
        "DYNAMICVISCOSITYUNIT" => [-1, 1, -1, 0, 0, 0, 0],
        "HEATFLUXDENSITYUNIT" => [0, 1, -3, 0, 0, 0, 0],
        "ISOTHERMALMOISTURECAPACITYUNIT" => [3, -1, 0, 0, 0, 0, 0],
        "KINEMATICVISCOSITYUNIT" => [2, 0, -1, 0, 0, 0, 0],
        "LINEARFORCEUNIT" | "LINEARSTIFFNESSUNIT" => [0, 1, -2, 0, 0, 0, 0],
        "LINEARVELOCITYUNIT" => [1, 0, -1, 0, 0, 0, 0],
        "MASSDENSITYUNIT" => [-3, 1, 0, 0, 0, 0, 0],
        "MASSFLOWRATEUNIT" => [0, 1, -1, 0, 0, 0, 0],
        "MASSPERLENGTHUNIT" => [-1, 1, 0, 0, 0, 0, 0],
        "MODULUSOFSUBGRADEREACTIONUNIT" => [-2, 1, -2, 0, 0, 0, 0],
        "MOLECULARWEIGHTUNIT" => [0, 1, 0, 0, 0, -1, 0],
        "MOMENTOFINERTIAUNIT" => [4, 0, 0, 0, 0, 0, 0],
        "ROTATIONALMASSUNIT" => [2, 1, 0, 0, 0, 0, 0],
        "SECTIONAREAINTEGRALUNIT" | "SECTIONALAREAINTEGRALUNIT" => [5, 0, 0, 0, 0, 0, 0],
        "SPECIFICHEATCAPACITYUNIT" => [2, 0, -2, 0, -1, 0, 0],
        "TEMPERATUREGRADIENTUNIT" => [-1, 0, 0, 0, 1, 0, 0],
        "TEMPERATURERATEOFCHANGEUNIT" => [0, 0, -1, 0, 1, 0, 0],
        "THERMALADMITTANCEUNIT" | "THERMALTRANSMITTANCEUNIT" => [0, 1, -3, 0, -1, 0, 0],
        "THERMALEXPANSIONCOEFFICIENTUNIT" => [0, 0, 0, 0, -1, 0, 0],
        "THERMALRESISTANCEUNIT" => [0, -1, 3, 0, 1, 0, 0],
        "VOLUMETRICFLOWRATEUNIT" => [3, 0, -1, 0, 0, 0, 0],
        "WARPINGCONSTANTUNIT" => [6, 0, 0, 0, 0, 0, 0],
        "WARPINGMOMENTUNIT" => [3, 1, -2, 0, 0, 0, 0],
        _ => return None,
    })
}
