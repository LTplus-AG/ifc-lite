// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::output_cap_types::SymbolicTruncation;
use serde::{Deserialize, Serialize};

// ────────────────────────────────────────────────────────────────────────────
// NaN sentinel <-> JSON `null`.
//
// Several scalars below use `f32::NAN` as a SENTINEL meaning "never resolved"
// — `world_y` when the placement chain yields no elevation, and
// `hatch_angle_secondary` when a fill carries no cross-hatch. The whole point
// of that sentinel is that "unresolved" must not read as `0.0`, which is a
// perfectly real elevation / angle.
//
// JSON has no NaN. `serde_json` already WRITES a non-finite `f32` as `null`,
// but the derived `Deserialize` could not READ it back: `invalid type: null,
// expected f32`. So every JSON hop destroyed the sentinel — most sharply in
// `apps/server/src/routes/parse/cache_keys.rs`, where the symbolic cache is
// re-read with `from_slice(..).unwrap_or_else(|_| SymbolicData::default())`,
// meaning ONE unresolved scalar made the entire cached blob unreadable and
// every replayed request served no symbolic data at all.
//
// `nan_as_null` fixes the READ side only. Its serialize half emits exactly
// what `serde_json` already emitted (`null` for NaN, the plain number
// otherwise), so no finite value — `0.0` included — changes shape on the
// wire. `null` and `0` stay distinct, and an OMITTED key stays a hard
// deserialization error rather than a third spelling of "unresolved".
// ────────────────────────────────────────────────────────────────────────────

/// `serialize_with`/`deserialize_with` pair mapping the `f32::NAN`
/// "unresolved" sentinel to and from JSON `null`.
///
/// Read back, any `null` becomes `f32::NAN`. `serde_json` also writes `±inf`
/// as `null`, so an infinity round-trips as NaN — `operator.rs`'s unchecked
/// `as_float().unwrap_or(0.0)` on a placement's Z can make `tz`, and so
/// `world_y`, infinite, and NaN is the correct reading of "not a usable
/// elevation" either way. Consumers must test `is_nan()`, not `!is_finite()`.
pub(crate) mod nan_as_null {
    use serde::{Deserialize, Deserializer, Serializer};

    pub(crate) fn serialize<S>(value: &f32, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        if value.is_nan() {
            serializer.serialize_none()
        } else {
            serializer.serialize_f32(*value)
        }
    }

    pub(crate) fn deserialize<'de, D>(deserializer: D) -> Result<f32, D::Error>
    where
        D: Deserializer<'de>,
    {
        Ok(Option::<f32>::deserialize(deserializer)?.unwrap_or(f32::NAN))
    }
}

// ────────────────────────────────────────────────────────────────────────────
// Pure-Rust serializable primitive types. The wasm-bindgen wrappers in
// `rust/wasm-bindings/src/zero_copy.rs` are thin views over these.
// ────────────────────────────────────────────────────────────────────────────

/// A single 2D polyline for symbolic representations.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SymbolicPolyline {
    /// Express ID of the IFC entity that authored the curve.
    pub express_id: u32,
    /// Owning element's IFC type name.
    pub ifc_type: String,
    /// Flat 2D points `[x0, y0, x1, y1, …]` in metres.
    pub points: Vec<f32>,
    /// True if the curve is a closed loop.
    pub closed: bool,
    /// World-Y elevation captured from the placement chain or the
    /// polyline's own 3D `IfcCartesianPoint` Z component. `f32::NAN` when the
    /// elevation could not be resolved — distinct from a genuine `0.0`, and
    /// spelled `null` on the JSON wire (see [`nan_as_null`]).
    #[serde(with = "nan_as_null")]
    pub world_y: f32,
    /// Representation identifier (`Plan`, `Annotation`, `FootPrint`, `Axis`, or
    /// the identifier of a 2D-context / Annotation2D symbol such as `Body`).
    pub representation: String,
}

/// A single 2D circle / arc for symbolic representations.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SymbolicCircle {
    pub express_id: u32,
    pub ifc_type: String,
    pub center_x: f32,
    pub center_y: f32,
    pub radius: f32,
    /// World-Y elevation (see [`SymbolicPolyline::world_y`]).
    #[serde(with = "nan_as_null")]
    pub world_y: f32,
    /// Start angle in radians (0 for full circle).
    pub start_angle: f32,
    /// End angle in radians (`TAU` for full circle).
    pub end_angle: f32,
    pub representation: String,
}

impl SymbolicCircle {
    /// Full-circle constructor.
    pub fn full(
        express_id: u32,
        ifc_type: String,
        center_x: f32,
        center_y: f32,
        radius: f32,
        world_y: f32,
        representation: String,
    ) -> Self {
        Self {
            express_id,
            ifc_type,
            center_x,
            center_y,
            radius,
            world_y,
            start_angle: 0.0,
            end_angle: std::f32::consts::TAU,
            representation,
        }
    }
}

/// A 2D text annotation (`IfcTextLiteral` / `IfcTextLiteralWithExtent`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SymbolicText {
    pub express_id: u32,
    pub ifc_type: String,
    /// Anchor point on the text baseline (model units).
    pub x: f32,
    pub y: f32,
    /// Baseline orientation as a `(cos, sin)` pair. Defaults to `(1, 0)`.
    pub dir_x: f32,
    pub dir_y: f32,
    /// Font height in model units (already unit-scaled).
    pub height: f32,
    /// UTF-8 text content, ALREADY DECODED. It is read through
    /// `AttributeValue::from_token`, which un-doubles `''` and runs
    /// `decode_ifc_string` (`\X2\…\X0\`, `\X\NN`, `\S\X`, `\\`) at the parse
    /// boundary (#2394) — so consumers must NOT decode it again. A second
    /// decode is not idempotent: it collapses `\\` twice, turning an authored
    /// `\\server\share` into `\server\share`.
    pub content: String,
    /// IFC `BoxAlignment` (`top-left`, `center`, `bottom-right`, …). Empty
    /// string when absent.
    pub alignment: String,
    /// World-Y elevation (see [`SymbolicPolyline::world_y`]).
    #[serde(with = "nan_as_null")]
    pub world_y: f32,
    /// sRGB straight-alpha colour `[r, g, b, a]`. Defaults to dark-grey
    /// when no IfcStyledItem chain resolves a colour.
    pub color: [f32; 4],
    /// Per-instance target screen-pixel cap height. `0.0` = renderer
    /// global default (~14 px for body text).
    pub target_px: f32,
    pub representation: String,
}

/// A 2D filled region (`IfcAnnotationFillArea`).
///
/// Outer ring + optional inner rings (holes) packed into a single `points`
/// buffer. `holes_offsets[i]` is the vertex index where hole `i` begins —
/// outer ring spans `[0, holes_offsets[0])` (or all points when no holes).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SymbolicFillArea {
    pub express_id: u32,
    pub ifc_type: String,
    /// All ring vertices: outer ring first, then each hole back-to-back.
    /// Format: `[x0, y0, x1, y1, …]`.
    pub points: Vec<f32>,
    /// Inclusive prefix of where each hole begins (in vertex indices).
    pub holes_offsets: Vec<u32>,
    /// How the fill is painted, as authored. The only field that tells an
    /// unstyled fill from a deliberate solid black one.
    ///
    /// `#[serde(default)]` so a `SymbolicData` cached before this field existed
    /// still deserializes; such a fill reads as [`SymbolicFillStyle::None`].
    #[serde(default)]
    pub style: SymbolicFillStyle,
    /// Legacy flat colour sRGB, 0..1, derived from `style`: the solid colour,
    /// the hatch line colour, or opaque black for [`SymbolicFillStyle::None`]
    /// (the 3D overlay path still paints that default). Read `style` to know
    /// whether the colour was authored.
    pub fill_color: [f32; 4],
    /// Derived from `style`: true exactly for [`SymbolicFillStyle::Hatch`].
    pub has_hatching: bool,
    /// Derived from `style`: line spacing across the lines, in metres
    /// (0 unless hatched).
    pub hatch_spacing: f32,
    /// Derived from `style`: primary hatch angle in RADIANS, measured in the
    /// same plan frame as `points` from +X towards +Y (0 unless hatched).
    pub hatch_angle: f32,
    /// Secondary cross-hatch angle. NaN if absent — `null` on the JSON wire
    /// (see [`nan_as_null`]), which is NOT the same as a genuine `0.0` angle.
    #[serde(with = "nan_as_null")]
    pub hatch_angle_secondary: f32,
    pub hatch_line_width: f32,
    /// World-Y elevation (see [`SymbolicPolyline::world_y`]).
    #[serde(with = "nan_as_null")]
    pub world_y: f32,
    pub representation: String,
}

/// The authored paint of an `IfcAnnotationFillArea`
/// (`IfcStyledItem` -> `IfcFillAreaStyle`), resolved.
///
/// Precedence inside one `IfcFillAreaStyle.FillStyles` set does not depend on
/// entry order: a usable `IfcFillAreaStyleHatching` (the first, in list order)
/// wins over a colour, and the colour is then the hatch's BACKGROUND. The
/// `IfcFillAreaStyle` definition (IFC4 ADD2 TC1 and IFC4.3) says: "If an
/// instance of IfcColour is assigned in addition to the set of FillStyles, it
/// provides the background colour for the hatching." The hatch LINE colour
/// comes only from `HatchLineAppearance` (`IfcCurveStyle.CurveColour`). IFC
/// allows at most one `IfcColour` per set (`MaxOneColour`).
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SymbolicFillStyle {
    /// No `IfcFillAreaStyle`, or none with a usable entry: outline only.
    #[default]
    None,
    /// A flat colour (`IfcColourRgb` or `IfcDraughtingPreDefinedColour`),
    /// sRGB 0..1. Solid black is `Solid` with `[0, 0, 0, 1]`.
    Solid { rgba: [f32; 4] },
    /// Parallel hatch lines from `IfcFillAreaStyleHatching`.
    ///
    /// `angle` is in RADIANS, measured from +X towards +Y of the SAME plan
    /// frame as the fill's `points` (the annotation's local X axis carried
    /// through its placement and the frame rebase, handedness flip included).
    /// The file's `PLANEANGLEUNIT` is already applied. `spacing` is the
    /// perpendicular distance between adjacent lines, in metres. `line_rgba` is
    /// the line colour (`HatchLineAppearance`; opaque black when it has none).
    /// `background_rgba` is the `IfcColour` of the same style, painted as a
    /// solid fill under the lines; `None` leaves the region unpainted.
    Hatch {
        angle: f32,
        spacing: f32,
        line_rgba: [f32; 4],
        background_rgba: Option<[f32; 4]>,
    },
}

/// A single `IfcGridAxis` tag + the ends of its curve (server-friendly
/// endpoint-pair representation. A curved or bent axis follows its curve only in
/// its polyline, matched by `express_id`; the wasm pipeline emits the same data via
/// [`SymbolicPolyline`] axis lines and [`SymbolicText`] bubbles, both of
/// which are also populated below).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SymbolicGridAxis {
    pub express_id: u32,
    pub grid_express_id: u32,
    pub tag: String,
    /// First and last point of the curve, `[x0, y0, x1, y1]` in metres (plan view).
    pub endpoints: [f32; 4],
    /// World-Y elevation (see [`SymbolicPolyline::world_y`]).
    #[serde(with = "nan_as_null")]
    pub world_y: f32,
}

/// Server-friendly summary of the IFC's 2D symbol data.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SymbolicData {
    /// Axis endpoints for every `IfcGridAxis` (compact summary shape).
    pub grid_axes: Vec<SymbolicGridAxis>,
    /// All polylines (`IfcPolyline`, `IfcIndexedPolyCurve`, `IfcEllipse`
    /// tessellations, `IfcTrimmedCurve` arcs, grid axis lines).
    pub polylines: Vec<SymbolicPolyline>,
    /// All circles (`IfcCircle` full disks).
    pub circles: Vec<SymbolicCircle>,
    /// All text annotations (`IfcTextLiteral`, grid bubble outlines + tags).
    pub texts: Vec<SymbolicText>,
    /// All filled regions (`IfcAnnotationFillArea`).
    pub fills: Vec<SymbolicFillArea>,
    /// Set when extraction stopped at [`MAX_SYMBOLIC_ELEMENTS`]; `None` when the
    /// file was emitted in full.
    ///
    /// `#[serde(default)]` so a `SymbolicData` cached before this field existed
    /// still deserializes (`apps/server/src/routes/parse/cache_keys.rs` reads
    /// cached JSON), and `skip_serializing_if` so an untruncated response is
    /// byte-identical to what it was before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub truncated: Option<SymbolicTruncation>,
}


impl SymbolicData {
    /// Total primitives across every collection.
    pub(super) fn len(&self) -> usize {
        self.grid_axes.len()
            + self.polylines.len()
            + self.circles.len()
            + self.texts.len()
            + self.fills.len()
    }

    /// Returns true if no symbolic primitives were extracted — the server
    /// can omit the field from its response instead of emitting an empty
    /// object.
    pub fn is_empty(&self) -> bool {
        self.grid_axes.is_empty()
            && self.polylines.is_empty()
            && self.circles.is_empty()
            && self.texts.is_empty()
            && self.fills.is_empty()
            // A truncated result is never "empty", even when it carries no
            // primitives. `apps/server/src/types/response.rs` uses this for
            // `skip_serializing_if`, so returning true here would drop the
            // diagnostic on exactly the response that needs it most. Not
            // reachable from extraction under the shipped bounds, but it
            // round-trips in from cached JSON.
            && self.truncated.is_none()
    }
}
