// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! LandXML 1.2 TIN export of the graded terrain.

use crate::earthworks::GradedTerrainMesh;
use std::collections::HashMap;
use std::fmt::Write as _;

/// Decimals to weld vertices at, from a clean millimetre to all that f64 holds at
/// national coordinates. The next one is used only if the last would change a face.
const WELD_DECIMALS: [usize; 6] = [3, 4, 5, 6, 7, 8];

/// Share of a face, seen from the front and from above, that writing may change.
const MAX_CHANGE: f64 = 5e-2;

/// Points, and the corners of each face as indices into them.
type Welded = (Vec<[f64; 3]>, Vec<[usize; 3]>);

/// The distinct vertices of a mesh at one welding distance, with the face corners
/// that use them. `None` if a face would not be written as it is.
fn weld(mesh: &GradedTerrainMesh, decimals: usize) -> Option<Welded> {
    let scale = 10f64.powi(decimals as i32);
    let local: Vec<[f64; 3]> =
        mesh.positions.chunks_exact(3).map(|p| [f64::from(p[0]), f64::from(p[1]), f64::from(p[2])]).collect();
    let mut seen = HashMap::<[i64; 3], usize>::with_capacity(local.len());
    let mut points = Vec::<[f64; 3]>::new();
    let remap: Vec<usize> = local
        .iter()
        .map(|p| {
            *seen.entry(p.map(|v| (v * scale).round() as i64)).or_insert_with(|| {
                points.push(*p);
                points.len() - 1
            })
        })
        .collect();
    // One decimal more than the welding distance, as written to the file.
    let written = |p: [f64; 3]| -> [f64; 3] {
        std::array::from_fn(|k| ((mesh.origin[k] + p[k]) * scale * 10.0).round() / (scale * 10.0) - mesh.origin[k])
    };
    let normal = |[a, b, c]: [[f64; 3]; 3]| {
        let (u, v): ([f64; 3], [f64; 3]) = (std::array::from_fn(|k| b[k] - a[k]), std::array::from_fn(|k| c[k] - a[k]));
        [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    };
    let mut faces = Vec::with_capacity(mesh.indices.len() / 3);
    for f in mesh.indices.chunks_exact(3) {
        let corners = [f[0], f[1], f[2]].map(|i| i as usize);
        let face = corners.map(|i| remap[i]);
        let (was, is) = (normal(corners.map(|i| local[i])), normal(face.map(|i| written(points[i]))));
        let length = |n: [f64; 3]| n[0].hypot(n[1]).hypot(n[2]);
        let changed = length(std::array::from_fn(|k| is[k] - was[k]));
        // Also from above: a steep face has to keep the little ground it covers.
        if changed > MAX_CHANGE * length(was) || (is[2] - was[2]).abs() > MAX_CHANGE * was[2].abs() || length(was) == 0.0 {
            return None;
        }
        faces.push(face);
    }
    Some((points, faces))
}

/// The date and time in the header, which LandXML 1.2 requires. They come from the
/// caller, so that the same request always gives the same file.
pub(crate) struct Stamp<'a> {
    date: &'a str,
    time: &'a str,
}

impl<'a> Stamp<'a> {
    pub(crate) fn new(date: Option<&'a str>, time: Option<&'a str>) -> Result<Self, String> {
        let (Some(date), Some(time)) = (date, time) else {
            return Err("include_landxml needs landxml_date (YYYY-MM-DD) and landxml_time (HH:MM:SS)".into());
        };
        let within = |text: &str, shape: &str, ranges: [std::ops::RangeInclusive<u32>; 3]| {
            let separator = if shape.contains('-') { '-' } else { ':' };
            let same = |(a, b): (&str, &str)| a.len() == b.len() && a.bytes().all(|c| c.is_ascii_digit());
            text.split(separator).count() == 3
                && text.split(separator).zip(shape.split(separator)).all(same)
                && text.split(separator).zip(ranges).all(|(part, range)| part.parse::<u32>().is_ok_and(|n| range.contains(&n)))
        };
        // Only `within` makes sure that these are three numbers.
        let part = |i: usize| date.split('-').nth(i).and_then(|part| part.parse::<u32>().ok()).unwrap_or(0);
        let leap = part(0).is_multiple_of(4) && (!part(0).is_multiple_of(100) || part(0).is_multiple_of(400));
        let days = match part(1) { 2 => 28 + u32::from(leap), 4 | 6 | 9 | 11 => 30, _ => 31 };
        if !within(date, "YYYY-MM-DD", [1..=9999, 1..=12, 1..=days]) {
            return Err("landxml_date must be a date as YYYY-MM-DD".into());
        }
        if !within(time, "HH:MM:SS", [0..=23, 0..=59, 0..=59]) {
            return Err("landxml_time must be a time as HH:MM:SS".into());
        }
        Ok(Self { date, time })
    }
}

/// Write every face of the mesh, or refuse: a surface with missing faces looks
/// complete to the program that reads it.
pub(crate) fn encode_landxml_tin(mesh: &GradedTerrainMesh, stamp: &Stamp<'_>) -> Result<String, String> {
    let (decimals, (points, faces)) = WELD_DECIMALS
        .iter()
        .find_map(|&d| weld(mesh, d).map(|welded| (d + 1, welded)))
        .ok_or("LandXML cannot hold every face of the graded terrain: some are too thin to write down")?;
    let mut xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <LandXML xmlns=\"http://www.landxml.org/schema/LandXML-1.2\" version=\"1.2\" date=\"{}\" time=\"{}\">\n\
         <Units><Metric linearUnit=\"meter\" areaUnit=\"squareMeter\" volumeUnit=\"cubicMeter\" \
         temperatureUnit=\"celsius\" pressureUnit=\"milliBars\" elevationUnit=\"meter\"/></Units>\n\
         <Surfaces><Surface name=\"IfcLiteGradedTerrain\"><Definition surfType=\"TIN\">\n<Pnts>\n",
        stamp.date, stamp.time,
    );
    for (i, p) in points.iter().enumerate() {
        let [x, y, z]: [f64; 3] = std::array::from_fn(|k| mesh.origin[k] + p[k]);
        let _ = writeln!(xml, "<P id=\"{}\">{y:.decimals$} {x:.decimals$} {z:.decimals$}</P>", i + 1);
    }
    xml.push_str("</Pnts>\n<Faces>\n");
    for [a, b, c] in faces {
        let _ = writeln!(xml, "<F>{} {} {}</F>", a + 1, b + 1, c + 1);
    }
    xml.push_str("</Faces>\n</Definition></Surface></Surfaces>\n</LandXML>\n");
    Ok(xml)
}
