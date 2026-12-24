// SPDX-License-Identifier: MPL-2.0
//! What a replayed quantity record says about its unit, also on a file it was not recorded for (#14673).

use super::*;

/// A quantity the file states in `unit`; `Some(None)` is a unit without a readable name.
fn stated(ty: u8, unit: Option<Option<(&str, f64)>>) -> Quantity {
    let own = unit.map(|unit| OwnUnit(unit.map(|(symbol, scale)| (symbol.to_string(), scale))));
    Quantity { name: "Q".to_string(), ty, value: 1.0, unit: None, own }
}

fn settle(request: UnitRequest<'_>, own: Option<&Quantity>, ty: u8) -> Result<(Option<String>, bool), String> {
    request.settle(own, ty, (Some("before".to_string()), false), &|| "\"Qto.Q\" of #1".to_string())
}

fn recorded(symbol: Option<&str>, si_scale: Option<f64>, unused: bool, named: bool) -> UnitRequest<'_> {
    UnitRequest::Recorded(Recorded { unused, symbol, si_scale, named })
}

#[test]
fn a_record_without_a_unit_keeps_what_the_edits_said() {
    assert_eq!(settle(UnitRequest::Same, None, qty::LENGTH), Ok((Some("before".to_string()), false)));
    assert_eq!(settle(UnitRequest::Removed, None, qty::LENGTH), Ok((None, true)));
    assert_eq!(settle(UnitRequest::Named("ft"), None, qty::LENGTH), Ok((Some("ft".to_string()), false)));
}

#[test]
fn the_unit_of_the_file_stays_the_record_of_the_file() {
    let own = stated(qty::LENGTH, Some(Some(("ft", 0.3048006))));
    assert_eq!(settle(recorded(Some("ft"), Some(0.3048006), false, false), Some(&own), qty::LENGTH), Ok((None, false)));
    let nameless = stated(qty::LENGTH, Some(None));
    assert_eq!(settle(recorded(None, None, false, false), Some(&nameless), qty::LENGTH), Ok((None, false)));
    // The quantity has a kind that does not use it, so it is written without.
    assert_eq!(settle(recorded(None, None, true, false), Some(&own), qty::AREA), Ok((None, false)));
}

#[test]
fn a_unit_of_another_size_in_this_file_is_refused() {
    let own = stated(qty::LENGTH, Some(Some(("ft", 0.3048006))));
    let refusal = settle(recorded(Some("ft"), Some(0.3048), false, false), Some(&own), qty::LENGTH).unwrap_err();
    assert_eq!(refusal, "Cannot restore the unit of quantity \"Qto.Q\" of #1: the recorded \"ft\" is 0.3048 in SI units, and it would have another size in this file.");
    // Without a unit there, the symbol means the usual foot.
    assert_eq!(settle(recorded(Some("ft"), Some(0.3048), false, false), None, qty::LENGTH), Ok((Some("ft".to_string()), false)));
    assert!(settle(recorded(Some("span"), Some(0.2286), false, false), None, qty::LENGTH).is_err(), "nobody knows its size");
    let refusal = settle(recorded(None, None, false, false), None, qty::LENGTH).unwrap_err();
    assert!(refusal.contains("the record has no symbol for it"), "{refusal}");
}

#[test]
fn of_two_members_with_one_name_no_unit_is_chosen() {
    let record = |line: &str| super::super::extract::extract_entity(line).map(|(_, class, attrs)| (class, attrs)).expect("a record");
    let members = [record("#1=IFCQUANTITYLENGTH('Q',$,#7,1.,$);"), record("#2=IFCQUANTITYLENGTH('Q',$,#8,2.,$);"), record("#3=IFCQUANTITYLENGTH('One',$,#7,1.,$);")];
    let units = SourceUnits::of(members.iter());
    assert!(matches!(units.kept(&stated(qty::LENGTH, None), None), KeptUnit::None));
    let one = Quantity { name: "One".to_string(), ..stated(qty::LENGTH, None) };
    assert!(matches!(units.kept(&one, None), KeptUnit::Keep(7)));
    let other = Quantity { ty: qty::AREA, ..one };
    assert!(matches!(units.kept(&other, None), KeptUnit::None));
    assert!(matches!(units.kept(&other, Some(&QuantMut::set(&other, false))), KeptUnit::Dropped(Some(7))));
    assert!(matches!(units.kept(&other, Some(&QuantMut::set(&other, true))), KeptUnit::None));
}
