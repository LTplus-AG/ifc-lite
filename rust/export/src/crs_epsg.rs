// SPDX-License-Identifier: MPL-2.0
//! The EPSG code an `IfcProjectedCRS` declares, for every exporter that
//! writes one (CityJSON `referenceSystem`, the GeoParquet footprints' CRS,
//! LandXML `epsgCode`).
//!
//! Authoring tools spell the code in many places: `Name` as `EPSG:2056`, an
//! OGC URN or URL; `MapProjection 'EPSG'` with the code in `MapZone` (Bentley
//! OpenRoads writes `Name 'NC83'` that way); a UTM projection, zone and datum;
//! an EPSG CRS name; or an IFC4X3 `IfcWellKnownText`. Each place that states a
//! code is read on its own; a Description or MapZone counts only when its
//! value is an identifier, not a remark that mentions one. A code the Name spells (`EPSG:2056`, a URN or
//! URL) wins, and every other place stating another code is reported in
//! `Epsg::overruled`. Without one, they must agree: two different codes leave
//! the CRS unresolved with both named, never one picked. Nothing is guessed
//! from a label such as `NC83` that is not itself an EPSG name.

/// The CRS attributes the code is read from, trimmed, blank as `None`.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct CrsDeclaration {
    pub name: String,
    pub description: Option<String>,
    pub geodetic_datum: Option<String>,
    pub vertical_datum: Option<String>,
    pub map_projection: Option<String>,
    pub map_zone: Option<String>,
    /// `IfcWellKnownText.WellKnownText` attached to the CRS (IFC4X3).
    pub well_known_text: Option<String>,
}

/// A resolved code and where it was read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Epsg {
    pub code: u32,
    /// The attributes that state it, e.g. `Name` or `MapProjection and MapZone`.
    pub source: String,
    /// The code was stated as a compound `EPSG:<h>+<v>`; `code` is its
    /// horizontal part.
    pub compound: bool,
    /// `Name` spells the code itself, so no note on where it was read is due.
    #[cfg_attr(not(feature = "cityjson"), allow(dead_code))]
    pub from_name: bool,
    /// Other places that state a different code, overruled by the code the
    /// Name spells, as `MapZone says EPSG:21781`; a warning is due.
    #[cfg_attr(not(feature = "cityjson"), allow(dead_code))]
    pub overruled: Vec<String>,
}

/// What the places of a declaration state, before any message is written:
/// the engine's LandXML export reads only the code, so formatting the
/// reasons stays out of the default wasm (`epsg` formats them).
struct Reading<'a> {
    /// `(code, source, compound)`; the Name's own code, when it spells one,
    /// is first. Each place is read once, so no source label repeats.
    found: Vec<(u32, &'static str, bool)>,
    notes: Vec<Note<'a>>,
    from_name: bool,
}

/// Why a place states no code.
enum Note<'a> {
    BareName(&'a str),
    ZoneNotCode(&'a str),
    UtmZone(&'a str),
    UtmNoDatum,
    UtmDatum(&'a str),
    UtmNoCode(Datum, u32, bool),
    WktNotWkt,
    WktNotProjected(String),
    WktSeveral,
}

impl std::fmt::Display for Note<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BareName(name) => write!(f, "Name '{name}' is a bare number and neither MapProjection nor Description says it is an EPSG code"),
            Self::ZoneNotCode(zone) => write!(f, "MapProjection is 'EPSG' but MapZone '{zone}' is not a code"),
            Self::UtmZone(zone) => write!(f, "MapProjection is UTM but zone '{zone}' is not a zone number with hemisphere N or S"),
            Self::UtmNoDatum => f.write_str("MapProjection is UTM but GeodeticDatum is not given"),
            Self::UtmDatum(datum) => write!(f, "MapProjection is UTM but GeodeticDatum '{datum}' is not WGS 84, ETRS89 or NAD83"),
            Self::UtmNoCode(datum, zone, north) => write!(f, "{} has no EPSG UTM CRS for zone {zone}{}", datum.label(), if *north { 'N' } else { 'S' }),
            Self::WktNotWkt => f.write_str("the IfcWellKnownText is not WKT"),
            Self::WktNotProjected(keyword) => write!(f, "the IfcWellKnownText is a {keyword}, not a projected CRS"),
            Self::WktSeveral => f.write_str("the IfcWellKnownText carries several top-level identifiers"),
        }
    }
}

impl Reading<'_> {
    /// The code and whether the codes that agree with it disagree with none
    /// that counts: a Name code wins, else all places must agree.
    fn decision(&self) -> Option<u32> {
        let &(code, _, _) = self.found.first()?;
        (self.from_name || self.found.iter().all(|(other, _, _)| *other == code)).then_some(code)
    }

    fn compound(&self, code: u32) -> bool {
        self.found.iter().any(|(c, _, plus)| *c == code && *plus)
    }
}

impl CrsDeclaration {
    /// The EPSG code and whether it was stated as a compound, without the
    /// messages [`Self::epsg`] writes. A code the Name spells wins; without
    /// one, the places must agree.
    pub(crate) fn epsg_code(&self) -> Option<(u32, bool)> {
        let reading = self.read();
        let code = reading.decision()?;
        Some((code, reading.compound(code)))
    }

    /// The EPSG code the declaration states and where, or why there is none.
    ///
    /// A code the Name spells (`EPSG:2056`, a URN or URL) wins: any other
    /// place stating another code is reported in `overruled`. Without one,
    /// the places must agree or the CRS is unresolved.
    #[cfg_attr(not(feature = "cityjson"), allow(dead_code))]
    pub(crate) fn epsg(&self) -> Result<Epsg, String> {
        let reading = self.read();
        let claim = |(c, source, _): &(u32, &str, bool)| format!("{source} says EPSG:{c}");
        let Some(code) = reading.decision() else {
            if reading.found.is_empty() {
                let notes: String = reading.notes.iter().map(|note| format!("; {note}")).collect();
                return Err(format!(
                    "the target IfcProjectedCRS '{}' does not state an EPSG code{notes}. Write Name as EPSG:<code>, or MapProjection 'EPSG' with the code in MapZone",
                    self.name
                ));
            }
            let claims: Vec<String> = reading.found.iter().map(claim).collect();
            return Err(format!("the target IfcProjectedCRS '{}' states conflicting EPSG codes ({}); none is picked", self.name, claims.join(", ")));
        };
        let (agree, differ): (Vec<_>, Vec<_>) = reading.found.iter().copied().partition(|(other, _, _)| *other == code);
        Ok(Epsg {
            code,
            source: agree.iter().map(|(_, source, _)| *source).collect::<Vec<_>>().join(", "),
            compound: reading.compound(code),
            from_name: reading.from_name,
            overruled: differ.iter().map(claim).collect(),
        })
    }

    fn read(&self) -> Reading<'_> {
        let mut found: Vec<(u32, &'static str, bool)> = Vec::new();
        let mut notes: Vec<Note<'_>> = Vec::new();
        let mut add = |code: u32, source: &'static str, plus: bool| found.push((code, source, plus));

        let named = explicit_code(&self.name);
        if let Some((code, plus)) = named {
            add(code, "Name", plus);
        } else if let Some(code) = positive(&self.name) {
            if is_epsg(self.map_projection.as_deref()) || says_epsg(self.description.as_deref()) {
                add(code, "Name, with MapProjection or Description 'EPSG'", false);
            } else {
                notes.push(Note::BareName(&self.name));
            }
        }
        if let Some((code, plus)) = self.description.as_deref().and_then(whole_code) {
            add(code, "Description", plus);
        }
        if let Some(zone) = self.map_zone.as_deref() {
            if let Some((code, plus)) = whole_code(zone) {
                add(code, "MapZone", plus);
            } else if is_epsg(self.map_projection.as_deref()) {
                match positive(zone) {
                    Some(code) => add(code, "MapProjection and MapZone", false),
                    None => notes.push(Note::ZoneNotCode(zone)),
                }
            }
        }
        if let Some(code) = named_code(&self.name) {
            add(code, "Name (an EPSG CRS name)", false);
        }
        if let Some(projection) = self.map_projection.as_deref().filter(|p| is_utm(p)) {
            match self.attribute_utm(projection) {
                Ok(code) => add(code, "MapProjection, MapZone and GeodeticDatum (UTM)", false),
                Err(note) => notes.push(note),
            }
        }
        if let Some(wkt) = self.well_known_text.as_deref() {
            match wkt_code(wkt) {
                Ok(Some(code)) => add(code, "IfcWellKnownText", false),
                Ok(None) => {}
                Err(note) => notes.push(note),
            }
        }
        Reading { found, notes, from_name: named.is_some() }
    }

    /// The UTM code of `MapProjection 'UTM'`, its zone (from MapZone, else
    /// the projection text) and GeodeticDatum.
    fn attribute_utm<'a>(&'a self, projection: &'a str) -> Result<u32, Note<'a>> {
        let zone_text = self.map_zone.as_deref().unwrap_or(projection);
        let (zone, north) = utm_zone(zone_text).ok_or(Note::UtmZone(zone_text))?;
        let datum_text = self.geodetic_datum.as_deref().ok_or(Note::UtmNoDatum)?;
        let datum = Datum::parse(datum_text).ok_or(Note::UtmDatum(datum_text))?;
        datum.utm(zone, north).ok_or(Note::UtmNoCode(datum, zone, north))
    }
}

/// A code spelled out as EPSG's: `EPSG:2056`, `EPSG 2056`, `EPSG::2056`, an
/// OGC URN (`urn:ogc:def:crs:EPSG::2056`, any version) or URL
/// (`…/def/crs/EPSG/0/2056`). `true` when it is a compound `<h>+<v>`, whose
/// horizontal code is returned.
pub(crate) fn explicit_code(text: &str) -> Option<(u32, bool)> {
    identifier(text, false)
}

/// The code of an EPSG identifier: a leading `EPSG` prefix, else an OGC URN
/// or URL. `anchored` requires the URN or URL to be the whole value (for a
/// Description or MapZone); a Name may embed it, as main read it.
fn identifier(text: &str, anchored: bool) -> Option<(u32, bool)> {
    let lower = text.trim().to_ascii_lowercase();
    // A leading `EPSG` with a code is the identifier itself, tried first as
    // main did: a text that starts with one code and mentions another is not
    // that other. `EPSG` followed by a URN or URL falls through to it.
    if let Some(rest) = lower.strip_prefix("epsg") {
        // `EPSG:2056`, `EPSG: 2056`, `EPSG::2056`, `EPSG 2056`; not `EPSG2056`.
        if let Some(rest) = rest.strip_prefix(|c: char| c == ':' || c.is_whitespace()) {
            let tail = rest.trim_start_matches(|c: char| c == ':' || c.is_whitespace());
            if tail.starts_with(|c: char| c.is_ascii_digit()) {
                return code_at(tail);
            }
        }
    }
    if let Some(components) = lower.strip_prefix("urn:ogc:def:crs,") {
        // A compound URN (`urn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::5728`):
        // its first component is the horizontal CRS, and it must be EPSG.
        let (first, more) = components.split_once(',')?;
        if !more.starts_with("crs:") {
            return None;
        }
        let version_and_code = first.strip_prefix("crs:epsg:")?;
        let (code, _) = code_at(version_and_code.split_once(':').map_or(version_and_code, |(_, code)| code))?;
        return Some((code, true));
    }
    if let Some(at) = lower.find("crs:epsg:") {
        if anchored && !lower.starts_with("urn:ogc:def:crs:epsg:") {
            return None;
        }
        // `crs:EPSG:<version>:<code>`: the version may be empty (`EPSG::2056`),
        // given (`EPSG:0:2056`, `EPSG:9.9.1:2056`) or left out (`EPSG:2056`).
        let rest = &lower[at + "crs:epsg:".len()..];
        return code_at(rest.split_once(':').map_or(rest, |(_, code)| code));
    }
    if let Some(at) = lower.find("/crs/epsg/") {
        let host = lower[..at].trim_start_matches("https://").trim_start_matches("http://").trim_start_matches("www.");
        if anchored && host != "opengis.net/def" {
            return None;
        }
        return code_at(lower[at + "/crs/epsg/".len()..].split_once('/')?.1);
    }
    None
}

/// The code at the start of `tail`, which must then end or continue with a
/// compound `+<vertical>`.
fn code_at(tail: &str) -> Option<(u32, bool)> {
    let digits = &tail[..tail.find(|c: char| !c.is_ascii_digit()).unwrap_or(tail.len())];
    let rest = &tail[digits.len()..];
    if !(rest.is_empty() || rest.starts_with('+')) {
        return None;
    }
    Some((positive(digits)?, !rest.is_empty()))
}

/// [`explicit_code`] of a Description or MapZone that is only an identifier:
/// `Converted from urn:ogc:def:crs:EPSG::21781` is a remark, not a claim.
/// (A Name keeps the embedded URN or URL it was read with before.)
fn whole_code(text: &str) -> Option<(u32, bool)> {
    let lower = text.trim().to_ascii_lowercase();
    if lower.starts_with("epsg") && !lower.contains("crs:epsg:") && !lower.contains("/crs/epsg/") {
        return identifier(text, true);
    }
    ["urn:ogc:def:crs", "http://", "https://", "www.opengis.net/", "opengis.net/"].iter().any(|start| lower.starts_with(start)).then(|| identifier(text, true)).flatten()
}

/// A text that is only a positive number.
fn positive(text: &str) -> Option<u32> {
    let digits = text.trim();
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok().filter(|code| *code > 0)
}

/// Whether a MapProjection is exactly `EPSG`, any case.
fn is_epsg(projection: Option<&str>) -> bool {
    projection.is_some_and(|p| p.trim().eq_ignore_ascii_case("EPSG"))
}

/// Whether a Description opens with the word EPSG (`EPSG`, `EPSG code`),
/// not merely mentions it (`not EPSG`, `converted from EPSG 21781`).
fn says_epsg(text: Option<&str>) -> bool {
    text.is_some_and(|t| words(t).next().is_some_and(|w| w == "epsg"))
}

fn words(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_ascii_lowercase)
}

fn is_utm(projection: &str) -> bool {
    let lower = projection.to_ascii_lowercase();
    words(projection).any(|w| w == "utm") || lower.contains("universal transverse mercator")
}

/// `32N`, `32 N`, `Zone 32N`, `UTM zone 32 north`, `60 south`: the zone and
/// whether it is northern. A lone `S` is not read: it is also the MGRS
/// latitude band 32-40°N (`33S` is southern Italy), so the south must be
/// spelled out. `N` is northern either way. Other band letters (`32U`) and a
/// missing hemisphere are not a zone here.
fn utm_zone(text: &str) -> Option<(u32, bool)> {
    let compact: String = words(text).filter(|w| w != "utm" && w != "zone").collect();
    let digits = &compact[..compact.find(|c: char| !c.is_ascii_digit()).unwrap_or(compact.len())];
    let zone: u32 = digits.parse().ok().filter(|z| (1..=60).contains(z))?;
    match &compact[digits.len()..] {
        "n" | "north" => Some((zone, true)),
        "south" => Some((zone, false)),
        _ => None,
    }
}

/// The datums whose UTM CRSs EPSG numbers in one block.
#[derive(Clone, Copy)]
enum Datum {
    Wgs84,
    Etrs89,
    Nad83,
}

impl Datum {
    /// The datum a name or code unambiguously means. A realization such as
    /// `NAD83(2011)` or `ETRS89-ITA` is a different datum and is not matched.
    fn parse(text: &str) -> Option<Self> {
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

    fn label(self) -> &'static str {
        match self {
            Self::Wgs84 => "WGS 84",
            Self::Etrs89 => "ETRS89",
            Self::Nad83 => "NAD83",
        }
    }

    /// EPSG `<datum> / UTM zone <n><N|S>`, as numbered in the EPSG dataset
    /// (12.054, the one `packages/data` indexes): WGS 84 32601-32660 (N) and
    /// 32701-32760 (S), ETRS89 25828-25837 (zones 28N-37N), NAD83
    /// 26901-26923 (zones 1N-23N). Outside those blocks there is no code.
    fn utm(self, zone: u32, north: bool) -> Option<u32> {
        match (self, north) {
            (Self::Wgs84, true) => Some(32600 + zone),
            (Self::Wgs84, false) => Some(32700 + zone),
            (Self::Etrs89, true) if (28..=37).contains(&zone) => Some(25800 + zone),
            (Self::Nad83, true) if (1..=23).contains(&zone) => Some(26900 + zone),
            _ => None,
        }
    }
}

/// EPSG CRS names and aliases (EPSG dataset 12.054, as indexed in
/// `packages/data/src/generated/epsg-index.generated.ts`), matched whole,
/// ignoring case and repeated spaces. Deliberately short: a name absent here
/// stays unresolved rather than looked up by similarity.
const EPSG_NAMES: &[(&str, u32)] = &[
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

/// The code of an EPSG CRS name: one in [`EPSG_NAMES`], or
/// `<WGS 84|ETRS89|NAD83> / UTM zone <n><N|S>` exactly.
fn named_code(name: &str) -> Option<u32> {
    let normal = name.split_whitespace().collect::<Vec<_>>().join(" ").to_ascii_lowercase();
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
/// CRS is refused, since its own code is not a projected CRS.
fn wkt_code(wkt: &str) -> Result<Option<u32>, Note<'static>> {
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
            ']' | ')' => depth = depth.saturating_sub(1),
            _ => {}
        }
        if !quoted && matches!(c, '[' | '(' | ']' | ')' | ',') {
            word_start = i + c.len_utf8();
        }
    }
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
#[path = "crs_epsg_tests.rs"]
mod tests;
