/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether an author for new BCF data names someone. A blank one ('' or any
 * whitespace, by `trim()`) names nobody, so the creation helpers record a
 * default author instead. Reading an archive keeps its own author as written;
 * that is `xsdRequiredString`'s XML-whitespace rule.
 */
export function namesAuthor(author: string | undefined): author is string {
  return author !== undefined && author.trim() !== '';
}
