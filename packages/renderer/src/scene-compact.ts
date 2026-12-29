/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Scene's compact geometry: which queued meshes may draw from compact pages (`compact-store.ts`), their
 * upload, and the way back. Any other compact mesh is decoded (`@ifc-lite/geometry` compact-shell.ts) and
 * handed back to the caller as an ordinary f32 mesh.
 *
 * Pages are outside the Scene's buckets, so nothing that edits, moves, removes, recolours or evicts bucket
 * geometry can reach them. `demote` is the way back, per mesh: it decodes the paged meshes an operation is
 * about (an entity's, a model's, or all of them), retires them from their pages and appends them through the
 * bucket path; every other mesh stays on its page. The Scene calls it before any such operation. `drop`
 * retires an entity's meshes without moving them, for a removal.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { compactRow, materializeCompactMesh } from '@ifc-lite/geometry/compact';
import { CompactGeometryStore, type CompactStoreStats } from './compact-store.js';
import type { RenderPipeline } from './pipeline.js';
import type { CompactPageDeps } from './compact-page-deps.js';
import type { BatchedMesh } from './types.js';
import { chosenMembers, forgetRegistrations, normalize, pageMode, pageRefusal, type CompactDecodeReason, type CompactSelection, type PageMode, type SceneCompactHost, type Selection } from './scene-compact-host.js';
import { registerPlacedMesh } from './scene-meshdata-registry.js';
import { CompactUploadQueue } from './compact-upload-queue.js';
import { settlePages, type PageLodBuild } from './compact-lod.js';
import { undoPartialAppend, appendPaged, cutMoves, demoteQueued, decodedToBuckets, MOVE_CHUNK_INDICES, SettleMoves, type MoveChunk } from './compact-moves.js';
import { forgetGroups } from './compact-groups.js';
import { pageFrame } from './compact-frames.js';
import type { CompactSnapshotSource } from './scene-snapshot-compact-pages.js';

export type { CompactDecodeReason, CompactSceneStats, CompactSelection, SceneCompactHost } from './scene-compact-host.js';

export class SceneCompact {
  private readonly store: CompactGeometryStore;
  private queue = new CompactUploadQueue();
  /** Every paged mesh: the caller's object -> the one the Scene keeps for it. */
  private members = new Map<MeshData, MeshData>();
  /** The paged meshes of each entity, so an edit of one entity does not walk every member. */
  private byId = new Map<number, MeshData[]>();
  private gpu: { device: GPUDevice; pipeline: RenderPipeline } | null = null;
  private combined: { version: number; list: BatchedMesh[] } | null = null;
  /** Pages a frame could not split into sub-batches: their meshes move to buckets at the next drain. */
  private demotionPages = new Set<BatchedMesh>();
  /** Paged meshes the bucket path refused: a frame's split request no longer asks for them. */
  private refused = new WeakSet<MeshData>();
  /** The pages' LOD build under way (compact-lod.ts), a slice per `drain`; null when none. */
  private lod: PageLodBuild | null = null;
  private moves: SettleMoves | null = null; // a sliced settle's moves to buckets still to run (compact-moves.ts)
  private retired: Set<MeshData> | 'all' | null = null; // retired since the last build ('all': one was dropped): a drain builds their pages again
  /** Pages fill outside a stream (a device loss, a queue that outlived its stream): trimmed at the drain that uploads them ('restore': as judged before, `requeuePages`). */
  private trimAfterDrain: false | 'judge' | 'restore' = false;
  private editPieces = new WeakSet<MeshData>();
  private arrivals = new Set<string>();

  /** Record the actual destination of a retained stream write before the scene registers its key. */
  noteBucketWrite(mesh: MeshData, baseKey: string): void {
    if (this.scene.streamedBucketKeys.size === 0) this.arrivals.clear();
    if (!this.editPieces.has(mesh)) this.arrivals.add(baseKey);
  }
  /** Meshes handed to the bucket path decoded since the last `clear`, by reason (`take` and `drain`; edits that demote are not counted). */
  decodes: Partial<Record<CompactDecodeReason, number>> = {};

  constructor(private readonly scene: SceneCompactHost, private readonly deps: CompactPageDeps) {
    this.store = new CompactGeometryStore(deps);
  }

  /** Whether `mesh` may go to a page under `mode`; counts the reason when it may not. */
  private pageable(mesh: MeshData, mode: PageMode): boolean {
    const reason = mode === 'pages' || mode === 'wait' ? pageRefusal(this.scene, (m) => this.deps.laneOf(m), mesh) : mode;
    if (reason === null) return true;
    this.decodes[reason] = (this.decodes[reason] ?? 0) + 1;
    return false;
  }

  /**
   * Queue the meshes that may draw from pages; returns the rest for the bucket
   * path, every compact one among them decoded to an ordinary f32 mesh (so
   * nothing downstream mistakes it for a paged mesh).
   */
  take(meshes: MeshData[]): MeshData[] {
    if (!meshes.some((mesh) => mesh.compact)) return meshes;
    const mode = pageMode(this.scene);
    const rest: MeshData[] = [];
    for (const mesh of meshes) {
      if (mesh.compact && this.pageable(mesh, mode)) { this.queue.push(mesh); this.took = true; if (this.trimAfterDrain === 'restore') this.trimAfterDrain = 'judge'; continue; } // a new mesh needs its judgment
      materializeCompactMesh(mesh);
      rest.push(mesh);
    }
    return rest;
  }

  /** Work for the next `drain`: queued meshes, or a demotion asked for mid-frame. The viewer finalizes a stream only once this is false. */
  get hasQueued(): boolean { return this.queue.length > 0 || this.demotionPages.size > 0 || this.lod !== null || this.owesRebuild || !!this.trimAfterDrain; }
  private get owesRebuild(): boolean { return this.retired !== null && !this.store.untrimmed && !this.streaming; } // a stream's pages wait for its own trim, so its finalize must not wait for them

  /** Move `page`'s meshes (only those) to buckets at the next `drain`: a need found while a frame is drawn
   *  (a page that would have to be split into sub-batches), when the batch list must not change under it. */
  requestDemotion(page: BatchedMesh): void {
    // A page whose remaining meshes the bucket path refused is drawn whole from now on: nothing to ask for.
    const meshes = this.store.meshesOn(page);
    if (!meshes || this.demotionPages.has(page)) return;
    for (const mesh of meshes) if (!this.refused.has(mesh)) { this.demotionPages.add(page); return; }
  }

  get unsettled(): boolean { return this.queue.length > 0 || this.store.untrimmed; } // queued meshes, or pages with growth slack
  /** Nothing queued, owed a judgment or asked to demote: a finished scene's buckets will not change for the pages (scene-snapshot-lifecycle.ts). */
  get settled(): boolean { return this.queue.length === 0 && this.demotionPages.size === 0 && !this.trimAfterDrain && !this.moves; }

  /** A reopen's compact meshes, as the load that wrote them left them: its settle already moved the groups that belong in buckets,
   *  so they are queued with those verdicts kept (`restore`). False, queuing none, when a page would not draw one (the reopen streams instead). */
  restore(meshes: readonly MeshData[]): boolean {
    const mode = pageMode(this.scene);
    if ((mode !== 'pages' && mode !== 'wait') || meshes.some((mesh) => pageRefusal(this.scene, (m) => this.deps.laneOf(m), mesh) !== null)) return false;
    for (const mesh of meshes) this.queue.push(mesh); // not spread: a large model exceeds the argument limit
    this.trimAfterDrain = 'restore'; this.took = true;
    return true;
  }
  get stats(): CompactStoreStats { return this.store.stats; } get size(): number { return this.store.size; }
  snapshotSource(): CompactSnapshotSource | null { return this.store.size === 0 ? null : { pages: this.store.pageList(), slotOf: (m) => this.store.slotOf(m) }; }
  get meshCount(): number { return this.members.size; } get paged(): Iterable<MeshData> { return this.members.keys(); } took = false;

  /**
   * `flat` followed by the pages. The list is reused while it still says that:
   * the Scene replaces entries of `flat` in place (a batch rebuilt after
   * eviction or a device loss), so the entries are compared, not the array.
   */
  withPages(flat: BatchedMesh[]): BatchedMesh[] {
    const pages = this.store.batches;
    if (pages.length === 0) return flat;
    const c = this.combined;
    if (c && c.version === this.store.version && c.list.length === flat.length + pages.length
      && flat.every((batch, i) => c.list[i] === batch)) return c.list;
    const list = flat.concat(pages);
    this.combined = { version: this.store.version, list };
    return list;
  }

  /** Upload the queued meshes (or run a requested demotion, or a slice of the pages' LOD build). Returns whether anything changed. */
  drain(device: GPUDevice, pipeline: RenderPipeline, budgetMs = 8, deadline = Infinity): boolean {
    this.gpu = { device, pipeline };
    this.store.finishRetirement();
    if (this.owesRebuild && this.queue.length === 0) this.trim(device, this.retired!);
    let demoted = this.lod !== null; // a slice of the LOD build (compact-lod.ts), half the budget: uploads get the rest
    if (this.lod?.step(budgetMs / 2)) { const { written } = this.lod; this.lod = null; if (written.length > 0) this.retired = this.retired === 'all' ? 'all' : new Set([...(this.retired ?? []), ...written]); }
    // A time-sliced finalize owns the batch list until it swaps: the demotion waits for it.
    if (this.demotionPages.size > 0 && !this.scene.finalizeInProgress) {
      const pages = this.demotionPages;
      this.demotionPages = new Set();
      // A mesh the bucket path refused stays drawn whole from its page: asking again every frame would only fail again.
      const chosen: Array<[MeshData, MeshData]> = [];
      for (const page of pages) {
        for (const source of this.store.meshesOn(page) ?? []) if (!this.refused.has(source)) chosen.push([source, this.members.get(source)!]);
      }
      demoted = this.demoteChosen(chosen, false) || demoted;
    }
    if (this.queue.length === 0 && !this.trimAfterDrain) return demoted; // an owed trim whose meshes left the queue (a removal, a throw below) is paid here
    const mode = pageMode(this.scene);
    // Until the probe settles nothing is uploaded or judged: a decode now would be for good (an owed trim of no page decodes nothing).
    if (mode === 'wait' && (this.queue.length > 0 || this.store.size > 0)) return demoted;
    const counted = { ...this.decodes }; // retries judge every mesh again
    const { queue, placed, decoded } = this.queue.prepare(mesh => this.pageable(mesh, mode),
      this.scene.modelTranslations, this.trimAfterDrain ? Infinity : deadline);
    for (const mesh of decoded) if (mesh.compact) void mesh.positions; // keep the prefix queued on decode failure
    if (queue.length === 0) {
      this.queue.consume(decoded.length);
      this.toBuckets(decoded); // first: a throw keeps the trim owed
      const owed = this.trimAfterDrain; this.trimAfterDrain = false; // nothing paged: paid as an upload's drain pays it (a later stream's are its own)
      const trims = owed && (this.store.untrimmed || (owed === 'judge' && this.store.size > 0 && mode === 'pages')); // f32 writes since a settle may move a group
      if (trims) this.trim(device, owed === 'restore' ? 'all' : undefined);
      return decoded.length > 0 || trims || demoted;
    }
    this.lod = null; // appended pages drop their parts; the next settle builds every page's again
    try {
      this.store.append(queue, device, pipeline, (mesh, ref) => {
        const c = ref.payload.cells, r = ref.row * 3;
        const key = `compact~${c[r]},${c[r + 1]},${c[r + 2]}~${this.scene.colorKey(mesh.color, mesh.material)}`;
        return mesh.modelIndex ? `model${mesh.modelIndex}~${key}` : key;
      }, () => this.scene.nextBatchId++, (mesh, window, step) => pageFrame(this.scene.sharedFrameOrigins, mesh, window, step));
    } catch (error) {
      // The upload died part-way (a device lost inside a GPU call): some pages hold some of these meshes.
      // Queue them all again and drop every page, so the next drain rebuilds from a known state.
      this.decodes = counted; // so this drain's decodes are not counted twice
      this.requeuePages(true);
      throw error;
    }
    this.queue.consume(queue.length + decoded.length);
    for (const [index, source] of queue.entries()) {
      registerPlacedMesh(this.scene.meshDataMap, placed[index], this.scene.boundingBoxes, this.scene.flatBoundsUnfolded);
      this.members.set(source, placed[index]);
      const pieces = this.byId.get(source.expressId);
      if (pieces) pieces.push(source); else this.byId.set(source.expressId, [source]);
    }
    this.scene.triangleCounts.uploaded(queue);
    this.scene.bumpPickGeometryRevision('keep');
    // After the pages: a throw here (a bucket's GPU build) leaves these in their buckets, pending, and the pages drawn.
    // Before the trim: its shared-bucket check (compact-lod.ts) must find them.
    this.toBuckets(decoded);
    const owed = this.trimAfterDrain; if (owed) { this.trimAfterDrain = false; this.trim(device, owed === 'restore' ? 'all' : undefined); }
    return true;
  }
  /** The models drawn from pages, or queued for them (a requeue after a device loss): they keep the frame their pages draw in (compact-frames.ts). */
  *pagedModels(): IterableIterator<number | undefined> { for (const page of this.store.batches) yield page.modelIndices?.[0]; for (const mesh of this.queue) yield mesh.modelIndex; }

  /**
   * The frame a highlight copy of a paged mesh is built in, so it lands on the page's own vertices:
   * its page's origin, snapped to the 2^-10 lattice only where the page is (a finer or coarser row keeps
   * its decoded positions, which are exact in f32 against that origin). Undefined for any other mesh.
   */
  frameOf(mesh: MeshData): { sharedOrigin: readonly [number, number, number] | null; quantized: boolean } | undefined {
    if (!mesh.compact) return undefined;
    const source = this.byId.get(mesh.expressId)?.find((paged) => paged.compact === mesh.compact); // `mesh` may be its placed copy
    return { sharedOrigin: (source && this.store.slotOf(source)?.page.batch.origin) ?? this.store.origin, quantized: compactRow(mesh.compact).level === 10 };
  }

  /** Stream end: upload what is queued and trim the pages to size (after the upload, when the queue waits for a pipeline probe).
   *  `sliced` leaves the moves to buckets to `stepMoves`, whose caller runs them all before it re-groups the buckets. */
  settle(device: GPUDevice, pipeline: RenderPipeline, sliced = false): void {
    if (!sliced) this.finishMoves();
    this.drain(device, pipeline);
    if (this.queue.length > 0) this.trimAfterDrain = this.trimAfterDrain === 'restore' && this.scene.streamedBucketKeys.size === 0 && this.scene.meshQueue.length === 0 ? 'restore' : 'judge'; // f32 writes need a judgment
    else if (this.store.untrimmed) this.trim(device, undefined, false, sliced);
    // A stream that grew no page may have written f32 meshes into a page's bucket.
    else if (this.members.size > 0 && (this.scene.streamedBucketKeys.size > 0 || this.scene.meshQueue.length > 0)) this.trim(device, undefined, true, sliced);
  }

  /** Trim the pages and take their buckets' decisions (compact-lod.ts): exact and shared groups move to buckets, decoded; the LOD build runs in drains. */
  private trim(device: GPUDevice, retired?: ReadonlySet<MeshData> | 'all', judgeOnly = false, sliced = false): void {
    this.finishMoves(); // the judgment reads what they leave on the pages
    if (!judgeOnly) this.store.trim(device);
    const chunks: MoveChunk[] = [];
    const build = settlePages(this.store, this.scene, device, this.deps, (groups, reason) => {
      chunks.push(...cutMoves(groups, reason, sliced ? MOVE_CHUNK_INDICES : Infinity));
    }, retired, judgeOnly ? { arrivals: this.arrivals, edits: this.editPieces } : undefined);
    if (!judgeOnly) this.lod = this.retired = null; // this build covers them
    this.moves = new SettleMoves(chunks, build, judgeOnly);
    if (!sliced || chunks.length === 0) this.finishMoves();
  }

  get moving(): boolean { return this.moves !== null; } // a sliced settle left moves to run
  private finishMoves(): void { this.stepMoves(Infinity); }

  /** Run a slice of the settle's moves (at least one chunk); returns whether they are all done. */
  stepMoves(budgetMs: number): boolean {
    const moves = this.moves, t0 = performance.now();
    if (!moves) return true;
    const done = moves.step(budgetMs, this.members, this.decodes, (chosen) => this.demoteChosen(chosen, false, !moves.judgeOnly));
    this.store.stats.settleMs += performance.now() - t0;
    if (!done) return false;
    this.moves = null;
    // A stream with only f32 arrivals can change an existing group's verdict even if every move was refused.
    if (moves.judgeOnly && moves.stayed && this.scene.lodBuildsEnabled) this.retired = 'all';
    // Pages an edit or an upload changed between two slices no longer match the build's groups: build every page afresh.
    if (moves.build) { if (this.retired || this.store.untrimmed) this.retired = 'all'; else this.lod = moves.build; }
    return true;
  }

  private chosen(selection: Selection): Array<[MeshData, MeshData]> { return chosenMembers(this.members, this.byId, selection); }

  /** Take members off the books and retire their page ranges. `settling`: a settle's own move, which its LOD build already expects. `hits`: 'keep' when buckets draw them from now on. */
  private unpage(sources: readonly MeshData[], settling: boolean, hits: 'void' | 'keep'): void {
    for (const source of sources) {
      this.members.delete(source);
      const pieces = this.byId.get(source.expressId);
      const at = pieces?.indexOf(source) ?? -1;
      if (at >= 0) pieces!.splice(at, 1);
      if (pieces?.length === 0) this.byId.delete(source.expressId);
    }
    // Their groups' boxes and LOD shrink: a drain builds the pages holding them again (all of them, when a build was under way).
    if (this.scene.lodBuildsEnabled && !settling) this.retired = this.lod || this.retired === 'all' ? 'all' : new Set([...(this.retired ?? []), ...sources]);
    this.lod = null;
    this.scene.bumpPickGeometryRevision(hits);
    this.store.retire(sources, this.gpu!.device);
  }

  private demoteQueued(selection: Selection): boolean {
    if (this.queue.length === 0 || (!this.gpu && !this.streaming)) return false;
    return demoteQueued(this.queue, selection, this.scene, this.streaming ? null : this.gpu, this.editPieces);
  }

  /** A stream (or its finalize) is under way: bucket meshes join it as fragments, and its finalize merges them. */
  private get streaming(): boolean {
    const scene = this.scene;
    return scene.streamingFragments.length > 0 || scene.streamedBucketKeys.size > 0 || scene.finalizeInProgress;
  }

  private toBuckets(meshes: MeshData[]): void {
    decodedToBuckets(this.scene, meshes, this.streaming ? null : this.gpu, null);
  }

  /**
   * Move the compact meshes `selection` names (every one by default) to the bucket path; the others stay on
   * their pages. Queued ones are decoded and queued there; uploaded ones are decoded, retired from their pages
   * and appended to buckets. Returns whether anything moved. Each mesh is judged first: one the bucket path
   * would refuse stays on its page, the rest move, and the call then throws, so an edit of that mesh fails
   * while edits of every other mesh go on working.
   */
  demote(selection?: CompactSelection): boolean {
    this.store.finishRetirement();
    const normal = normalize(selection);
    const queued = this.demoteQueued(normal);
    return this.demoteChosen(this.chosen(normal)) || queued;
  }

  /**
   * The quantized pipelines went away: every uploaded page moves to buckets, but queued meshes stay queued,
   * still compact. A device recovery turns the pipelines off while it rebuilds them, after the lost pages were
   * queued again; sent to the bucket queue then, they became streaming fragments no stream would ever
   * finalize. `drain` judges them against the pipelines it finds (and decodes them only if they stay off).
   */
  demotePages(): boolean {
    return this.demoteChosen(this.chosen(undefined));
  }

  /** Move `chosen` to buckets, keeping refused meshes paged; throws for those when `strict` (an edit of them cannot proceed). */
  private demoteChosen(chosen: ReadonlyArray<[MeshData, MeshData]>, strict = true, settling = false): boolean {
    if (chosen.length === 0) return false;
    const refused = new Set(chosen.filter(([source]) => this.scene.refusesBucketPath(this.scene.modelTranslations.placeMesh(source)))); // what the append sees
    const moving = refused.size === 0 ? chosen : chosen.filter((pair) => !refused.has(pair));
    if (moving.length > 0) this.move(moving, settling);
    if (refused.size === 0) return true;
    for (const [source] of refused) this.refused.add(source);
    const [[first]] = refused;
    const message = `[compactGeom] ${refused.size} compact mesh(es) of entity #${first.expressId}${refused.size > 1 ? ' and others' : ''} have a placed origin past f32 range; they stay on their pages`;
    if (strict) throw new Error(message);
    console.warn(message);
    return moving.length > 0;
  }

  private move(moving: ReadonlyArray<[MeshData, MeshData]>, settling: boolean): void {
    const scene = this.scene;
    // Decode every row before detaching any shell or registration. A failed decode leaves the page intact.
    for (const [source, kept] of moving) { void source.positions; void kept.positions; }
    const sources = moving.map(([source, kept]) => {
      materializeCompactMesh(kept);
      materializeCompactMesh(source);
      return source;
    });
    // `drain` uploaded them, so its device is known. While a stream or its finalize is under way they
    // join it as fragments; a synchronous rebuild would republish the batch list without the stream's.
    const streaming = this.streaming;
    // Streamed, they join split like any streamed mesh: a capture notes exactly those pieces, as a reopen splits them.
    const appended = streaming ? sources.flatMap((source) => { const pieces = scene.splitMeshForStreaming(source); for (const piece of pieces) scene.snapshots.notePiece(piece, source); return pieces; }) : sources;
    const placed = appended.map((piece) => scene.modelTranslations.placeMesh(piece));
    if (streaming) for (const piece of placed) this.editPieces.add(piece);
    forgetRegistrations(scene.meshDataMap, new Set(moving.map(([, kept]) => kept)));
    let failure: unknown, failed = false;
    try { appendPaged(scene, appended, this.gpu!, streaming); } catch (error) { failure = error; failed = true; }
    // The append skips none of these (`demoteChosen` judged their placed copies by its rule; a piece keeps its source's origin) and builds GPU batches last.
    // If it threw before registering them they are in no bucket: the pages still draw them, so pages and registrations stay.
    if (failed && !placed.every((piece) => scene.meshDataMap.get(piece.expressId)?.includes(piece))) {
      undoPartialAppend(scene, placed, sources);
      throw failure;
    }
    // Buckets hold them now (their batches built, or pending like any bucket whose build failed): their page ranges go.
    this.unpage(sources, settling, 'keep');
    if (failed) throw failure;
  }

  /** Stop drawing the given entities' meshes from pages without moving them anywhere, for a removal: the caller drops their registrations. Queued ones are discarded. */
  drop(ids: Iterable<number>): void {
    this.store.finishRetirement();
    const selection = { ids: new Set(ids) };
    this.queue.remove((mesh) => selection.ids.has(mesh.expressId)); // uploaded later, the entity would come back
    const sources = this.chosen(selection).map(([source]) => source);
    if (sources.length > 0) this.unpage(sources, false, 'void');
  }

  /** The GPU device is lost, and every page with it. The paged meshes are queued again, still compact, and upload to the next device at its first `drain`. Nothing here touches the lost device. */
  onDeviceLost(): void {
    if (this.members.size === 0 && this.store.size === 0) return;
    this.requeuePages(false);
  }

  /** Every paged mesh back in the queue, still compact, and no page left. Settled pages (trimmed, no stream, nothing queued or owed a judgment) come back
   *  with their verdicts: judged afresh, an edit since (a recolour, a move) that put a mesh in its bucket would decode the rest of its group. */
  private requeuePages(release: boolean): void {
    const settled = this.trimAfterDrain === 'restore' || (!this.streaming && !this.trimAfterDrain && !this.unsettled && this.scene.meshQueue.length === 0);
    forgetRegistrations(this.scene.meshDataMap, new Set(this.members.values()));
    this.queue = new CompactUploadQueue([...this.members.keys(), ...this.queue]);
    this.members.clear();
    this.byId.clear();
    this.store.destroy(release);
    this.combined = this.lod = this.moves = this.retired = null;
    this.gpu = null;
    this.demotionPages.clear(); // it was asked of pages that no longer exist
    this.refused = new WeakSet(); // judged again on the pages they come back to
    this.trimAfterDrain = settled ? 'restore' : 'judge';
    this.scene.bumpPickGeometryRevision();
  }

  /** Drop everything without rebuilding (the Scene is clearing its flat geometry). */
  clear(): void {
    this.store.destroy();
    this.queue = new CompactUploadQueue(); this.members.clear(); this.byId.clear(); this.combined = this.lod = this.moves = this.retired = null;
    this.demotionPages.clear(); this.refused = new WeakSet();
    this.arrivals.clear(); this.editPieces = new WeakSet(); this.trimAfterDrain = false; this.decodes = {}; this.took = false;
    forgetGroups(this.scene); // its chunking may change before the same meshes come back
  }
}
