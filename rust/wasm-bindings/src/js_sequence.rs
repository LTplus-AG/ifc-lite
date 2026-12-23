// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! serde-wasm-bindgen 0.6.5 reads a non-Array sequence (a typed array, any
//! iterable) through `js_sys::try_iter`, whose caught imports leak a table slot
//! per throw (see `js_catch`). `sequence` keeps swb's Array path and replaces
//! only that iterator path: the same protocol over leak-free shims, read lazily
//! as swb reads it, one element per step, so a tuple reads only its length.
use serde::de::{self, DeserializeOwned, Deserializer, Visitor};
use serde_wasm_bindgen::Error;
use std::cell::RefCell;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(inline_js = r#"
let out;
export function seqTake() { const value = out; out = undefined; return value; }
// js_sys::try_iter: @@iterator by Reflect.get, its `.call`, then an object
// whose `next` is callable; anything else is not iterable (undefined).
export function seqIterator(value) {
    const method = Reflect.get(value, Symbol.iterator);
    if (typeof method !== 'function') { out = undefined; return; }
    const iterator = method.call(value);
    out = typeof iterator === 'object' && iterator !== null && typeof iterator.next === 'function'
        ? iterator : undefined;
}
// js_sys's iterator step: `done` crosses the bool ABI as ToInt32, and `value`
// is read only when not done.
export function seqStep(iterator) {
    const step = iterator.next();
    if ((step.done | 0) !== 0) return false;
    out = step.value;
    return true;
}
"#)]
extern "C" {
    #[wasm_bindgen(js_name = seqTake)]
    fn take() -> JsValue;
    #[wasm_bindgen(catch, js_name = seqIterator)]
    fn iterator_into(value: &JsValue) -> Result<(), JsValue>;
    #[wasm_bindgen(catch, js_name = seqStep)]
    fn step(iterator: &JsValue) -> Result<bool, JsValue>;
}

thread_local! {
    // A reader's swb error, restored by `from_value`: the derive only carries
    // the field's generic `D::Error`, which cannot hold a JS error.
    static RAISED: RefCell<Option<Error>> = const { RefCell::new(None) };
}

/// `serde_wasm_bindgen::from_value` for types whose sequence fields use
/// `sequence`, reporting a reader's error exactly as swb itself would.
pub(crate) fn from_value<T: DeserializeOwned>(value: JsValue) -> Result<T, Error> {
    RAISED.with_borrow_mut(|raised| *raised = None);
    serde_wasm_bindgen::from_value(value)
        .map_err(|error| RAISED.with_borrow_mut(Option::take).unwrap_or(error))
}

/// `#[serde(deserialize_with)]` for a `Vec<T>` or `[T; N]` field.
pub(crate) fn sequence<'de, D: Deserializer<'de>, T: DeserializeOwned>(
    deserializer: D,
) -> Result<T, D::Error> {
    let value: JsValue = serde_wasm_bindgen::preserve::deserialize(deserializer)?;
    let read = if js_sys::Array::is_array(&value) {
        T::deserialize(serde_wasm_bindgen::Deserializer::from(value))
    } else {
        crate::js_catch::taken::<JsValue>(iterator_into(&value), take)
            .map_err(Error::from)
            .and_then(|iterator| {
                T::deserialize(if iterator.is_undefined() {
                    Source::Invalid(value)
                } else {
                    Source::Steps(iterator)
                })
            })
    };
    read.map_err(|error| {
        RAISED.with_borrow_mut(|raised| *raised = Some(error));
        de::Error::custom("sequence read failed")
    })
}

enum Source {
    Steps(JsValue),
    Invalid(JsValue),
}

struct Steps {
    iterator: JsValue,
    done: bool,
}

impl<'de> de::SeqAccess<'de> for Steps {
    type Error = Error;
    fn next_element_seed<S: de::DeserializeSeed<'de>>(&mut self, seed: S) -> Result<Option<S::Value>, Error> {
        if self.done {
            return Ok(None);
        }
        // As js_sys's IterState: a throw or completion ends the iteration.
        match step(&self.iterator) {
            Ok(true) => seed.deserialize(serde_wasm_bindgen::Deserializer::from(take())).map(Some),
            Ok(false) => {
                self.done = true;
                Ok(None)
            }
            Err(error) => {
                self.done = true;
                Err(error.into())
            }
        }
    }
}

/// swb's `invalid_type` for a non-iterable non-Array object: only byte buffers
/// and other objects reach it, since `Reflect.get` throws for a primitive.
fn invalid(value: &JsValue, expected: &dyn de::Expected) -> Error {
    // The constructor copies a typed array by its internal length, not by its
    // `length` property.
    let bytes = value
        .dyn_ref::<js_sys::Uint8Array>()
        .map(|bytes| js_sys::Uint8Array::new(bytes).to_vec())
        .or_else(|| value.dyn_ref::<js_sys::ArrayBuffer>().map(|buffer| js_sys::Uint8Array::new(buffer).to_vec()));
    let other;
    let unexpected = match &bytes {
        Some(bytes) => de::Unexpected::Bytes(bytes),
        None => {
            other = format!("{value:?}");
            de::Unexpected::Other(&other)
        }
    };
    de::Error::invalid_type(unexpected, expected)
}

impl<'de> Deserializer<'de> for Source {
    type Error = Error;
    fn deserialize_any<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Error> {
        match self {
            Source::Steps(iterator) => visitor.visit_seq(Steps { iterator, done: false }),
            Source::Invalid(value) => Err(invalid(&value, &visitor)),
        }
    }
    serde::forward_to_deserialize_any! {
        bool i8 i16 i32 i64 i128 u8 u16 u32 u64 u128 f32 f64 char str string bytes byte_buf
        option unit unit_struct newtype_struct seq tuple tuple_struct map struct enum
        identifier ignored_any
    }
}
