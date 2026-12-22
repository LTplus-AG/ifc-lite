// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

#[path = "exposure_bvh.rs"]
mod exposure_bvh;
#[path = "exposure_cells.rs"]
mod exposure_cells;

use self::exposure_bvh::{dot, Blocker, Origin, Receiver, TriangleBvh, Vec3};
use self::exposure_cells::{cell_origin, cell_points};
use crate::types::{Face, Source};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
struct Schedule {
    daylight: Vec<Daylight>,
    energy: Option<Vec<Weather>>,
}

#[derive(Deserialize)]
struct Daylight {
    direction: Vec3,
    hours: f64,
}

#[derive(Deserialize)]
struct Weather {
    direction: Option<Vec3>,
    hours: f64,
    dni: f64,
    dhi: f64,
    ghi: f64,
    temperature: f64,
    wind: f64,
}

#[derive(Clone, Copy)]
struct Ray {
    direction: Vec3,
}

impl Ray {
    fn blocker(self, scene: &TriangleBvh, origin: Origin<'_>) -> Option<Blocker> {
        scene.nearest(origin, self.direction).map(|(_, kind)| kind)
    }
}

fn sky_rays() -> Vec<Ray> {
    (0..256)
        .map(|i| {
            let up = (f64::from(i) + 0.5) / 256.0;
            let azimuth = f64::from(i) * std::f64::consts::PI * (3.0 - 5.0_f64.sqrt());
            let horizontal = (1.0 - up * up).sqrt();
            Ray {
                direction: [horizontal * azimuth.cos(), up, horizontal * azimuth.sin()],
            }
        })
        .collect()
}

fn reference_ac(poa: f64, temperature: f64, wind: f64) -> f64 {
    let cell_temperature = temperature + poa / (25.0 + 6.84 * wind);
    let dc = poa / 1000.0 * 430.0 * (1.0 - 0.0035 * (cell_temperature - 25.0));
    (dc * 0.9 * 0.96).clamp(0.0, 400.0)
}

struct FaceEnergy<'a> {
    beams: Vec<(&'a Weather, Option<(Ray, f64)>)>,
    sky: Vec<(Ray, f64)>,
    sky_weight: f64,
    sky_tilt: f64,
    ground: f64,
    lower: Vec<(Ray, f64)>,
}

#[derive(Default)]
struct EnergyTotals {
    direct: f64,
    diffuse: f64,
    total: f64,
    ac: f64,
    ac_loss: [f64; 3],
}

impl<'a> FaceEnergy<'a> {
    fn new(samples: &'a [Weather], sky: &[Ray], normal: Vec3) -> Self {
        let beams = samples
            .iter()
            .map(|sample| {
                let beam = sample
                    .direction
                    .filter(|d| d[1] > 0.)
                    .and_then(|direction| {
                        let poa = dot(direction, normal).max(0.0) * sample.dni;
                        (poa > 0.0).then_some((Ray { direction }, poa))
                    });
                (sample, beam)
            })
            .collect();
        let lower = sky
            .iter()
            .filter_map(|&ray| {
                let [x, y, z] = ray.direction;
                let direction = [x, -y, z];
                let weight = dot(direction, normal);
                (weight > 0.).then_some((Ray { direction }, weight))
            })
            .collect();
        let sky: Vec<_> = sky
            .iter()
            .filter_map(|&ray| {
                let cosine = dot(ray.direction, normal);
                (cosine > 0.0).then_some((ray, cosine))
            })
            .collect();
        let sky_weight = sky.iter().map(|(_, cosine)| cosine).sum();
        Self {
            beams,
            sky,
            sky_weight,
            lower,
            sky_tilt: (1.0 + normal[1]) / 2.0,
            ground: 0.2 * (1.0 - normal[1]) / 2.0,
        }
    }

    fn calculate(&self, scene: &TriangleBvh, origin: Origin<'_>) -> EnergyTotals {
        let mut visible_weight = 0.0;
        let mut blocked_weight = [0.0; 3];
        for &(ray, cosine) in &self.sky {
            if let Some(blocker) = ray.blocker(scene, origin) {
                blocked_weight[blocker as usize] += cosine;
            } else {
                visible_weight += cosine;
            }
        }
        let (sky_factor, blocked_sky) = if self.sky_weight > 0.0 {
            (
                self.sky_tilt * visible_weight / self.sky_weight,
                blocked_weight.map(|weight| self.sky_tilt * weight / self.sky_weight),
            )
        } else {
            (0.0, [0.0; 3])
        };

        // Terrain is the reflecting surface. Intervening opaque structures
        // remove their share of the cosine-weighted ground view.
        let mut blocked_ground = [0.; 3];
        let mut lower_weight = 0.;
        for &(ray, weight) in &self.lower {
            lower_weight += weight;
            if let Some(kind @ (Blocker::Ifc | Blocker::Building)) = ray.blocker(scene, origin) {
                blocked_ground[kind as usize] += weight;
            }
        }
        if lower_weight > 0. {
            blocked_ground = blocked_ground.map(|w| self.ground * w / lower_weight);
        }
        let ground = (self.ground - blocked_ground.iter().sum::<f64>()).max(0.);
        let mut totals = EnergyTotals::default();
        for &(weather, beam) in &self.beams {
            let mut blocked_poa: [f64; 3] = std::array::from_fn(|i| {
                blocked_sky[i] * weather.dhi + blocked_ground[i] * weather.ghi
            });
            let mut direct = 0.0;
            if let Some((ray, poa)) = beam {
                if let Some(blocker) = ray.blocker(scene, origin) {
                    blocked_poa[blocker as usize] += poa;
                } else {
                    direct = poa;
                }
            }
            let diffuse = weather.dhi * sky_factor;
            let poa = direct + diffuse + ground * weather.ghi;
            let ac = reference_ac(poa, weather.temperature, weather.wind);
            let hours = weather.hours;
            totals.direct += direct * hours;
            totals.diffuse += diffuse * hours;
            totals.total += poa * hours;
            totals.ac += ac * hours;

            // Allocate the nonlinear AC difference by each category's share of blocked POA.
            let lost_poa: f64 = blocked_poa.iter().sum();
            if lost_poa > 0.0 {
                let unshaded_ac = reference_ac(poa + lost_poa, weather.temperature, weather.wind);
                let loss = (unshaded_ac - ac) * hours;
                for (total, blocked) in totals.ac_loss.iter_mut().zip(blocked_poa) {
                    *total += loss * blocked / lost_poa;
                }
            }
        }
        totals
    }
}

/// Compute row-major values for each receiver face, in face order.
pub fn calculate(
    sources: &[Source],
    faces: &[Face],
    schedule: &Value,
    progress: &mut dyn FnMut(f64),
) -> Result<Value, String> {
    try_calculate(sources, &faces.iter().collect::<Vec<_>>(), schedule, &mut |v| {
        progress(v);
        Ok(())
    })
}

fn normalize_directions(schedule: &mut Schedule) -> Result<(), String> {
    for direction in schedule
        .daylight
        .iter_mut()
        .map(|d| &mut d.direction)
        .chain(
            schedule
                .energy
                .iter_mut()
                .flatten()
                .filter_map(|e| e.direction.as_mut()),
        )
    {
        let length = direction[0].hypot(direction[1]).hypot(direction[2]);
        if !length.is_finite() || length == 0.0 {
            return Err("Invalid solar direction".into());
        }
        *direction = direction.map(|component| component / length);
    }
    Ok(())
}

fn face_cells_json(
    shadow_by_category: [Vec<f64>; 3],
    hours: Vec<f64>,
    shadow: Vec<f64>,
    energy_grids: Option<[Vec<f64>; 7]>,
) -> Value {
    let [ifc, building, terrain] = shadow_by_category;
    let mut cells = json!({
        "hours": hours, "shadow": shadow, "ifcShadow": ifc,
        "buildingShadow": building, "terrainShadow": terrain,
    });
    if let Some(grids) = energy_grids {
        let names = [
            "direct",
            "diffuse",
            "total",
            "ac",
            "ifcAcLoss",
            "buildingAcLoss",
            "terrainAcLoss",
        ];
        for (name, grid) in names.into_iter().zip(grids) {
            cells[name] = json!(grid);
        }
    }
    cells
}

pub(crate) fn try_calculate(
    sources: &[Source],
    faces: &[&Face],
    schedule: &Value,
    progress: &mut dyn FnMut(f64) -> Result<(), String>,
) -> Result<Value, String> {
    progress(0.0)?;
    if faces.is_empty() {
        progress(1.0)?;
        return Ok(json!([]));
    }

    if ["horizon", "profiles"]
        .iter()
        .any(|key| !schedule[key].is_null())
    {
        return Err(
            "Supply terrain triangles for each study. Site horizon angles are for preview only."
                .into(),
        );
    }
    let mut schedule = Schedule::deserialize(schedule).map_err(|error| error.to_string())?;
    normalize_directions(&mut schedule)?;
    let scene = TriangleBvh::new(sources)?;
    let daylight: Vec<_> = schedule
        .daylight
        .iter()
        .filter(|sample| sample.direction[1] > 0.)
        .map(|sample| {
            (
                Ray {
                    direction: sample.direction,
                },
                sample.hours,
            )
        })
        .collect();
    let sky = schedule.energy.as_ref().map(|_| sky_rays());
    let total_cells: usize = faces.iter().map(|face| face.areas.len()).sum();
    let stride = (total_cells / 200).max(1);
    let mut completed = 0;
    let mut values = Vec::with_capacity(faces.len());

    for face in faces {
        // Incidence and sky/ground view factors treat the normal as a unit vector.
        let squared = dot(face.normal, face.normal);
        if !squared.is_finite() || (squared - 1.).abs() > 1e-6 {
            return Err(format!("Invalid unit normal for solar face {}", face.id));
        }
        let points = cell_points(face)?;
        let receiver = Receiver::new(face, &scene);
        let incident: Vec<_> = daylight
            .iter()
            .copied()
            .filter(|(ray, _)| dot(ray.direction, face.normal) > 0.0)
            .collect();
        let eligible_hours: f64 = incident.iter().map(|(_, hours)| hours).sum();
        let energy = schedule
            .energy
            .as_deref()
            .zip(sky.as_deref())
            .map(|(samples, sky)| FaceEnergy::new(samples, sky, face.normal));
        let grid = || vec![0.0; points.len()];
        let mut hours = grid();
        let mut shadow = grid();
        let mut shadow_by_category = std::array::from_fn::<_, 3, _>(|_| grid());
        let mut energy_grids = energy
            .as_ref()
            .map(|_| std::array::from_fn::<_, 7, _>(|_| grid()));

        for (i, point) in points.into_iter().enumerate() {
            if face.areas[i] > 0.0 {
                let point = point.ok_or_else(|| {
                    format!(
                        "Missing clipped geometry for solar face {}, cell {i}",
                        face.key
                    )
                })?;
                let origin = Origin {
                    point: cell_origin(face, point),
                    receiver: &receiver,
                };
                // Even finite coordinates can overflow during the world transform.
                if !origin.point.into_iter().all(f64::is_finite) {
                    return Err(format!("Invalid ray origin for solar face {}", face.id));
                }
                for &(ray, duration) in &incident {
                    if let Some(blocker) = ray.blocker(&scene, origin) {
                        shadow_by_category[blocker as usize][i] += duration;
                    } else {
                        hours[i] += duration;
                    }
                }
                shadow[i] = eligible_hours - hours[i];

                if let (Some(energy), Some(grids)) = (&energy, &mut energy_grids) {
                    let totals = energy.calculate(&scene, origin);
                    let [ifc, building, terrain] = totals.ac_loss;
                    let amounts = [
                        totals.direct,
                        totals.diffuse,
                        totals.total,
                        totals.ac,
                        ifc,
                        building,
                        terrain,
                    ];
                    for (grid, amount) in grids.iter_mut().zip(amounts) {
                        grid[i] = amount / 1000.0;
                    }
                }
            }
            completed += 1;
            if completed < total_cells && completed % stride == 0 {
                progress(completed as f64 / total_cells as f64)?;
            }
        }

        values.push(face_cells_json(shadow_by_category, hours, shadow, energy_grids));
    }

    progress(1.0)?;
    Ok(Value::Array(values))
}

#[cfg(test)]
#[path = "exposure_tests.rs"]
mod tests;
