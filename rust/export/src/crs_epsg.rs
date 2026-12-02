// SPDX-License-Identifier: MPL-2.0
//! The EPSG code an `IfcProjectedCRS` declares, for CityJSON's
//! `referenceSystem` and the GeoParquet footprints' CRS. The LandXML terrain
//! export keeps its Name-only `epsgCode` (`landxml_terrain`, #7604).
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

pub(crate) use crate::landxml_terrain::georef::CrsDeclaration;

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
    pub from_name: bool,
    /// Other places that state a different code, overruled by the code the
    /// Name spells, as `MapZone says EPSG:21781`; a warning is due.
    pub overruled: Vec<String>,
}

/// What the places of a declaration state, before any message is written.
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
    CompoundNotEpsg(&'a str),
    CompoundAfterText(&'a str),
    ZoneNotCode(&'a str),
    UtmZone(&'a str),
    UtmZonesDisagree(&'a str, &'a str),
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
            Self::CompoundNotEpsg(name) => write!(f, "Name '{name}' is a compound URN whose first (horizontal) component is not an EPSG CRS; its EPSG component is the vertical CRS, which is not a map CRS"),
            Self::CompoundAfterText(name) => write!(f, "Name '{name}' has a compound URN after other text, which may be a remark naming an earlier CRS, so it is not read"),
            Self::BareName(name) => write!(f, "Name '{name}' is a bare number and neither MapProjection nor Description says it is an EPSG code"),
            Self::ZoneNotCode(zone) => write!(f, "MapProjection is 'EPSG' but MapZone '{zone}' is not a code"),
            Self::UtmZone(zone) => write!(f, "MapProjection is UTM but zone '{zone}' is not an unsigned zone number with hemisphere N, north or south"),
            Self::UtmZonesDisagree(projection, zone) => write!(f, "MapProjection '{projection}' and MapZone '{zone}' name different UTM zones"),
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
    /// The chosen code: the Name's own code when it spells one, else the
    /// code every place agrees on; `None` otherwise.
    fn decision(&self) -> Option<u32> {
        let &(code, _, _) = self.found.first()?;
        (self.from_name || (!self.contradicted() && self.found.iter().all(|(other, _, _)| *other == code))).then_some(code)
    }

    /// A place contradicts itself (MapProjection and MapZone name UTM zones
    /// not both with a code), so only a Name code may resolve.
    fn contradicted(&self) -> bool {
        self.notes.iter().any(|note| matches!(note, Note::UtmZonesDisagree(..)))
    }

    fn compound(&self, code: u32) -> bool {
        self.found.iter().any(|(c, _, plus)| *c == code && *plus)
    }
}

impl CrsDeclaration {
    /// The EPSG code the declaration states and where, or why there is none.
    ///
    /// A code the Name spells (`EPSG:2056`, a URN or URL) wins: any other
    /// place stating another code is reported in `overruled`. Without one,
    /// the places must agree or the CRS is unresolved.
    pub(crate) fn epsg(&self) -> Result<Epsg, String> {
        let reading = self.read();
        let claim = |(c, source, _): &(u32, &str, bool)| format!("{source} says EPSG:{c}");
        let Some(code) = reading.decision() else {
            let notes: String = reading.notes.iter().map(|note| format!("; {note}")).collect();
            if reading.found.is_empty() {
                return Err(format!(
                    "the target IfcProjectedCRS '{}' does not state an EPSG code{notes}. Write Name as EPSG:<code>, or MapProjection 'EPSG' with the code in MapZone",
                    self.name
                ));
            }
            let claims: Vec<String> = reading.found.iter().map(claim).collect();
            let notes = if reading.contradicted() { notes.as_str() } else { "" };
            return Err(format!("the target IfcProjectedCRS '{}' states conflicting EPSG codes ({}){notes}; none is picked", self.name, claims.join(", ")));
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
        } else if let Some(note) = compound_note(&self.name) {
            notes.push(note);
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
                Ok((code, projection_code)) => {
                    add(code, "MapProjection, MapZone and GeodeticDatum (UTM)", false);
                    if let Some(other) = projection_code {
                        add(other, "MapProjection's own zone and GeodeticDatum (UTM)", false);
                    }
                }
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
    /// the projection text) and GeodeticDatum. A projection text naming
    /// another zone than MapZone (`UTM zone 33N` with `32N`) is a second,
    /// conflicting claim; when either zone has no code, the two contradict
    /// each other ([`Note::UtmZonesDisagree`]).
    fn attribute_utm<'a>(&'a self, projection: &'a str) -> Result<(u32, Option<u32>), Note<'a>> {
        let zone_text = self.map_zone.as_deref().unwrap_or(projection);
        let (zone, north) = utm_zone(zone_text).ok_or(Note::UtmZone(zone_text))?;
        let stated = self.map_zone.is_some().then(|| utm_zone(projection)).flatten().filter(|stated| *stated != (zone, north));
        // Zones that disagree contradict even without a usable datum.
        let disagree = || stated.map(|_| Note::UtmZonesDisagree(projection, zone_text));
        let datum_text = self.geodetic_datum.as_deref().ok_or_else(|| disagree().unwrap_or(Note::UtmNoDatum))?;
        let datum = Datum::parse(datum_text).ok_or_else(|| disagree().unwrap_or(Note::UtmDatum(datum_text)))?;
        let code = datum.utm(zone, north);
        match (code, stated) {
            (Some(code), None) => Ok((code, None)),
            (None, None) => Err(Note::UtmNoCode(datum, zone, north)),
            (Some(code), Some(stated)) => match datum.utm(stated.0, stated.1) {
                Some(other) => Ok((code, Some(other))),
                None => Err(Note::UtmZonesDisagree(projection, zone_text)),
            },
            (None, Some(_)) => Err(Note::UtmZonesDisagree(projection, zone_text)),
        }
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
    let mut body = lower.as_str();
    if let Some(rest) = lower.strip_prefix("epsg") {
        // `EPSG:2056`, `EPSG: 2056`, `EPSG::2056`, `EPSG 2056`; not `EPSG2056`.
        if let Some(rest) = rest.strip_prefix(|c: char| c == ':' || c.is_whitespace()) {
            let tail = rest.trim_start_matches(|c: char| c == ':' || c.is_whitespace());
            if tail.starts_with(|c: char| c.is_ascii_digit()) {
                return code_at(tail, anchored);
            }
            body = tail;
        }
    }
    if let Some(components) = body.strip_prefix("urn:ogc:def:crs,") {
        // A compound URN (`urn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::5728`):
        // every component is `crs:<authority>:[<version>:]<code>` and the
        // first, the horizontal CRS, is EPSG's. Nothing may follow the last,
        // in a Name as after any other spelling: a Name code wins, so a
        // remark naming an earlier CRS must not overrule a correct MapZone.
        // Spaces after a comma are allowed; one lone component is that CRS.
        let mut parts = components.split(',').map(str::trim);
        let horizontal = urn_component(parts.next()?)?;
        let mut rest = parts.peekable();
        let compound = rest.peek().is_some();
        if !rest.all(|part| urn_component(part).is_some()) {
            return None;
        }
        let ("epsg", code) = horizontal else { return None };
        return Some((positive(code)?, compound));
    }
    // A compound URN not at the start was not read above; the single-URN
    // search below would take one of its later, vertical components.
    if lower.contains("urn:ogc:def:crs,") {
        return None;
    }
    if let Some(at) = lower.find("crs:epsg:") {
        if anchored && !lower.starts_with("urn:ogc:def:crs:epsg:") {
            return None;
        }
        // `crs:EPSG:<version>:<code>`: the version may be empty (`EPSG::2056`),
        // given (`EPSG:0:2056`, `EPSG:9.9.1:2056`) or left out (`EPSG:2056`).
        // The version must be one, not a remark (`EPSG:2056 (was:21781)`
        // would otherwise read the remark's 21781).
        let rest = &lower[at + "crs:epsg:".len()..];
        let (version, code) = rest.split_once(':').unwrap_or(("", rest));
        if !version.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
            return None;
        }
        return code_at(code, anchored);
    }
    if let Some(at) = lower.find("/crs/epsg/") {
        let host = lower[..at].trim_start_matches("https://").trim_start_matches("http://").trim_start_matches("www.");
        if anchored && host != "opengis.net/def" {
            return None;
        }
        return code_at(lower[at + "/crs/epsg/".len()..].split_once('/')?.1, anchored);
    }
    None
}

/// Why a Name with a compound URN that [`explicit_code`] did not read
/// states no code: its first (horizontal) component names another authority
/// and a later one EPSG (the shape main read as the vertical code), or text
/// other than an `EPSG` prefix comes before it. That text may be a remark
/// (`was urn:ogc:def:crs,crs:EPSG::21781,…`), and a Name code would overrule
/// every other place, so it is not read.
fn compound_note(name: &str) -> Option<Note<'_>> {
    let lower = name.trim().to_ascii_lowercase();
    let (before, components) = lower.split_once("urn:ogc:def:crs,")?;
    let mut parts = components.split(',').map(str::trim);
    let first_other = parts.next().and_then(urn_component).is_some_and(|(authority, _)| authority != "epsg");
    if first_other && parts.any(|part| urn_component(part).is_some_and(|(authority, _)| authority == "epsg")) {
        return Some(Note::CompoundNotEpsg(name));
    }
    // Only an `EPSG` prefix with a separator, as `identifier` reads it.
    let epsg_prefix = before.strip_prefix("epsg").is_some_and(|sep| !sep.is_empty() && sep.chars().all(|c| c == ':' || c.is_whitespace()));
    (!before.is_empty() && !epsg_prefix).then_some(Note::CompoundAfterText(name))
}

/// `crs:<authority>:[<version>:]<code>` → `(authority, code)`, for one
/// component of a compound URN: no spaces, an authority and a code, a
/// positive one for EPSG.
fn urn_component(part: &str) -> Option<(&str, &str)> {
    let (authority, code) = match part.split(':').collect::<Vec<_>>()[..] {
        ["crs", authority, _, code] | ["crs", authority, code] => (authority, code),
        _ => return None,
    };
    let valid = !authority.is_empty() && !code.is_empty() && !part.contains(char::is_whitespace)
        && (authority != "epsg" || positive(code).is_some());
    valid.then_some((authority, code))
}

/// The code at the start of `tail`, which must then end or continue with a
/// compound `+<vertical>`. `strict` (a Description or MapZone) requires the
/// vertical part to be a whole positive code (`+5728` or `+EPSG:5728`) with
/// nothing after it; a Name
/// keeps main's reading, which took any `+` suffix.
fn code_at(tail: &str, strict: bool) -> Option<(u32, bool)> {
    let digits = &tail[..tail.find(|c: char| !c.is_ascii_digit()).unwrap_or(tail.len())];
    let rest = &tail[digits.len()..];
    let compound = match rest.strip_prefix('+') {
        None if rest.is_empty() => false,
        None => return None,
        Some(vertical) if strict => {
            // `+5728` or `+EPSG:5728`.
            let vertical = vertical.strip_prefix("epsg:").unwrap_or(vertical);
            positive(vertical).filter(|_| vertical == vertical.trim())?;
            true
        }
        Some(_) => true,
    };
    Some((positive(digits)?, compound))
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

#[path = "crs_epsg_forms.rs"]
mod forms;
use forms::{is_utm, named_code, utm_zone, wkt_code};
pub(crate) use forms::Datum;
#[cfg(all(test, feature = "parquet-bos"))]
pub(crate) use forms::EPSG_NAMES;

#[cfg(test)]
#[path = "crs_epsg_tests.rs"]
mod tests;
