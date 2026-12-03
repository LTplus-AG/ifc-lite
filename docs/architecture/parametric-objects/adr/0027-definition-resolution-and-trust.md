---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Offline-first definition resolution by digest; trust in v1

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

Instances pin `id@version` and a digest ([0013](0013-versioning-and-distribution.md)). How an
evaluator gets the definition bytes was unspecified: fetch by URI, from what, in which order,
and what happens offline. A server or CI job that follows a URI from a file is open to SSRF
(`http://169.254.169.254/...`), redirects, import cycles and parse-before-verify bugs. IFCX
`imports` load IFCX layers, not arbitrary JSON, and the alpha schema has no maps or unions.
Signing arrives in v1.1, and a digest proves integrity, not authorship: whoever writes the
file chooses the digest.

## Considered Options

* Digest as identity, offline-first, network fetch as an explicit policy-gated step
* Fetch by URI during load
* Embed every definition in every file

## Decision Outcome

Chosen option: "digest as identity, offline-first".

* A definition document is a standalone canonical JSON file. Its digest is its identity,
  written `sha256-<hex>`; the algorithm prefix comes from a registry so it can change later.
  The URI is a hint.
* Resolution order: the file bundle, then a content-addressed cache. A network fetch is a
  separate, explicit step under a policy: https only, no private or link-local ranges, no
  redirects off the origin, size cap ([0026](0026-resource-limits.md)) before hashing,
  digest checked on the raw bytes before parsing, import depth cap, cycles rejected.
* `parseIfcx` never does network I/O.
* A missing definition shows the baked geometry with a diagnostic.
* In alpha, a definition embedded in an IFCX file is one String attribute holding the
  canonical JSON. Revisit when post-alpha schema features land.

Trust in v1:

* Trust in a definition equals trust in the file that references it. The spec says so.
* Evaluators take a publisher policy (an allowlist of publishers or index roots).
* In server and CI contexts the default for unknown publishers is "baked only".
* Security and safety yanks block until overridden ([0013](0013-versioning-and-distribution.md)).

### Consequences

* Good, because loading works offline and never fetches by surprise.
* Good, because verify-before-parse and content addressing remove TOCTOU and parser attacks
  on unverified bytes.
* Bad, because v1 cannot prove who wrote a definition; signing in v1.1 closes that.
* Bad, because embedded definitions are an untyped string to IFCX validators in alpha.

## More Information

Sources: security findings 2 and 3, architecture finding 12, standards finding 8 in
[hillclimb round 1](../hillclimb.md). Pulling signing into v1 was rejected; the owner's v1.1
decision stands.
