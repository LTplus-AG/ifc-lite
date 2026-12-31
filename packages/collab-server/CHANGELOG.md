# @ifc-lite/collab-server

## 0.12.2

### Patch Changes

- Updated dependencies [[`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f), [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f)]:
  - @ifc-lite/ifcx@8.0.0
  - @ifc-lite/diff@0.13.21
  - @ifc-lite/collab@0.14.1
  - @ifc-lite/merge@0.5.7

## 0.12.1

### Patch Changes

- [#15765](https://github.com/LTplus-AG/ifc-lite/pull/15765) [`b8284a4`](https://github.com/LTplus-AG/ifc-lite/commit/b8284a4240a797c76319142d427375ffa2aab1e8) Thanks [@louistrue](https://github.com/louistrue)! - When several people in a shared room move the same element at once, or a script edits the relationship it is leaving, everyone now ends up with it on the same storey, in the tree and in exported files, including people who may only read. A later move by someone with an older viewer is followed. Elements that a file has on several storeys stay on all of them. `readableSnapshot` takes the document as an optional second argument for this, and `roomTreeRules` has the rules for whoever settles such moves in the document.

- [#15822](https://github.com/LTplus-AG/ifc-lite/pull/15822) [`a747f4d`](https://github.com/LTplus-AG/ifc-lite/commit/a747f4da5d7c6298524da1d42b2aeec8d1fe9d4f) Thanks [@louistrue](https://github.com/louistrue)! - Reduce allocation and scanning costs for large collaborative models, room broadcasts, and persisted updates.
- Updated dependencies [[`b8284a4`](https://github.com/LTplus-AG/ifc-lite/commit/b8284a4240a797c76319142d427375ffa2aab1e8), [`a747f4d`](https://github.com/LTplus-AG/ifc-lite/commit/a747f4da5d7c6298524da1d42b2aeec8d1fe9d4f), [`0176677`](https://github.com/LTplus-AG/ifc-lite/commit/0176677392886796932f6b1d5c90d70d9993dd56), [`7e2b133`](https://github.com/LTplus-AG/ifc-lite/commit/7e2b133e59c2b564ed481c3194161d30b9c918e9), [`9d3407c`](https://github.com/LTplus-AG/ifc-lite/commit/9d3407c9050d97641162880bef5e20c43f2b1c94), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`9d4ba59`](https://github.com/LTplus-AG/ifc-lite/commit/9d4ba593f84e238d8e4d33c59f45a20434637d2f), [`9f81d86`](https://github.com/LTplus-AG/ifc-lite/commit/9f81d86f701060075cd63cd15426aa8eebeac9d0), [`d1eabad`](https://github.com/LTplus-AG/ifc-lite/commit/d1eabad7a89585bcf19810f3b8f7399784c95306), [`ac1c46d`](https://github.com/LTplus-AG/ifc-lite/commit/ac1c46d9b804eb5beba37953d9024b5d9f9f8ebc), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`3af404b`](https://github.com/LTplus-AG/ifc-lite/commit/3af404b165274b05e348a2d468362b99963eac21), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`e577ed4`](https://github.com/LTplus-AG/ifc-lite/commit/e577ed49a5d7ddb58ccf320577b25a35f021fc43), [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349), [`e29066a`](https://github.com/LTplus-AG/ifc-lite/commit/e29066adfcaa909f4adbcc2a3fce797ef46d3b21), [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349), [`adc7a5e`](https://github.com/LTplus-AG/ifc-lite/commit/adc7a5e82b50d634e6707f220a902441c17778d7), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`6de35d2`](https://github.com/LTplus-AG/ifc-lite/commit/6de35d2071aea46d436921b0a55b958d46985542), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`024f3eb`](https://github.com/LTplus-AG/ifc-lite/commit/024f3eb2049ee6dd0de37128beb14d50883025e6), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`0176677`](https://github.com/LTplus-AG/ifc-lite/commit/0176677392886796932f6b1d5c90d70d9993dd56), [`969600d`](https://github.com/LTplus-AG/ifc-lite/commit/969600d119c6838eb61b6e856bf26cd3b2d7418c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`f760319`](https://github.com/LTplus-AG/ifc-lite/commit/f760319c5884a2243123329f1289f6430d3cc3ed), [`b7f4c1c`](https://github.com/LTplus-AG/ifc-lite/commit/b7f4c1ce993523bd195b85f82e1fe2a7416a31fa), [`6a9b187`](https://github.com/LTplus-AG/ifc-lite/commit/6a9b187f8e41e0ef4ff208b3dcd6b0415e0947b4), [`0ff86ee`](https://github.com/LTplus-AG/ifc-lite/commit/0ff86ee61c480708eb062b753bf34cd69833b357), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459), [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459)]:
  - @ifc-lite/collab@0.14.0
  - @ifc-lite/ifcx@7.0.0
  - @ifc-lite/diff@0.13.20
  - @ifc-lite/merge@0.5.6

## 0.12.0

### Minor Changes

- [#15330](https://github.com/LTplus-AG/ifc-lite/pull/15330) [`6175f41`](https://github.com/LTplus-AG/ifc-lite/commit/6175f417c67173f2e2549d943e632fa23a614657) Thanks [@louistrue](https://github.com/louistrue)! - Prevent overlapping S3 loads, compactions, drops, and same-millisecond audit rotations from hiding or deleting room edits ([#15282](https://github.com/LTplus-AG/ifc-lite/issues/15282)). Callers using `S3Persistence` directly should handle `RoomReplacedError` (code `ROOM_REPLACED`, thrown by `compact()` when a room was dropped or recreated elsewhere) as well as the new conflict errors thrown by `load()`, `compact()`, and `drop()` when no consistent snapshot can be observed or committed after 4 attempts.
  
  - `S3Persistence.load()` now verifies that `.snap` did not change or vanish while the log was listed, retries up to 4 attempts on a mid-load compaction, drop, or `NoSuchKey` log frame, and throws if a consistent snapshot cannot be observed instead of silently returning an incomplete room.
  - `S3Persistence.compact()` now stamps snapshots with `snap-life` and `snap-gen` metadata, appends a 32-byte trailing generation footer (ignored by Yjs v13 on older servers and stripped on read when `snap-gen` matches) so identical Yjs payloads across generations have distinct ETags, uses conditional `PutObject` (`IfMatch` / `IfNoneMatch`), merges and retries when another server compacted the same room life (or a new room / unlabelled snapshot from an older server, marking adopted lives with `snap-adopted: '1'` so mixed-version upgrades do not misclassify live rooms as replaced), refuses to overwrite a dropped or recreated room (and `RoomWriter.closeAndCompact()` skips its fallback `append()` in that case so deleted rooms are never mixed into new ones), and deletes only the log keys this instance loaded or appended. `RoomWriter` also resets its periodic compaction counter after a failed compaction so it backs off instead of retrying on every edit.
  - `S3Persistence.drop()` now records the pre-existing log keys in a transient manifest, stamps `.snap` with an empty 32-byte `snap-dropped: '1'` tombstone (valid empty Yjs `[0, 0]` header + per-drop random token so every drop has a unique ETag) via conditional `PutObject` (no conditional `DeleteObject` required), deletes only those keys, and removes the manifest; any later `load()`, `compact()`, or `drop()` finishes a crashed drop idempotently. Note: while an older server version shares the same bucket during a rolling update, the older server ignores the drop marker and its compactions still delete other servers' log entries; full protection applies once every server on the bucket is updated.
  - `JsonlFileAuditSink` claims rotated filenames with an exclusive create (`wx`) using a counter behind the millisecond timestamp and atomically renames the active log onto that placeholder, so concurrent rotations within the same millisecond (including across processes) never overwrite each other or unlink a newly appended log.

### Patch Changes

- [#15274](https://github.com/LTplus-AG/ifc-lite/pull/15274) [`59a12f0`](https://github.com/LTplus-AG/ifc-lite/commit/59a12f075ee2380f7d4475526e4b7e4935890114) Thanks [@louistrue](https://github.com/louistrue)! - Opening a collaboration room that has many saved updates is much faster. Updates stored in S3 are now fetched up to 16 at a time instead of one after the other, and updates are merged in groups, on opening and while edits wait to be saved.

- [#15167](https://github.com/LTplus-AG/ifc-lite/pull/15167) [`26ea119`](https://github.com/LTplus-AG/ifc-lite/commit/26ea119d488633443fa8281048d63eb2f889e6d0) Thanks [@louistrue](https://github.com/louistrue)! - IFCX layer files keep every digit of large integers beyond 2^53 ([#15106](https://github.com/LTplus-AG/ifc-lite/issues/15106)). Adds `parseIfcxLayerJson` to `@ifc-lite/ifcx` and updates layer hashing (`canonicalizeLayer` / `computeLayerId`), the CLI layer commands (`layer publish`, `load`, `push`, `bake`), the collab-server layer registry (HTTP and disk store), and the viewer's layer registry client and store to agree on exact JSON integer literals while preserving `blake3` layer ID compatibility with existing stored numeric typed records.

- [#15088](https://github.com/LTplus-AG/ifc-lite/pull/15088) [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852) Thanks [@louistrue](https://github.com/louistrue)! - A name, description or other attribute edited in a shared room now reaches everyone who joins later, and stays after the model is built again. It went into the room under a name that no model reads. Undo, redo and clearing an attribute reach them too, and a cleared attribute is also cleared in the IFC file they export. In rooms where an older version made such edits, those edits now count. The server's IFCX snapshots have them as well.
  
  `@ifc-lite/collab` has two new functions: `readableSnapshot` puts such edits where an IFCX reader looks for them in a whole snapshot, and `withOlderAttributeEdits` does it for the attributes of one entity.

- [#15088](https://github.com/LTplus-AG/ifc-lite/pull/15088) [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852) Thanks [@louistrue](https://github.com/louistrue)! - In a shared room, a part nested in an element, such as a port of an air terminal, is now under that element in everyone's model and in the default IFCX download. Before, it belonged to nothing in other people's models and the download left it out.
  
  The IFCX snapshots a collaboration server writes, and one person's changes as a layer (`extractUserLayer`), now have an element added after sharing under its storey or parent. `readableSnapshot` in `@ifc-lite/collab` does this for any snapshot of a room.
- Updated dependencies [[`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`26ea119`](https://github.com/LTplus-AG/ifc-lite/commit/26ea119d488633443fa8281048d63eb2f889e6d0), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`0d2cc4c`](https://github.com/LTplus-AG/ifc-lite/commit/0d2cc4cb82f885282005204fe358fb379830d33d), [`9d34c99`](https://github.com/LTplus-AG/ifc-lite/commit/9d34c99a24d8589e94f510526c089a932855a85d), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`085123c`](https://github.com/LTplus-AG/ifc-lite/commit/085123c98a1add6dab8f24fc45bf5eef89e6798e), [`085123c`](https://github.com/LTplus-AG/ifc-lite/commit/085123c98a1add6dab8f24fc45bf5eef89e6798e), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`fc8c5b9`](https://github.com/LTplus-AG/ifc-lite/commit/fc8c5b91755af1f8ab0e27bfc76bd9d74aa88009)]:
  - @ifc-lite/ifcx@6.2.0
  - @ifc-lite/collab@0.13.0
  - @ifc-lite/merge@0.5.5
  - @ifc-lite/diff@0.13.18

## 0.11.2

### Patch Changes

- Updated dependencies [[`fd9c8d7`](https://github.com/LTplus-AG/ifc-lite/commit/fd9c8d7238e0923365a5b460bd7def6b1abdbfe0), [`b7fa513`](https://github.com/LTplus-AG/ifc-lite/commit/b7fa5135d63a83cf61e92de8297e7ee8b57143a2)]:
  - @ifc-lite/collab@0.12.0
  - @ifc-lite/ifcx@6.1.0
  - @ifc-lite/diff@0.13.16

## 0.11.1

### Patch Changes

- Updated dependencies [[`5301ed5`](https://github.com/LTplus-AG/ifc-lite/commit/5301ed559bb6eaf90fc1fa41178f62cddc1701ee), [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`b4492f3`](https://github.com/LTplus-AG/ifc-lite/commit/b4492f381a94978b819f58e82362807f8fb9788a), [`afb9c14`](https://github.com/LTplus-AG/ifc-lite/commit/afb9c146532c42aa0b8be830def74f3623642773), [`9c7ec9b`](https://github.com/LTplus-AG/ifc-lite/commit/9c7ec9b01590e506c84a940ef5853bfecb8a6125), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`18bded3`](https://github.com/LTplus-AG/ifc-lite/commit/18bded39c271d6d39ed986be95ba06a098b9c4ab)]:
  - @ifc-lite/diff@0.13.15
  - @ifc-lite/ifcx@6.0.0
  - @ifc-lite/collab@0.11.3
  - @ifc-lite/merge@0.5.4

## 0.11.0

### Minor Changes

- [#13958](https://github.com/LTplus-AG/ifc-lite/pull/13958) [`4c6fa51`](https://github.com/LTplus-AG/ifc-lite/commit/4c6fa51b431ebf34dbf360b5946ed3c8ab7c4a2c) Thanks [@louistrue](https://github.com/louistrue)! - Require explicit layer-registry authorization. The standalone server accepts a dedicated `COLLAB_REGISTRY_TOKEN` bearer credential; an enabled registry without one denies access. For embedded servers, supply a registry authorizer, opt into your configured WebSocket authenticator with `authorizeRegistry: 'authenticate'`, or set `authorizeRegistry: null` for intentional anonymous access. Direct callers of `handleLayerRegistryRequest` can explicitly allow anonymous access with `authorize: null`. Room tokens for reserved HTTP scopes are refused at signing and verification.

### Patch Changes

- [#14042](https://github.com/LTplus-AG/ifc-lite/pull/14042) [`1512981`](https://github.com/LTplus-AG/ifc-lite/commit/151298184d382bd170b9a045d4e73eeb6de1a583) Thanks [@louistrue](https://github.com/louistrue)! - Reject invalid keepalive intervals before starting the room expiry sweep so failed starts leave no timer running.

- [#14019](https://github.com/LTplus-AG/ifc-lite/pull/14019) [`01859c9`](https://github.com/LTplus-AG/ifc-lite/commit/01859c993d05d98973e7e6569d935eadcbe915b2) Thanks [@louistrue](https://github.com/louistrue)! - Narrow extension inputs through the existing validators, use the Yjs and proj4 declarations directly, and document how storage and socket cleanup handle failures.

## 0.10.1

### Patch Changes

- [#13794](https://github.com/LTplus-AG/ifc-lite/pull/13794) [`deb2929`](https://github.com/LTplus-AG/ifc-lite/commit/deb29297486ec4cae6dfb3c1513fa41cf28228c1) Thanks [@louistrue](https://github.com/louistrue)! - Move the room-token HS256 codec (claims, `signRoomToken`, `verifyRoomToken`) out of `room-token.ts` into an internal `room-token-codec.ts`. `room-token.ts` keeps the websocket authenticator, the reserved auth rooms and the HTTP mint route, and re-exports the codec, so the package's exports are unchanged.

- [#13795](https://github.com/LTplus-AG/ifc-lite/pull/13795) [`17d25be`](https://github.com/LTplus-AG/ifc-lite/commit/17d25beaa565db07c426621fb610a5a9990a80cd) Thanks [@louistrue](https://github.com/louistrue)! - Move three self-contained helpers out of `server.ts`: the CORS policy (`cors.ts`), the keepalive period and its validation (`keepalive.ts`), and the `/metrics` bearer check (`metrics-auth.ts`). `server.ts` re-exports `CorsOptions`, so the package's exports and the server's behaviour are unchanged.

- [#13831](https://github.com/LTplus-AG/ifc-lite/pull/13831) [`fbe7b17`](https://github.com/LTplus-AG/ifc-lite/commit/fbe7b17663395b3ebcb021674434033fbc469679) Thanks [@louistrue](https://github.com/louistrue)! - Reject room tokens with malformed JSON headers or claims. Tokens must declare HS256, and both decoded fields must be JSON objects.
- Updated dependencies []:
  - @ifc-lite/diff@0.13.14

## 0.10.0

### Minor Changes

- [#13647](https://github.com/LTplus-AG/ifc-lite/pull/13647) [`d3c2754`](https://github.com/LTplus-AG/ifc-lite/commit/d3c2754f0a6fba2e52bc3db27650c66f5932535f) Thanks [@louistrue](https://github.com/louistrue)! - Keep room-link tokens scoped to collaboration rooms instead of promoting them
  to layer-registry identities. Registry access in room-token deployments now
  requires a separately trusted `authorizeRegistry` policy, and the unsafe
  `createRoomTokenRegistryAuthorizer` export is removed.
  
  The token mint and `createRoomTokenAuthenticator` (and so
  `createAccessControl`) also refuse the reserved `__layer_registry__` and
  `__blobs__` pseudo-room names. An existing room with one of those names can no
  longer be joined with a room token, and a token signed for `__blobs__` or
  `__layer_registry__` no longer passes the default blob or registry authorizer.
  Room-token deployments that need those routes must supply `authorizeBlob` and
  `authorizeRegistry`.

### Patch Changes

- [#13625](https://github.com/LTplus-AG/ifc-lite/pull/13625) [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete drawing-2d helpers that became unreferenced. The public API surface is unchanged.

- [#13479](https://github.com/LTplus-AG/ifc-lite/pull/13479) [`b4b138e`](https://github.com/LTplus-AG/ifc-lite/commit/b4b138ea004ed3994b6f1e74512582af42f938d7) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `layer-registry-route.ts` into focused route modules (`layer-registry-refs-route.ts` and `layer-registry-reviews-route.ts`) and shared route helpers in `layer-registry-http.ts` with no public API or behaviour changes.

- [#13614](https://github.com/LTplus-AG/ifc-lite/pull/13614) [`e2052bd`](https://github.com/LTplus-AG/ifc-lite/commit/e2052bd9c623e6957f1e6b30f1d5e781d5af2d51) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `room-manager.ts` below the 400-line ceiling by extracting `Room` into `room.ts` and y-protocol framing helpers into `room-wire.ts`, while keeping all public `@ifc-lite/collab-server` and `@ifc-lite/collab-server/room-manager` exports unchanged.
- Updated dependencies [[`f15d032`](https://github.com/LTplus-AG/ifc-lite/commit/f15d032ac96f06992497f6b361284d901415804b), [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196), [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`f5e4ccc`](https://github.com/LTplus-AG/ifc-lite/commit/f5e4ccc449ec74332cd4cd05e29979882dab5982), [`3d6f3cf`](https://github.com/LTplus-AG/ifc-lite/commit/3d6f3cf38bbf3ed7d646fb83783c79b53e2f0c71), [`7be10b1`](https://github.com/LTplus-AG/ifc-lite/commit/7be10b1aa023daf6f4597d9d093fb36f17c55b91), [`08ca21d`](https://github.com/LTplus-AG/ifc-lite/commit/08ca21d119cb93d26516d854367f03f339f8ce04), [`5d0dac3`](https://github.com/LTplus-AG/ifc-lite/commit/5d0dac3c6fb74b97c873fe82a1ef522e1c61d040)]:
  - @ifc-lite/collab@0.11.2
  - @ifc-lite/ifcx@5.0.0
  - @ifc-lite/diff@0.13.13
  - @ifc-lite/merge@0.5.3

## 0.9.3

### Patch Changes

- [#12404](https://github.com/LTplus-AG/ifc-lite/pull/12404) [`eb2d009`](https://github.com/LTplus-AG/ifc-lite/commit/eb2d0097de9069e2707271655540fa9a3fb144c2) Thanks [@louistrue](https://github.com/louistrue)! - New `readProvenance` returns a `StoredProvenance`: the stored manifest as
  it can actually be read. A layer from another tool or older history could
  lack an author, store a principal that is not a string, or omit `created`
  or `intent`, and every reader crashed with `Cannot read properties of
  undefined`. With `readProvenance`, `author` is always present with `kind`
  and `principal` set to `undefined` when unreadable, `created` and `intent`
  are optional, and a `null` or non-object manifest reads as no manifest.
  Fields that gate merges read fail-closed: an unreadable check reads as
  failing, a declared base never reads as baseless (an id with no readable
  kind is kept as a layer base, an unreadable id matches nothing), an
  unreadable scope claim is kept as text that matches nothing, and a merge
  record naming its candidate stays a merge record. `readProvenance` returns
  the fields the v1 schema declares, and only those: a valid manifest's
  declared fields read back unchanged, and a key the schema does not declare
  (such as an extra author key) is not returned. `getProvenance` is unchanged
  and now deprecated: it returns the stored value unchecked, including any
  undeclared key. Stored files are not rewritten. No existing exported type
  changes shape, so this is a minor bump.
  
  Readers moved to `readProvenance`:
  - CLI `layer log` keeps its output from [#12390](https://github.com/LTplus-AG/ifc-lite/issues/12390) and reads through
    `readProvenance`. `layer rebase` authors the rebased layer as the rebaser
    when the stored principal names nobody, and as `agent` when the stored kind
    is unreadable, so the approval gate still applies. When rebase keeps the
    stored principal, it copies the raw author record, including undeclared keys.
  - `@ifc-lite/merge`: a candidate with no readable author kind or with a
    missing, empty, or whitespace-only author principal needs approval on a
    `requireHumanApproval` ref, like a manifest-less one.
  - MCP `add_review_feedback` and `respond_to_review` work on such a layer.
  - Collab server: an authenticated push of a manifest with no author is
    refused with 403, and review approval and merge of a stored author-less
    layer answer 200 / 403 instead of 500. The push gate still validates the
    manifest as pushed. At the protected-ref merge gate and the self-approval
    check, a blank or whitespace principal counts as no author, so such a
    layer is refused at merge like an author-less one (before, it merged).
  - Viewer provenance panel shows such a layer with an unknown author instead
    of a "malformed manifest" notice.
- Updated dependencies [[`eb2d009`](https://github.com/LTplus-AG/ifc-lite/commit/eb2d0097de9069e2707271655540fa9a3fb144c2)]:
  - @ifc-lite/ifcx@4.8.0
  - @ifc-lite/merge@0.5.2
  - @ifc-lite/diff@0.13.11

## 0.9.2

### Patch Changes

- [#9486](https://github.com/LTplus-AG/ifc-lite/pull/9486) [`0d9951f`](https://github.com/LTplus-AG/ifc-lite/commit/0d9951f1d4411334e5f180ee06cbc5bb602cda9f) Thanks [@louistrue](https://github.com/louistrue)! - Fix `stop()` never resolving while a peer is connected. The `noServer` WebSocketServer's `close()` callback waits for every client to leave, and `stop()` awaited it before unloading rooms, which is the only thing that closes peer sockets. `stop()` now:
  
  1. stops accepting connections without waiting;
  2. calls the new `RoomManager.shutdown()`, which stops the idle sweep and latches the manager closed (from that moment every `getOrCreate` is refused, so a join still in setup cannot load a room that outlives the server) and then unloads every room, giving each its final compaction and closing its peers;
  3. closes sockets that never reached a room with 1001, and terminates whatever has not closed after a bounded grace period.
  
  `stop()` is idempotent. If a room fails to unload, the socket drain still runs and `stop()` then rejects. The entrypoint's access-control flush now runs on SIGTERM with peers attached.
  
  `RoomManager.unloadAll()` still evicts every room and leaves the manager, including its idle sweep, serving; only `shutdown()` stops the sweep. When a room fails to unload, `unloadAll()` now lets every other room finish its final compaction first and logs each failure, then rejects with the first failure's original error, as before.

- [#9489](https://github.com/LTplus-AG/ifc-lite/pull/9489) [`56d60cd`](https://github.com/LTplus-AG/ifc-lite/commit/56d60cd05aa3363e28f21ea4c62831bce4a3fe30) Thanks [@louistrue](https://github.com/louistrue)! - Fix an unload/reload race that could lose room updates. A room's final compaction on unload replaces the persisted log, so a fresh instance of the same room loaded and written to while that compaction was in flight could have its update wiped. `getOrCreate` now waits for an in-flight unload of the same room. `sweepIdle` re-checks each candidate before unloading it, so a room a peer joined meanwhile stays loaded. A destroyed room refuses new connections (`addConnection` returns `false`), and the join path retries into the reloaded room instead of registering a ghost peer. `unloadAll` also waits for unloads the idle sweep already started.
  
  Each room now has at most one persistence write in flight, and `destroy()` waits for it before its final compaction. Two compactions in flight could otherwise race on the same temp file, or an older periodic snapshot could land after a reload had appended. Updates that arrive while a write runs are merged (`Y.mergeUpdates`) into a single pending append, so a slow backend cannot build an unbounded queue. On unload that pending append is dropped, because the final compaction already contains it, and if the final compaction fails the full state is appended instead.
- Updated dependencies [[`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`440bcfe`](https://github.com/LTplus-AG/ifc-lite/commit/440bcfee4ed9136b94536863641fd639d1bb762a), [`14de48e`](https://github.com/LTplus-AG/ifc-lite/commit/14de48e75922802a99fed061e475e6848d1359b5), [`6e880d7`](https://github.com/LTplus-AG/ifc-lite/commit/6e880d75bc21f085b054e0fc940140517ddb7da3)]:
  - @ifc-lite/ifcx@4.7.0
  - @ifc-lite/collab@0.11.0
  - @ifc-lite/diff@0.13.2

## 0.9.1

### Patch Changes

- [#8344](https://github.com/LTplus-AG/ifc-lite/pull/8344) [`659f787`](https://github.com/LTplus-AG/ifc-lite/commit/659f7878922efabcbde1879f093d881f554147ea) Thanks [@louistrue](https://github.com/louistrue)! - Initialize the shared diff runtime internally before the content comparison and layer merge operations that call the synchronous Rust facade. Initialization failures propagate and subsequent requests can retry through the shared runtime. Users of this package need no new setup.
- Updated dependencies [[`3474815`](https://github.com/LTplus-AG/ifc-lite/commit/347481535c31077ffbd2f39ea0e38fc446778b65), [`b46c759`](https://github.com/LTplus-AG/ifc-lite/commit/b46c759601838b5d91dd54e4355feec2fea047af), [`c0acc2d`](https://github.com/LTplus-AG/ifc-lite/commit/c0acc2d4ab9f5d6944183fc45fbc6d9154f448c1), [`f2271ec`](https://github.com/LTplus-AG/ifc-lite/commit/f2271ec4fb5b9bd59fedb7802b3438bbdf0b18ba), [`3474815`](https://github.com/LTplus-AG/ifc-lite/commit/347481535c31077ffbd2f39ea0e38fc446778b65)]:
  - @ifc-lite/merge@0.5.0
  - @ifc-lite/diff@0.13.0

## 0.9.0

### Minor Changes

- [#6704](https://github.com/LTplus-AG/ifc-lite/pull/6704) [`9d07c95`](https://github.com/LTplus-AG/ifc-lite/commit/9d07c9521aa28827087d73959ba5087d974a6d19) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Malformed percent-escapes and unparseable request targets no longer escape as a bare `URIError` or `TypeError`. The collab server answers a request target `new URL` rejects with 400 instead of 500, closes a websocket with a malformed room path with 4400 instead of 1011, and the blob-GC scan reads each room log by its file name instead of decoding the name into a room id (a log with a malformed name is read, or named in the abort message, instead of stopping the sweep with `URI malformed`). The MCP entity resource answers a malformed GlobalId as "no such entity", and the Speckle URL parser refuses it with its named "no usable id" error, and the semantic relay's HTTPS listener answers an unparseable request target with 400 instead of 500.
  
  Add `FilePersistence.loadLogFile(file, requireComplete?)` for reading an enumerated log by its actual path. Blob GC requires complete framing and refuses incomplete frame bodies or trailing partial headers, while ordinary room loads retain complete-prefix recovery.

- [#6671](https://github.com/LTplus-AG/ifc-lite/pull/6671) [`605bdcb`](https://github.com/LTplus-AG/ifc-lite/commit/605bdcb146c8df166044aeeb85e241c03d11f41a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - A fresh-room claim whose room is never created no longer has to hold its slot in the claim allowance forever ([#6581](https://github.com/LTplus-AG/ifc-lite/issues/6581)).
  
  The new `claimsPendingUntilJoin` option of `createAccessControl` turns this on, and the CLI server sets it. With it, a first-touch claim stays pending until the room's first authenticated join through `serverOptions.authenticate`, and that join is admitted only once the confirmation is written to disk. A pending claim can be handed back with the new `POST /collab/release` route. The route needs an admin token minted for that claim, frees the slot and revokes every token minted for the claim. A pending claim that nobody releases expires once all of its tokens have expired. A room that was joined, or has a room log on disk, is never released or expired.
  
  Bounds and checks that come with pending claims:
  
  - Up to 4 tokens can be minted for a pending claim, and those mints pay the same per-IP budget as a fresh claim.
  - A release is refused with 503 when it would take the deny-list past `maxRevocationsForRelease` live entries (default 1024). The claim is then kept and expires on its own.
  - The token and release routes refuse room ids holding an unpaired UTF-16 surrogate.
  - If the data-dir check for a room log cannot answer, the claim is treated as in use.
  
  Without the option, every claim is permanent from its first mint (as before), claims an earlier run left pending are confirmed at load, and the release route answers 409.
  
  New exports: `handleReleaseRequest`, `ReleaseEndpointOptions` and `ReleaseResult`. Also new: the `releaseEndpoint` option of `startCollabServer`, the `now`, `claimsPendingUntilJoin` and `maxRevocationsForRelease` options of `createAccessControl`, and a `mint` (`{ jti, exp }`) field in the token route's `authorize` context. `access-control.json` gains a `pendingClaims` field. Pending rooms are also kept in `claimedRooms`, so an older server reading the file treats them as claimed. A file written before this change loads every claim as confirmed.
  
  The viewer's Share dialog releases the claim when creating the room fails after the admin token was minted, for example because the model's metadata became invalid during the token request or the session never came up. Against a server without the route, or one that refuses the release, nothing else changes.

### Patch Changes

- [#7016](https://github.com/LTplus-AG/ifc-lite/pull/7016) [`2cd236b`](https://github.com/LTplus-AG/ifc-lite/commit/2cd236b3403e8378943b6ed07a196eaca348b9d2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - A client that sends its first frame while the room is still loading no longer loses it. y-websocket sends sync step 1 as soon as the socket opens; on a cold room the server attached its message listener only after authentication and the room's log read, so the frame was dropped and the client stayed unsynced. The listener is now attached first and frames are held (at most 64 frames and 1 MiB, then the socket closes with 1009 and the `rejects` metric counts reason `hydration-buffer`) until the peer is registered. A peer that disconnects during the load is also no longer registered as a ghost peer.
- Updated dependencies [[`7c00fad`](https://github.com/LTplus-AG/ifc-lite/commit/7c00fadaf7bb702f8fe3d9a98541bd1d3db2d3b2)]:
  - @ifc-lite/ifcx@4.4.0

## 0.8.1

### Patch Changes

- Updated dependencies [[`ec983d3`](https://github.com/LTplus-AG/ifc-lite/commit/ec983d378bfccc2b65fb636a76e321a2c9482aa4)]:
  - @ifc-lite/collab@0.10.0

## 0.8.0

### Minor Changes

- [#6413](https://github.com/LTplus-AG/ifc-lite/pull/6413) [`02b1291`](https://github.com/LTplus-AG/ifc-lite/commit/02b1291fb0f3b6e645dd93ef93728537fd8ae8df) Thanks [@louistrue](https://github.com/louistrue)! - `FsBlobStorage` no longer raises an unhandled rejection when creating its `blobs` directory fails before any method has run ([#6286](https://github.com/LTplus-AG/ifc-lite/issues/6286)). The failure is still reported: every storage method rethrows it, and `ready` is now public. It resolves once the directory exists and rejects with the `mkdir` error otherwise. The reference server entrypoint awaits `ready` at startup, so a data directory it cannot write fails the boot instead of the first blob request.

### Patch Changes

- Updated dependencies [[`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24), [`8ac81f7`](https://github.com/LTplus-AG/ifc-lite/commit/8ac81f7346ac346d2b8279b44df72a1679d105f3)]:
  - @ifc-lite/collab@0.9.2
  - @ifc-lite/ifcx@4.3.0

## 0.7.3

### Patch Changes

- Updated dependencies [[`dec98a2`](https://github.com/LTplus-AG/ifc-lite/commit/dec98a2c97e03e70e8b78c55bb27e87b5b4013a6), [`074178f`](https://github.com/LTplus-AG/ifc-lite/commit/074178f651c21dacbfbec33534701a59a7e81ace), [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`f942fb6`](https://github.com/LTplus-AG/ifc-lite/commit/f942fb6c48ac9be1464e49fd963340835a72945d), [`58691b3`](https://github.com/LTplus-AG/ifc-lite/commit/58691b362d67ab87f666d76d6ee27e39d1ec45f9), [`685b541`](https://github.com/LTplus-AG/ifc-lite/commit/685b5414f57eec64c74e056b9b51b6b8ffe3a88f)]:
  - @ifc-lite/collab@0.9.0
  - @ifc-lite/ifcx@4.2.0
  - @ifc-lite/merge@0.4.7

## 0.7.2

### Patch Changes

- Updated dependencies [[`e18a434`](https://github.com/LTplus-AG/ifc-lite/commit/e18a434ec2258e474728bd9a90146486b38efedb), [`53003de`](https://github.com/LTplus-AG/ifc-lite/commit/53003de1e36a956b7f51e9dffc035218477d5d3c), [`4ab63cd`](https://github.com/LTplus-AG/ifc-lite/commit/4ab63cd72e374dbdc98b6f59599fb9d2050f0f85)]:
  - @ifc-lite/collab@0.8.0
  - @ifc-lite/ifcx@4.1.1

## 0.7.1

### Patch Changes

- Updated dependencies [[`b0700f2`](https://github.com/LTplus-AG/ifc-lite/commit/b0700f25434d1cf1ec5f7438a8e27c09188208ec), [`7179a9c`](https://github.com/LTplus-AG/ifc-lite/commit/7179a9c6c2d0620f6bd3260e37b80c771697ce85), [`dbf513b`](https://github.com/LTplus-AG/ifc-lite/commit/dbf513b785f1dbc2f2dce5c173d28fd5ab65aa0c)]:
  - @ifc-lite/ifcx@4.1.0
  - @ifc-lite/collab@0.7.0

## 0.7.0

### Minor Changes

- [#3579](https://github.com/LTplus-AG/ifc-lite/pull/3579) [`b50283e`](https://github.com/LTplus-AG/ifc-lite/commit/b50283e99b4e34a8a28b69f35497ad9379c4565b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `Principal.expiresAt` is now enforced, not just carried. It was documented in `auth.ts` as "checked again every 5 minutes per spec", populated from a room token's `exp` claim, and never read anywhere on any post-connect path ([#3441](https://github.com/LTplus-AG/ifc-lite/issues/3441)): an established WebSocket session kept write access indefinitely after its credential's stated expiry, since `verifyRoomToken` only checks expiry at connect and nothing re-examined it afterward.
  
  Two enforcement paths, covering different exposure:
  
  - `Room`'s write-gate (`preCheckWriteFrame`) now denies a sync write-frame with reason `expired` once `Date.now()` passes `principal.expiresAt` (plus the same clock-skew tolerance `verifyRoomToken` applies at connect).
  - A new periodic sweep, `Room.sweepExpiredPrincipals` / `RoomManager.sweepExpiredPrincipals`, closes any connection whose principal has expired — every 5 minutes by default, matching the documented interval — so read and presence access stop too, not only writes. It reuses the same close-and-let-`ws.on('close', ...)`-clean-up path as an explicit admin kick.

- [#3470](https://github.com/LTplus-AG/ifc-lite/pull/3470) [`ac00630`](https://github.com/LTplus-AG/ifc-lite/commit/ac0063028517e471b58e741c2018b21b37509a63) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `/metrics` reporting a stale, permanent peer count for a room after it unloads.
  
  `peersGauge` is keyed by `roomId`, an identifier the connecting peer picks (the websocket URL path). Every scrape re-`set` the gauge for each currently-loaded room, but nothing ever removed a series for a room that had since unloaded, so `collab_room_peers{room="<id>"}` kept reporting that room's last-known (non-zero) peer count forever, and the registry grew one label series per distinct room id that was loaded at the time of some scrape over the life of a long-running server rather than tracking only currently-loaded rooms. `MetricsRegistry`'s gauge now exposes `reset()`, and the `/metrics` handler resets `peersGauge` before repopulating it from the live room list on each scrape.

### Patch Changes

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.
- Updated dependencies [[`53a92b1`](https://github.com/LTplus-AG/ifc-lite/commit/53a92b1f7cc5770f164dc4867fc2adc33470e245), [`cebcb21`](https://github.com/LTplus-AG/ifc-lite/commit/cebcb2133ef672e9199ee2f158578499d449d9e0), [`e986c81`](https://github.com/LTplus-AG/ifc-lite/commit/e986c81bf6d28fec57f1953fa53bf315dbd80a3a), [`8c181c9`](https://github.com/LTplus-AG/ifc-lite/commit/8c181c99f91964402ad352aead36d9619af5b427), [`6e48c4c`](https://github.com/LTplus-AG/ifc-lite/commit/6e48c4c5f441e8a42e4cc55440cf747ad8679f0a), [`8f08715`](https://github.com/LTplus-AG/ifc-lite/commit/8f087158a662a02c01a21dd2546fb863bb24e665), [`9b709c5`](https://github.com/LTplus-AG/ifc-lite/commit/9b709c51480fbabb68167aa4892f7e4c87b0e4e6), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`32b31bc`](https://github.com/LTplus-AG/ifc-lite/commit/32b31bc8501f04e110733289bde0389b9899bc76), [`c78ce8c`](https://github.com/LTplus-AG/ifc-lite/commit/c78ce8c3f1da3b8b2c6fa0f982595adc8c48b7d6), [`4735f1c`](https://github.com/LTplus-AG/ifc-lite/commit/4735f1cbb6635016e83c7890f670e615bbdc48c3), [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e)]:
  - @ifc-lite/collab@0.6.1
  - @ifc-lite/ifcx@4.0.0
  - @ifc-lite/merge@0.4.5

## 0.6.1

### Patch Changes

- Updated dependencies [[`66697fc`](https://github.com/LTplus-AG/ifc-lite/commit/66697fc57de1de4475a2c5eed4361e0e378e0f7a), [`228bbe7`](https://github.com/LTplus-AG/ifc-lite/commit/228bbe730522148ea797780c5acd08502b18a3a3), [`e6caf11`](https://github.com/LTplus-AG/ifc-lite/commit/e6caf11a8f8d9d8634a6811b6705ab3367cd02e0), [`2580830`](https://github.com/LTplus-AG/ifc-lite/commit/25808308bbbc63eb0fd8b25e6dd0c08864adb6a8), [`b25b2e7`](https://github.com/LTplus-AG/ifc-lite/commit/b25b2e7387bd365fda02d48095266f16b4f05cd7), [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e)]:
  - @ifc-lite/collab@0.6.0
  - @ifc-lite/ifcx@3.0.0
  - @ifc-lite/merge@0.4.4

## 0.6.0

### Minor Changes

- [#2794](https://github.com/LTplus-AG/ifc-lite/pull/2794) [`eadb0e0`](https://github.com/LTplus-AG/ifc-lite/commit/eadb0e09e304701d0774467335dd482fafdb045c) Thanks [@louistrue](https://github.com/louistrue)! - Add garbage collection for content-addressed blobs. Blobs were one file per mesh
  and were never deleted, so a long-lived server exhausted its volume's INODES
  rather than its bytes: production hit 305,741 blobs against a 5 GB volume's
  305,175 inodes with only 2.9 GB of 4.9 GB used, and every geometry upload began
  failing with ENOSPC. Mean blob size is well under the default 16 KB-per-inode
  ratio, so a larger volume only delays this.
  
  The sweep deletes a blob only when no persisted room log references it, no
  loaded room references it, and it is older than a 24h grace window covering the
  upload-then-reference race. References are unioned across every room, since
  content-addressed blobs are shared between rooms and branch forks. Enabled by
  default; `COLLAB_BLOB_GC=0` disables it.

### Patch Changes

- [#2806](https://github.com/LTplus-AG/ifc-lite/pull/2806) [`7544c9d`](https://github.com/LTplus-AG/ifc-lite/commit/7544c9d36f735cf52a7c0494a4e7ff9c3c3a3954) Thanks [@louistrue](https://github.com/louistrue)! - The blob sweep now runs once at startup IN ADDITION to the configured interval,
  and the configurable grace window has a floor. The periodic sweeps are unchanged;
  what was missing was the first one.
  
  `setInterval` does not fire immediately, so with the default six-hour period a
  server that restarts more often than that never completed a sweep at all: the GC
  was present in the code and absent in effect. Hosted deploys restart on
  redeploy, OOM and platform events, so that was the normal case rather than an
  edge one.
  
  `COLLAB_BLOB_GC_GRACE_MS` also accepted `0`, which is the destructive value: it
  makes the cutoff equal to now, condemning every unreferenced blob regardless of
  age, including one uploaded moments earlier by an in-flight share whose document
  reference has not landed yet. The minimum is now one minute.

- [#2793](https://github.com/LTplus-AG/ifc-lite/pull/2793) [`f4a6cdc`](https://github.com/LTplus-AG/ifc-lite/commit/f4a6cdc1d2179bc406cf41da79580ce4f03ffeb5) Thanks [@louistrue](https://github.com/louistrue)! - Stop the collab server counting itself as a room participant, and give it a real
  keepalive. y-protocols' `Awareness` constructor self-registers a local state of
  `{}` and renews it every 15 seconds, so every room's peer badge read one too
  high: it showed "(2)" directly above a roster saying "You're the only one here",
  because the roster filters on a `user` field and the badge did not.
  
  That renewal was also the only server-to-client traffic in a single-occupant
  room, and so was accidentally feeding y-websocket's 30-second reconnect
  watchdog. Clearing the ghost alone put every lone client into a permanent ~30
  second disconnect/reconnect loop, so the server now sends an explicit
  application-level keepalive instead of relying on that side effect.

- [#2848](https://github.com/LTplus-AG/ifc-lite/pull/2848) [`35594ee`](https://github.com/LTplus-AG/ifc-lite/commit/35594eeb99bd01757c945b4fe841870c7487fb9b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Pin the path-lock accept path end to end: a write to an *unlocked* prefix, verified by `verifyAgainstPathLocks`, actually reaches a second peer through a real `startCollabServer` instance.
  
  `path-locks.test.ts` already had a real reject-path test (`rejects writes to locked prefixes via verifyAgainstPathLocks`) but no accept-path equivalent — the remaining coverage was pure-function tests of `harvestUpdatePaths` / `registry.matches`. That asymmetry is exactly the shape that let the anti-replay protector's accept path go silently broken (fixed in [#2846](https://github.com/LTplus-AG/ifc-lite/issues/2846)): `handleMessage` ignored the transformed `payload` the verifier returned, so every accepted edit vanished while the reject-path test stayed green.
  
  `verifyAgainstPathLocks` doesn't transform its input (pure allow/deny), so it isn't exposed to that exact bug shape, but the accept path through `Room.dispatchMessage` was still unverified end to end. Confirmed the new test pins something: mutating `dispatchMessage`'s `MESSAGE_SYNC` branch to swallow accepted `messageYjsUpdate` frames without applying them fails only the new test (the reject-path test and the pure-function tests stay green); reverting restores 5/5.
  
  No production code changed; this is coverage only.

- [#2846](https://github.com/LTplus-AG/ifc-lite/pull/2846) [`cbd9d7a`](https://github.com/LTplus-AG/ifc-lite/commit/cbd9d7afb0d63a1d04a95a461605cf5b3d482579) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the anti-replay protector silently dropping every update it verified.
  
  `verifyWithReplayProtector` unwraps a signed envelope (tag + clientId + clock + hmac + inner y-protocol frame) down to the inner frame and returns it as `payload`, exactly as documented for wiring into `RoomOptions.verifyMessage`. But `VerifyDecision` never declared a `payload` field, and `Room.handleMessage` always dispatched the raw envelope bytes it received — never the verifier's unwrapped `payload`. The envelope isn't itself a valid sync/awareness frame, so `dispatchMessage`'s outer varint decode fell into its `default: // Unknown frame; ignore` case: every signed, HMAC-verified, non-replayed update was accepted by the verifier and then discarded with no audit entry and no error.
  
  `VerifyDecision` now carries an optional `payload`, and `handleMessage` dispatches it in place of the raw message when a verifier supplies one. Verified end to end: a real signed sync-update frame sent over a live websocket to a room wired with `verifyMessage: verifyWithReplayProtector(...)` now lands in the room's `Y.Doc`, where before the fix it silently vanished.
  
  **Also fixed:** dispatching the unwrapped payload bypassed the role, rate-limit, and payload-size gate. `preCheckWriteFrame` runs on the *envelope*, and a signed envelope's outer byte is never `MESSAGE_SYNC`, so it always took the early `return true` — no role, limiter, or size check. That was harmless while the envelope was silently dropped; after unwrapping it, the real write frame inside reached the doc having passed none of those gates. Confirmed by execution: a `viewer`-role connection sending one correctly-signed envelope had its write land in `room.doc` with zero `reason: 'role'` audit entries. `handleMessage` now re-runs `preCheckWriteFrame` on `decision.payload` before dispatch, so an unwrapped write frame is gated exactly like a plain one. Two regression tests pin the negative cases: a viewer's signed write is rejected with `reason: 'role'` and does not land, and a signed envelope whose inner frame exceeds `MAX_SYNC_PAYLOAD_BYTES` is rejected with `reason: 'sync-size'`.

- [#2821](https://github.com/LTplus-AG/ifc-lite/pull/2821) [`a75a59c`](https://github.com/LTplus-AG/ifc-lite/commit/a75a59c7158a5bad920a90fa93878a8fa506b3b6) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `RoomManager.getOrCreate` now disposes a `Room` whose `loadFromDisk()` rejects, instead of leaking it.
  
  The `Room` constructor already starts disposable resources — notably y-protocols'
  `Awareness`, which self-starts a `setInterval` renewal/eviction timer — and wires
  `doc`/`awareness` listeners, before `loadFromDisk()` runs. When `loadFromDisk()`
  threw (corrupt persisted log, transient disk error), the room was never returned
  to any caller, so nothing outside the closure could reach it to dispose those
  handles. Every failed load leaked one `Awareness` timer for the life of the
  process. Confirmed with `process.getActiveResourcesInfo()`: a live `Timeout`
  survived a rejected `getOrCreate()` before this fix, and none does after it.
  
  The reject path now tears the half-built room down (best-effort) before
  rethrowing, so the promise still rejects exactly as before.
  
  **Fixed in the same patch:** the disposal above must not call `Room.destroy()`,
  because `destroy()` ends with a final `compact()` of the room's (empty or
  partial) `doc` onto the persisted log. On the reject path `loadFromDisk()`
  never applied anything to `doc` — that is what "reject" means here — so a
  transient disk error (`EMFILE`, `ENOSPC`, an NFS blip) or a corrupt log would
  have been turned into permanent data loss by the very cleanup meant to fix the
  timer leak. Reproduced with a real OS-level `EMFILE` (fds exhausted via a
  lowered `ulimit -n`, not a stubbed throw): a room with real persisted content,
  a `load()` that fails once with a genuine `EMFILE`, and the descriptor
  exhaustion clearing before cleanup ran — `Room.destroy()` compacted the empty
  doc over the log, replacing real bytes with an empty Yjs update. The reject
  path now calls a new `Room.disposeUnloaded()`, which does everything
  `destroy()` does except the compaction, so nothing is ever persisted from a
  doc that never finished loading.
- Updated dependencies [[`b14e710`](https://github.com/LTplus-AG/ifc-lite/commit/b14e710ae8d56f518f84abb4d4ec8d1f98aacad8), [`4ce3879`](https://github.com/LTplus-AG/ifc-lite/commit/4ce38798211b6b5f84e5b21ed335aa80fe1514c4), [`a29b040`](https://github.com/LTplus-AG/ifc-lite/commit/a29b04069fec3c6b726f49fc58054e535c255034), [`cc19a8d`](https://github.com/LTplus-AG/ifc-lite/commit/cc19a8d4a79a5e8563a90ab663b28e1b93ef9c18), [`36e4eca`](https://github.com/LTplus-AG/ifc-lite/commit/36e4eca3b19a2fe02f1679acc9a2a43cd90aa163), [`a7b8a20`](https://github.com/LTplus-AG/ifc-lite/commit/a7b8a201eaecd411a4246421893e887bf55aafd3), [`f31822b`](https://github.com/LTplus-AG/ifc-lite/commit/f31822b0833e1bcd76c43736daf1d76cb3e59914), [`4d1c611`](https://github.com/LTplus-AG/ifc-lite/commit/4d1c611b822e80a6123b040887a31cdb43c460da)]:
  - @ifc-lite/collab@0.5.0
  - @ifc-lite/ifcx@2.3.7
  - @ifc-lite/merge@0.4.3

## 0.5.3

### Patch Changes

- [#2324](https://github.com/LTplus-AG/ifc-lite/pull/2324) [`831aae7`](https://github.com/LTplus-AG/ifc-lite/commit/831aae74e4343d95368a1cc5f4826e3e2abce810) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `planRetention`'s default classifier never matching a real `SnapshotWorker` output file, so `applyRetention` silently never reclaims any of it.

  `SnapshotWorker.runOnce` (`snapshot-worker.ts`) writes one `<safeRoomId>.<isoStamp>.ifcx` file per active room on every tick and never overwrites or deletes a previous one. `retention.ts`'s `defaultClassify` only recognized `<roomId>.log` (active) and `<roomId>.log.<stamp>` / `<roomId>.snap.<stamp>` (rotated/snapshot) — shapes nothing in this package's `FilePersistence` or `SnapshotWorker` actually produces. Every real `.ifcx` snapshot was therefore classified `unknown` and skipped regardless of age or configured policy: `planRetention` returned an empty `drop` list and `applyRetention` freed 0 bytes even under an aggressive 1-day policy, while snapshot files accumulated on disk forever with no error surfaced. `defaultClassify` now also matches `*.ifcx` as `snapshot`, so it is governed by `snapshotsDays` like the (aspirational) `.snap.<stamp>` shape.

- [#2309](https://github.com/LTplus-AG/ifc-lite/pull/2309) [`5c5378a`](https://github.com/LTplus-AG/ifc-lite/commit/5c5378a7833c794ccc71ce4b4d84074818759de1) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `SnapshotWorker` overwriting one room's `.ifcx` snapshot with another's. The output filename was built with the lossy `[^a-zA-Z0-9._-] -> _` sanitizer, which maps distinct room ids (e.g. `proj/alpha` and `proj:alpha`) onto the same name; with the timestamp component at millisecond resolution, two such rooms snapshotted in the same tick wrote to one path and the second silently replaced the first — while `runOnce()` returned a successful `SnapshotResult` for both, each reporting its own `byteLength`. The path now uses `encodeURIComponent`, matching `FilePersistence.logPath` and `S3Persistence.safeRoom`, whose comments already document why the lossy map is unsafe for a durable key. Ids the old sanitizer left unchanged (UUIDs, room codes) encode identically, so existing snapshot filenames are unaffected.

- Updated dependencies [[`a220406`](https://github.com/LTplus-AG/ifc-lite/commit/a2204062ba1fc555e4529896cbc82efccc7a5146), [`29409e5`](https://github.com/LTplus-AG/ifc-lite/commit/29409e57227d3c458707dbc2cf0cb2e8ae8fcf7b), [`6635ddf`](https://github.com/LTplus-AG/ifc-lite/commit/6635ddfa91911b0fbc489452c02cf19e232201c3), [`a220406`](https://github.com/LTplus-AG/ifc-lite/commit/a2204062ba1fc555e4529896cbc82efccc7a5146), [`c866bee`](https://github.com/LTplus-AG/ifc-lite/commit/c866bee62a7d6e40b15a7de63948354cbbe049a7), [`262b9df`](https://github.com/LTplus-AG/ifc-lite/commit/262b9df485e4bfd3760f73c30d93bb518e599b72), [`512406f`](https://github.com/LTplus-AG/ifc-lite/commit/512406f0d21c7e33b8c84a83865ffaff299e7cc1)]:
  - @ifc-lite/collab@0.4.2
  - @ifc-lite/merge@0.4.1
  - @ifc-lite/ifcx@2.3.4

## 0.5.2

### Patch Changes

- [#2083](https://github.com/LTplus-AG/ifc-lite/pull/2083) [`6cbf69a`](https://github.com/LTplus-AG/ifc-lite/commit/6cbf69acb2163ab671c41df36878f4d4e490e244) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop `IfcServerClient.parseStream()` reporting a truncated stream as a successful parse, and log four failures that were previously invisible.

  **Behaviour change (`@ifc-lite/server-client`):** `parseStream()` now throws `Stream ended without a complete event` when the SSE stream finishes without a `complete` or `error` event. Previously, a connection that dropped mid-parse — or a final frame truncated mid-JSON, whose `JSON.parse` failure was swallowed by a bare `catch {}` — ended the async generator normally, so `for await (const event of client.parseStream(file))` simply exited and the caller saw a successful parse that had produced only part of the model. The sibling `parseStreamToParquet()` already enforced this contract (`Stream ended without complete event`); the two paths now agree. Consumers that `break` out of the loop early are unaffected: an early return does not run the check.

  Two further `parseStream()` fixes: a malformed SSE frame is now reported via `console.warn` instead of being dropped silently, and `yield` has been moved out of the `try` that wraps `JSON.parse`, so an error thrown into the generator by the consumer propagates instead of being swallowed as if it were a bad frame.

  New warnings elsewhere, no behaviour change:

  - `@ifc-lite/extensions` — an `AuditLog` subscriber that throws now warns once per listener (latched, so a persistently broken subscriber cannot log once per audited action). Delivery to the other listeners is unchanged.
  - `@ifc-lite/collab-server` — the layer-registry auto-merge path warns when it skips because the pushed layer cannot be read, when a ref layer cannot be read during the idempotency probe, and when a merge attempt throws. Auto-merge failures are still contained and still never fail the push that triggered them; they are just no longer invisible to the operator.
  - `@ifc-lite/sdk` — `bsdd` warns when the paginated `classProperties` fallback fails. The partial result is still returned, but it is also cached, so one transient failure otherwise answered every later call for that URI until the entry expired.

- Updated dependencies []:
  - @ifc-lite/ifcx@2.3.3

## 0.5.1

### Patch Changes

- Updated dependencies [[`ed63063`](https://github.com/LTplus-AG/ifc-lite/commit/ed63063c952bd1804ce83922da80635f03c77193)]:
  - @ifc-lite/merge@0.4.0

## 0.5.0

### Minor Changes

- [#1774](https://github.com/LTplus-AG/ifc-lite/pull/1774) [`8a0b09f`](https://github.com/LTplus-AG/ifc-lite/commit/8a0b09f161fffbc3302e173bd639a5aa85074e59) Thanks [@louistrue](https://github.com/louistrue)! - Harden the collab server, MCP path guard, and point-cloud decoders against abuse and hostile input.

  - collab-server: rate-limit the unauthenticated fresh-room token-mint path per client IP (authenticated admin re-mints are exempt) and cap `claimedRooms` growth (`COLLAB_MAX_CLAIMED_ROOMS`, default 100k). `X-Forwarded-For` is IGNORED by default when deriving the rate-limit IP (a spoofable header would hand every request its own bucket); set `COLLAB_TRUST_PROXY=1` (or `tokenEndpoint.trustForwardedFor`) behind a trusted reverse proxy, which then uses the LAST header entry (the hop the proxy itself appended).
  - collab-server: access-control persistence (revocations + claimed rooms) is now debounced, written atomically (temp file + rename, no torn state file on crash), and flushed on SIGINT/SIGTERM; `flush()` rejects (and the CLI exits non-zero, loudly) when the state never reached disk. Startup is fail-closed: a present-but-unreadable or malformed state file throws instead of running open, and a MISSING state file on a data dir that already has persisted rooms marks those rooms claimed (admins re-mint with their still-valid admin bearers; squatters cannot first-claim them). Revocations now persist as `jti -> exp` (the legacy `revoked: string[]` shape still loads) and are pruned once the revoked token would have expired anyway, so the deny-list stays bounded without ever evicting a live revocation. The policy moved from `bin.ts` into an exported `createAccessControl` for reuse and testing.
  - collab-server: a ref that requires human approval now refuses approvals when its reviewer allowlist is empty (previously any non-author principal could self-approve past the merge gate).
  - collab-server: metrics-token comparison hashes both sides to fixed-length digests before `timingSafeEqual`, removing the length oracle; startup without `COLLAB_TOKEN_SECRET` on a non-loopback host logs an explicit OPEN-server warning; idle rooms unload after `COLLAB_IDLE_UNLOAD_MS` (default 5 min) so long-lived deployments can't wedge at `maxRooms`.
  - mcp: the safe-path guard now also refuses shell startup/persistence files (`.bashrc`, `.zshrc`, `.profile`, `.gitconfig`, …) and the `~/.config` tree for both read and write.
  - pointcloud: E57/PCD/PLY decoders reject header-declared record/point/vertex counts (and LZF uncompressed sizes) that the actual body bytes cannot back, so a small hostile file can no longer force multi-GB allocations before the first read fails; ascii floors allow EOF-terminated final records. The PCD LZF expansion bound is format-derived (90x, above LZF's real 88x back-reference maximum, so genuinely repetitive valid files decode) plus an absolute 1 GiB uncompressed ceiling; PCD field SIZE/COUNT must be positive safe integers and the accumulated stride may not overflow. PLY element counts are parsed strictly, and list-valued properties on the vertex element (variable-length records the fixed-stride readers cannot walk) are rejected up front.

## 0.4.1

### Patch Changes

- [#1742](https://github.com/LTplus-AG/ifc-lite/pull/1742) [`da19eb6`](https://github.com/LTplus-AG/ifc-lite/commit/da19eb6e6f56384112b71344178d0a317b9986c5) Thanks [@louistrue](https://github.com/louistrue)! - Merging a candidate that is already on the target ref now no-ops (fast-forward with the ref unchanged) instead of refusing with unrelated-base. Published drafts land on their home ref with a declared base equal to the composition they were authored against, which need not be representable on the ref, so re-merging them previously dead-ended. Registry merge previews now also report `ancestor_matched` so clients can warn before an execute would be refused.

- Updated dependencies [[`da19eb6`](https://github.com/LTplus-AG/ifc-lite/commit/da19eb6e6f56384112b71344178d0a317b9986c5)]:
  - @ifc-lite/merge@0.3.1

## 0.4.0

### Minor Changes

- [#1726](https://github.com/LTplus-AG/ifc-lite/pull/1726) [`e092198`](https://github.com/LTplus-AG/ifc-lite/commit/e092198070cd4311cbfe0a85a4dbd88c702d2919) Thanks [@louistrue](https://github.com/louistrue)! - Durable layer registry: `FsLayerRegistry` persists content-addressed layers, refs (with policies), and review objects to disk under the collab data dir, so a registry survives restarts. The deployed binary mounts it with `COLLAB_LAYER_REGISTRY=1`. Shared push-integrity gate extracted as `assertPushableLayer`.

- [#1727](https://github.com/LTplus-AG/ifc-lite/pull/1727) [`7dac702`](https://github.com/LTplus-AG/ifc-lite/commit/7dac702db0092a3a3d6a447b2e49bc9591f5dfc4) Thanks [@louistrue](https://github.com/louistrue)! - Check evidence becomes fetchable (08-review.md §8.4): the registry gains `PUT/GET /api/v1/reports/<digest>` (blake3-verified, content-addressed, durable on the fs store), `ifc-lite layer publish --check` keeps the spec/report bytes in the local store, and the new `ifc-lite layer push` uploads a ref's stack (or one layer) plus its evidence to a registry.

- [#1732](https://github.com/LTplus-AG/ifc-lite/pull/1732) [`5e90494`](https://github.com/LTplus-AG/ifc-lite/commit/5e904942e3fd167d0d0e1a9c37b391d638eb6932) Thanks [@louistrue](https://github.com/louistrue)! - Registry webhooks + auto-merge (08-review.md §8.7, 10-registry.md §10.4): the registry emits HMAC-SHA256-signed events (layer pushed, ref moved/merged, review opened/updated/commented) to configured consumers, and `RefPolicy.autoMerge` merges conflict-free, all-checks-green candidates with a declared base unattended on push — fail-closed with `requireHumanApproval` and for baseless candidates.

- [#1729](https://github.com/LTplus-AG/ifc-lite/pull/1729) [`b54f704`](https://github.com/LTplus-AG/ifc-lite/commit/b54f70478a7b92055750f11267ffe7fa47ed7da1) Thanks [@louistrue](https://github.com/louistrue)! - Review comments as BCF topics (08-review.md §8.6): registry reviews gain `GET/POST /api/v1/reviews/:id/topics` — topics bound to (entity, componentKey?) with server-derived authors, optional viewpoints, and the named-reviewers write gate. The MCP review loop matches: new `add_review_topic` tool, and `get_review_feedback` returns the topics.

### Patch Changes

- [#1728](https://github.com/LTplus-AG/ifc-lite/pull/1728) [`e3b3c53`](https://github.com/LTplus-AG/ifc-lite/commit/e3b3c5316fcd845d531265c11e0fb86cf526e778) Thanks [@louistrue](https://github.com/louistrue)! - The registry merge route accepts edit-in-place resolutions (`{ path, component_key, choice: "edited", attributes }`), strictly validated, with the engine's edited-target rules surfaced as 400s. Completes the conflict-queue spec (08-review.md §8.3) alongside the viewer's new edit choice and bulk actions.

- Updated dependencies [[`c1695d7`](https://github.com/LTplus-AG/ifc-lite/commit/c1695d777263483110460df767ec86ca691048ab), [`5e90494`](https://github.com/LTplus-AG/ifc-lite/commit/5e904942e3fd167d0d0e1a9c37b391d638eb6932)]:
  - @ifc-lite/collab@0.4.0
  - @ifc-lite/merge@0.3.0

## 0.3.0

### Minor Changes

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Layer registry v1 (10-registry.md):

  - **merge**: the ref-merge flow (fast-forward, three-way planning, ref-policy enforcement, unrelated-base refusal) moved into `@ifc-lite/merge` as store-agnostic `mergeIntoRef`/`resolveAncestor`/`checkRefPolicy` over a `LayerRefStore` interface — the CLI and the registry run one decision procedure.
  - **collab-server**: opt-in `layerRegistry` mounts `/api/v1/layers|refs|reviews` — push with a server-side blake3 integrity gate (id recomputed, provenance validated), pull by id, refs with policies (policy-protected refs move only through the merge endpoint, where required checks and approval rules run), and review (PR) objects. Authorization derives from the websocket `authenticate` hook like the blob route: one token scheme for sync, blobs, and the registry; writes require write capability.
  - **cli**: `layer merge` now delegates to the shared flow (behavior unchanged).

### Patch Changes

- Updated dependencies [[`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486)]:
  - @ifc-lite/ifcx@2.3.0
  - @ifc-lite/collab@0.3.0
  - @ifc-lite/merge@0.2.0

## 0.2.6

### Patch Changes

- [#1692](https://github.com/LTplus-AG/ifc-lite/pull/1692) [`4ef69e9`](https://github.com/LTplus-AG/ifc-lite/commit/4ef69e903def842a9d94cd656a5caa176dd344bb) Thanks [@louistrue](https://github.com/louistrue)! - Link-based multiuser collaboration plumbing (ports draft [#937](https://github.com/LTplus-AG/ifc-lite/issues/937)):

  - `@ifc-lite/collab`: STEP → IFCX room seeding (`seedFromStep`), entity placement
    helpers (`usd::xformop` read/write + baselines), shared annotation pins,
    multi-mesh geometry refs (`geomIds` with legacy `geomId` read fallback,
    `addGeometryRef`, `iterGeometries`), presence `role` field, and a browser fix
    for `HttpBlobStore` (bind global `fetch` to avoid "Illegal invocation").
  - `@ifc-lite/collab-server`: signed room tokens (HS256 mint / verify / revoke /
    kick endpoints + `createRoomTokenAuthenticator`), CORS for the HTTP routes,
    disk-backed `FsBlobStorage`, `Room.kickClient` / `RoomManager.peek`, and a CLI
    that wires token auth + disk blobs from `COLLAB_TOKEN_SECRET` /
    `COLLAB_DATA_DIR` (plus a reference Dockerfile + railway.toml).
  - `@ifc-lite/renderer`: `rotateMeshesForEntity/-Entities` — in-place yaw rotation
    of an entity's flat meshes about a pivot (local-frame-origin aware), used by
    live collab placement sync and the viewer's rotate action.

- Updated dependencies [[`4ef69e9`](https://github.com/LTplus-AG/ifc-lite/commit/4ef69e903def842a9d94cd656a5caa176dd344bb)]:
  - @ifc-lite/collab@0.2.7

## 0.2.5

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- Updated dependencies [[`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a)]:
  - @ifc-lite/collab@0.2.6

## 0.2.4

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

- Updated dependencies [[`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39)]:
  - @ifc-lite/collab@0.2.5

## 0.2.3

### Patch Changes

- [#1501](https://github.com/LTplus-AG/ifc-lite/pull/1501) [`8a99208`](https://github.com/LTplus-AG/ifc-lite/commit/8a99208a4467e084ca5bf574201f5a4c2caa5f76) Thanks [@louistrue](https://github.com/louistrue)! - fix(collab-server): merge persisted update frames instead of byte-concatenating them

  Room logs store one Yjs update per `append`. Every persistence backend
  (`Memory`, `File`, `Redis`, `S3`) returned the frames byte-concatenated, and
  `loadFromDisk` fed that blob to `Y.applyUpdate`, which decodes only the first
  update and silently ignores the rest — so every edit after the first frame was
  lost on room reload (up to `compactEvery` updates between compactions). `load`
  now combines frames with `Y.mergeUpdates`.

  Also:

  - `FilePersistence` room ids are encoded with `encodeURIComponent` (reversible,
    collision-free, traversal-safe) instead of a lossy `[^a-zA-Z0-9._-] -> _`
    replace that mapped distinct rooms (e.g. `a/b` and `a:b`) onto one log file.
    Safe ids (UUIDs, room codes) are unchanged, so existing logs keep their names.
  - `JsonlFileAuditSink.append` no longer poisons its write chain: a single failed
    append previously left the shared promise rejected, so every subsequent append
    was skipped forever. Writes now run after the previous one settles regardless
    of outcome, while callers still observe their own error.

## 0.2.2

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.
- Updated dependencies [[`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc)]:
  - @ifc-lite/collab@0.2.3

## 0.2.1

### Patch Changes

- [#946](https://github.com/LTplus-AG/ifc-lite/pull/946) [`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0) Thanks [@louistrue](https://github.com/louistrue)! - Fix a batch of verified findings from a full-codebase review (security, correctness,
  data-loss, and resource/memory leaks). Highlights:

  **Security**

  - collab-server: a malformed WebSocket frame no longer crashes the whole process
    (decode is wrapped; a bad frame is rejected/audited instead of throwing).
  - mcp: the local HTTP transport now validates `Host`/`Origin` and no longer sends a
    wildcard `Access-Control-Allow-Origin`, closing a DNS-rebinding/CSRF hole; the
    `AuthScope.modelIds` allowlist is now enforced at model resolution.
  - server-bin: `extractZip` uses `execFileSync` (argv, no shell), removing command
    injection via archive/destination paths.
  - export / sdk / cli / mcp / lists / viewer CSV exporters now neutralize spreadsheet
    formula injection (CWE-1236) consistently.
  - create-ifc-lite: validates the project name (no path traversal) and drops the
    unused `execSync`-based downloader.
  - embed-sdk: inbound `postMessage` now validates `event.origin`.

  **Correctness / data-loss**

  - parser: `lengthUnitScale` survives the worker transport; the nested STEP list
    parser is string-aware (commas/parens inside quoted values no longer mis-split).
  - mutations: deleting a property from a session-created pset and replaying
    `UPDATE_ATTRIBUTE` / `CREATE_PROPERTY_SET` mutations now work.
  - export: merged-export ID remapping no longer rewrites `#N` inside quoted strings.
  - drawing-2d: GPU section cutter triangle upload/readback use correct WGSL std-layout
    offsets and strides.
  - ifcx: cyclic children no longer abort the parse; spatial children round-trip; the
    mesh transform guards a zero/non-finite homogeneous `w`.
  - data / cache: a `NULL` string property value stays `null` instead of becoming `""`.
  - pointcloud, bcf, server-client, query, viewer-core, viewer store/federation: assorted
    decoding, federation-id, and selection-state fixes.

  **Resource / memory leaks**

  - geometry, query (DuckDB), renderer (GPU buffers), collab (federation presence),
    sandbox (host log capture + runtime), mcp (clash mesh cache), server-bin (signal
    listeners), and the viewer renderer on unmount now release resources deterministically.

  **Hardening (apps, not published)**

  - server: a dedicated `server-release` Cargo profile (`panic = "unwind"`) plus a
    `CatchPanicLayer` contain a malformed-IFC parse panic to the offending request
    instead of aborting the whole server.
  - desktop (Tauri): a Content-Security-Policy is set, and unused `shell:*` /
    `fs:allow-write|mkdir|remove` capabilities (and the unused shell plugin) are removed.

  **Second pass** (additional verified findings)

  - collab-server: S3 log load now follows `ListObjectsV2` pagination (no dropped frames);
    awareness frames are size-capped + rate-limited; path-lock verify runs after role/rate-limit;
    the blob route requires auth and `/metrics` can be token-gated.
  - server-bin: downloaded binaries are SHA-256 verified against a release sidecar (fail-closed on
    mismatch, warn-if-absent for older releases).
  - extensions: inner-ring capability check fails _closed_ for unknown namespaces; signing
    canonicalization is now injective (length-prefixed).
  - correctness/leaks: mutations quantity type+unit preserved on replay; `findByProperty` boolean
    comparisons; Parquet REAL columns kept as Float64; blob GC fail-safe on missing `uploadedAt`;
    spatial-hierarchy + codegen cycle guards; BVH NaN edge; bSDD/playground caches bounded;
    point-cloud GPU asset freed on federation error; mcp `parseColor` rejects non-hex; bcf/SVG/STEP
    output escaping; and more.

- Updated dependencies [[`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0)]:
  - @ifc-lite/collab@0.2.2

## 0.2.0

### Minor Changes

- [#616](https://github.com/louistrue/ifc-lite/pull/616) [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142) Thanks [@louistrue](https://github.com/louistrue)! - Final integration batch. Closes the last cross-cutting items in the
  plan: the spec §16.3 mutations bridge, open problem #7 (per-section
  locks), the viewer-mount one-liner, the TLS bundle helper, and a
  runnable performance benchmark suite. **+11 tests, total 175 passing.**

  `@ifc-lite/collab`

  - **`bindMutationsToCollab(view, session, opts)`** (spec §16.3): wraps
    `@ifc-lite/mutations` `MutablePropertyView` so legacy STEP property
    edits mirror to the Y.Doc whenever a collab session is bound. The
    view's existing observers / change-set tracking still fire; reads
    pass through. `resolveEntity(id)` translates numeric expressIds to
    IFCX paths; returning `null` skips the mirror for that mutation.
    `PROPERTY_TYPE_NAMES` maps `PropertyValueType` enum values to the
    IFCX type strings stored on `PropertyValue`.
  - **`mountPresenceInViewer({ session, container, viewport })`** (spec
    §7 viewer mount): one-line glue that creates a presence overlay,
    forwards `mousemove → setCursor2d`, and returns a `teardown()`.
  - **`runPerfBenchmarks(budget?)`** (§15): self-contained Node-runnable
    benchmarks measuring single-attribute update size, cold-load time
    for a 1k-entity fixture, and (gated by `COLLAB_BENCH_HEAVY`) state-
    vector size at 100k entities. Each result reports
    `{ name, value, unit, budget, ok }`. Useful for `vitest` perf
    regression coverage and CI smoke tests.

  `@ifc-lite/collab-server`

  - **Per-section locks (open #7).** `createPathLockRegistry()` →
    `add({ prefix, label?, exemptUserIds?, exemptRoles? })` /
    `remove(lock)` / `matches(path, principal)` / `clear()`.
    `verifyAgainstPathLocks(registry)` returns a `VerifyMessageFn`
    that decodes incoming sync-update frames, runs them through a
    throwaway Y.Doc to harvest touched paths, and rejects writes that
    intersect any locked prefix (audit reason `locked:<label>`).
    `harvestUpdatePaths(update)` is exposed for tests + custom
    filtering. Path format: `entities/wall`, `geometry/g7`, etc.
  - **`startSecureCollabServer(opts)`**: bundles `createSecureHttpServer`
    - `secureHttpHandler` + `startCollabServer` so deployers get
      TLS-in-process plus the OWASP-baseline header wrapper without
      writing the wiring.

  Tests added (+11): mutations bridge happy path / null-resolve / delete
  mirror, path-lock registry add/match/remove + path harvesting + raw-WS
  rejection of writes to a locked prefix, perf benchmarks for
  single-attr-update / cold-load / runPerfBenchmarks happy paths,
  secure-bundle smoke test (rejects missing cert paths), viewer-bridge
  overlay mounting + mousemove forwarding + clean teardown via a
  hand-rolled DOM stub.

  Plan doc: v0.1 ☑ (mutations bridge added), v0.2 ☑ (mount-in-viewer
  shipped), v0.5 ☑ (TLS bundle + per-section locks). Open problems are
  closed in this batch as follows: problem #7 (per-section locks) is
  new in this PR; problems #1, #2, #3, #4, #5, #6, #8, #9, #10 were
  already closed in prior batches.

- [#616](https://github.com/louistrue/ifc-lite/pull/616) [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142) Thanks [@louistrue](https://github.com/louistrue)! - Big reach-for-the-stars batch. Closes (or near-closes) the remaining
  substantial items in `docs/architecture/collaboration.md` for v0.2,
  v0.5, v0.7, and v1.0. **+21 tests, total 140 passing.**

  `@ifc-lite/collab`

  - **History sidecar (v0.7).** `HistorySidecar` interface with
    `MemoryHistorySidecar` ship and an `AutomergeHistorySidecar` slot
    reserved (matching the same interface). Records, time-travels, diffs
    per-entity-id, branches, merges. `attachHistorySidecar(session,
sidecar, opts)` drives a sidecar from a live `CollabSession` on a
    configurable interval + on demand, with optional differential
    layers in each entry for cheap diff queries.
  - **End-to-end encryption (v1.0).** WebCrypto-based suite:
    `deriveRoomKey` (PBKDF2-SHA256, 200k iterations default),
    `generateRoomKey` / `exportRoomKey` / `importRoomKey`,
    `encryptFrame` / `decryptFrame` with versioned
    `[1B ver][12B IV][N B AES-GCM]` framing, and a `KeyRing`
    (`createKeyRing(initial, { gracePeriodMs })`) so in-flight frames
    decode through retired keys for the configured grace window.
  - **Presence-renderer math (v0.2).** `peerVisuals(peers, opts)` turns
    a `PresenceMap` into render-ready `{ color, label, opacity,
isStale, cursor3d, cursor2d, selection, modelId }`. Color resolution
    uses `colorForUser` against either the human or agent palette
    depending on the `(agent)` suffix; opacity fades over `staleAfterMs`.
    `cursorScreenPosition` projects 2D cursors per viewport.

  `@ifc-lite/collab-server`

  - **S3 persistence (v0.5).** `S3Persistence` against an injectable
    `S3LikeClient` + `S3Commands` shape — AWS SDK, R2, MinIO, or any
    S3-compatible client all fit without forcing
    `@ifc-lite/collab-server` to depend on `@aws-sdk/client-s3`.
    Per-room layout: `<prefix><room>.snap` for compacted state plus
    `<prefix><room>.log/<NNNNNNNNNN>.bin` for rolling log frames.
    Implements load / append / compact / drop with `frameMaxBytes`
    enforcement.
  - **Anti-replay wired into the message path (v0.5 / open #8).**
    `RoomOptions.verifyMessage: VerifyMessageFn` runs before rate-limit
    / role-check. Rejects audit as `reject` with the supplied reason.
    `verifyWithReplayProtector(protector, { requireSigned })` adapts the
    existing `ReplayProtector` for the hook. `encodeSignedFrame` /
    `decodeSignedFrame` ship a default
    `[0xff][4B clientId][4B clock][64B HMAC][N B payload]` envelope so
    apps don't have to invent one.
  - **TLS / secure-server helpers (v0.5).** `createSecureHttpServer`
    with strong defaults (TLS 1.2+, conservative cipher list, ALPN
    `http/1.1`, optional CA bundle for mTLS), `applySecurityHeaders` for
    the OWASP-baseline response headers (HSTS, no-sniff, frame deny,
    no-referrer), and `secureHttpHandler(inner)` to wrap an existing
    request handler with the headers + TRACE/TRACK rejection.

  Tests added (+21):

  - `history` — record / list / time-trace, diff added/removed/changed,
    branch + merge, session-driven captures with diff entries.
  - `e2e-encryption` — derive → encrypt → decrypt round-trip,
    cross-salt rejection, wrong-key rejection, export/import preserves
    decryption, key ring grace period, post-grace key drop.
  - `render` — color/label/opacity resolution, stale fading, local-peer
    exclusion, cursor projection by viewport.
  - `replay-wired` — server rejects unsigned frames when
    `requireSigned`, signed frame decodes + clock-tracks, replay
    rejected.
  - `secure-server` — security headers applied, TRACE/TRACK rejected
    via raw socket (undici blocks TRACE client-side).
  - `persistence-s3` — append + load round-trip, compact replaces snap
    and clears log, drop removes everything.

  Plan doc has updated v0.2 / v0.5 / v0.7 / v1.0 status badges. v0.5
  and v0.7 and v1.0 are now ☑ on every item that lives inside these
  two packages; remaining work for v0.5 (Redis persistence,
  full-bucket histograms) and v0.7 (`AutomergeHistorySidecar`) is
  opt-in extension that doesn't block GA.

- [#616](https://github.com/louistrue/ifc-lite/pull/616) [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142) Thanks [@louistrue](https://github.com/louistrue)! - Tackle-everything batch. Closes the remaining substantial items in the
  plan for v0.2, v0.3, v0.4, v0.5, v0.7, and v1.0. **+37 tests, total
  164 passing.**

  `@ifc-lite/collab`

  - **`AutomergeHistorySidecar`** (v0.7): real `@automerge/automerge`
    3.x implementation. Same `HistorySidecar` interface as the in-memory
    variant; adds binary `save()` / `load(bytes)` for
    cross-restart persistence. Branches and merges round-trip through
    the Automerge doc.
  - **`buildBranchTree(sidecar)`** (v0.7): pure-data branch-tree
    builder. Returns `{ nodes, edges, branches }` with `branch-anchor` /
    `entry` / `merge` node kinds and `history` / `fork` / `merge` edge
    kinds. Apps render this directly into git-log columns or
    force-directed graphs.
  - **Parametric mesh primitives** (v0.3): pure-TS reference kernel.
    `paramsToMesh(source, params)` ships `extruded-area-solid`, `box`,
    `cylinder`, and `revolved-area-solid`. `hashMesh(mesh)` returns a
    32-hex content hash for cache keys.
  - **Determinism harness** (v0.3 / open #5):
    `runDeterminismHarness(kernel, fixtures, expected)` + a
    `DEFAULT_FIXTURES` set covering every primitive. CI runs this on
    every platform and fails on drift.
  - **`createWebRtcProvider`** (v0.2 §8.1): wraps `y-webrtc` lazily so
    consumers who don't use it pay no bundle cost. Same status /
    whenSynced shape as the websocket provider.
  - **`createNumericRegistryAdapter(registry)`** (v0.4): bridges the
    renderer's existing numeric-offset `FederationRegistry` into our
    string-shaped `FederationResolver` without forcing
    `@ifc-lite/collab` to depend on the renderer.
  - **`installIfc4ToIfc4x3Migration()`** (v1.0): sample registered
    schema migration that renames `Pset_<…>::<key>` attributes into
    the `bsi::ifc::v5a::Pset_<…>::<key>` namespace. Demonstrates the
    migration plumb for consumers.
  - **`createPresenceOverlay({ container, viewport })`** (v0.2): drop-in
    2D canvas overlay that consumes a `PresenceMap` and draws other
    peers' cursors + label badges. `update(peers)` redraws; auto-resizes
    via `ResizeObserver`. Pairs with `peerVisuals` for any DOM viewer.

  `@ifc-lite/collab-server`

  - **`RedisPersistence`** (v0.5): `Persistence` against a
    `RedisLikeClient` interface (ioredis / node-redis 4+ satisfy it).
    Layout: `<prefix><roomId>:snap` for compacted state, list
    `<prefix><roomId>:log` for rolling frames. Implements
    load / append / compact / drop.
  - **Bucketed histograms** (v0.5): `MetricsRegistry.bucketedHistogram(
name, buckets, help)` accumulates observations into upper-bound
    buckets and renders as a proper Prometheus `histogram` type with
    `le="<bound>"` bucket labels.

  Tests added (+37): Automerge sidecar record / save+load / diff /
  branch+merge; branch-tree anchor + history edges, fork edges, merge
  edges with merge-from-branch annotation; parametric primitives shapes

  - deterministic hashes + dispatch errors; determinism harness happy
    path + drift detection; numeric registry adapter forwarding + numeric
    guard; IFC4 → IFC4X3 sample migration verifying renames; Redis
    persistence append/load + compact/clear + drop; bucketed histograms
    counts + label dimensions + empty-bucket guard.

  Plan doc: v0.2 ☑ (overlay shipped), v0.3 ☑ (parametric kernel +
  determinism harness), v0.4 ☑ (numeric registry adapter), v0.5 ☑
  (Redis + bucket histograms), v0.7 ☑ (Automerge sidecar + branch
  tree). v1.0 was already ☑; the sample migration finishes the §1.x
  "actually IFC schema migrations" caveat.

- [#616](https://github.com/louistrue/ifc-lite/pull/616) [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142) Thanks [@louistrue](https://github.com/louistrue)! - `@ifc-lite/collab` follow-up: deterministic per-user color hash exposed
  publicly (`colorForUser`, `DEFAULT_USER_PALETTE`, `fnv1a`) and consumed
  automatically by `Presence.setUser` when the caller doesn't supply a color.
  `UserIdentity.color` is now optional.

  Conflict detector tightened: only flags concurrent deletes (not creates) at
  the entity top level, and now also surfaces concurrent Pset-creation as a
  `pset-property` event keyed by Pset name.

  `@ifc-lite/collab-server` follow-up: an append-only audit log
  (`AuditSink`, `MemoryAuditSink`, `noopAuditSink`, `shortHash`) that records
  `(timestamp, user, room, op-type, op-hash)` for every connect, sync,
  update, awareness, and reject event; and a per-peer rate limiter
  (`createRateLimiter`, `RateLimitOptions`) wired into the room's update
  filter. Editor-or-better roles get a 200-token / 60-tps default bucket;
  `startCollabServer` accepts a function form so service accounts can have
  tighter budgets than humans.

  Tests added: 23 new (color, audit + rate limit, disconnect/reconnect,
  property-based convergence with seeded random traces, conflict scenarios
  for each `ConflictKind`, broader entity-op coverage). Total now 49.

- [#616](https://github.com/louistrue/ifc-lite/pull/616) [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142) Thanks [@louistrue](https://github.com/louistrue)! - v0.1 Foundation of `@ifc-lite/collab` — real-time collaborative BIM via CRDT
  on IFCX, plus a reference websocket sync server. New packages.

  `@ifc-lite/collab` ships:

  - Y.Doc schema with `entities` / `relationships` / `geometry` top-level
    shared types and helpers for every operation in the spec §6 table
    (create, delete, set attribute, set Pset property, hierarchy move, type
    promotion, relationship target add/remove, geometry param/blob updates).
  - IFCX seed (`seedFromIfcx`) and snapshot (`snapshotToIfcx`) with full
    round-trip against the buildingSMART hello-wall fixture.
  - Per-user layer extraction filtered by `clientID`.
  - IndexedDB and websocket providers, plus an in-memory provider for tests.
  - Awareness / presence helpers (3D + 2D cursors, selection, camera, view,
    section, isolation, tool, status) at 30 Hz with stale eviction.
  - Y.UndoManager wrapper scoped to a local-origin tag, so a peer's `undo()`
    only rolls back their own edits.
  - Conflict detector backed by `Transaction.changed` (catches LWW losses
    even when `YEvent.keys` is empty).
  - `createCollabSession` glues the above into the public façade documented
    in spec §16.2.

  `@ifc-lite/collab-server` ships:

  - `y-websocket`-compatible sync (`y-protocols/sync` + awareness on the
    same socket).
  - In-memory and append-only-file persistence with periodic compaction.
  - JWT auth hook (`AuthenticateFn`) and role-based write capability check.
  - Healthcheck endpoint and clean shutdown.
  - `ifc-lite-collab-server` CLI binary.

  Tests cover schema round-trips, the buildingSMART hello-wall fixture,
  two-peer convergence with conflict-detector firing on both peers,
  end-to-end sync through the websocket server, undo isolation, and
  per-user layer extraction.

  See `docs/architecture/collaboration.md` for the v0.1 → v1.0 roadmap.

- [#616](https://github.com/louistrue/ifc-lite/pull/616) [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142) Thanks [@louistrue](https://github.com/louistrue)! - Continuing the v0.1 → v1.0 plan. Lands foundational pieces of v0.3
  (geometry), v0.4 (federation), and v0.6 (MCP) so each upstack consumer
  has stable shapes to build on.

  `@ifc-lite/collab`

  - Blob store: content-addressed put/get/has/delete/list with a stable
    32-hex `fnv128` hasher. Backends: `MemoryBlobStore`,
    `createIndexedDbBlobStore` (browser only, lazy-loaded), `HttpBlobStore`,
    and `LayeredBlobStore(local, remote)` for local-first read-through and
    parallel write-through.
  - CSG-tree CRDT: `ensureCSGTree`, `appendCSGOp`, `insertCSGOp`,
    `removeCSGOp`, `moveCSGOp`, `getCSGOps`. Stored as `Y.Array<CSGOp>` on
    the geometry node's `params.ops` so concurrent appends interleave
    per-peer-relative-order. Order-dependence of the resulting solid is
    documented as a v0.1 limitation; full CRDT-tree merging is open
    problem #4 (v1.x).
  - Conflict UI bridge: `createConflictUIBridge(detector)` folds detector
    events into stable `(kind, path, field)` buckets and emits
    `open` / `update` / `close` lifecycle events. Buckets close on
    idle (`closeAfterMs`, default 4 s) or via explicit `resolve(key)`.
  - Agent presence helper: `markAsAgent`, `agentIdentityFromMcp`,
    `AGENT_PALETTE`. Standardized convention so the viewer can render MCP
    tool peers with a `(agent)` suffix and a distinct color band.
  - `FederationSession` (spec §10): hosts N per-model `CollabSession`s
    plus a shared `_federation` Y.Doc for cross-model
    `FederationRecord`s (clash, RFI, view, BCF refs). Presence is
    project-scoped via the `_federation` doc per §10.2. APIs:
    `createFederationSession`, `addModel`, `removeModel`, `upsertRecord`,
    `getRecord`, `removeRecord`, `listRecords`, `observeRecords`.

  `@ifc-lite/collab-server`

  - Blob HTTP route: `PUT /blobs/<hash>`, `GET /blobs/<hash>`,
    `HEAD /blobs/<hash>`, `DELETE /blobs/<hash>`, `GET /blobs` (list).
    Pluggable `ServerBlobStorage` (default `InMemoryBlobStorage`,
    swappable for S3/disk) and configurable `blobMaxBytes` (default
    100 MB) for payload-too-large rejection.

  Tests added (+22, now 71 total — all passing): blob store backends,
  CSG concurrent appends, UI-bridge open/update/close + explicit resolve,
  agent presence (suffix idempotence, deterministic id from MCP input),
  FederationSession (multi-model rooms, record CRUD, observeRecords), and
  the server's blob route end-to-end (round-trip, malformed-hash 400,
  413 on payload-too-large).

- [#616](https://github.com/louistrue/ifc-lite/pull/616) [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142) Thanks [@louistrue](https://github.com/louistrue)! - Continuing the plan. Lands the production observability stack (v0.5),
  blob GC (v0.3 / open #6), GDPR helpers (v1.0), and the worker-safe
  snapshot entry point (v0.1 deferred).

  `@ifc-lite/collab-server`

  - `SnapshotWorker`: periodic per-room IFCX export to a writable
    directory. `runOnce()` for tests / cron. Skips idle rooms by default;
    `includeIdle: true` covers them too. Adds `@ifc-lite/collab` as a
    dep so we can call `snapshotToIfcx` directly.
  - `MetricsRegistry` + Prometheus-text `/metrics` endpoint. Ships
    counter/gauge/lightweight-histogram. Built dependency-free so we can
    swap in `prom-client` later without API churn. Surfaces
    `collab_rooms`, `collab_room_peers{room}`, `collab_updates_total`,
    `collab_rejects_total{reason}`.
  - `RoomManager.setCounters({ update, reject })` so the server can
    inject metric counters without leaking the registry into the manager.
  - `createReplayProtector({ secret })` (open problem #8): HMAC-SHA256
    verifier for `(clientId, clock, payload)` envelopes with strict
    monotonic-clock enforcement. `computeHmac` is exported so non-Node
    clients can produce matching tags.

  `@ifc-lite/collab`

  - `BlobStore.stat(hash)` (optional): returns `BlobMeta` without
    downloading the bytes. Implemented for `MemoryBlobStore`,
    `createIndexedDbBlobStore`, and `HttpBlobStore` (HEAD).
  - Blob GC (open problem #6): `collectReferencedBlobHashes(doc)`,
    `planBlobSweep(store, referenced, { epochMs })`, `sweepBlobs(store,
decision)`. Walks every entity's `geometryRef.geomId` → resolves
    `blobHash`, also collects any 32-hex string in `geometry.params.*`
    so apps that store auxiliary refs in params survive.
  - GDPR helpers: `exportAndLeave(session, { snapshot, serverDelete })`
    snapshots to IFCX, marks presence offline, runs the optional remote
    hard-delete hook, then disposes. `redactAuthorMeta(session)` blanks
    per-entity `createdBy` / `lastEditedBy` for anonymised exports.
  - Worker-safe snapshot entry: new sub-export
    `@ifc-lite/collab/snapshot/worker` ships `runSnapshotWorker(self)`,
    a postMessage adapter that mounts a `(snapshot|seed)` request handler
    on a `DedicatedWorkerGlobalScope`. The pure `snapshotToIfcx` /
    `seedFromIfcx` helpers are also re-exported from this entry point so
    consumers that don't want the adapter still get a worker-clean
    surface.

  Tests added (+18, total 101 passing): blob GC end-to-end (collect →
  plan → sweep, plus epoch grace window), GDPR `exportAndLeave` happy
  path / hook ok / hook failure / `redactAuthorMeta`, snapshot worker
  postMessage round-trip (snapshot, seed, error report), server-side
  `SnapshotWorker` writing IFCX files, metrics counters / gauges /
  histogram and the `/metrics` endpoint serving Prometheus text, and
  replay-protector HMAC happy path / tampered MAC / replay / payload
  mismatch.

  Plan doc updated with v0.3 / v0.5 / v1.0 status badges.

- [#616](https://github.com/louistrue/ifc-lite/pull/616) [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142) Thanks [@louistrue](https://github.com/louistrue)! - Continuing the plan. Lands operational v0.5 pieces, the v0.7 branching
  starter, and v1.0 schema-migration scaffolding.

  `@ifc-lite/collab-server`

  - `JsonlFileAuditSink`: append-only NDJSON file sink with size-based
    rotation (`rotateAtBytes`) and an opt-in `fsync`-after-append mode for
    durable audit trails.
  - Idle room unloading: `idleUnloadMs` knob plumbed end to end. The
    manager runs an internal `unref()`'d sweep timer at half the idle
    window; `sweepIdle()` is also callable directly. Persistence keeps the
    durable copy, so unloading is non-destructive.
  - Retention policy: `planRetention(dir, policy)` + `applyRetention`.
    Honors `fullLogDays` (default 90), `snapshotsDays` (default 5y), and
    `maxBytesPerRoom` (trim oldest first). Pluggable file classifier so
    custom naming schemes work too.
  - `RoomManager.stats()` returns `(roomId, peerCount, idleMs)` triples
    for diagnostics and tests.

  `@ifc-lite/collab`

  - Schema-version helpers (open problem #2 prep): `getSchemaVersion`,
    `setSchemaVersion`, `registerSchemaMigration`, `migrateSchema`, plus
    a `MIGRATION_ORIGIN` symbol so observers can filter migration
    transactions out of e.g. undo stacks.
  - v0.7 branching starter: `forkSession(parent, { name })` snapshots the
    parent's Y.Doc, seeds a fresh sibling session, and stamps
    `meta.branch.parentRoomId` / `branch.name` / `branch.forkedAt`.
    `mergeBranch(parent, branch, strategy)` implements both `'ops'`
    (Y-update apply with last-write-wins on conflicts) and `'layer'`
    (IFCX snapshot + non-resetting re-seed). Returns a small
    `MergeReport`. `readBranchMeta` exposes the metadata back.

  Tests added (+12, total 83 passing): JSONL append + rotation, retention
  plan + apply (full-log days, snapshots days, maxBytesPerRoom),
  RoomManager idle sweep with both empty and busy rooms, schema-version
  round-trip + a sample migration that renames an attribute namespace,
  and end-to-end branch fork → divergent edits → merge for both strategies
  including a non-conflicting parent-edit-survives case.

### Patch Changes

- Updated dependencies [[`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142), [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142), [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142), [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142), [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142), [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142), [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142), [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142), [`2fc15b4`](https://github.com/louistrue/ifc-lite/commit/2fc15b45fbd06ebb57120d87db9a0ab06ed18142)]:
  - @ifc-lite/collab@0.2.0

## 0.1.0

### Minor Changes

- Initial v0.2 scaffold: y-websocket-compatible sync, in-memory room registry,
  append-only file persistence, JWT auth hook, healthcheck.
