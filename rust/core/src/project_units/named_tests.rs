// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The cases of `packages/parser/src/named-units.test.ts`.

use super::*;

const SURVEY: f64 = 1200.0 / 3937.0;

fn file_unit(id: u32, unit_type: Option<&str>, symbol: &str, si_scale: f64) -> FileUnit {
    FileUnit { id, unit_type: unit_type.map(str::to_string), symbol: symbol.to_string(), si_scale, si_offset: None }
}

#[test]
fn reads_symbols_and_names() {
    for (name, asked, unit_type, scale) in [
        ("mm", None, "LENGTHUNIT", 1e-3),
        ("Mm", None, "LENGTHUNIT", 1e6),
        ("MILLIMETRES", None, "LENGTHUNIT", 1e-3),
        ("\u{00B5}m", None, "LENGTHUNIT", 1e-6),
        ("\u{03BC}m", None, "LENGTHUNIT", 1e-6),
        ("kilometer", None, "LENGTHUNIT", 1000.0),
        ("foot (US survey)", None, "LENGTHUNIT", SURVEY),
        ("US survey feet", None, "LENGTHUNIT", SURVEY),
        ("ftUS", None, "LENGTHUNIT", SURVEY),
        ("ft-us", None, "LENGTHUNIT", SURVEY),
        ("U.S. SURVEY FOOT", None, "LENGTHUNIT", SURVEY),
        ("milli-metre", None, "LENGTHUNIT", 1e-3),
        ("SQUARE MILLIMETRES", None, "AREAUNIT", 1e-6),
        ("SQUAREMETRE", None, "AREAUNIT", 1.0),
        ("ft\u{00B2}", None, "AREAUNIT", 0.09290304),
        ("pound-force", None, "FORCEUNIT", 4.4482216152605),
        ("bars", None, "PRESSUREUNIT", 1e5),
        ("Feet", None, "LENGTHUNIT", 0.3048),
        ("m^2", None, "AREAUNIT", 1.0),
        ("mm2", None, "AREAUNIT", 1e-6),
        ("MILLISQUARE_METRE", None, "AREAUNIT", 1e-6),
        ("cubic centimetre", None, "VOLUMEUNIT", 1e-6),
        ("liter", None, "VOLUMEUNIT", 1e-3),
        ("kg", None, "MASSUNIT", 1.0),
        ("T", None, "MAGNETICFLUXDENSITYUNIT", 1.0),
        ("t", None, "MASSUNIT", 1000.0),
        ("min", Some("TIMEUNIT"), "TIMEUNIT", 60.0),
        ("\u{00B0}C", None, "THERMODYNAMICTEMPERATUREUNIT", 1.0),
    ] {
        let unit = standard_unit(name, asked).unwrap_or_else(|| panic!("{name} is a unit"));
        assert_eq!(unit.unit_type, unit_type, "{name}");
        assert!((unit.si_scale / scale - 1.0).abs() < 1e-12, "{name}: {}", unit.si_scale);
    }
}

#[test]
fn knows_no_other_name() {
    for (name, asked) in [
        ("", None),
        ("   ", None),
        ("furlong", None),
        ("FOOTCANDLE", None),
        ("SURVEY FOOT", None),
        ("METRE", Some("AREAUNIT")),
        ("m\u{00B2}", Some("LENGTHUNIT")),
        ("mm", Some("MASSUNIT")),
        ("MM", None),
        ("ls", None),
        ("US survey foot/s", None),
    ] {
        assert_eq!(standard_unit(name, asked), None, "{name:?} for {asked:?}");
    }
}

#[test]
fn a_unit_made_of_several_is_none_of_them() {
    let names = [
        "m", "mm", "l", "L", "in", "ft", "h", "d", "bar", "psi", "kip", "gon", "deg", "lb", "Btu", "min", "inch", "foot",
        "mile", "day", "pound", "metre", "litre", "second", "square metre",
    ];
    for name in names {
        for sign in ["/", "\u{00B7}", "*", ".", "-", " ", "^", "_", " / ", "\u{22C5}", "\u{00B2}/", "/ "] {
            for part in ["s", "S", "in", "m\u{00B2}", "s\u{00B2}", "1"] {
                let text = format!("{name}{sign}{part}");
                assert_eq!(standard_unit(&text, None), None, "{text}");
            }
        }
    }
    let litre = file_unit(7, Some("VOLUMEUNIT"), "L", 1e-3);
    let rate = file_unit(8, Some("VOLUMETRICFLOWRATEUNIT"), "L/s", 1e-3);
    assert_eq!(find_file_unit(std::slice::from_ref(&litre), "l/s", UnitNeed::Any, None), FoundUnit::None);
    assert_eq!(find_file_unit(&[litre, rate.clone()], "L/s", UnitNeed::Any, None), FoundUnit::One(&rate));
}

#[test]
fn every_standard_unit_reads_back_under_its_own_names() {
    for (unit_type, name) in SI_UNITS {
        assert_eq!(si_unit_type(name), Some(unit_type));
        for prefix in std::iter::once("").chain(SI_PREFIXES.iter().map(|row| row.name)) {
            let unit = standard_unit(&format!("{prefix}{name}"), Some(unit_type)).expect(name);
            assert_eq!((unit.si_prefix.unwrap_or(""), unit.si_name, unit.conversion), (prefix, name, None));
        }
    }
    for (unit_type, name, factor, _, si_name, _) in CONVERSION_UNITS {
        let unit = standard_unit(name, Some(unit_type)).expect(name);
        assert_eq!((unit.conversion, unit.si_name), (Some((name, factor)), si_name));
        assert_eq!(standard_unit(&unit.symbol, Some(unit_type)), Some(unit), "{name} by its symbol");
    }
}

#[test]
fn finds_a_file_unit_by_symbol_or_standard_name() {
    let metre = file_unit(1, Some("LENGTHUNIT"), "m", 1.0);
    let units = [metre.clone(), FileUnit { id: 9, ..metre.clone() }];
    let length = UnitNeed::Typed("LENGTHUNIT");
    assert_eq!(find_file_unit(&units, "m", length, None), FoundUnit::One(&metre), "the first of two equal ones");
    assert_eq!(find_file_unit(&units, "METERS", UnitNeed::Any, None), FoundUnit::One(&metre));
    for (name, need) in [("m", UnitNeed::Typed("AREAUNIT")), ("mm", UnitNeed::Any), ("", UnitNeed::Any)] {
        assert_eq!(find_file_unit(&units, name, need, None), FoundUnit::None, "{name}");
    }
    let spans = [file_unit(5, Some("LENGTHUNIT"), "SPAN", 0.2286), file_unit(6, Some("LENGTHUNIT"), "SPAN", 0.23)];
    assert_eq!(find_file_unit(&spans, "SPAN", length, None), FoundUnit::Ambiguous);
    assert_eq!(find_file_unit(&spans, "SPAN", length, Some(0.23)), FoundUnit::One(&spans[1]));
}

#[test]
fn a_standard_name_means_the_standard_unit() {
    let survey = file_unit(4, Some("LENGTHUNIT"), "ft", SURVEY);
    let foot = file_unit(3, Some("LENGTHUNIT"), "ft", 0.3048);
    let units = [survey.clone(), foot.clone()];
    for name in ["ft", "FOOT", "feet"] {
        assert_eq!(find_file_unit(&units, name, UnitNeed::Any, None), FoundUnit::One(&foot), "{name}");
        assert_eq!(find_file_unit(&units[..1], name, UnitNeed::Typed("LENGTHUNIT"), None), FoundUnit::None, "{name}");
        assert!(!unit_name_states_scale(name, SURVEY, None));
        assert!(unit_name_states_scale(name, 0.3048 * (1.0 + 5e-8), None));
    }
    assert!(unit_name_states_scale("SPAN", 0.2286, None));
    assert_eq!(find_file_unit(&units, "ft", UnitNeed::Any, Some(SURVEY)), FoundUnit::One(&survey));
}

#[test]
fn a_kelvin_is_no_degree_celsius() {
    let kelvin = file_unit(1, Some("THERMODYNAMICTEMPERATUREUNIT"), "K", 1.0);
    let units = [kelvin.clone()];
    assert_eq!(find_file_unit(&units, "\u{00B0}C", UnitNeed::Any, None), FoundUnit::None);
    assert_eq!(find_file_unit(&units, "KELVIN", UnitNeed::Any, None), FoundUnit::One(&kelvin));
}

#[test]
fn money_is_only_money_and_two_currencies_are_not_one() {
    let yen = file_unit(2, None, "\u{00A5}", 1.0);
    let units = [yen.clone(), FileUnit { id: 5, ..yen.clone() }];
    assert_eq!(find_file_unit(&units[..1], "\u{00A5}", UnitNeed::Money, None), FoundUnit::One(&yen));
    assert_eq!(find_file_unit(&units[..1], "\u{00A5}", UnitNeed::Typed("LENGTHUNIT"), None), FoundUnit::None);
    assert_eq!(find_file_unit(&units, "\u{00A5}", UnitNeed::Money, None), FoundUnit::Ambiguous);
}
