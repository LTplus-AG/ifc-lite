// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::bag::{self, SourcePrecision};
use crate::limits::{check, preflight, Budget};
use crate::tessellate::{append_surface, Rounding};
use crate::{CityError, CityFeature, CityMesh, CityMeshPart, CityModel, ParseOptions};
use serde_json::{Map, Value};

fn invalid(message: &str) -> CityError {
    CityError::Invalid(message.into())
}
fn array<'a>(value: &'a Value, name: &str) -> Result<&'a Vec<Value>, CityError> {
    value.as_array().ok_or_else(|| invalid(name))
}
fn triple(value: &Value) -> Result<[f64; 3], CityError> {
    let a = array(value, "coordinate must be a three-number array")?;
    if a.len() != 3 {
        return Err(invalid("coordinate must have three components"));
    }
    let mut p = [0.0; 3];
    for i in 0..3 {
        p[i] = a[i]
            .as_f64()
            .filter(|n| n.is_finite())
            .ok_or_else(|| invalid("coordinate must be finite"))?;
    }
    Ok(p)
}
fn strings(
    object: &Map<String, Value>,
    key: &str,
    budget: &mut Budget<'_>,
) -> Result<Vec<String>, CityError> {
    let Some(value) = object.get(key) else {
        return Ok(Vec::new());
    };
    let values = array(value, "hierarchy references must be arrays")?;
    budget.references(values.len())?;
    values
        .iter()
        .map(|v| {
            let id = v
                .as_str()
                .ok_or_else(|| invalid("hierarchy reference must be string"))?;
            budget.text(id.len())?;
            Ok(id.to_owned())
        })
        .collect()
}
fn lod(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}
fn chosen_lod(geometries: &[Value], options: &ParseOptions) -> Option<String> {
    if let Some(value) = &options.preferred_lod {
        return Some(value.clone());
    }
    geometries
        .iter()
        .filter_map(|g| lod(&g["lod"]))
        .max_by(|a, b| {
            let number = |s: &str| {
                s.parse::<f64>()
                    .ok()
                    .filter(|v| v.is_finite())
                    .unwrap_or(f64::NEG_INFINITY)
            };
            ifc_lite_geometry::cmp_f64_nan_last(number(a), number(b)).then_with(|| a.cmp(b))
        })
}

/// Input admission is all-or-error for resource budgets. Unsupported geometry
/// and refused surfaces produce explicit diagnostics and `complete = false`.
/// No CRS or vertical datum is inferred: metadata is retained verbatim.
///
/// Every problem is listed, unlike in CityGML: callers look up in the list which
/// objects have a refused surface.
pub fn parse_cityjson(bytes: &[u8], options: &ParseOptions) -> Result<CityModel, CityError> {
    parse(bytes, options, false)
}

/// Admit a trusted 3DBAG CityJSON page in RD New + NAP (EPSG:7415).
/// The caller must establish provider provenance before selecting this path.
pub fn parse_3dbag_cityjson(bytes: &[u8], options: &ParseOptions) -> Result<CityModel, CityError> {
    parse(bytes, options, true)
}

fn parse(bytes: &[u8], options: &ParseOptions, is_3dbag: bool) -> Result<CityModel, CityError> {
    preflight(bytes, &options.limits)?;
    let root: Value = serde_json::from_slice(bytes).map_err(|e| invalid(&e.to_string()))?;
    if root["type"] != "CityJSON" {
        return Err(invalid("type must be CityJSON"));
    }
    let version = root["version"]
        .as_str()
        .filter(|v| matches!(*v, "1.1" | "2.0"))
        .ok_or_else(|| invalid("supported CityJSON versions are 1.1 and 2.0"))?;
    let objects = root["CityObjects"]
        .as_object()
        .ok_or_else(|| invalid("CityObjects must be an object"))?;
    check(objects.len(), options.limits.max_objects, "CityObjects")?;
    let raw = array(&root["vertices"], "vertices must be an array")?;
    check(raw.len(), options.limits.max_vertices, "source vertices")?;
    let (scale, translate) = if let Some(t) = root.get("transform") {
        let scale = triple(&t["scale"])?;
        if scale.contains(&0.0) {
            return Err(invalid("transform scale must be nonzero"));
        }
        (scale, triple(&t["translate"])?)
    } else {
        ([1.0; 3], [0.0; 3])
    };
    let precision = if is_3dbag {
        Some(SourcePrecision::from_page(&root, scale)?)
    } else {
        None
    };
    let mut vertices = Vec::with_capacity(raw.len());
    for vertex in raw {
        if is_3dbag {
            bag::check_grid_vertex(vertex)?;
        }
        let p = triple(vertex)?;
        let transformed = std::array::from_fn(|k| p[k] * scale[k] + translate[k]);
        if transformed.iter().any(|v| !v.is_finite()) {
            return Err(invalid("transform overflow"));
        }
        vertices.push(transformed);
    }
    let mut budget = Budget::new(&options.limits);
    budget.metadata(&root["metadata"])?;
    let mut out = CityModel {
        version: version.into(),
        metadata: root["metadata"].clone(),
        features: Vec::new(),
        complete: true,
        diagnostics: Vec::new(),
    };
    if root.get("geometry-templates").is_some() {
        budget.diagnose(
            &mut out,
            None,
            "unsupported_templates",
            "Geometry templates/GeometryInstance are unsupported",
        )?;
    }
    if let Some(extensions) = root
        .get("extensions")
        .filter(|e| !e.as_object().is_some_and(|m| m.is_empty()))
    {
        budget.diagnose(
            &mut out,
            None,
            "unsupported_extensions",
            format!("CityJSON extensions are unsupported: {extensions}"),
        )?;
    }
    if root.get("appearance").is_some() {
        budget.diagnose(
            &mut out,
            None,
            "unsupported_appearance",
            "Materials and textures are retained neither as mesh appearance nor inferred colours",
        )?;
    }
    for (id, value) in objects {
        let object = value
            .as_object()
            .ok_or_else(|| invalid("CityObject must be an object"))?;
        let object_type = object
            .get("type")
            .and_then(Value::as_str)
            .ok_or_else(|| invalid("CityObject type missing"))?;
        budget.metadata(&value["attributes"])?;
        budget.text(id.len() + object_type.len())?;
        let mut feature = CityFeature {
            id: id.clone(),
            object_type: object_type.into(),
            parents: strings(object, "parents", &mut budget)?,
            children: strings(object, "children", &mut budget)?,
            attributes: value["attributes"].clone(),
            origin: [0.0; 3],
            mesh: CityMesh::default(),
        };
        for reference in feature.parents.iter().chain(&feature.children) {
            if !objects.contains_key(reference) {
                budget.diagnose(
                    &mut out,
                    Some(id),
                    "missing_hierarchy_reference",
                    format!("Missing CityObject {reference}"),
                )?;
            }
        }
        let geometries = object
            .get("geometry")
            .map(|v| array(v, "geometry must be an array"))
            .transpose()?;
        let mut origin = None;
        if let Some(geometries) = geometries {
            let selected = chosen_lod(geometries, options);
            let (mut found, mut without) = (false, 0);
            for (index, geometry) in geometries.iter().enumerate() {
                let own = lod(&geometry["lod"]);
                // A GeometryInstance has no LoD to compare. It is refused below.
                if own != selected && geometry["type"] != "GeometryInstance" {
                    without += usize::from(own.is_none());
                    continue;
                }
                found |= own == selected;
                process_geometry(
                    geometry,
                    index,
                    id,
                    &vertices,
                    precision,
                    &mut origin,
                    &mut feature.mesh,
                    &mut budget,
                    &mut out,
                )?;
            }
            if let Some(message) = missing_lod(&selected, found || geometries.is_empty(), without) {
                budget.diagnose(&mut out, Some(id), "missing_lod", message)?;
            }
        }
        feature.origin = origin.unwrap_or([0.0; 3]);
        out.features.push(feature);
    }
    if is_3dbag {
        bag::suppress_parent_footprints(objects, &mut budget, &mut out)?;
    }
    Ok(out)
}

/// What an object lacks at the selected LoD, in one message. `without` counts its
/// geometries left out because they have no LoD, which `preferred_lod` cannot ask for.
fn missing_lod(selected: &Option<String>, found: bool, without: usize) -> Option<String> {
    let left_out = format!("Geometries without a LoD left out: {without}");
    match (found, without) {
        (true, 0) => None,
        (true, _) => Some(left_out),
        (false, 0) => Some(format!("Requested LoD {selected:?} is unavailable")),
        (false, _) => Some(format!(
            "Requested LoD {selected:?} is unavailable. {left_out}"
        )),
    }
}

#[allow(clippy::too_many_arguments)]
fn process_geometry(
    geometry: &Value,
    geometry_index: usize,
    id: &str,
    vertices: &[[f64; 3]],
    precision: Option<SourcePrecision>,
    origin: &mut Option<[f64; 3]>,
    mesh: &mut CityMesh,
    budget: &mut Budget<'_>,
    out: &mut CityModel,
) -> Result<(), CityError> {
    let kind = geometry["type"]
        .as_str()
        .ok_or_else(|| invalid("geometry type missing"))?;
    let depth = match kind {
        "MultiSurface" | "CompositeSurface" => 1,
        "Solid" => 2,
        "MultiSolid" | "CompositeSolid" => 3,
        _ => {
            budget.diagnose(
                out,
                Some(id),
                "unsupported_geometry",
                format!("Unsupported geometry {kind} at index {geometry_index}"),
            )?;
            return Ok(());
        }
    };
    let rounding = precision.map_or(Rounding::Unknown, Rounding::Page);
    let mut stack = vec![(&geometry["boundaries"], Vec::new(), depth)];
    let mut ordinal = 0;
    while let Some((node, path, remaining)) = stack.pop() {
        if remaining > 0 {
            let children = array(node, "invalid boundary nesting")?;
            budget.references(children.len())?;
            // Explicit stack expansion is bounded even for empty/malformed branches.
            for (i, child) in children.iter().enumerate().rev() {
                let mut next = path.clone();
                next.push(i);
                stack.push((child, next, remaining - 1));
            }
            continue;
        }
        budget.surface()?;
        let semantic = semantic(geometry, &path)?;
        let first_index = mesh.indices.len();
        match append_surface(node, vertices, origin, mesh, budget, rounding) {
            Ok(surface) => {
                if let Some(band) = surface.accepted_band {
                    let message = format!("Geometry {geometry_index} surface {ordinal}: {band}");
                    budget.note(out, Some(id), "surface_quantization_accepted", message)?;
                }
                if let Some(value) = semantic {
                    budget.metadata(value)?;
                }
                let name = semantic.and_then(|v| v["type"].as_str()).unwrap_or(kind);
                let lod = lod(&geometry["lod"]);
                budget.text(name.len() + lod.as_ref().map_or(0, String::len))?;
                mesh.parts.push(CityMeshPart {
                    name: name.into(),
                    first_index,
                    index_count: surface.index_count,
                    geometry_index,
                    surface_index: ordinal,
                    boundary_path: path,
                    lod,
                    semantic: semantic.cloned(),
                });
            }
            Err(CityError::Limit(name)) => return Err(CityError::Limit(name)),
            Err(error) => budget.diagnose(
                out,
                Some(id),
                "surface_refused",
                format!("Geometry {geometry_index} surface {ordinal}: {error}"),
            )?,
        }
        ordinal += 1;
    }
    if ordinal == 0 {
        budget.diagnose(
            out,
            Some(id),
            "empty_geometry",
            format!("Geometry {geometry_index} has no surfaces"),
        )?;
    }
    Ok(())
}

/// The surface's semantic record. Only an accepted surface copies it.
fn semantic<'a>(geometry: &'a Value, path: &[usize]) -> Result<Option<&'a Value>, CityError> {
    let Some(semantics) = geometry.get("semantics") else {
        return Ok(None);
    };
    // Both members are required. Only then does a null say that there is nothing.
    let mut value = semantics
        .get("values")
        .filter(|_| semantics["surfaces"].is_array())
        .ok_or_else(|| invalid("semantics must have a surfaces array and values"))?;
    for &i in path {
        // One null stands for every surface below it.
        if value.is_null() {
            return Ok(None);
        }
        value = value
            .as_array()
            .and_then(|a| a.get(i))
            .ok_or_else(|| invalid("semantic values do not match boundary nesting"))?;
    }
    if value.is_null() {
        return Ok(None);
    }
    let index = value
        .as_u64()
        .and_then(|i| usize::try_from(i).ok())
        .ok_or_else(|| invalid("semantic index must be a nonnegative integer or null"))?;
    semantics["surfaces"]
        .as_array()
        .and_then(|a| a.get(index))
        .map(Some)
        .ok_or_else(|| invalid("semantic surface index out of range"))
}
