// SPDX-License-Identifier: MPL-2.0
//! The opt-in GeoParquet footprint columns of the BOS `Entities` table
//! ([`super::export_bos_with_footprints`]).
//!
//! `Footprint` is each element's outline seen from above: the union of its
//! projected mesh triangles, computed by the CityJSON LoD0 footprint code,
//! with near-collinear vertices within 0.5 mm dropped (convex hull for a
//! mesh too dense to outline; elements with one are counted in
//! `Metadata.json`). Void volumes (openings) get none: they cut, not build.
//! WKB MultiPolygon, 2D, also for a single part, so the column has one
//! geometry type; null for an entity with no placed mesh, or one whose
//! meshes cannot be exported or project to no area or only to slivers
//! (counted in `Metadata.json` warnings). `FootprintBbox` is its
//! `{xmin, ymin, xmax, ymax}` covering struct, null exactly when it is.
//!
//! Coordinates are map coordinates when the model's `IfcMapConversion`
//! resolves to an EPSG `IfcProjectedCRS` (the CityJSON resolver, so the same
//! refusals apply), else IFC world metres with no CRS claimed.
//!
//! The rings are extracted once more by i_overlay in its OGC mode, in output
//! coordinates, so the parts of a MultiPolygon touch at most at points. The
//! footprint code drops near-collinear vertices ring by ring, which can push
//! one part's edge across another's (a bridge railing whose posts line the
//! rail did); GEOS rejected 153 of 102,716 footprints over 40 test models
//! without this pass, none with it.
//!
//! GeoParquet 1.1: the `geo` file key (`version` 1.1.0, WKB, a
//! `covering.bbox`), on a plain BYTE_ARRAY column. Not Parquet's native
//! GEOMETRY logical type (GeoParquet 2.0's encoding): pyarrow 17, 18 and 19
//! refuse to open a file that carries it ("Thrift LogicalType that is not
//! recognized"), the whole table and not only the column; pyarrow 20 and
//! DuckDB 2.0 read a 1.1 file as geometry.
//!
//! The column's `crs` is the full PROJJSON of that EPSG CRS when
//! [`projjson`] has one and the CRS is neither compound nor written
//! in a non-metre map unit; otherwise `null` (unknown), with a warning when
//! a code was resolved. Never omitted: an omitted `crs` means OGC:CRS84. A
//! partial PROJJSON is rejected by pyproj (GeoPandas), an `EPSG:` string by
//! DuckDB. The resolved EPSG code is also in `Metadata.json`
//! (`footprints.crs`).

use std::collections::HashMap;
use std::sync::Arc;

use arrow::array::{ArrayRef, BinaryArray, Float64Array, StructArray};
use arrow::buffer::NullBuffer;
use arrow::datatypes::{DataType, Field, Fields};
use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::solver::Solver;
use i_overlay::float::overlay::OverlayOptions;
use i_overlay::float::simplify::SimplifyShape;
use ifc_lite_processing::{MeshData, MeshFrame};
use serde_json::{json, Value};

use crate::cityjson::footprint::{footprint, Shape};
use crate::cityjson::georef::{try_resolve, ClaimedCrs, OutputFrame};
use crate::cityjson::ring_check::coordinates_valid;
use crate::error::ExportError;
use crate::mesh_input::GEOM_CLASS_ORPHAN_TYPE;
use crate::scene_input::{is_void_volume, mesh_emittable};

#[path = "parquet_bos_projjson.rs"]
pub(super) mod projjson;

pub(super) const COLUMN: &str = "Footprint";
pub(super) const BBOX_COLUMN: &str = "FootprintBbox";

/// Collinearity tolerance of the outline, metres: the CityJSON default
/// (half its 1 mm grid).
const TOLERANCE: f64 = 0.0005;

/// Per-element footprints in output coordinates.
pub(super) struct Footprints {
    shapes: HashMap<u32, Vec<Shape>>,
    epsg: Option<u32>,
    /// The `geo` column `crs`: PROJJSON, or `Value::Null` (unknown).
    crs: Value,
    approximated: usize,
    warnings: Vec<String>,
}

impl Footprints {
    /// Outline every entity of `entities` that has meshes in `meshes` (in
    /// `frame`, as the pipeline baked them) and place it in the model's map
    /// frame when it has one.
    pub(super) fn build(
        content: &[u8],
        meshes: &[MeshData],
        frame: MeshFrame,
        entities: impl Iterator<Item = u32>,
    ) -> Self {
        let mut warnings = Vec::new();
        let out = try_resolve(content, &mut warnings).unwrap_or_else(|reason| {
            warnings.push(format!(
                "footprints are in local IFC world coordinates (metres, no CRS): {reason}"
            ));
            OutputFrame::Local
        });
        let world = frame.world_mapper();
        let mut by_element: HashMap<u32, Vec<&MeshData>> = HashMap::new();
        // Occurrence geometry only: an orphan type's RepresentationMap has no
        // placement, so its outline would sit at the map origin.
        for m in meshes
            .iter()
            .filter(|m| m.geometry_class != GEOM_CLASS_ORPHAN_TYPE && !is_void_volume(&m.ifc_type))
        {
            by_element.entry(m.express_id).or_default().push(m);
        }
        let mut approximated = 0;
        // Elements with meshes but no footprint written.
        let mut unwritten = 0;
        let shapes = entities
            .filter_map(|id| by_element.remove(&id).map(|ms| (id, ms)))
            .filter_map(|(id, mut ms)| {
                // Not exportable (non-finite, bad indices): like no area.
                ms.retain(|m| mesh_emittable(m));
                let Some(fp) = footprint(&ms, world, TOLERANCE) else {
                    unwritten += 1;
                    return None;
                };
                let hull = fp.approximated > 0;
                let rings: Vec<Vec<[f64; 2]>> = fp
                    .shapes
                    .into_iter()
                    .flatten()
                    .map(|ring| {
                        ring.into_iter()
                            .map(|[x, y]| {
                                let [e, n, _] = out.apply([x, y, 0.0]);
                                [e, n]
                            })
                            .collect()
                    })
                    .collect();
                let shapes = ogc_valid(&rings);
                if shapes.is_empty() {
                    unwritten += 1;
                    return None;
                }
                approximated += usize::from(hull);
                Some((id, shapes))
            })
            .collect();
        if unwritten > 0 {
            warnings.push(format!(
                "{unwritten} element(s) with geometry have no exportable mesh, no area seen from above, or only slivers under the {TOLERANCE} m outline tolerance (vertical surfaces, foils); their Footprint is null"
            ));
        }
        let claim = out.claim();
        let crs = claim.map_or(Value::Null, |claim| geo_crs(claim, &mut warnings));
        Self {
            shapes,
            epsg: claim.map(|c| c.epsg),
            crs,
            approximated,
            warnings,
        }
    }

    /// The `Footprint` and `FootprintBbox` columns for the entity rows `ids`,
    /// and the `geo` file metadata describing them.
    pub(super) fn columns(
        &self,
        ids: impl Iterator<Item = u32>,
    ) -> Result<(Vec<(Field, ArrayRef)>, String), ExportError> {
        let rows: Vec<Option<&Vec<Shape>>> = ids.map(|id| self.shapes.get(&id)).collect();
        let wkb: Vec<Option<Vec<u8>>> = rows.iter().map(|r| r.map(|s| wkb(s))).collect();
        let boxes: Vec<Option<[f64; 4]>> = rows.iter().map(|r| r.map(|s| bbox(s))).collect();

        // Arrow's Binary offsets are i32: refuse rather than panic past them.
        let total: usize = wkb.iter().flatten().map(Vec::len).sum();
        if i32::try_from(total).is_err() {
            return Err(ExportError::Serialization {
                stage: "footprint column",
                detail: format!("{total} bytes of WKB exceed the column's 2 GiB offset range"),
            });
        }
        let geom_field = Field::new(COLUMN, DataType::Binary, true);
        let geom = BinaryArray::from_iter(wkb.iter().map(|w| w.as_deref()));

        let names = ["xmin", "ymin", "xmax", "ymax"];
        let fields: Fields = names
            .iter()
            .map(|n| Field::new(*n, DataType::Float64, true))
            .collect();
        let children: Vec<ArrayRef> = (0..4)
            .map(|k| {
                Arc::new(Float64Array::from_iter(
                    boxes.iter().map(|b| b.map(|b| b[k])),
                )) as ArrayRef
            })
            .collect();
        let valid = NullBuffer::from(boxes.iter().map(Option::is_some).collect::<Vec<_>>());
        let bbox_field = Field::new(BBOX_COLUMN, DataType::Struct(fields.clone()), true);
        let bbox_col = StructArray::new(fields, children, Some(valid));

        let geo = self.geo_metadata(&boxes);
        Ok((
            vec![
                (geom_field, Arc::new(geom) as ArrayRef),
                (bbox_field, Arc::new(bbox_col) as ArrayRef),
            ],
            geo,
        ))
    }

    fn geo_metadata(&self, boxes: &[Option<[f64; 4]>]) -> String {
        let mut column = json!({
            "encoding": "WKB",
            "geometry_types": ["MultiPolygon"],
            "crs": self.crs,
            "covering": { "bbox": {
                "xmin": [BBOX_COLUMN, "xmin"], "ymin": [BBOX_COLUMN, "ymin"],
                "xmax": [BBOX_COLUMN, "xmax"], "ymax": [BBOX_COLUMN, "ymax"],
            }},
        });
        if let Some(all) = boxes.iter().flatten().copied().reduce(|a, b| {
            [
                a[0].min(b[0]),
                a[1].min(b[1]),
                a[2].max(b[2]),
                a[3].max(b[3]),
            ]
        }) {
            column["bbox"] = json!(all);
        }
        json!({ "version": "1.1.0", "primary_column": COLUMN, "columns": { COLUMN: column } })
            .to_string()
    }

    /// The `footprints` entry of `Metadata.json`.
    pub(super) fn summary(&self) -> Value {
        json!({
            "column": COLUMN,
            "crs": self.epsg.map(|code| format!("EPSG:{code}")),
            "elements": self.shapes.len(),
            "approximated": self.approximated,
            "warnings": self.warnings,
        })
    }
}

/// The `geo` column `crs` of a claimed CRS: its PROJJSON, or `null`
/// (unknown) with a warning saying why.
fn geo_crs(claim: ClaimedCrs, warnings: &mut Vec<String>) -> Value {
    let code = claim.epsg;
    let why = if claim.compound {
        "it is compound"
    } else if !claim.metres {
        "its map unit is not a metre"
    } else if let Some(crs) = projjson::projjson(code) {
        return crs;
    } else {
        "this export bundles no PROJJSON definition for it"
    };
    warnings.push(format!("the GeoParquet crs is null (unknown) although the footprints are in EPSG:{code}: {why}"));
    Value::Null
}

/// `rings` (exteriors wound +1, holes -1, as `footprint()` orients them) as
/// OGC-valid shapes, exteriors counter-clockwise. The map frame keeps that
/// winding: the resolver refuses a non-positive Scale or axis factor, so it
/// never mirrors. `Positive` rather than `NonZero`: a hole edge that the
/// ring simplification pushed past its exterior winds -1 outside the
/// outline, which `NonZero` would fill. Rings with an invalid coordinate give
/// no shapes.
pub(super) fn ogc_valid(rings: &[Vec<[f64; 2]>]) -> Vec<Shape> {
    if !coordinates_valid(rings) {
        return Vec::new();
    }
    rings.simplify_shape_custom(FillRule::Positive, OverlayOptions::ogc(), Solver::default())
}

/// ISO WKB, little endian, 2D MultiPolygon, also for one shape: a single
/// geometry type lets GDAL write the column to GeoPackage without
/// `-nlt PROMOTE_TO_MULTI`. Rings are closed here (the outline's are open).
pub(super) fn wkb(shapes: &[Shape]) -> Vec<u8> {
    fn polygon(b: &mut Vec<u8>, shape: &Shape) {
        header(b, 3, shape.len());
        for ring in shape {
            b.extend((ring.len() as u32 + 1).to_le_bytes());
            for p in ring.iter().chain(ring.first()) {
                b.extend(p[0].to_le_bytes());
                b.extend(p[1].to_le_bytes());
            }
        }
    }
    fn header(b: &mut Vec<u8>, kind: u32, count: usize) {
        b.push(1);
        b.extend(kind.to_le_bytes());
        b.extend((count as u32).to_le_bytes());
    }
    let mut b = Vec::new();
    header(&mut b, 6, shapes.len());
    for s in shapes {
        polygon(&mut b, s);
    }
    b
}

/// `[xmin, ymin, xmax, ymax]` over the exterior rings.
fn bbox(shapes: &[Shape]) -> [f64; 4] {
    shapes.iter().filter_map(|s| s.first()).flatten().fold(
        [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ],
        |b, p| {
            [
                b[0].min(p[0]),
                b[1].min(p[1]),
                b[2].max(p[0]),
                b[3].max(p[1]),
            ]
        },
    )
}
