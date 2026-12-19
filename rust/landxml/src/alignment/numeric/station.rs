// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{
    diagnostic, equation_direction, evaluate_segment, station_mapping, station_tolerance,
    validate_numeric_alignment, validate_segment, LandXmlAlignment, LandXmlAlignmentProbe,
    LandXmlAlignmentSegment, LandXmlStationMapping, Result, EPSILON,
};

impl LandXmlAlignment {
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
        let mut out: Vec<f64> = Vec::new();
        // Whether the previous span's hit sits on its upper equation boundary.
        let mut previous_at_boundary = false;
        let (mut lower, mut display_start, mut direction) = (self.sta_start, self.sta_start, 1.0);
        // One internal-station span per equation plus the trailing span.
        let uppers = self.station_equations.iter().map(Some).chain([None]);
        for equation in uppers {
            let upper = equation.map_or(end, |equation| equation.sta_internal);
            let candidate = lower + (station - display_start) / direction;
            let at_shared_boundary = std::mem::take(&mut previous_at_boundary);
            // Station arithmetic carries ULP-scale error (1.5e-8 at 1e8), so
            // an absolute 1e-9 opens false gaps. Each endpoint test scales
            // only with what rounds into it (the label inputs, the candidate
            // and that endpoint): scaling by the whole span would let a far
            // endpoint (1e9) widen the test at a near one (10).
            let label = station_tolerance(station, display_start);
            let below = label.max(station_tolerance(candidate, lower));
            let above = label.max(station_tolerance(candidate, upper));
            // `station - display_start` can overflow; an infinite candidate
            // would also make both tolerances infinite and pass both tests.
            if candidate.is_finite() && candidate - lower >= -below && candidate - upper <= above {
                // The label tolerance can exceed the internal span's, so keep
                // the hit inside its own span: a label just short of staAhead
                // is the boundary, not a point before it. `max`/`min`, not
                // `clamp`: upper may sit below lower by the tolerance. The
                // trailing span's end is a synthetic sum; `clamp(0, length)`
                // below bounds it exactly instead.
                let candidate = match equation {
                    Some(_) => candidate.max(lower).min(upper),
                    None => candidate.max(lower),
                };
                let distance = (candidate - self.sta_start).clamp(0.0, self.length);
                // Dedupe in internal-station space: two hits are one point
                // only when the previous span's hit and this one both sit,
                // within their own error, on the equation they share. Hits
                // merely close in distance (or far from staStart) stay apart.
                previous_at_boundary = equation.is_some() && upper - candidate <= above;
                if !(at_shared_boundary && candidate - lower <= below) {
                    out.push(distance);
                    if max_matches.is_some_and(|maximum| out.len() > maximum) {
                        return Err(diagnostic(
                            &self.source_id,
                            "LXMLA230",
                            "station label has too many physical matches for an interactive probe",
                        ));
                    }
                }
            }
            if let Some(equation) = equation {
                lower = equation.sta_internal;
                display_start = equation.sta_ahead;
                direction = equation_direction(equation);
            }
        }
        Ok(out)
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
