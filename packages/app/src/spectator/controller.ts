// Owns spectator camera policy: which survivor to follow (or free
// overview), cycling between survivors, and handing the render package's
// SmoothedCamera a fresh target every frame so motion is eased rather
// than snapped. This is the "client side" of spectate-on-death: it reads
// a MatchAdapter and a live fighter-position list, and produces a
// CameraView the renderer paints verbatim via RenderFrame.cameraOverride.
//
// Lifecycle contract (see the task's elimination/reconnect/teardown
// requirements):
//  - activate() is called the frame the local seat is eliminated (or the
//    first frame of a seatless ?watch= spectator). It seeds the smoothing
//    camera from the renderer's LAST battle view so the takeover glides
//    out of the exact combat framing instead of jumping from a placeholder.
//  - resyncAfterReconnect() rebuilds the single cyclic roster from the
//    current alive list after a reconnect; a lost preferred target is
//    顺延-ed to the next survivor.
//  - TAB (cycleNext) and O (toggleOverview) share the SAME SpectatorRoster;
//    overview only changes framing mode, never the list or its cursor.
//  - dispose() releases focus, roster and easing state when the match ends,
//    the player leaves, or the owning match/renderer is destroyed. The
//    composition root (main.ts) drops the reference and builds a fresh
//    controller per match, so no previous match's focus or glide survives.
import {
  computeFollowCamera,
  computeOverviewCamera,
  SmoothedCamera,
} from '../../../render/src/spectator-camera.ts';
import type { ArenaBounds, CameraView } from '../../../render/src/camera.ts';
import type { MatchAdapter } from './types.ts';
import { SpectatorRoster } from './roster.ts';

export type SpectatorMode = 'follow' | 'overview';

export interface SpectatorFrameInput {
  positions: readonly { x: number; y: number }[]; // indexed like the sim
  viewWidth: number;
  viewHeight: number;
  arena: ArenaBounds;
  dtSeconds: number;
}

const FOLLOW_SCALE = 4.5;
const FOLLOW_VERTICAL_OFFSET = 8;
const OVERVIEW_MIN_SCALE = 1.6;
const OVERVIEW_MAX_SCALE = 5.5;
const OVERVIEW_PADDING = 20;

export class SpectatorController {
  private readonly adapter: MatchAdapter;
  private readonly localIndex: number;
  private mode: SpectatorMode = 'follow';
  private readonly roster = new SpectatorRoster();
  private readonly camera: SmoothedCamera;
  private active = false;
  private disposed = false;

  constructor(
    adapter: MatchAdapter,
    /** The local slot spectating (excluded from follow/cycle targets).
     *  Use -1 for a seatless (?watch=) connection. */
    localIndex: number,
    initialView: CameraView,
  ) {
    this.adapter = adapter;
    this.localIndex = localIndex;
    this.camera = new SmoothedCamera(initialView);
  }

  get isActive(): boolean {
    return this.active;
  }

  get currentMode(): SpectatorMode {
    return this.mode;
  }

  get followedIndex(): number | null {
    return this.roster.current;
  }

  /** The one cyclic target list TAB cycling and O follow-mode share.
   *  Read-only for callers; all mutation goes through this controller. */
  get targetList(): readonly number[] {
    return this.roster.list;
  }

  /** Called once, the frame the local player is eliminated (or the first
   *  frame of a pure spectator session). `battleView` is the renderer's
   *  last drawn combat camera; seeding the smoother with it is what makes
   *  the elimination hand-off a continuous glide. Omitted for a seatless
   *  spectator whose first frame has no prior battle camera. */
  activate(battleView?: CameraView): void {
    if (this.active || this.disposed) return;
    this.active = true;
    this.mode = 'follow';
    if (battleView) this.camera.snapTo(battleView);
    this.roster.rebuild(this.adapter.survivorIndices(), this.localIndex, null);
  }

  /** Deactivate the spectator session while keeping the instance reusable
   *  (e.g. tests / a re-entrant activation). Prefer dispose() at teardown. */
  deactivate(): void {
    this.active = false;
    this.mode = 'follow';
    this.roster.clear();
  }

  /**
   * Rebuild the cyclic target list after a successful reconnect (or any
   * authoritative roster resync). The previously followed slot stays the
   * focus when it is still alive; if it was eliminated during the outage
   * the cursor moves to the next surviving slot (顺延). The camera is not
   * snapped: its exponential smoothing continues from the last frame, so
   * returning to the match is a glide toward the rebuilt focus rather than
   * a freeze on an old position. Safe to call before activation (it just
   * refreshes the roster policy); returns the resolved focus or null.
   */
  resyncAfterReconnect(): number | null {
    if (this.disposed) return null;
    return this.roster.rebuild(
      this.adapter.survivorIndices(),
      this.localIndex,
      this.roster.current,
    );
  }

  /** Release all spectator state. Terminal for this instance: a disposed
   *  controller never activates or cycles again. The composition root
   *  discards the instance and constructs a fresh one for the next match. */
  dispose(): void {
    this.disposed = true;
    this.deactivate();
    // Drop any in-flight easing progress by parking the smoother on a
    // neutral view; the object itself is discarded immediately after.
    this.camera.snapTo({ centerX: 0, centerY: 0, scale: 1 });
  }

  toggleOverview(): void {
    if (!this.active || this.disposed) return;
    this.mode = this.mode === 'overview' ? 'follow' : 'overview';
    if (this.mode === 'follow' && this.roster.current === null) {
      // The list emptied while overview was open (or never had targets):
      // rebuild from the current alive roster rather than staying without a
      // follow focus. The cursor/order are still the shared roster's.
      this.roster.rebuild(this.adapter.survivorIndices(), this.localIndex, null);
    }
  }

  /** Cycle to the next surviving fighter in the shared cyclic list (TAB). */
  cycleNext(): void {
    if (!this.active || this.disposed) return;
    this.mode = 'follow';
    // Reconcile against the authoritative roster first so a TAB press
    // never advances from a focus that was eliminated since the last frame.
    this.syncRoster();
    this.roster.next();
  }

  /** Rebuild the shared list from authoritative alive state, preserving the
   *  current focus when alive and 顺延-ing past it when eliminated. */
  private syncRoster(): number | null {
    return this.roster.rebuild(
      this.adapter.survivorIndices(),
      this.localIndex,
      this.roster.current,
    );
  }

  /** Compute this frame's smoothed camera. Safe to call with zero
   *  survivors (falls back to framing the whole arena). */
  update(input: SpectatorFrameInput): CameraView {
    // Keep the shared list/focus valid against the authoritative roster
    // every frame: an eliminated follow target is replaced by the next
    // survivor (same 顺延 rule as reconnect), never by a stale slot.
    const focus = this.syncRoster();

    let target: CameraView;
    if (this.mode === 'follow' && focus !== null && input.positions[focus]) {
      target = computeFollowCamera(input.positions[focus] as { x: number; y: number }, {
        viewWidth: input.viewWidth,
        viewHeight: input.viewHeight,
        scale: FOLLOW_SCALE,
        verticalOffset: FOLLOW_VERTICAL_OFFSET,
      });
    } else {
      const survivorPositions = this.adapter
        .survivorIndices()
        .map((i) => input.positions[i])
        .filter((p): p is { x: number; y: number } => p !== undefined);
      target = computeOverviewCamera(
        survivorPositions,
        input.arena,
        input.viewWidth,
        input.viewHeight,
        OVERVIEW_MIN_SCALE,
        OVERVIEW_MAX_SCALE,
        OVERVIEW_PADDING,
      );
    }
    return this.camera.update(target, input.dtSeconds);
  }
}
