---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Offline-first definition resolution by digest; trust in v1

**Release:** v1.0.

Decided in review rounds 1 to 3; awaiting owner review.

## Context and Problem Statement

Instances pin `id@version` and a digest ([0013](0013-versioning-and-distribution.md)). How an
evaluator gets the definition bytes was unspecified: fetch by URI, from what, in which order,
and what happens offline. A server or CI job that follows a URI from a file is open to SSRF
(`http://169.254.169.254/...`), redirects, import cycles and parse-before-verify bugs.
v1 is unsigned. A digest shows that bytes match it, not who wrote them: whoever writes the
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

**Trust policy** (the only statement of it; other documents link here):

* A publisher name in a definition id is a claim, never a basis for trust.
* A deployment's pin list holds exact digests. An administrator provisions it through a
  channel independent of model data: by hand, or from an index whose origin and scope the
  administrator chose. Nothing in a file, bundle or federation selects that index.
* Pins cover every resolved dependency: slot candidates, their nested definitions and
  packages, in every federation member.
* An evaluator checks that a resolved document's `id` and `version` equal the reference
  that pinned it; a mismatch is not evaluated.
* Every evaluator, interactive or not, defaults to baked only for unpinned digests. An
  interactive approval adds a local, audited pin.
* The cache stores bytes apart from trust metadata and verifies each blob's digest on read.
  A bundle seeds bytes and never changes the pin list.
* Local denials, including observed safety yanks, stay in force across policy refreshes
  and need an explicit audited override. v1 cannot detect a yank the deployment never
  received; an offline mirror may predate it. Authenticated revocation arrives with
  signing, which ships with the distribution work (M5), after v1.0.

### Consequences

* Good, because loading works offline and never fetches by surprise.
* Good, because the evaluator hashes and parses the same bounded bytes, so nothing is
  parsed before its digest is checked.
* Bad, because v1 cannot prove who wrote a definition; signing (M5, after v1.0) closes
  that.
* Bad, because embedded definitions are an untyped string to IFCX validators in alpha.

## More Information

Pulling signing and authenticated indexes into v1 was rejected; the owner's decision to
sign shortly after v1 stands: signing ships with the distribution work (M5), after v1.0.

## Amendments

Round 2 (R2-4): publisher names are claims; policies pin digests, transitive dependencies
included; bytes and trust metadata stored apart, blobs verified on read; embedded
definitions by digest only; no schema fetch; yank limitation stated.

Round 3 (R3-5): one trust policy; pins provisioned outside model data; baked only by
default for every evaluator; id and version checked; sticky denials.
