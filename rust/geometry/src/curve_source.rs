// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Basis and trim facts shared by analytic descriptions and sampled geometry.

use crate::math::tol;
use crate::{Error, Result, Vector3};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcType};

pub(crate) fn invalid(message: &str) -> Error {
    Error::geometry(message.to_string())
}

pub(crate) fn resolve(
    attr: Option<&AttributeValue>,
    decoder: &mut EntityDecoder,
) -> Result<DecodedEntity> {
    let attr = attr.ok_or_else(|| invalid("missing curve reference"))?;
    decoder
        .resolve_ref(attr)?
        .ok_or_else(|| invalid("curve reference cannot be resolved"))
}

/// Admit curve coordinates for the `f32` mesh (#7765, D3/D13): a real that is
/// non-finite, or finite beyond `f32` range (`1.E39`), narrows to an infinity
/// in every vertex built from it, so the curve is refused (the caller's `Err`
/// is counted as a dropped item) rather than meshed. The one home for the
/// `IfcIndexedPolyCurve` readers (profile, directrix, analytic).
pub(crate) fn admit_f32_range(values: impl IntoIterator<Item = f64>) -> Result<()> {
    if values.into_iter().all(|v| (v as f32).is_finite()) {
        Ok(())
    } else {
        Err(invalid(
            "curve coordinate is non-finite or beyond f32 range",
        ))
    }
}

pub(crate) fn point_values(values: &[AttributeValue]) -> Result<[f64; 3]> {
    if values.len() < 2 {
        return Err(invalid("Cartesian point has fewer than two coordinates"));
    }
    let mut point = [0.0; 3];
    for i in 0..values.len().min(3) {
        point[i] = values[i]
            .as_float()
            .ok_or_else(|| invalid("invalid Cartesian coordinate"))?;
        admit_f32_range([point[i]])?;
    }
    Ok(point)
}

pub(crate) fn point_from_ref(
    attr: &AttributeValue,
    decoder: &mut EntityDecoder,
) -> Result<[f64; 3]> {
    // Preserve the shape-based reads of unchecked references. A STEP
    // reference can name another entity even if its list is usable here.
    let point = resolve(Some(attr), decoder)?;
    point_values(
        point
            .list_at(slot::IfcCartesianPoint::COORDINATES.index())
            .ok_or_else(|| invalid("CartesianPoint missing Coordinates"))?,
    )
}

/// Consumer-specific recovery remains explicit; profile migrations use the
/// canonical, counted entity leaf contract without widening other callers.
#[derive(Clone, Copy)]
pub(crate) enum CartesianTrimRead {
    RecoverInvalid,
    RequireValid,
    CanonicalLeaf,
}

fn trim_cartesian_point(
    value: &AttributeValue,
    decoder: &mut EntityDecoder,
    policy: CartesianTrimRead,
) -> Result<Option<[f64; 3]>> {
    if matches!(policy, CartesianTrimRead::CanonicalLeaf) {
        let id = value
            .as_entity_ref()
            .ok_or_else(|| invalid("Trim point is not a reference"))?;
        let point = decoder.point3(id)?;
        admit_f32_range(point)?;
        return Ok(Some(point));
    }
    let tolerant = matches!(policy, CartesianTrimRead::RecoverInvalid);
    let resolved = resolve(Some(value), decoder);
    let point = match resolved {
        Ok(entity) => entity,
        Err(_) if tolerant => return Ok(None),
        Err(error) => return Err(error),
    };
    if point.ifc_type != IfcType::IfcCartesianPoint {
        return if tolerant {
            Ok(None)
        } else {
            Err(invalid("Trim point is not an IfcCartesianPoint"))
        };
    }
    match point.list_at(slot::IfcCartesianPoint::COORDINATES).map(point_values) {
        Some(Ok(coords)) => Ok(Some(coords)),
        Some(Err(_)) | None if tolerant => Ok(None),
        Some(Err(error)) => Err(error),
        None => Err(invalid("CartesianPoint missing Coordinates")),
    }
}

pub(crate) fn vector_from_ref(
    attr: &AttributeValue,
    decoder: &mut EntityDecoder,
) -> Result<Vector3<f64>> {
    let direction = resolve(Some(attr), decoder)?;
    let p = point_values(
        direction
            .list_at(slot::IfcDirection::DIRECTION_RATIOS.index())
            .ok_or_else(|| invalid("Direction missing DirectionRatios"))?,
    )?;
    Vector3::from(p)
        .try_normalize(tol::DIRECTION_MIN_LEN)
        .ok_or_else(|| invalid("invalid zero Direction"))
}

pub(crate) fn line_basis(
    line: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<([f64; 3], [f64; 3])> {
    let origin = point_from_ref(
        line.attr(slot::IfcLine::PNT)
            .ok_or_else(|| invalid("Line missing Pnt"))?,
        decoder,
    )?;
    let vector = resolve(line.attr(slot::IfcLine::DIR), decoder)?;
    let direction = vector_from_ref(
        vector
            .attr(slot::IfcVector::ORIENTATION.index())
            .ok_or_else(|| invalid("Vector missing Orientation"))?,
        decoder,
    )?;
    let magnitude = vector
        .real_at(slot::IfcVector::MAGNITUDE.index())
        .ok_or_else(|| invalid("Vector missing Magnitude"))?;
    if !magnitude.is_finite() {
        return Err(invalid("non-finite vector magnitude"));
    }
    Ok((origin, (direction * magnitude).into()))
}

/// Missing or nonnumeric components default to zero on the mesh path.
fn mesh_components(values: &[AttributeValue]) -> [f64; 3] {
    std::array::from_fn(|i| {
        values.get(i).and_then(AttributeValue::as_float).unwrap_or(0.0)
    })
}

/// Preserve the mesh reader's recovery for malformed line coordinates and
/// vectors. Analytic descriptions use [`line_basis`] and reject these values.
pub(crate) fn mesh_line_basis(
    line: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<([f64; 3], [f64; 3])> {
    // get_line_points_3d is public and may receive the wrong record type.
    let pnt = resolve(line.attr(slot::IfcLine::PNT.index()), decoder)?;
    let coords = pnt
        .list_at(slot::IfcCartesianPoint::COORDINATES.index())
        .ok_or_else(|| invalid("Line Pnt missing coordinates"))?;
    let origin = mesh_components(coords);

    let vector = resolve(line.attr(slot::IfcLine::DIR.index()), decoder)?;
    let magnitude = vector
        .real_at(slot::IfcVector::MAGNITUDE.index())
        .unwrap_or(1.0);
    let orientation = vector
        .attr(slot::IfcVector::ORIENTATION.index())
        .and_then(|a| decoder.resolve_ref(a).ok().flatten())
        .and_then(|direction| {
            let ratios = direction.list_at(slot::IfcDirection::DIRECTION_RATIOS.index())?;
            Some(Vector3::from(mesh_components(ratios)))
        })
        .and_then(|v| v.try_normalize(tol::DIRECTION_MIN_LEN))
        .unwrap_or_else(Vector3::x);
    Ok((origin, (orientation * magnitude).into()))
}

pub(crate) fn trim_point(
    attr: Option<&AttributeValue>,
    origin: [f64; 3],
    v: [f64; 3],
    cartesian: bool,
    point_policy: CartesianTrimRead,
    decoder: &mut EntityDecoder,
) -> Result<Option<[f64; 3]>> {
    let Some(values) = attr.and_then(AttributeValue::as_list) else {
        return Ok(None);
    };
    let mut param = None;
    let mut point = None;
    for value in values {
        if value.as_entity_ref().is_some() {
            point = trim_cartesian_point(value, decoder, point_policy)?.or(point);
        } else if let Some(typed) = value.typed_value("IFCPARAMETERVALUE") {
            param = typed.as_float();
        } else if value.as_typed().is_none() && value.as_list().is_none() {
            param = value.as_float().or(param);
        }
    }
    let from_param = param.map(|t| std::array::from_fn(|i| origin[i] + v[i] * t));
    Ok(if cartesian {
        point.or(from_param)
    } else {
        from_param.or(point)
    })
}

pub(crate) fn circle_basis(
    circle: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<([f64; 3], [f64; 3], [f64; 3], [f64; 3], f64)> {
    let placement = resolve(circle.attr(slot::IfcCircle::POSITION), decoder)?;
    let center = point_from_ref(
        placement
            .attr(slot::IfcPlacement::LOCATION.index())
            .ok_or_else(|| invalid("Placement missing Location"))?,
        decoder,
    )?;
    let radius = circle
        .real_at(slot::IfcCircle::RADIUS)
        .filter(|r| r.is_finite() && *r > 0.0)
        .ok_or_else(|| invalid("Circle has invalid Radius"))?;
    let (normal, x, y) = if placement.ifc_type == IfcType::IfcAxis2Placement3D {
        let frame = crate::placement::Axis2Placement::read_3d(&placement, decoder)?.matrix();
        (
            [frame[(0, 2)], frame[(1, 2)], frame[(2, 2)]],
            [frame[(0, 0)], frame[(1, 0)], frame[(2, 0)]],
            [frame[(0, 1)], frame[(1, 1)], frame[(2, 1)]],
        )
    } else if placement.ifc_type == IfcType::IfcAxis2Placement2D {
        let x = placement
            .attr(slot::IfcAxis2Placement2D::REF_DIRECTION)
            .filter(|a| !a.is_null())
            .map(|a| vector_from_ref(a, decoder))
            .transpose()?
            .unwrap_or(Vector3::x());
        let x = Vector3::new(x.x, x.y, 0.0)
            .try_normalize(tol::DIRECTION_MIN_LEN)
            .ok_or_else(|| invalid("invalid planar circle RefDirection"))?;
        ([0.0, 0.0, 1.0], x.into(), [-x.y, x.x, 0.0])
    } else {
        return Err(invalid("Circle Position is not an Axis2Placement"));
    };
    Ok((center, normal, x, y, radius))
}

pub(crate) fn trim_angle(
    attr: Option<&AttributeValue>,
    center: [f64; 3],
    x: [f64; 3],
    y: [f64; 3],
    cartesian: bool,
    point_policy: CartesianTrimRead,
    decoder: &mut EntityDecoder,
) -> Result<Option<f64>> {
    let Some(values) = attr.and_then(AttributeValue::as_list) else {
        return Ok(None);
    };
    let mut param = None;
    let mut point = None;
    for value in values {
        if value.as_entity_ref().is_some() {
            point = trim_cartesian_point(value, decoder, point_policy)?.or(point);
        } else if let Some(typed) = value.typed_value("IFCPARAMETERVALUE") {
            param = typed.as_float();
        } else if value.as_typed().is_none() && value.as_list().is_none() {
            param = value.as_float().or(param);
        }
    }
    let from_point = point.map(|p| {
        let d = Vector3::from(p) - Vector3::from(center);
        d.dot(&Vector3::from(y)).atan2(d.dot(&Vector3::from(x)))
    });
    let from_param = param.map(|v| v * decoder.plane_angle_to_radians());
    Ok(if cartesian {
        from_point.or(from_param)
    } else {
        from_param.or(from_point)
    })
}
