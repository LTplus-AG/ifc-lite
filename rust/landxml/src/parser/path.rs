/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

use super::*;

impl TinHandler<'_> {
    pub(super) fn path(&self) -> String {
        self.frames
            .iter()
            .map(|frame| &*frame.local)
            .collect::<Vec<_>>()
            .join("/")
    }

    /// Matched on the open frames in place: this runs for every point-list
    /// tag, so it builds no path.
    pub(super) fn source_data_point_dimension(&self) -> Option<u8> {
        let (leaf, parents) = self.frames.split_last()?;
        let parents = parents.iter().map(|frame| (&*frame.local, frame.target));
        if !leaf.target || !path_is_of(parents, &["LandXML", "Surfaces", "Surface", "SourceData", "DataPoints"]) {
            return None;
        }
        match &*leaf.local {
            "PntList3D" => Some(3),
            "PntList2D" => Some(2),
            _ => None,
        }
    }
    pub(super) fn path_with(&self, local: &str) -> String {
        self.frames
            .iter()
            .map(|frame| &*frame.local)
            .chain(std::iter::once(local))
            .collect::<Vec<_>>()
            .join("/")
    }

    /// Path of a just-opened coordinate-list capture.  The opening frame is
    /// already present, so appending `local` would duplicate its leaf. Keep a
    /// sibling ordinal on every non-root segment so repeated authored parent
    /// containers cannot collide with one another.
    pub(super) fn capture_path(&self) -> String {
        self.frames
            .iter()
            .enumerate()
            .map(|(index, frame)| {
                if index == 0 {
                    frame.local.to_string()
                } else {
                    // A zero ordinal means the segment is missing from
                    // `ordinal_key`; the key would silently collapse.
                    debug_assert!(
                        frame.sibling_ordinal != 0,
                        "capture segment `{}` is not in ordinal_key",
                        frame.local
                    );
                    format!("{}[{}]", frame.local, frame.sibling_ordinal)
                }
            })
            .collect::<Vec<_>>()
            .join("/")
    }

    /// `LandXML/Surfaces/Surface/{Definition,SourceData}/<group>/<overlay>/PntList{2D,3D}`,
    /// matched on the open frames in place like
    /// [`Self::source_data_point_dimension`].
    pub(super) fn overlay_category(&self) -> Option<PolylineCategory> {
        if self.frames.iter().any(|frame| !frame.target) {
            return None;
        }
        let [root, surfaces, surface, scope, group, overlay, leaf] = self.frames.as_slice() else {
            return None;
        };
        if (&*root.local, &*surfaces.local, &*surface.local) != ("LandXML", "Surfaces", "Surface")
            || !matches!(&*scope.local, "Definition" | "SourceData")
            || !matches!(&*leaf.local, "PntList3D" | "PntList2D")
        {
            return None;
        }
        match (&*group.local, &*overlay.local) {
            ("Boundaries", "Boundary") => Some(PolylineCategory::Boundary),
            ("Breaklines", "Breakline") => Some(PolylineCategory::Breakline),
            ("Contours", "Contour") => Some(PolylineCategory::Contour),
            _ => None,
        }
    }
}

/// The static spelling of `local` (a target-namespace name) when it can be a
/// segment of a [`TinHandler::capture_path`]: every name in the two shapes
/// above (`source_data_point_dimension`, `overlay_category`). Only these need
/// a sibling ordinal, so only these are counted, under this key.
pub(super) fn ordinal_key(local: &str) -> Option<&'static str> {
    Some(match local {
        "LandXML" => "LandXML",
        "Surfaces" => "Surfaces",
        "Surface" => "Surface",
        "Definition" => "Definition",
        "SourceData" => "SourceData",
        "DataPoints" => "DataPoints",
        "Boundaries" => "Boundaries",
        "Boundary" => "Boundary",
        "Breaklines" => "Breaklines",
        "Breakline" => "Breakline",
        "Contours" => "Contours",
        "Contour" => "Contour",
        "PntList3D" => "PntList3D",
        "PntList2D" => "PntList2D",
        _ => return None,
    })
}
