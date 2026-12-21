/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

use std::{
    cell::Ref,
    collections::{HashMap, HashSet},
};

use super::{LandXmlPlanDocument, LandXmlPlanPoint, LandXmlPlanPointLocation, ParcelProbeWork};
use crate::plan::model::LandXmlPlanReferenceIndex;
use crate::LandXmlMonument;

/// One document-scoped resolver used by bulk adapters. Cached failures are as
/// important as points: dangling, ambiguous and cyclic aliases must not be
/// retraversed for every dependent geometry record.
pub struct LandXmlPlanResolver<'a> {
    document: &'a LandXmlPlanDocument,
    cache: HashMap<(Option<crate::LandXmlSourceId>, String), Option<LandXmlPlanPoint>>,
    work: usize,
    max_work: usize,
}
/// A resolver's cache and work count without the document borrow, so a
/// cursor that owns its document can keep one resolver across records.
#[derive(Default)]
pub(crate) struct LandXmlPlanResolverState {
    cache: HashMap<(Option<crate::LandXmlSourceId>, String), Option<LandXmlPlanPoint>>,
    work: usize,
    max_work: usize,
}

impl LandXmlPlanResolverState {
    fn new(max_work: usize) -> Self {
        Self {
            max_work,
            ..Self::default()
        }
    }
}

impl<'a> LandXmlPlanResolver<'a> {
    pub fn new(document: &'a LandXmlPlanDocument, max_work: usize) -> Self {
        Self::resume(document, LandXmlPlanResolverState::new(max_work))
    }

    /// Share a document-wide alias budget across all plan adapter records.
    /// Parcel topology has a separate allowance for each parcel (#14201).
    pub fn for_document(document: &'a LandXmlPlanDocument) -> Self {
        // Geometry has up to four locations (start, end, centre and PI).
        let features = document.plan_features.iter().map(|feature| feature.geometry.len());
        let loops = document.parcels.iter()
            .flat_map(|parcel| &parcel.loops)
            .map(Vec::len);
        let geometries = features.chain(loops).fold(0usize, usize::saturating_add);
        let requests = document.monuments.len().saturating_add(geometries.saturating_mul(4));
        let max_work = document.cogo_points().len()
            .saturating_add(requests)
            .saturating_mul(8)
            .saturating_add(1_000);
        Self::new(document, max_work)
    }

    /// Continue the resolver that [`Self::suspend`] detached. `state` must
    /// come from a resolver over the same document.
    pub(crate) fn resume(
        document: &'a LandXmlPlanDocument,
        state: LandXmlPlanResolverState,
    ) -> Self {
        let LandXmlPlanResolverState {
            cache,
            work,
            max_work,
        } = state;
        Self {
            document,
            cache,
            work,
            max_work,
        }
    }

    pub(crate) fn suspend(self) -> LandXmlPlanResolverState {
        LandXmlPlanResolverState {
            cache: self.cache,
            work: self.work,
            max_work: self.max_work,
        }
    }
    pub fn resolve(
        &mut self,
        scope: Option<&crate::LandXmlSourceId>,
        location: &LandXmlPlanPointLocation,
    ) -> std::result::Result<Option<LandXmlPlanPoint>, crate::LandXmlError> {
        let LandXmlPlanPointLocation::PointReference { pnt_ref } = location else {
            return Ok(match location {
                LandXmlPlanPointLocation::Coordinates { point, .. } => Some(*point),
                _ => None,
            });
        };
        let first = (scope.cloned(), pnt_ref.clone());
        if let Some(value) = self.cache.get(&first) {
            return Ok(*value);
        }
        // A deserialized or edited document may have no reference index yet.
        let document = self.document;
        let index = document.reference_index_with(|| self.check_work())?;
        let mut key = first.clone();
        let mut path = Vec::new();
        let mut seen = HashSet::new();
        let result = loop {
            self.check_work()?;
            if let Some(value) = self.cache.get(&key) {
                break *value;
            }
            let Some(position) = self
                .document
                .lookup_reference(&index, key.0.as_ref(), &key.1)
            else {
                break None;
            };
            if !seen.insert(position) {
                break None;
            }
            path.push(key.clone());
            let Some(point) = self.document.cogo_points().get(position) else {
                break None;
            };
            if let Some(value) = point.point {
                break Some(value);
            }
            let Some(reference) = point.pnt_ref.clone() else {
                break None;
            };
            key = (Some(point.scope_id.clone()), reference);
        };
        for item in path {
            self.cache.insert(item, result);
        }
        self.cache.insert(first, result);
        Ok(result)
    }

    /// Work spent rebuilding the point index and following aliases.
    /// Bulk adapters use this for deterministic scaling assertions; it is not
    /// a timing measurement.
    pub fn work_used(&self) -> usize {
        self.work
    }

    fn check_work(&mut self) -> std::result::Result<(), crate::LandXmlError> {
        self.work = self.work.checked_add(1).ok_or_else(|| {
            crate::LandXmlError::new(
                crate::LandXmlDiagnosticCode::LimitExceeded,
                "LandXML bulk plan work limit exceeded",
            )
        })?;
        if self.work > self.max_work {
            return Err(crate::LandXmlError::new(
                crate::LandXmlDiagnosticCode::LimitExceeded,
                "LandXML bulk plan work limit exceeded",
            ));
        }
        Ok(())
    }
}

impl LandXmlPlanDocument {
    /// Restore the same immutable reference cache a direct document parse
    /// exposes after its plan adapters run. Stream reconstruction moves the
    /// authored records once, so it rebuilds this cache from final records.
    pub(crate) fn ensure_reference_index(&self) {
        let _ = self.reference_index_with(|| Ok::<(), ()>(()));
    }

    /// Resolve a COGO reference in its producer scope, falling back only when
    /// the document has one unambiguous name match.
    pub fn resolve_point(
        &self,
        scope_id: Option<&crate::LandXmlSourceId>,
        location: &LandXmlPlanPointLocation,
    ) -> Option<LandXmlPlanPoint> {
        self.resolve_point_with_cancel(scope_id, location, None).ok().flatten()
    }

    /// Resolve a COGO reference while allowing hosts to interrupt alias work.
    pub fn resolve_point_with_cancel(
        &self,
        scope_id: Option<&crate::LandXmlSourceId>,
        location: &LandXmlPlanPointLocation,
        cancelled: Option<&dyn crate::LandXmlCancellation>,
    ) -> std::result::Result<Option<LandXmlPlanPoint>, crate::LandXmlError> {
        self.walk_reference(scope_id, location, |message| {
            if cancelled.is_some_and(crate::LandXmlCancellation::is_cancelled) {
                return Err(crate::LandXmlError::new(
                    crate::LandXmlDiagnosticCode::Cancelled,
                    message,
                ));
            }
            Ok(())
        })
    }

    pub(super) fn resolve_point_with_work<W: ParcelProbeWork>(
        &self,
        scope_id: Option<&crate::LandXmlSourceId>,
        location: &LandXmlPlanPointLocation,
        work: &mut W,
    ) -> std::result::Result<Option<LandXmlPlanPoint>, crate::LandXmlError> {
        self.walk_reference(scope_id, location, |_| work.check())
    }

    fn walk_reference(
        &self,
        scope_id: Option<&crate::LandXmlSourceId>,
        location: &LandXmlPlanPointLocation,
        mut check: impl FnMut(&'static str) -> Result<(), crate::LandXmlError>,
    ) -> Result<Option<LandXmlPlanPoint>, crate::LandXmlError> {
        let mut reference = match location {
            LandXmlPlanPointLocation::Coordinates { point, .. } => return Ok(Some(*point)),
            LandXmlPlanPointLocation::PointReference { pnt_ref } => pnt_ref.as_str(),
        };
        let index = self.reference_index_with(|| check("COGO reference index rebuild cancelled"))?;
        let mut scope = scope_id;
        let mut seen = HashSet::new();
        for _ in 0..self.cogo_points().len() {
            check("COGO reference resolution cancelled")?;
            let Some(position) = self.lookup_reference(&index, scope, reference) else {
                return Ok(None);
            };
            if !seen.insert(position) {
                return Ok(None);
            }
            let Some(point) = self.cogo_points().get(position) else {
                return Ok(None);
            };
            if let Some(value) = point.point {
                return Ok(Some(value));
            }
            scope = Some(&point.scope_id);
            let Some(next) = point.pnt_ref.as_deref() else {
                return Ok(None);
            };
            reference = next;
        }
        Ok(None)
    }

    /// Deserialize deliberately omits this derived cache. Rebuild it once on
    /// the first lookup, polling the same cancellation/work budget used by the
    /// caller, then retain it for later lookups. Public point mutation is
    /// still validated by `lookup_reference` before a cached target is used.
    fn reference_index_with<E>(
        &self,
        check: impl FnMut() -> std::result::Result<(), E>,
    ) -> std::result::Result<Ref<'_, LandXmlPlanReferenceIndex>, E> {
        if self.reference_index.borrow().is_none() {
            let rebuilt =
                LandXmlPlanReferenceIndex::from_points_checked(self.cogo_points(), check)?;
            *self.reference_index.borrow_mut() = Some(rebuilt);
        }
        Ok(Ref::map(self.reference_index.borrow(), |index| {
            index
                .as_ref()
                .expect("reference index is initialized before it is borrowed")
        }))
    }

    fn lookup_reference(
        &self,
        index: &LandXmlPlanReferenceIndex,
        scope_id: Option<&crate::LandXmlSourceId>,
        reference: &str,
    ) -> Option<usize> {
        let scoped_target =
            scope_id.and_then(|scope| index.scoped.get(&(scope.clone(), reference.to_owned())));
        let target = scoped_target.or_else(|| index.global.get(reference));
        if let Some(Some(target)) = target {
            if self
                .cogo_points()
                .get(target.index)
                .is_some_and(|point| point.source_id == target.source_id)
            {
                return Some(target.index);
            }
        }
        // A complete index is immutable with respect to public document
        // state. Do not fall back to an O(n) scan: it both bypasses the
        // ambiguity rules and makes missing references uninterruptible.
        None
    }

    /// Resolve a monument's direct coordinate or its scoped `pntRef`.
    pub fn resolve_monument_point(&self, monument: &LandXmlMonument) -> Option<LandXmlPlanPoint> {
        monument.point.or_else(|| {
            monument.pnt_ref.as_ref().and_then(|pnt_ref| {
                self.resolve_point(
                    monument.point_scope_id.as_ref(),
                    &LandXmlPlanPointLocation::PointReference {
                        pnt_ref: pnt_ref.clone(),
                    },
                )
            })
        })
    }
}
