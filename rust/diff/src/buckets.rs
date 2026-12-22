// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use crate::{JsHash, JsString};
use std::collections::HashMap;

/// Group content indices or split/merge candidates in JS Map insertion order.
/// The hash index only locates a group. Its iteration order is irrelevant.
pub(crate) struct Buckets<T> {
    pub(crate) groups: Vec<(JsString, Vec<T>)>,
    lookup: HashMap<JsString, usize, JsHash>,
}

impl<T> Default for Buckets<T> {
    fn default() -> Self { Self { groups: Vec::new(), lookup: HashMap::default() } }
}

impl<T> Buckets<T> {
    pub(crate) fn push(&mut self, key: JsString, value: T) {
        match self.lookup.get(&key) {
            Some(&index) => self.groups[index].1.push(value),
            None => {
                self.lookup.insert(key.clone(), self.groups.len());
                self.groups.push((key, vec![value]));
            }
        }
    }

    pub(crate) fn get(&self, key: &JsString) -> Option<&[T]> {
        self.lookup.get(key).map(|&index| self.groups[index].1.as_slice())
    }
}
