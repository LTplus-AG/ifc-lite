---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Offline-first definition resolution by digest; trust in v1

Decided in hillclimb rounds 1 and 2; awaiting owner review.

## Context and Problem Statement

Instances pin `id@version` and a digest ([0013](0013-versioning-and-distribution.md)). How an
evaluator gets the definition bytes was unspecified: fetch by URI, from what, in which order,
and what happens offline. A server or CI job that follows a URI from a file is open to SSRF
(`http://169.254.169.254/...`), redirects, import cycles and parse-before-verify bugs.
Signing arrives in v1.1, and a digest proves integrity, not authorship: whoever writes the
file chooses the digest and can claim any publisher name.

## Considered Options

* Digest as identity, offline-first, network fetch as an explicit policy-gated step
* Fetch by URI during load
* Embed every definition in every file

## Decision Outcome

Chosen option: "digest as identity, offline-first".

* A definition document is a standalone canonical JSON file. Its document digest is its
  identity, written `sha256-<hex>`; the algorithm prefix comes from a registry.
* Resolution order: the file bundle, then a content-addressed cache. A network fetch is a
  separate, explicit step under a policy: https only, no private or link-local ranges, no
  redirects off the origin, size cap ([0026](0026-resource-limits.md)) before hashing,
  digest checked on the raw bytes before parsing, import depth cap, cycles rejected.
* `parseIfcx` never does network I/O, and nothing fetches a schema
  ([0002](0002-ifcx-extension-namespace.md)).
* A missing or untrusted definition shows the baked geometry with a diagnostic.
* An embedded definition is one String attribute holding the canonical JSON, on a node
  whose path derives from its digest. It is identified by digest only.

Trust in v1 (no publisher authentication):

* A publisher name in a definition id is a claim. Trust in a definition equals trust in
  the file that references it; the spec says so.
* Policies pin exact digests, never names. A deployment maintains the list or obtains it
  from an index served over TLS from the publisher's DNS name.
* Pins cover transitive dependencies: slot candidates and their own nested definitions and
  packages.
* The cache stores bytes apart from trust metadata and verifies each blob's digest on read.
  A bundle seeds bytes, never trust.
* In server and CI contexts the default for unpinned digests is "baked only".
* Yanks: an offline mirror may predate a yank and still serve the pinned bytes. v1 states
  this limit. Authenticated revocation snapshots with monotonic counters and expiry arrive
  with signing in v1.1.

### Consequences

* Good, because loading works offline and never fetches by surprise.
* Good, because verify-before-parse and content addressing remove TOCTOU and parser attacks
  on unverified bytes.
* Bad, because v1 cannot prove who wrote a definition; signing in v1.1 closes that.
* Bad, because embedded definitions are an untyped string to IFCX validators in alpha.

## More Information

Pulling signing and authenticated indexes into v1 was rejected; the owner's v1.1 decision
stands.

## Amendments

Round 2 (R2-4): publisher names are claims; policies pin digests, transitive dependencies
included; bytes and trust metadata stored apart, blobs verified on read; embedded
definitions by digest only; no schema fetch; yank limitation stated.
