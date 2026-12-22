// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Finding CityGML geometry: which LoD a node belongs to and where XLinks lead.

use crate::citygml::{building, city_namespace, report};
use crate::limits::Budget;
use crate::xml_tree::{Tree, GML};
use crate::{CityError, CityModel, ParseOptions};

/// The LoD to show, whether the building has it, and whether it has any.
pub(crate) fn selected_lod(tree: &Tree, root: usize, options: &ParseOptions) -> (Option<String>, bool, bool) {
    let mut values = Vec::new();
    let mut stack = vec![root];
    while let Some(i) = stack.pop() {
        let n = &tree.nodes[i];
        if i != root && building(n) {
            continue;
        }
        if let Some(l) = node_lod(tree, i) {
            values.push(l);
        }
        stack.extend(&n.children);
    }
    let available = options
        .preferred_lod
        .as_ref()
        .is_none_or(|lod| values.contains(lod));
    let has_lod = !values.is_empty();
    (
        options
            .preferred_lod
            .clone()
            .or_else(|| values.into_iter().max()),
        available,
        has_lod,
    )
}
pub(crate) fn node_lod(tree: &Tree, mut i: usize) -> Option<String> {
    loop {
        let n = &tree.nodes[i];
        if city_namespace(&n.namespace) && n.name.starts_with("lod") {
            if let Some(l) = n.name.as_bytes().get(3).filter(|b| b.is_ascii_digit()) { // not-an-attribute: lodN element name byte
                return Some((*l as char).to_string());
            }
        }
        match n.parent {
            Some(parent) => i = parent,
            None => return None,
        }
    }
}
/// The geometry a local XLink refers to, or the diagnostic code and reason why not.
fn local_target(tree: &Tree, href: &str) -> Result<usize, (&'static str, &'static str)> {
    let id = href
        .strip_prefix('#')
        .ok_or(("remote_xlink", "External XLink is not fetched"))?;
    let target = *tree
        .ids
        .get(id)
        .ok_or(("missing_xlink_target", "Missing local target"))?;
    let n = &tree.nodes[target];
    let geometry = matches!(
        n.name.as_str(),
        "Polygon" | "MultiSurface" | "CompositeSurface" | "Solid" | "surfaceMember"
    );
    if *n.namespace == *GML && geometry {
        Ok(target)
    } else {
        Err(("unsupported_xlink_target", "Unsupported local target"))
    }
}

/// The geometry that `href` in the object `id` leads to. A link that leads to
/// none is reported.
pub(crate) fn follow(
    tree: &Tree,
    href: &str,
    id: &str,
    budget: &mut Budget<'_>,
    out: &mut CityModel,
) -> Result<Option<usize>, CityError> {
    budget.source_text(href)?;
    match local_target(tree, href) {
        Ok(target) => Ok(Some(target)),
        Err((code, problem)) => {
            let id = Some(id);
            report(budget, out, id, code, format_args!("{problem}: {href}"))?;
            Ok(None)
        }
    }
}
