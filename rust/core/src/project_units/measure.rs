// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Canonical mapping from an IFC *measure* value type (e.g.
//! `IfcVolumetricFlowRateMeasure`) to the IFC *unit* type it is expressed in
//! (`VOLUMETRICFLOWRATEUNIT`) plus the IFC-canonical SI display symbol used when
//! the file does not declare that unit.
//!
//! This association is defined by the IFC specification convention
//! (`IfcXxxMeasure` <-> `XxxUnit`) and is **not** derivable from the EXPRESS
//! schema files, so it is authored here as the single source of truth. The
//! TypeScript viewer mirrors this table and both are pinned to the shared
//! parity vectors in `rust/core/tests/fixtures/unit_symbol_vectors.json`.

/// How a measure maps onto the file's declared units.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MeasureUnit {
    /// A named or derived unit-type token (matches `IfcUnitEnum` /
    /// `IfcDerivedUnitEnum`), with the IFC-canonical SI symbol shown when the
    /// file declares no unit for that type.
    Typed {
        /// Unit-type token, e.g. `"VOLUMETRICFLOWRATEUNIT"`, `"LENGTHUNIT"`.
        unit_type: &'static str,
        /// SI default symbol, e.g. `"m\u{00B3}/s"`, `"mm"` never appears here
        /// (prefixes are file-declared); base SI only.
        default_symbol: &'static str,
    },
    /// The value is a monetary amount; the symbol comes from `IfcMonetaryUnit`.
    Monetary,
    /// Dimensionless / unit-less (ratios, counts, descriptive, ...). No symbol.
    Dimensionless,
}

/// Sorted mapping of `(STRIPPED_UPPER_MEASURE_NAME, unit_type, default_symbol)`
/// covering length, SI named, and derived IFC measures. Strictly sorted so
/// [`measure_unit`] can binary-search it directly.
const TYPED_MEASURES: &[(&str, &str, &str)] = &[
    ("ABSORBEDDOSEMEASURE", "ABSORBEDDOSEUNIT", "Gy"),
    ("ACCELERATIONMEASURE", "ACCELERATIONUNIT", "m/s\u{00B2}"),
    ("AMOUNTOFSUBSTANCEMEASURE", "AMOUNTOFSUBSTANCEUNIT", "mol"),
    ("ANGULARVELOCITYMEASURE", "ANGULARVELOCITYUNIT", "rad/s"),
    ("AREADENSITYMEASURE", "AREADENSITYUNIT", "kg/m\u{00B2}"),
    ("AREAMEASURE", "AREAUNIT", "m\u{00B2}"),
    ("CURVATUREMEASURE", "CURVATUREUNIT", "1/m"),
    ("DOSEEQUIVALENTMEASURE", "DOSEEQUIVALENTUNIT", "Sv"),
    ("DYNAMICVISCOSITYMEASURE", "DYNAMICVISCOSITYUNIT", "Pa\u{00B7}s"),
    ("ELECTRICCAPACITANCEMEASURE", "ELECTRICCAPACITANCEUNIT", "F"),
    ("ELECTRICCHARGEMEASURE", "ELECTRICCHARGEUNIT", "C"),
    ("ELECTRICCONDUCTANCEMEASURE", "ELECTRICCONDUCTANCEUNIT", "S"),
    ("ELECTRICCURRENTMEASURE", "ELECTRICCURRENTUNIT", "A"),
    ("ELECTRICRESISTANCEMEASURE", "ELECTRICRESISTANCEUNIT", "\u{03A9}"),
    ("ELECTRICVOLTAGEMEASURE", "ELECTRICVOLTAGEUNIT", "V"),
    ("ENERGYMEASURE", "ENERGYUNIT", "J"),
    ("FORCEMEASURE", "FORCEUNIT", "N"),
    ("FREQUENCYMEASURE", "FREQUENCYUNIT", "Hz"),
    ("HEATFLUXDENSITYMEASURE", "HEATFLUXDENSITYUNIT", "W/m\u{00B2}"),
    ("HEATINGVALUEMEASURE", "HEATINGVALUEUNIT", "J/kg"),
    ("ILLUMINANCEMEASURE", "ILLUMINANCEUNIT", "lx"),
    ("INDUCTANCEMEASURE", "INDUCTANCEUNIT", "H"),
    ("INTEGERCOUNTRATEMEASURE", "INTEGERCOUNTRATEUNIT", "1/s"),
    ("IONCONCENTRATIONMEASURE", "IONCONCENTRATIONUNIT", "kg/m\u{00B3}"),
    ("ISOTHERMALMOISTURECAPACITYMEASURE", "ISOTHERMALMOISTURECAPACITYUNIT", "m\u{00B3}/kg"),
    ("KINEMATICVISCOSITYMEASURE", "KINEMATICVISCOSITYUNIT", "m\u{00B2}/s"),
    ("LENGTHMEASURE", "LENGTHUNIT", "m"),
    ("LINEARFORCEMEASURE", "LINEARFORCEUNIT", "N/m"),
    ("LINEARMOMENTMEASURE", "LINEARMOMENTUNIT", "N\u{00B7}m/m"),
    ("LINEARSTIFFNESSMEASURE", "LINEARSTIFFNESSUNIT", "N/m"),
    ("LINEARVELOCITYMEASURE", "LINEARVELOCITYUNIT", "m/s"),
    ("LUMINOUSFLUXMEASURE", "LUMINOUSFLUXUNIT", "lm"),
    ("LUMINOUSINTENSITYDISTRIBUTIONMEASURE", "LUMINOUSINTENSITYDISTRIBUTIONUNIT", "cd/lm"),
    ("LUMINOUSINTENSITYMEASURE", "LUMINOUSINTENSITYUNIT", "cd"),
    ("MAGNETICFLUXDENSITYMEASURE", "MAGNETICFLUXDENSITYUNIT", "T"),
    ("MAGNETICFLUXMEASURE", "MAGNETICFLUXUNIT", "Wb"),
    ("MASSDENSITYMEASURE", "MASSDENSITYUNIT", "kg/m\u{00B3}"),
    ("MASSFLOWRATEMEASURE", "MASSFLOWRATEUNIT", "kg/s"),
    ("MASSMEASURE", "MASSUNIT", "kg"),
    ("MASSPERLENGTHMEASURE", "MASSPERLENGTHUNIT", "kg/m"),
    ("MODULUSOFELASTICITYMEASURE", "MODULUSOFELASTICITYUNIT", "Pa"),
    ("MODULUSOFLINEARSUBGRADEREACTIONMEASURE", "MODULUSOFLINEARSUBGRADEREACTIONUNIT", "N/m\u{00B2}"),
    ("MODULUSOFROTATIONALSUBGRADEREACTIONMEASURE", "MODULUSOFROTATIONALSUBGRADEREACTIONUNIT", "N/rad"),
    ("MODULUSOFSUBGRADEREACTIONMEASURE", "MODULUSOFSUBGRADEREACTIONUNIT", "N/m\u{00B3}"),
    ("MOISTUREDIFFUSIVITYMEASURE", "MOISTUREDIFFUSIVITYUNIT", "m\u{00B2}/s"),
    ("MOLECULARWEIGHTMEASURE", "MOLECULARWEIGHTUNIT", "kg/mol"),
    ("MOMENTOFINERTIAMEASURE", "MOMENTOFINERTIAUNIT", "m\u{2074}"),
    ("NONNEGATIVELENGTHMEASURE", "LENGTHUNIT", "m"),
    ("PLANARFORCEMEASURE", "PLANARFORCEUNIT", "N/m\u{00B2}"),
    ("PLANEANGLEMEASURE", "PLANEANGLEUNIT", "rad"),
    ("POSITIVELENGTHMEASURE", "LENGTHUNIT", "m"),
    ("POSITIVEPLANEANGLEMEASURE", "PLANEANGLEUNIT", "rad"),
    ("POWERMEASURE", "POWERUNIT", "W"),
    ("PRESSUREMEASURE", "PRESSUREUNIT", "Pa"),
    ("RADIOACTIVITYMEASURE", "RADIOACTIVITYUNIT", "Bq"),
    ("ROTATIONALFREQUENCYMEASURE", "ROTATIONALFREQUENCYUNIT", "1/s"),
    ("ROTATIONALMASSMEASURE", "ROTATIONALMASSUNIT", "kg\u{00B7}m\u{00B2}"),
    ("ROTATIONALSTIFFNESSMEASURE", "ROTATIONALSTIFFNESSUNIT", "N\u{00B7}m/rad"),
    ("SECTIONALAREAINTEGRALMEASURE", "SECTIONAREAINTEGRALUNIT", "m\u{2075}"),
    ("SECTIONMODULUSMEASURE", "SECTIONMODULUSUNIT", "m\u{00B3}"),
    ("SHEARMODULUSMEASURE", "SHEARMODULUSUNIT", "Pa"),
    ("SOLIDANGLEMEASURE", "SOLIDANGLEUNIT", "sr"),
    ("SOUNDPOWERLEVELMEASURE", "SOUNDPOWERLEVELUNIT", "dB"),
    ("SOUNDPOWERMEASURE", "SOUNDPOWERUNIT", "W"),
    ("SOUNDPRESSURELEVELMEASURE", "SOUNDPRESSURELEVELUNIT", "dB"),
    ("SOUNDPRESSUREMEASURE", "SOUNDPRESSUREUNIT", "Pa"),
    ("SPECIFICHEATCAPACITYMEASURE", "SPECIFICHEATCAPACITYUNIT", "J/(kg\u{00B7}K)"),
    ("TEMPERATUREGRADIENTMEASURE", "TEMPERATUREGRADIENTUNIT", "K/m"),
    ("TEMPERATURERATEOFCHANGEMEASURE", "TEMPERATURERATEOFCHANGEUNIT", "K/s"),
    ("THERMALADMITTANCEMEASURE", "THERMALADMITTANCEUNIT", "W/(m\u{00B2}\u{00B7}K)"),
    ("THERMALCONDUCTIVITYMEASURE", "THERMALCONDUCTANCEUNIT", "W/(m\u{00B7}K)"),
    ("THERMALEXPANSIONCOEFFICIENTMEASURE", "THERMALEXPANSIONCOEFFICIENTUNIT", "1/K"),
    ("THERMALRESISTANCEMEASURE", "THERMALRESISTANCEUNIT", "m\u{00B2}\u{00B7}K/W"),
    ("THERMALTRANSMITTANCEMEASURE", "THERMALTRANSMITTANCEUNIT", "W/(m\u{00B2}\u{00B7}K)"),
    ("THERMODYNAMICTEMPERATUREMEASURE", "THERMODYNAMICTEMPERATUREUNIT", "K"),
    ("TIMEMEASURE", "TIMEUNIT", "s"),
    ("TORQUEMEASURE", "TORQUEUNIT", "N\u{00B7}m"),
    ("VAPORPERMEABILITYMEASURE", "VAPORPERMEABILITYUNIT", "kg/(s\u{00B7}m\u{00B7}Pa)"),
    ("VOLUMEMEASURE", "VOLUMEUNIT", "m\u{00B3}"),
    ("VOLUMETRICFLOWRATEMEASURE", "VOLUMETRICFLOWRATEUNIT", "m\u{00B3}/s"),
    ("WARPINGCONSTANTMEASURE", "WARPINGCONSTANTUNIT", "m\u{2076}"),
    ("WARPINGMOMENTMEASURE", "WARPINGMOMENTUNIT", "N\u{00B7}m\u{00B2}"),
];

/// Sorted measure names that carry no unit / display symbol.
const DIMENSIONLESS_MEASURES: &[&str] = &[
    "COMPOUNDPLANEANGLEMEASURE",
    "CONTEXTDEPENDENTMEASURE",
    "COUNTMEASURE",
    "CURVEMEASURE",
    "DERIVEDMEASURE",
    "DESCRIPTIVEMEASURE",
    "MEASURE",
    "NORMALISEDRATIOMEASURE",
    "NUMERICMEASURE",
    "PHMEASURE",
    "POSITIVERATIOMEASURE",
    "RATIOMEASURE",
];

const fn str_lt(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let min_len = if a.len() < b.len() { a.len() } else { b.len() };
    let mut i = 0;
    while i < min_len {
        if a[i] != b[i] {
            return a[i] < b[i];
        }
        i += 1;
    }
    a.len() < b.len()
}

const _: () = {
    let mut i = 1;
    while i < TYPED_MEASURES.len() {
        assert!(str_lt(TYPED_MEASURES[i - 1].0, TYPED_MEASURES[i].0));
        i += 1;
    }
    let mut j = 1;
    while j < DIMENSIONLESS_MEASURES.len() {
        assert!(str_lt(DIMENSIONLESS_MEASURES[j - 1], DIMENSIONLESS_MEASURES[j]));
        j += 1;
    }
};

/// Resolve a measure value type name (case-insensitive, with or without the
/// leading `IFC`) to its unit mapping. Returns `None` for value types that are
/// not measures (labels, identifiers, booleans, ...).
pub fn measure_unit(measure_type: &str) -> Option<MeasureUnit> {
    // Normalise: uppercase, strip a leading "IFC" so callers can pass either
    // "IFCAREAMEASURE" or "AreaMeasure".
    let up = measure_type.trim().to_ascii_uppercase();
    let key = up.strip_prefix("IFC").unwrap_or(&up);
    if key == "MONETARYMEASURE" {
        return Some(MeasureUnit::Monetary);
    }
    if let Ok(idx) = TYPED_MEASURES.binary_search_by_key(&key, |&(name, _, _)| name) {
        let &(_, unit_type, default_symbol) = &TYPED_MEASURES[idx];
        return Some(MeasureUnit::Typed { unit_type, default_symbol });
    }
    if DIMENSIONLESS_MEASURES.binary_search(&key).is_ok() {
        return Some(MeasureUnit::Dimensionless);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn issue_1573_flow_rate_maps_to_derived_unit() {
        assert_eq!(
            measure_unit("IFCVOLUMETRICFLOWRATEMEASURE"),
            Some(MeasureUnit::Typed {
                unit_type: "VOLUMETRICFLOWRATEUNIT",
                default_symbol: "m\u{00B3}/s",
            })
        );
    }

    #[test]
    fn accepts_prefixed_or_bare_names_case_insensitively() {
        let a = measure_unit("IfcAreaMeasure");
        let b = measure_unit("AREAMEASURE");
        assert_eq!(a, b);
        assert_eq!(
            a,
            Some(MeasureUnit::Typed { unit_type: "AREAUNIT", default_symbol: "m\u{00B2}" })
        );
    }

    #[test]
    fn length_family_shares_length_unit() {
        for m in ["IFCLENGTHMEASURE", "IFCPOSITIVELENGTHMEASURE", "IFCNONNEGATIVELENGTHMEASURE"] {
            assert_eq!(
                measure_unit(m),
                Some(MeasureUnit::Typed { unit_type: "LENGTHUNIT", default_symbol: "m" })
            );
        }
    }

    #[test]
    fn ratios_and_counts_are_dimensionless() {
        for m in ["IFCRATIOMEASURE", "IFCCOUNTMEASURE", "IFCNORMALISEDRATIOMEASURE"] {
            assert_eq!(measure_unit(m), Some(MeasureUnit::Dimensionless));
        }
    }

    #[test]
    fn non_measures_return_none() {
        assert_eq!(measure_unit("IFCLABEL"), None);
        assert_eq!(measure_unit("IFCBOOLEAN"), None);
        assert_eq!(measure_unit("IFCIDENTIFIER"), None);
    }

    #[test]
    fn monetary_is_flagged() {
        assert_eq!(measure_unit("IFCMONETARYMEASURE"), Some(MeasureUnit::Monetary));
    }
}
