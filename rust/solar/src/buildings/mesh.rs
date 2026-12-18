// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{
    cross, edges, heights, osm, Bounds, Input, Point, Polygon, MAX_RING, MAX_TRIANGLE_VALUES,
};

pub(super) struct RoofMesh {
    points: Vec<Point>,
    indices: Vec<usize>,
    bounds: Bounds,
}

impl RoofMesh {
    pub fn ground(&self, input: &Input) -> f64 {
        input.ground.sample(self.bounds.center())
    }

    pub fn new(polygon: &Polygon) -> Result<Self, String> {
        let count = polygon.outer.len() + polygon.holes.iter().map(Vec::len).sum::<usize>();
        if count > MAX_RING {
            return Err("Building polygon vertex budget exceeded".into());
        }
        let mut points = polygon.outer.clone();
        let mut holes = Vec::new();
        for ring in &polygon.holes {
            holes.push(points.len());
            points.extend(ring);
        }
        let flat: Vec<_> = points.iter().flatten().copied().collect();
        let indices = earcutr::earcut(&flat, &holes, 2).unwrap_or_default();
        Ok(Self {
            points,
            indices,
            bounds: Bounds::of(&polygon.outer),
        })
    }

    pub fn projected_triangles<'a>(
        &'a self,
        input: &'a Input,
    ) -> impl Iterator<Item = [Point; 3]> + 'a {
        self.indices.chunks_exact(3).map(|indices| {
            self.triangle(indices).map(|point| {
                let [x, _, z] = input.place(point, 0.0);
                [x, z]
            })
        })
    }

    pub fn append(
        &self,
        input: &Input,
        polygon: &Polygon,
        tags: &osm::Tags,
        height: f64,
        triangles: &mut Vec<f64>,
        values: &mut usize,
    ) -> Result<(), String> {
        if self.indices.is_empty() {
            return Ok(());
        }
        let minimum = heights::minimum(tags);
        if minimum >= height {
            return Err("Building height must exceed its minimum height".into());
        }
        let ground = self.ground(input);
        let roof = Roof::new(tags, &polygon.outer, (height - minimum).max(0.0));
        let mut writer = Writer {
            input,
            triangles,
            values,
            reverse: input.east[0] * input.north[2] > input.east[2] * input.north[0],
        };
        let roof_vertex = |p| (p, ground + height - roof.drop(p));
        let base_vertex = |p| (p, ground + minimum);
        for indices in self.indices.chunks_exact(3) {
            let [a, mut b, mut c] = self.triangle(indices);
            if cross(a, b, c) < 0.0 {
                std::mem::swap(&mut b, &mut c);
            }
            let triangle = [a, b, c];
            if let Some(ridge) = roof.ridge() {
                for side in [-1.0, 1.0] {
                    let clipped = clip(&triangle, ridge, side);
                    for pair in clipped.get(1..).unwrap_or_default().windows(2) {
                        writer.push([
                            roof_vertex(clipped[0]),
                            roof_vertex(pair[0]),
                            roof_vertex(pair[1]),
                        ])?;
                    }
                }
            } else {
                writer.push(triangle.map(roof_vertex))?;
            }
        }
        for ring in std::iter::once(&polygon.outer).chain(&polygon.holes) {
            for (a, b) in edges(ring) {
                let mut wall = |a, b| {
                    let (base_a, base_b) = (base_vertex(a), base_vertex(b));
                    let (top_a, top_b) = (roof_vertex(a), roof_vertex(b));
                    if top_b.1 > base_b.1 {
                        writer.push([base_a, base_b, top_b])?;
                    }
                    if top_a.1 > base_a.1 {
                        writer.push([base_a, top_b, top_a])?;
                    }
                    Ok::<_, String>(())
                };
                if let Some(mid) = roof.ridge().and_then(|ridge| ridge.intersection(a, b)) {
                    wall(a, mid)?;
                    wall(mid, b)?;
                } else {
                    wall(a, b)?;
                }
            }
        }
        Ok(())
    }

    fn triangle(&self, indices: &[usize]) -> [Point; 3] {
        std::array::from_fn(|i| self.points[indices[i]])
    }
}

struct Writer<'a> {
    input: &'a Input,
    triangles: &'a mut Vec<f64>,
    values: &'a mut usize,
    reverse: bool,
}

impl Writer<'_> {
    fn push(&mut self, mut triangle: [(Point, f64); 3]) -> Result<(), String> {
        if *self.values + 9 > MAX_TRIANGLE_VALUES {
            return Err("Building triangle budget exceeded".into());
        }
        if self.reverse {
            triangle.swap(1, 2);
        }
        for (point, height) in triangle {
            self.triangles.extend(self.input.place(point, height));
        }
        *self.values += 9;
        Ok(())
    }
}

#[derive(Clone, Copy)]
struct Ridge {
    axis: Point,
    level: f64,
}

impl Ridge {
    fn distance(self, [x, y]: Point) -> f64 {
        x * self.axis[0] + y * self.axis[1] - self.level
    }

    fn intersection(self, a: Point, b: Point) -> Option<Point> {
        let (u, v) = (self.distance(a), self.distance(b));
        if (u < 0.0 && v > 0.0) || (u > 0.0 && v < 0.0) {
            let t = u / (u - v);
            Some(std::array::from_fn(|i| a[i] + t * (b[i] - a[i])))
        } else {
            None
        }
    }
}

fn clip(triangle: &[Point], ridge: Ridge, side: f64) -> Vec<Point> {
    let mut clipped = Vec::with_capacity(4);
    for (a, b) in edges(triangle) {
        if ridge.distance(a) * side >= 0.0 {
            clipped.push(a);
        }
        if let Some(point) = ridge.intersection(a, b) {
            clipped.push(point);
        }
    }
    clipped
}

enum Roof {
    Flat,
    Sloped {
        ridge: Ridge,
        span: f64,
        height: f64,
        gabled: bool,
    },
}

impl Roof {
    fn new(tags: &osm::Tags, outer: &[Point], height: f64) -> Self {
        let gabled = match tags.get("roof:shape").map(String::as_str) {
            Some("gabled") => true,
            Some("skillion") => false,
            _ => return Self::Flat,
        };
        let roof_height = heights::roof_height(tags).min(height);
        if roof_height == 0.0 {
            return Self::Flat;
        }
        let across = tags
            .get("roof:orientation")
            .is_some_and(|tag| tag == "across");
        let direction = tags
            .get("roof:direction")
            .and_then(|tag| {
                const COMPASS: [&str; 16] = [
                    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
                    "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
                ];
                let value = tag.trim();
                value.parse::<f64>().ok().or_else(|| {
                    COMPASS.iter().position(|point| point.eq_ignore_ascii_case(value))
                        .map(|index| index as f64 * 22.5)
                })
            })
            .filter(|angle| angle.is_finite())
            .map(|angle| {
                let (east, north) = angle.to_radians().sin_cos();
                [east, north]
            });
        let axis = direction.unwrap_or_else(|| {
            // Length-weighted double angles treat opposite walls alike and
            // are invariant to collinear subdivisions of a long facade.
            let (mut cosine, mut sine) = (0.0, 0.0);
            for (a, b) in edges(outer) {
                let (x, y) = (b[0] - a[0], b[1] - a[1]);
                let length = x.hypot(y);
                if length > 0.0 {
                    cosine += (x * x - y * y) / length;
                    sine += 2.0 * x * y / length;
                }
            }
            let (s, c) = (0.5 * sine.atan2(cosine)).sin_cos();
            if across { [c, s] } else { [-s, c] }
        });
        let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
        for point in outer {
            let projection = axis[0] * point[0] + axis[1] * point[1];
            low = low.min(projection);
            high = high.max(projection);
        }
        Self::Sloped {
            ridge: Ridge {
                axis,
                level: (low + high) * 0.5,
            },
            span: (high - low) * 0.5,
            height: roof_height,
            gabled,
        }
    }

    fn ridge(&self) -> Option<Ridge> {
        match *self {
            Self::Sloped {
                ridge,
                gabled: true,
                ..
            } => Some(ridge),
            _ => None,
        }
    }

    fn drop(&self, point: Point) -> f64 {
        match *self {
            Self::Flat => 0.0,
            Self::Sloped {
                ridge,
                span,
                height,
                gabled,
            } => {
                let position = (ridge.distance(point) / span).clamp(-1.0, 1.0);
                height
                    * if gabled {
                        position.abs()
                    } else {
                        (1.0 + position) * 0.5
                    }
            }
        }
    }
}
