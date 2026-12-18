// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::bag;
use crate::display::{mark_display_only, record_display_face, SourcePrecision};
use crate::limits::{check, preflight, Budget};
use crate::tessellate::append_surface;
use crate::{CityError, CityFeature, CityMesh, CityMeshPart, CityModel, Diagnostic, ParseOptions};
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
fn diagnostic(out: &mut CityModel, id: Option<&str>, code: &str, message: impl Into<String>) {
    out.complete = false;
    out.diagnostics.push(Diagnostic {
        code: code.into(),
        object_id: id.map(str::to_owned),
        message: message.into(),
    });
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
            v.as_str()
                .map(str::to_owned)
                .ok_or_else(|| invalid("hierarchy reference must be string"))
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
        Some(bag::page_precision(&root, scale)?)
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
    let mut out = CityModel {
        version: version.into(),
        metadata: root["metadata"].clone(),
        features: Vec::new(),
        complete: true,
        diagnostics: Vec::new(),
    };
    if root.get("geometry-templates").is_some() {
        diagnostic(
            &mut out,
            None,
            "unsupported_templates",
            "Geometry templates/GeometryInstance are unsupported",
        );
    }
    if let Some(extensions) = root
        .get("extensions")
        .filter(|e| !e.as_object().is_some_and(|m| m.is_empty()))
    {
        diagnostic(
            &mut out,
            None,
            "unsupported_extensions",
            format!("CityJSON extensions are unsupported: {extensions}"),
        );
    }
    if root.get("appearance").is_some() {
        diagnostic(
            &mut out,
            None,
            "unsupported_appearance",
            "Materials and textures are retained neither as mesh appearance nor inferred colours",
        );
    }
    let mut budget = Budget::new(&options.limits);
    budget.metadata(&root["metadata"])?;
    for (id, value) in objects {
        let object = value
            .as_object()
            .ok_or_else(|| invalid("CityObject must be an object"))?;
        let object_type = object
            .get("type")
            .and_then(Value::as_str)
            .ok_or_else(|| invalid("CityObject type missing"))?;
        budget.metadata(&value["attributes"])?;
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
                diagnostic(
                    &mut out,
                    Some(id),
                    "missing_hierarchy_reference",
                    format!("Missing CityObject {reference}"),
                );
            }
        }
        let geometries = object
            .get("geometry")
            .map(|v| array(v, "geometry must be an array"))
            .transpose()?;
        let mut origin = None;
        if let Some(geometries) = geometries {
            let selected = chosen_lod(geometries, options);
            let mut found = false;
            for (index, geometry) in geometries.iter().enumerate() {
                if lod(&geometry["lod"]) != selected {
                    continue;
                }
                found = true;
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
            if !found && !geometries.is_empty() {
                diagnostic(
                    &mut out,
                    Some(id),
                    "missing_lod",
                    format!("Requested LoD {:?} is unavailable", selected),
                );
            }
        }
        feature.origin = origin.unwrap_or([0.0; 3]);
        out.features.push(feature);
    }
    if is_3dbag {
        mark_display_only(&mut out.metadata);
        bag::suppress_parent_footprints(objects, &mut out);
    }
    Ok(out)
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
            diagnostic(
                out,
                Some(id),
                "unsupported_geometry",
                format!("Unsupported geometry {kind} at index {geometry_index}"),
            );
            return Ok(());
        }
    };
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
        let semantic = semantic(geometry, &path, budget)?;
        let first_index = mesh.indices.len();
        match append_surface(node, vertices, origin, mesh, budget, precision) {
            Ok(surface) => {
                if let Some(band) = &surface.accepted_band {
                    record_display_face(
                        &mut out.diagnostics,
                        budget,
                        id,
                        format!("Geometry {geometry_index} surface {ordinal}: {band}"),
                    )?;
                }
                mesh.parts.push(CityMeshPart {
                    name: semantic
                        .as_ref()
                        .and_then(|v| v["type"].as_str())
                        .unwrap_or(kind)
                        .into(),
                    first_index,
                    index_count: surface.index_count,
                    geometry_index,
                    surface_index: ordinal,
                    boundary_path: path,
                    lod: lod(&geometry["lod"]),
                    semantic,
                    display_tessellation: surface.accepted_band,
                });
            }
            Err(CityError::Limit(name)) => return Err(CityError::Limit(name)),
            Err(error) => diagnostic(
                out,
                Some(id),
                "surface_refused",
                format!("Geometry {geometry_index} surface {ordinal}: {error}"),
            ),
        }
        ordinal += 1;
    }
    if ordinal == 0 {
        diagnostic(
            out,
            Some(id),
            "empty_geometry",
            format!("Geometry {geometry_index} has no surfaces"),
        );
    }
    Ok(())
}

fn semantic(
    geometry: &Value,
    path: &[usize],
    budget: &mut Budget<'_>,
) -> Result<Option<Value>, CityError> {
    let Some(semantics) = geometry.get("semantics") else {
        return Ok(None);
    };
    let mut value = &semantics["values"];
    for &i in path {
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
    let surface = semantics["surfaces"]
        .as_array()
        .and_then(|a| a.get(index))
        .ok_or_else(|| invalid("semantic surface index out of range"))?;
    budget.metadata(surface)?;
    Ok(Some(surface.clone()))
}
