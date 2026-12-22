// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{
    diagnostic, equation_direction, evaluate_segment, inverse_endpoint_slack,
    inverse_internal_station, station_mapping, station_tolerance, validate_numeric_alignment,
    validate_segment, LandXmlAlignment, LandXmlAlignmentProbe, LandXmlAlignmentSegment,
    LandXmlStationMapping, Result, EPSILON,
};

impl LandXmlAlignment {
    /// Geometric primitive and station-equation boundaries in declared linear
    /// units. Uses the canonical length validator and refuses discontinuities;
    /// consumers must convert units before buffering or partitioning a route.
    pub fn geometric_boundaries(&self) -> Result<Vec<f64>> {
        validate_numeric_alignment(self)?;
        let mut boundaries = vec![0.0];
        let mut distance = 0.0;
        for segment in &self.segments {
            distance += super::geometry::segment_length(segment)?;
            boundaries.push(distance.min(self.length));
        }
        // Subtracting a large station can round an end equation past either end.
        boundaries.extend(self.station_equations.iter().map(|e| (e.sta_internal - self.sta_start).clamp(0.0, self.length)));
        boundaries.push(self.length);
        boundaries.sort_by(f64::total_cmp);
        boundaries.dedup();
        Ok(boundaries)
    }

    /// Maps physical distance to displayed station without conflating the two.
    pub fn station_at_distance(&self, distance: f64) -> Result<LandXmlStationMapping> {
        validate_numeric_alignment(self)?;
        if !distance.is_finite() || distance < -EPSILON || distance > self.length + EPSILON {
            return Err(diagnostic(
                &self.source_id,
                "LXMLA201",
                "geometric distance is outside the alignment",
            ));
        }
        station_mapping(
            &self.source_id,
            self.sta_start,
            self.sta_start + distance.clamp(0.0, self.length),
            &self.station_equations,
        )
    }

    /// Returns every physical distance matching a displayed station. Empty is a station gap.
    pub fn distances_for_station(&self, station: f64) -> Result<Vec<f64>> {
        validate_numeric_alignment(self)?;
        self.distances_for_station_validated(station, None)
    }

    fn distances_for_station_validated(
        &self,
        station: f64,
        max_matches: Option<usize>,
    ) -> Result<Vec<f64>> {
        if !station.is_finite() {
            return Err(diagnostic(
                &self.source_id,
                "LXMLA202",
                "station must be finite",
            ));
        }
        let end = self.sta_start + self.length;
        // Hits of spans that really contain the label (up to rounding), and
        // hits accepted only through the scaled slack. The slack exists for
        // labels a few 1e-12 x magnitude off a boundary, so its hits are a
        // fallback used only when no span really contains the label.
        let (mut exact, mut fallback): (Vec<f64>, Vec<f64>) = (Vec::new(), Vec::new());
        // Whether the previous span's exact hit sits on its upper equation.
        let mut previous_at_upper = false;
        let mut span = Span {
            lower: self.sta_start,
            upper: end,
            display_start: self.sta_start,
            direction: 1.0,
        };
        // One internal-station span per equation plus the trailing span.
        for equation in self.station_equations.iter().map(Some).chain([None]) {
            span.upper = equation.map_or(end, |equation| equation.sta_internal);
            let on_shared_equation = std::mem::take(&mut previous_at_upper);
            let authored_back = equation.is_some_and(|eq| eq.sta_back == Some(station));
            // The authored label belongs to the equation itself. Keep a
            // separate hit earlier on the axis only if the forward mapping
            // would place it outside this equation's boundary window.
            if let Some(hit) = span.hit(station, equation.is_some()).filter(|hit| {
                !authored_back
                    || span.upper - hit.internal > station_tolerance(span.upper, hit.internal)
            }) {
                let distance = (hit.internal - self.sta_start).clamp(0.0, self.length);
                if !hit.exact {
                    if fallback.last() != Some(&distance) {
                        fallback.push(distance);
                    }
                } else {
                    // Two exact hits are one point only when both sit, within
                    // rounding, on the equation their spans share; hits that
                    // are merely close (or far from staStart) stay apart.
                    previous_at_upper = equation.is_some() && hit.at_upper;
                    if !(on_shared_equation && hit.at_lower) {
                        exact.push(distance);
                        self.ensure_probe_cap(exact.len(), max_matches)?;
                    }
                }
            }
            if let Some(equation) = equation {
                if authored_back {
                    exact.push((equation.sta_internal - self.sta_start).clamp(0.0, self.length));
                    self.ensure_probe_cap(exact.len(), max_matches)?;
                    previous_at_upper = true;
                }
                span = Span {
                    lower: equation.sta_internal,
                    upper: end,
                    display_start: equation.sta_ahead,
                    direction: equation_direction(equation),
                };
            }
        }
        let out = if exact.is_empty() { fallback } else { exact };
        self.ensure_probe_cap(out.len(), max_matches)?;
        Ok(out)
    }

    fn ensure_probe_cap(&self, matches: usize, max_matches: Option<usize>) -> Result<()> {
        if max_matches.is_some_and(|maximum| matches > maximum) {
            return Err(diagnostic(
                &self.source_id,
                "LXMLA230",
                "station label has too many physical matches for an interactive probe",
            ));
        }
        Ok(())
    }

    /// Evaluates an authored primitive at a physical distance, never a mesh request.
    pub fn probe_at_distance(
        &self,
        distance: f64,
        offset_right: f64,
    ) -> Result<LandXmlAlignmentProbe> {
        validate_numeric_alignment(self)?;
        self.probe_at_distance_validated(distance, offset_right)
    }

    fn probe_at_distance_validated(
        &self,
        distance: f64,
        offset_right: f64,
    ) -> Result<LandXmlAlignmentProbe> {
        if !offset_right.is_finite() {
            return Err(diagnostic(
                &self.source_id,
                "LXMLA203",
                "offset must be finite",
            ));
        }
        if !distance.is_finite() || distance < -EPSILON || distance > self.length + EPSILON {
            return Err(diagnostic(
                &self.source_id,
                "LXMLA201",
                "geometric distance is outside the alignment",
            ));
        }
        let station = station_mapping(
            &self.source_id,
            self.sta_start,
            self.sta_start + distance.clamp(0.0, self.length),
            &self.station_equations,
        )?;
        let (segment, local) = self.segment_at_distance(distance)?;
        let (point, tangent) = evaluate_segment(segment, local)?;
        Ok(LandXmlAlignmentProbe {
            alignment_source_id: self.source_id.clone(),
            segment_source_id: segment.source_id.clone(),
            geometric_distance: distance.clamp(0.0, self.length),
            station,
            northing: point.northing - tangent.1 * offset_right,
            easting: point.easting + tangent.0 * offset_right,
            tangent_northing: tangent.0,
            tangent_easting: tangent.1,
        })
    }

    /// Resolves one displayed label, refusing duplicate labels rather than guessing.
    pub fn probe_at_station(
        &self,
        station: f64,
        offset_right: f64,
    ) -> Result<LandXmlAlignmentProbe> {
        validate_numeric_alignment(self)?;
        match self
            .distances_for_station_validated(station, None)?
            .as_slice()
        {
            [distance] => self.probe_at_distance_validated(*distance, offset_right),
            [] => Err(diagnostic(
                &self.source_id,
                "LXMLA204",
                "station is in a station equation gap",
            )),
            _ => Err(diagnostic(
                &self.source_id,
                "LXMLA205",
                "station label is duplicated by an equation",
            )),
        }
    }

    /// Evaluates a bounded number of displayed-station matches after one validation pass.
    pub fn probes_at_station(
        &self,
        station: f64,
        offset_right: f64,
        max_matches: usize,
    ) -> Result<Vec<LandXmlAlignmentProbe>> {
        if max_matches == 0 {
            return Err(diagnostic(
                &self.source_id,
                "LXMLA230",
                "interactive station probe limit must be positive",
            ));
        }
        validate_numeric_alignment(self)?;
        self.distances_for_station_validated(station, Some(max_matches))?
            .into_iter()
            .map(|distance| self.probe_at_distance_validated(distance, offset_right))
            .collect()
    }

    fn segment_at_distance(&self, distance: f64) -> Result<(&LandXmlAlignmentSegment, f64)> {
        let mut start = 0.0;
        for (index, segment) in self.segments.iter().enumerate() {
            let length = validate_segment(segment)?;
            let end = start + length;
            if distance < end - EPSILON || index + 1 == self.segments.len() {
                return Ok((segment, (distance - start).clamp(0.0, length)));
            }
            start = end;
        }
        Err(diagnostic(
            &self.source_id,
            "LXMLA206",
            "no primitive covers geometric distance",
        ))
    }
}

/// One internal-station span between equations and the displayed axis on it.
struct Span {
    lower: f64,
    upper: f64,
    display_start: f64,
    direction: f64,
}

/// Where a displayed label lands inside one span.
struct SpanHit {
    /// Internal station, kept inside the span.
    internal: f64,
    /// The span really contains the label, up to a few ULPs of rounding.
    exact: bool,
    at_lower: bool,
    at_upper: bool,
}

impl Span {
    fn hit(&self, station: f64, bounded_above: bool) -> Option<SpanHit> {
        let candidate =
            inverse_internal_station(self.lower, self.display_start, self.direction, station);
        // `station - display_start` can overflow; an infinite candidate
        // would also make the scaled slack infinite and pass both tests.
        if !candidate.is_finite() {
            return None;
        }
        let (from_lower, past_upper) = (candidate - self.lower, candidate - self.upper);
        // Scaled slack (1.5e-8 ULPs at 1e8 defeat an absolute 1e-9). Each
        // endpoint scales only with what rounds into it: the label and its
        // display origin, the candidate and that endpoint, never the far end.
        let below = inverse_endpoint_slack(station, self.display_start, candidate, self.lower);
        let above = inverse_endpoint_slack(station, self.display_start, candidate, self.upper);
        if from_lower < -below || past_upper > above {
            return None;
        }
        // Rounding scale: a few ULPs of the same values, used for containment
        // and boundary identity so the slack can neither merge two real
        // matches nor split one.
        let rounding_lower = ulps([station, self.display_start, self.lower, candidate]);
        let rounding_upper = ulps([station, self.display_start, self.upper, candidate]);
        // Keep the hit inside its own span: a label just short of staAhead is
        // the boundary, not a point before it. `max`/`min`, not `clamp`:
        // upper may sit below lower by the tolerance. The trailing span's end
        // is a synthetic sum; the caller's `clamp(0, length)` bounds it.
        let internal = match bounded_above {
            true => candidate.max(self.lower).min(self.upper),
            false => candidate.max(self.lower),
        };
        Some(SpanHit {
            internal,
            exact: from_lower >= -rounding_lower && past_upper <= rounding_upper,
            at_lower: from_lower <= rounding_lower,
            at_upper: -past_upper <= rounding_upper,
        })
    }
}

fn ulps(values: [f64; 4]) -> f64 {
    let magnitude = values.map(f64::abs).into_iter().fold(0.0, f64::max);
    8.0 * f64::EPSILON * magnitude
}
