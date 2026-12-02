// SPDX-License-Identifier: MPL-2.0
//! The CRS spellings [`super`] reads beyond an EPSG identifier: UTM zones
//! and datums, EPSG CRS names, and the top-level code of a WKT definition.

use super::{positive, words, Note};

pub(super) fn is_utm(projection: &str) -> bool {
    words(&utm_spelled_short(projection)).any(|w| w == "utm")
}

/// The text, lower case, with `Universal Transverse Mercator` as `utm`.
fn utm_spelled_short(text: &str) -> String {
    text.to_ascii_lowercase().replace("universal transverse mercator", "utm")
}

/// `32N`, `32 N`, `Zone 32N`, `UTM zone 32 north`, `60 south`, and the same
/// after `Universal Transverse Mercator`: the zone and whether it is
/// northern. A lone `S` is not read: it is also the MGRS latitude band
/// 32-40°N (`33S` is southern Italy), so the south must be spelled out. `N` is northern either way. Other band letters (`32U`) and a
/// missing hemisphere are not a zone here.
pub(super) fn utm_zone(text: &str) -> Option<(u32, bool)> {
    // One unsigned zone number, then the hemisphere joined to it or as the
    // next word: `3.2N` is not zone 32, and `-32N` is no zone at all (the
    // word split would drop its sign).
    if signed_number(text) {
        return None;
    }
    let text = utm_spelled_short(text);
    let tokens: Vec<String> = words(&text).filter(|w| w != "utm" && w != "zone").collect();
    let (number, hemisphere) = match &tokens[..] {
        [joined] => joined.split_at(joined.find(|c: char| !c.is_ascii_digit()).unwrap_or(joined.len())),
        [number, hemisphere] if number.bytes().all(|b| b.is_ascii_digit()) => (number.as_str(), hemisphere.as_str()),
        _ => return None,
    };
    let zone: u32 = number.parse().ok().filter(|z| (1..=60).contains(z))?;
    match hemisphere {
        "n" | "north" => Some((zone, true)),
        "south" => Some((zone, false)),
        _ => None,
    }
}

/// Whether the first number in `text` carries a sign: a `-`, `+`, `−` or
/// `–` that starts a word (`-32N`, `- 32N`, `zone −32N`), not one that joins
/// two (`UTM-32N`).
fn signed_number(text: &str) -> bool {
    let Some(digit) = text.find(|c: char| c.is_ascii_digit()) else { return false };
    let mut before = text[..digit].trim_end().chars().rev();
    matches!(before.next(), Some('-' | '+' | '\u{2212}' | '\u{2013}')) && !before.next().is_some_and(char::is_alphanumeric)
}

/// The datums whose UTM CRSs EPSG numbers in one block.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Datum {
    Wgs84,
    Etrs89,
    Nad83,
}

impl Datum {
    /// The datum a name or code unambiguously means. A realization such as
    /// `NAD83(2011)` or `ETRS89-ITA` is a different datum and is not matched.
    pub(super) fn parse(text: &str) -> Option<Self> {
        let key: String = text.chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_ascii_uppercase();
        match key.as_str() {
            // EPSG datum names, and the geographic CRS / datum codes
            // (4326/6326, 4258/6258, 4269/6269) some tools write instead.
            "WGS84" | "WGS1984" | "WORLDGEODETICSYSTEM1984" | "EPSG4326" | "EPSG6326" => Some(Self::Wgs84),
            "ETRS89" | "ETRS1989" | "EUROPEANTERRESTRIALREFERENCESYSTEM1989" | "EPSG4258" | "EPSG6258" => Some(Self::Etrs89),
            "NAD83" | "NAD1983" | "NORTHAMERICANDATUM1983" | "EPSG4269" | "EPSG6269" => Some(Self::Nad83),
            _ => None,
        }
    }

    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Wgs84 => "WGS 84",
            Self::Etrs89 => "ETRS89",
            Self::Nad83 => "NAD83",
        }
    }

    /// The EPSG geographic CRS of the datum: the base CRS of its UTM CRSs.
    #[cfg(feature = "parquet-bos")]
    pub(crate) fn geographic_code(self) -> u32 {
        match self {
            Self::Wgs84 => 4326,
            Self::Etrs89 => 4258,
            Self::Nad83 => 4269,
        }
    }

    /// The datum, zone and hemisphere (north) of a UTM CRS [`Self::utm`]
    /// numbers; `None` for any other code.
    #[cfg(feature = "parquet-bos")]
    pub(crate) fn of_utm(code: u32) -> Option<(Self, u32, bool)> {
        Self::utm_codes().find(|&(.., c)| c == code).map(|(datum, zone, north, _)| (datum, zone, north))
    }

    /// Every UTM CRS [`Self::utm`] numbers: datum, zone, north, code.
    #[cfg(feature = "parquet-bos")]
    pub(crate) fn utm_codes() -> impl Iterator<Item = (Self, u32, bool, u32)> {
        [Self::Wgs84, Self::Etrs89, Self::Nad83].into_iter().flat_map(|datum| {
            (1..=60).flat_map(move |zone| {
                [true, false].into_iter().filter_map(move |north| Some((datum, zone, north, datum.utm(zone, north)?)))
            })
        })
    }

    /// EPSG `<datum> / UTM zone <n><N|S>`, as numbered in the EPSG dataset
    /// (12.054, the one `packages/data` indexes): WGS 84 32601-32660 (N) and
    /// 32701-32760 (S), ETRS89 25828-25837 (zones 28N-37N), NAD83
    /// 26901-26923 (zones 1N-23N) plus 9712 (24N), 3372 (59N) and 3373 (60N),
    /// the NAD83 UTM CRSs outside that block. Otherwise there is no code.
    pub(crate) fn utm(self, zone: u32, north: bool) -> Option<u32> {
        match (self, north) {
            (Self::Wgs84, true) => Some(32600 + zone),
            (Self::Wgs84, false) => Some(32700 + zone),
            (Self::Etrs89, true) if (28..=37).contains(&zone) => Some(25800 + zone),
            (Self::Nad83, true) if (1..=23).contains(&zone) => Some(26900 + zone),
            (Self::Nad83, true) => match zone {
                24 => Some(9712),
                59 => Some(3372),
                60 => Some(3373),
                _ => None,
            },
            _ => None,
        }
    }
}

/// EPSG CRS names and aliases (EPSG dataset 12.054, as indexed in
/// `packages/data/src/generated/epsg-index.generated.ts`), matched whole,
/// ignoring case and repeated spaces. Deliberately short: a name absent here
/// stays unresolved rather than looked up by similarity.
pub(crate) const EPSG_NAMES: &[(&str, u32)] = &[
    ("CH1903+ / LV95", 2056),                                   // EPSG:2056 name
    ("LV95", 2056),                                             // EPSG:2056 alias
    ("CH1903 / LV03", 21781),                                   // EPSG:21781 name
    ("LV03", 21781),                                            // EPSG:21781 alias
    ("Amersfoort / RD New", 28992),                             // EPSG:28992 alias
    ("OSGB36 / British National Grid", 27700),                  // EPSG:27700 name
    ("OSGB 1936 / British National Grid", 27700),               // EPSG:27700 alias
    ("NAD83 / North Carolina", 32119),                          // EPSG:32119 name
    ("NAD83 / North Carolina (m)", 32119),                      // EPSG:32119 alias
    ("WGS 84 / Pseudo-Mercator", 3857),                         // EPSG:3857 name
    ("NZGD2000 / New Zealand Transverse Mercator 2000", 2193),  // EPSG:2193 name
];

/// A name with its whitespace runs as one space, lower case: how
/// [`EPSG_NAMES`] are matched.
pub(super) fn normal(name: &str) -> String {
    name.split_whitespace().collect::<Vec<_>>().join(" ").to_ascii_lowercase()
}

/// The code of an EPSG CRS name: one in [`EPSG_NAMES`], or
/// `<WGS 84|ETRS89|NAD83> / UTM zone <n><N|S>` exactly.
pub(super) fn named_code(name: &str) -> Option<u32> {
    let normal = normal(name);
    if let Some((_, code)) = EPSG_NAMES.iter().find(|(n, _)| n.eq_ignore_ascii_case(&normal)) {
        return Some(*code);
    }
    let (datum, projection) = normal.split_once(" / ")?;
    let datum = match datum {
        "wgs 84" => Datum::Wgs84,
        "etrs89" => Datum::Etrs89,
        "nad83" => Datum::Nad83,
        _ => return None,
    };
    let zone = projection.strip_prefix("utm zone ")?;
    let hemisphere = zone.chars().last()?;
    let zone = positive(&zone[..zone.len() - hemisphere.len_utf8()]).filter(|z| (1..=60).contains(z))?;
    match hemisphere {
        'n' => datum.utm(zone, true),
        's' => datum.utm(zone, false),
        _ => None,
    }
}

/// The EPSG code a WKT CRS gives itself: the `ID["EPSG",n]` (WKT2) or
/// `AUTHORITY["EPSG","n"]` (WKT1) at its top level, not one of a nested datum
/// or projection. `Ok(None)` when it has none; a compound or non-projected
/// CRS is refused, since its own code is not a projected CRS. The same code
/// given twice (`ID["EPSG",2056]` and `ID["EPSG",2056,9]`) is one code;
/// different codes are refused.
pub(super) fn wkt_code(wkt: &str) -> Result<Option<u32>, Note<'static>> {
    let open = wkt.find(['[', '(']).ok_or(Note::WktNotWkt)?;
    let keyword = wkt[..open].trim().to_ascii_uppercase();
    if !matches!(keyword.as_str(), "PROJCRS" | "PROJECTEDCRS" | "PROJCS") {
        return Err(Note::WktNotProjected(keyword));
    }
    let mut codes = Vec::new();
    let (mut depth, mut quoted, mut word_start) = (0usize, false, 0usize);
    for (i, c) in wkt.char_indices() {
        match c {
            '"' => quoted = !quoted,
            _ if quoted => {}
            '[' | '(' => {
                depth += 1;
                let word = wkt[word_start..i].trim().to_ascii_uppercase();
                if depth == 2 && (word == "ID" || word == "AUTHORITY") {
                    codes.extend(authority_code(&wkt[i + 1..]));
                }
            }
            ']' | ')' => {
                depth = depth.saturating_sub(1);
                // The first top-level CRS ends here; a second one after it
                // (a VERTCRS beside the PROJCRS) is not this CRS.
                if depth == 0 {
                    break;
                }
            }
            _ => {}
        }
        if !quoted && matches!(c, '[' | '(' | ']' | ')' | ',') {
            word_start = i + c.len_utf8();
        }
    }
    codes.dedup();
    match codes[..] {
        [] => Ok(None),
        [code] => Ok(Some(code)),
        _ => Err(Note::WktSeveral),
    }
}

/// `"EPSG",2056]` / `"EPSG","2056"]` → 2056.
fn authority_code(args: &str) -> Option<u32> {
    let mut parts = args.split([',', ']', ')']).map(|p| p.trim().trim_matches('"').trim());
    let authority = parts.next()?;
    authority.eq_ignore_ascii_case("EPSG").then(|| positive(parts.next()?)).flatten()
}

#[cfg(test)]
#[path = "crs_epsg_index_tests.rs"]
mod index_tests;
