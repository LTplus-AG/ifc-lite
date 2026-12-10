// SPDX-License-Identifier: MPL-2.0
//! Conversion between IFC2X3 IfcTimeMeasure and IFC4 IfcDuration.

use ifc_lite_core::parser::parse_step_real;
use num_bigint::BigUint;

pub(super) fn decimal_seconds(token: &str) -> Option<String> {
    parse_step_real(token.as_bytes())?.is_finite().then_some(())?;
    let negative = token.starts_with('-');
    let token = token.strip_prefix(['-', '+']).unwrap_or(token);
    let (mantissa, power) = token.split_once(['e', 'E']).unwrap_or((token, "0"));
    let power = power.parse::<i32>().ok().filter(|p| (-324..=324).contains(p))?;
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let mut digits = format!("{whole}{fraction}");
    let point = whole.len().saturating_add_signed(power as isize);
    let padding = (power as isize).unsigned_abs().saturating_sub(whole.len());
    if power < 0 && padding > 0 {
        digits = format!("{}{digits}", "0".repeat(padding));
    }
    if point > digits.len() {
        digits.push_str(&"0".repeat(point - digits.len()));
    }
    let (whole, fraction) = digits.split_at(point);
    let whole = whole.trim_start_matches('0');
    let whole = if whole.is_empty() { "0" } else { whole };
    let fraction = fraction.trim_end_matches('0');
    let sign = if negative && (whole != "0" || !fraction.is_empty()) { "-" } else { "" };
    let radix = if fraction.is_empty() { "" } else { "." };
    Some(format!("{sign}{whole}{radix}{fraction}"))
}

fn decimal_product(decimal: &str, scale: f64) -> Option<String> {
    if !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    // Use the resolved TIMEUNIT's decimal representation before multiplying.
    let factor = decimal_seconds(&crate::step_log::format_step_real(scale))?;
    let (sign, value) = decimal.strip_prefix('-').map_or(("", decimal), |value| ("-", value));
    let (whole, fraction) = value.split_once('.').unwrap_or((value, ""));
    let (scale_whole, scale_fraction) = factor.split_once('.').unwrap_or((&factor, ""));
    let product = BigUint::parse_bytes(format!("{whole}{fraction}").as_bytes(), 10)?
        * BigUint::parse_bytes(format!("{scale_whole}{scale_fraction}").as_bytes(), 10)?;
    let precision = fraction.len() + scale_fraction.len();
    let digits = format!("{product:0>width$}", width = precision + 1);
    let (whole, fraction) = digits.split_at(digits.len() - precision);
    decimal_seconds(&format!("{sign}{whole}.{fraction}"))
}

pub(super) fn from_seconds(token: &str) -> Option<String> {
    from_scaled_seconds(token, 1.0)
}

pub(super) fn from_scaled_seconds(token: &str, scale: f64) -> Option<String> {
    let seconds = decimal_seconds(token)?;
    let decimal = if scale == 1.0 { seconds } else { decimal_product(&seconds, scale)? };
    let (sign, decimal) = decimal.strip_prefix('-').map_or(("", decimal.as_str()), |n| ("-", n));
    Some(format!("'{sign}PT{decimal}S'"))
}

fn digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit())
}

fn clock_parts<'a>(mut time: &'a str, parts: &mut Vec<(&'a str, u32)>) -> Option<()> {
    if time.is_empty() {
        return None;
    }
    for (unit, scale) in [('H', 3600), ('M', 60), ('S', 1)] {
        if let Some((value, rest)) = time.split_once(unit) {
            parts.push((value, scale));
            time = rest;
        }
    }
    time.is_empty().then_some(())
}

pub(super) fn to_seconds(token: &str) -> Option<String> {
    let text = token.strip_prefix('\'')?.strip_suffix('\'')?;
    let (negative, text) = text.strip_prefix('-').map_or((false, text), |rest| (true, rest));
    let text = text.strip_prefix('P')?;
    let mut parts = Vec::with_capacity(4);
    if let Some(weeks) = text.strip_suffix('W') {
        parts.push((weeks, 604800));
    } else {
        let (date, time) = text.split_once('T').map_or((text, None), |(d, t)| (d, Some(t)));
        if !date.is_empty() {
            parts.push((date.strip_suffix('D')?, 86400));
        }
        if let Some(time) = time {
            clock_parts(time, &mut parts)?;
        }
    }
    // Only the last supplied component can have a fractional part.
    let precision = parts.last()?.0.split_once('.').map_or(0, |(_, fraction)| fraction.len());
    let mut total = BigUint::default();
    for (index, &(value, scale)) in parts.iter().enumerate() {
        let (whole, fraction) = match value.split_once('.') {
            Some((whole, fraction)) if index + 1 == parts.len() && digits(fraction) => (whole, fraction),
            Some(_) => return None,
            None => (value, ""),
        };
        if !digits(whole) {
            return None;
        }
        let coefficient = BigUint::parse_bytes(format!("{whole}{fraction}").as_bytes(), 10)?;
        total += coefficient * scale * BigUint::from(10u8).pow(u32::try_from(precision - fraction.len()).ok()?);
    }
    let sign = if negative && total != BigUint::default() { "-" } else { "" };
    let decimal = format!("{:0>width$}", total, width = precision + 1);
    let (whole, fraction) = decimal.split_at(decimal.len() - precision);
    let seconds = format!("{sign}{whole}.{}", fraction.trim_end_matches('0'));
    parse_step_real(seconds.as_bytes())?.is_finite().then_some(seconds)
}
