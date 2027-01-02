// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::source::{numbers, Source};
use super::types::{AppearanceItem, AppearanceRequest, Mapping, MappingFrame};
use ifc_lite_core::{slot, AttributeValue as A, DecodedEntity, IfcType};
use ifc_lite_geometry::GeometryRouter;

pub(super) fn rows<const N: usize>(value: Option<&A>) -> Result<Vec<[f64; N]>, String> {
    let list = value
        .and_then(A::as_list)
        .ok_or("Missing coordinate list")?;
    if list.is_empty() || list.len() > super::budget::MAX_COORDINATE_ROWS {
        return Err("Coordinate count outside appearance budget".into());
    }
    list.iter().map(numbers).collect()
}
/// IFC face and texture indices are INTEGER. The canonical readers refuse a
/// REAL spelling such as `1.` (core's CoordIndex reader, geometry's texture
/// index parser), so planning must not honour one either (#14048).
pub(super) fn triangles(value: Option<&A>, max: usize) -> Result<Vec<[u32; 3]>, String> {
    let list = value
        .and_then(A::as_list)
        .ok_or("Missing coordinate list")?;
    if list.is_empty() || list.len() > super::budget::MAX_COORDINATE_ROWS {
        return Err("Coordinate count outside appearance budget".into());
    }
    let index = |value: &A| match value {
        A::Integer(n) if *n >= 1 && *n as u64 <= max as u64 => Ok(*n as u32),
        _ => Err("Invalid face/texture index".to_string()),
    };
    list.iter()
        .map(|row| match row.as_list().ok_or("Expected numeric tuple")? {
            [a, b, c] => Ok([index(a)?, index(b)?, index(c)?]),
            _ => Err("Invalid tuple length".into()),
        })
        .collect()
}
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a.iter().zip(b).map(|(a, b)| a * b).sum()
}
fn subtract(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub(super) fn validate(mapping: &Mapping) -> Result<(), String> {
    let valid = match mapping {
        Mapping::ExistingUv {
            scale,
            offset,
            rotation_radians,
        } => {
            scale.iter().all(|v| v.is_finite() && *v != 0.)
                && offset.iter().all(|v| v.is_finite())
                && rotation_radians.is_finite()
        }
        Mapping::Planar {
            origin,
            axis_u,
            axis_v,
            metres_per_tile,
            ..
        } => {
            origin
                .iter()
                .chain(axis_u)
                .chain(axis_v)
                .all(|n| n.is_finite())
                && metres_per_tile.iter().all(|v| v.is_finite() && *v > 0.)
                && (dot(*axis_u, *axis_u) - 1.).abs() < 1e-6
                && (dot(*axis_v, *axis_v) - 1.).abs() < 1e-6
                && dot(*axis_u, *axis_v).abs() < 1e-6
        }
        Mapping::Box {
            origin,
            metres_per_tile,
            ..
        } => {
            origin.iter().all(|n| n.is_finite())
                && metres_per_tile.iter().all(|v| v.is_finite() && *v > 0.)
        }
    };
    if valid {
        Ok(())
    } else {
        Err("Invalid appearance mapping parameters".into())
    }
}

pub(super) fn map_item(
    source: &mut Source<'_>,
    request: &AppearanceRequest,
    product_id: u32,
    item_id: u32,
    budget: &mut super::budget::PlanBudget,
) -> Result<AppearanceItem, String> {
    let item = source.entity(item_id)?;
    if !matches!(item.get(slot::IfcTriangulatedFaceSet::PN_INDEX.index()), None | Some(A::Null)) {
        return Err("PnIndex face sets are not supported yet".into());
    }
    let coordinate_id = item.get_ref(slot::IfcTriangulatedFaceSet::COORDINATES.index()).ok_or("Missing face-set Coordinates")?;
    let coordinate_entity = source.entity(coordinate_id)?;
    if coordinate_entity.ifc_type != IfcType::IfcCartesianPointList3D {
        return Err("Coordinates must be IfcCartesianPointList3D".into());
    }
    let point_count = coordinate_entity.attr(slot::IfcCartesianPointList3D::COORD_LIST).and_then(A::as_list).ok_or("Missing coordinate list")?.len();
    let triangle_count = item.get(slot::IfcTriangulatedFaceSet::COORD_INDEX.index()).and_then(A::as_list).ok_or("Missing face indices")?.len();
    let existing = match request.mapping {
        Mapping::ExistingUv { .. } => Some(existing_uv_source(source, item_id)?),
        _ => None,
    };
    let uv_count = match (&existing, &request.mapping) {
        (Some((_, list)), _) => list.attr(slot::IfcTextureVertexList::TEX_COORDS_LIST).and_then(A::as_list).ok_or("Missing texture coordinate list")?.len(),
        (None, Mapping::Box { .. }) => triangle_count.checked_mul(3).ok_or(super::budget::BUDGET_ERROR)?,
        (None, _) => point_count,
    };
    // Reserve before building projected arrays or invoking canonical meshing.
    budget.reserve(point_count, triangle_count, uv_count)?;
    let mut positions = rows::<3>(coordinate_entity.attr(slot::IfcCartesianPointList3D::COORD_LIST))?;
    let coord_index = triangles(item.get(slot::IfcTriangulatedFaceSet::COORD_INDEX.index()), positions.len())?;
    let (mut tex_coords, tex_coord_index) = match (&request.mapping, existing) {
        (Mapping::ExistingUv {
            scale,
            offset,
            rotation_radians,
        }, Some(existing)) => map_existing_uv(
            existing,
            positions.len(),
            &coord_index,
            (*scale, *offset, *rotation_radians),
        )?,
        (mapping, _) => {
            let frame = match mapping {
                Mapping::Planar { frame, .. } | Mapping::Box { frame, .. } => frame,
                _ => unreachable!(),
            };
            positions_in_frame(source, product_id, &mut positions, *frame)?;
            match mapping {
                Mapping::Planar {
                    origin,
                    axis_u,
                    axis_v,
                    metres_per_tile,
                    ..
                } => {
                    let uv = positions
                        .iter()
                        .map(|p| {
                            let d = subtract(*p, *origin);
                            [
                                dot(d, *axis_u) / metres_per_tile[0],
                                dot(d, *axis_v) / metres_per_tile[1],
                            ]
                        })
                        .collect();
                    (uv, coord_index)
                }
                Mapping::Box {
                    origin,
                    metres_per_tile,
                    ..
                } => project_box_uv(&positions, &coord_index, *origin, *metres_per_tile)?,
                _ => unreachable!(),
            }
        }
    };
    if tex_coords
        .iter()
        .flatten()
        .any(|v| !v.is_finite() || !(*v as f32).is_finite())
    {
        return Err("Mapped UVs exceed finite renderer range".into());
    }
    Ok(AppearanceItem {
        product_id,
        geometry_item_id: item_id,
        tex_coords: std::mem::take(&mut tex_coords),
        tex_coord_index,
        source_indices: Vec::new(),
        target_indices: Vec::new(),
        target_vertex_count: 0,
        preview_corner_uvs: Vec::new(),
        target_corner_normals: Vec::new(),
    })
}

type UvGeometry = (Vec<[f64; 2]>, Vec<[u32; 3]>);

/// The item's one texture map and its type-checked IfcTextureVertexList,
/// decoded once before the plan budget charges the list's rows.
fn existing_uv_source(source: &mut Source<'_>, item_id: u32) -> Result<(DecodedEntity, DecodedEntity), String> {
    let map_id = match source.texture_maps.get(&item_id).map(Vec::as_slice) {
        None => return Err("No existing texture mapping".into()),
        Some([id]) => *id,
        Some(_) => return Err("Ambiguous existing texture maps".into()),
    };
    let map = source.entity(map_id)?;
    let list_id = map.get_ref(slot::IfcIndexedTriangleTextureMap::TEX_COORDS.index()).ok_or("Missing texture coordinate list")?;
    let list = source.entity(list_id)?;
    if list.ifc_type != IfcType::IfcTextureVertexList {
        return Err("TexCoords must be IfcTextureVertexList".into());
    }
    Ok((map, list))
}

fn map_existing_uv(
    (map, list): (DecodedEntity, DecodedEntity),
    positions_len: usize,
    coord_index: &[[u32; 3]],
    uv_transform: ([f64; 2], [f64; 2], f64),
) -> Result<UvGeometry, String> {
    let (scale, offset, rotation_radians) = uv_transform;
    let mut uv = rows::<2>(list.attr(slot::IfcTextureVertexList::TEX_COORDS_LIST))?;
    let indices = match map.get(slot::IfcIndexedTriangleTextureMap::TEX_COORD_INDEX.index()) {
        None | Some(A::Null) => {
            if uv.len() != positions_len {
                return Err("Implicit UVs do not match Coordinates".into());
            }
            coord_index.to_vec()
        }
        value => triangles(value, uv.len())?,
    };
    if indices.len() != coord_index.len() {
        return Err("UV triangle count does not match CoordIndex".into());
    }
    let (sin, cos) = rotation_radians.sin_cos();
    for p in &mut uv {
        let x = p[0] * scale[0];
        let y = p[1] * scale[1];
        *p = [x * cos - y * sin + offset[0], x * sin + y * cos + offset[1]];
    }
    Ok((uv, indices))
}

fn project_box_uv(
    positions: &[[f64; 3]],
    coord_index: &[[u32; 3]],
    origin: [f64; 3],
    metres_per_tile: [f64; 3],
) -> Result<UvGeometry, String> {
    let mut uv = Vec::with_capacity(coord_index.len() * 3);
    let mut indices = Vec::with_capacity(coord_index.len());
    for tri in coord_index {
        let pts = tri.map(|i| positions[i as usize - 1]);
        let a = subtract(pts[1], pts[0]);
        let b = subtract(pts[2], pts[0]);
        let n = [
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0],
        ];
        if !n.iter().all(|v| v.is_finite()) || dot(n, n) <= 1e-24 {
            return Err("Degenerate box projection triangle".into());
        }
        let axis = if n[0].abs() >= n[1].abs() && n[0].abs() >= n[2].abs() {
            0
        } else if n[1].abs() >= n[2].abs() {
            1
        } else {
            2
        };
        let (u, v) = match axis {
            0 => (1, 2),
            1 => (0, 2),
            _ => (0, 1),
        };
        let base = uv.len() as u32;
        for p in pts {
            let d = subtract(p, origin);
            uv.push([d[u] / metres_per_tile[u], d[v] / metres_per_tile[v]]);
        }
        indices.push([base + 1, base + 2, base + 3]);
    }
    Ok((uv, indices))
}

/// Canonical IFC unit/placement conversion, shared by UV mapping and scan sampling.
pub(super) fn positions_in_frame(source: &mut Source<'_>, product_id: u32, positions: &mut [[f64; 3]], frame: MappingFrame) -> Result<(), String> {
    let scale = source.decoder.length_unit_scale();
    if !scale.is_finite() || scale <= 0. {
        return Err("Invalid model length unit scale".into());
    }
    source.check_units(product_id)?;
    let transform = if matches!(frame, MappingFrame::World) {
        // Shared canonical placement resolver (translation in metres).
        let product = source.entity(product_id)?;
        source.validate_world_placement(&product)?;
        Some(
            GeometryRouter::with_scale(scale)
                .resolve_scaled_placement(&product, &mut source.decoder)
                .map_err(|e| e.to_string())?,
        )
    } else {
        None
    };
    for p in positions {
        *p = p.map(|v| v * scale);
        if let Some(m) = transform {
            let [x, y, z] = *p;
            *p = [
                m[0] * x + m[4] * y + m[8] * z + m[12],
                m[1] * x + m[5] * y + m[9] * z + m[13],
                m[2] * x + m[6] * y + m[10] * z + m[14],
            ];
        }
        // Unit scale or placement can overflow finite file coordinates; the
        // transfer target caller has no later finiteness check (#14048).
        if p.iter().any(|v| !v.is_finite()) {
            return Err("Mapped positions exceed the finite coordinate range".into());
        }
    }
    Ok(())
}
