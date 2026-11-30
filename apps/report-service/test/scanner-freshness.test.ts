/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import { loadFeature } from "./feature-loader.js";

const freshness = await loadFeature(
  "../src/scanner-freshness.js",
  () => import("../src/scanner-freshness.js"),
);
const day = 24 * 60 * 60 * 1000;

describe("#11665 ClamAV daily database freshness", () => {
  it.each([
    { scenario: "published version after 24 hours", ageMs: 2 * day, published: "28194", fresh: true },
    { scenario: "behind published within 24 hours", ageMs: day - 1, published: "28195", fresh: false },
    { scenario: "ahead of the published version", ageMs: day - 1, published: "28193", fresh: false },
    { scenario: "unreadable published version after 24 hours", ageMs: day + 1, published: undefined, fresh: false },
    { scenario: "unreadable published version within 24 hours", ageMs: day, published: undefined, fresh: true },
    { scenario: "published version past seven days", ageMs: 7 * day + 1, published: "28194", fresh: false },
    { scenario: "future-dated published version", ageMs: -1, published: "28194", fresh: false },
  ])("checks $scenario", ({ ageMs, published, fresh }) => {
    expect(freshness?.isDailySignatureFresh(ageMs, "28194", published)).toBe(fresh);
  });

  it("reads the daily version from a chunked ClamAV TXT answer", () => {
    expect(freshness?.parsePublishedDailyVersion([["1.4.7:63:28", "194:1795892400:1:90:49192:339"]]))
      .toBe("28194");
  });

  it("treats malformed and ambiguous TXT answers as unavailable", () => {
    expect(freshness).toBeDefined();
    expect(freshness?.parsePublishedDailyVersion([["1.4.7:63:28194x:1795892400"]])).toBeUndefined();
    expect(freshness?.parsePublishedDailyVersion([
      ["1.4.7:63:28194:1795892400"], ["1.4.7:63:28195:1795892400"],
    ])).toBeUndefined();
  });

  it.each([
    { scenario: "a stale daily database", error: new Error("scanner_signatures_stale"), line: "scanner_signatures_stale" },
    {
      scenario: "a failed FreshClam update",
      error: Object.assign(new Error("scanner_signature_update_failed"), { freshclamExit: 1 }),
      line: "scanner_signature_update_failed freshclam_exit=1",
    },
    {
      scenario: "a non-numeric exit status",
      error: Object.assign(new Error("scanner_signature_update_failed"), { freshclamExit: "1; rm" }),
      line: "scanner_signature_update_failed",
    },
    { scenario: "raw provider text", error: new Error("ENOTFOUND database.clamav.net"), line: "scanner_operation_failed" },
    { scenario: "a non-error throw", error: "scanner_signatures_stale", line: "scanner_operation_failed" },
  ])("names $scenario without raw output", ({ error, line }) => {
    expect(freshness?.describeSignatureFailure(error)).toBe(line);
  });
});
