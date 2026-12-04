import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SpectatorController, type SpectatorFrameInput } from '../src/spectator/controller.ts';
import { computeFollowCamera } from '../../render/src/spectator-camera.ts';
import type { CameraView } from '../../render/src/camera.ts';
import type { MatchAdapter } from '../src/spectator/types.ts';

const frame: SpectatorFrameInput = {
  positions: [{ x: -40, y: 0 }, { x: 10, y: 20 }, { x: 80, y: 30 }, { x: 120, y: 40 }],
  viewWidth: 1280,
  viewHeight: 720,
  arena: { minX: -300, maxX: 300, minY: -100, maxY: 200 },
  dtSeconds: 1 / 60,
};

function setup(initialSurvivors = [0, 1, 2, 3]) {
  let survivors = initialSurvivors;
  const adapter: MatchAdapter = {
    fighterCount: 4,
    update() {},
    status: (index) => ({ eliminated: !survivors.includes(index), eliminationTick: null, placement: null, koCount: 0 }),
    survivorIndices: () => [...survivors],
    liveArenaBounds: () => frame.arena,
    isMatchOver: () => survivors.length <= 1,
  };
  const controller = new SpectatorController(adapter, 0, { centerX: 0, centerY: 0, scale: 2 });
  return { controller, adapter, setSurvivors: (next: number[]) => { survivors = next; } };
}

test('activation starts following a survivor other than the local fighter', () => {
  const { controller } = setup();
  assert.equal(controller.isActive, false);
  assert.equal(controller.followedIndex, null);
  controller.activate();
  assert.equal(controller.isActive, true);
  assert.equal(controller.currentMode, 'follow');
  assert.equal(controller.followedIndex, 1);
  controller.cycleNext();
  controller.activate();
  assert.equal(controller.followedIndex, 2, 'repeated activation must not reset the target');
});

test('cycling visits only survivors, excludes the local fighter, and wraps', () => {
  const { controller } = setup([0, 1, 3]);
  controller.activate();
  controller.cycleNext();
  assert.equal(controller.followedIndex, 3);
  controller.cycleNext();
  assert.equal(controller.followedIndex, 1);
  controller.cycleNext();
  assert.equal(controller.followedIndex, 3);
});

test('overview toggles both ways and cycling returns to follow mode', () => {
  const { controller } = setup();
  controller.activate();
  controller.toggleOverview();
  assert.equal(controller.currentMode, 'overview');
  controller.toggleOverview();
  assert.equal(controller.currentMode, 'follow');
  assert.equal(controller.followedIndex, 1);
  controller.toggleOverview();
  controller.cycleNext();
  assert.equal(controller.currentMode, 'follow');
  assert.equal(controller.followedIndex, 2);
});

test('deactivation clears the target and reactivation selects a current survivor', () => {
  const { controller, setSurvivors } = setup();
  controller.activate();
  controller.deactivate();
  assert.equal(controller.isActive, false);
  assert.equal(controller.followedIndex, null);
  setSurvivors([3]);
  controller.activate();
  assert.equal(controller.isActive, true);
  assert.equal(controller.followedIndex, 3);
});

test('update returns finite camera coordinates in follow and overview modes', () => {
  const { controller } = setup();
  controller.activate();
  for (const mode of ['follow', 'overview']) {
    assert.equal(controller.currentMode, mode);
    const view = controller.update(frame);
    assert.ok(Object.values(view).every(Number.isFinite));
    assert.ok(view.scale > 0);
    controller.toggleOverview();
  }
});

test('an eliminated follow target is replaced by another survivor on update', () => {
  const { controller, setSurvivors } = setup();
  controller.activate();
  assert.equal(controller.followedIndex, 1);
  setSurvivors([0, 3]);
  controller.update(frame);
  assert.equal(controller.followedIndex, 3);
});

test('no other survivors leaves no follow target and a finite overview fallback', () => {
  const { controller, setSurvivors } = setup([0]);
  controller.activate();
  assert.equal(controller.followedIndex, null);
  controller.cycleNext();
  assert.equal(controller.followedIndex, null);
  setSurvivors([]);
  const view = controller.update({ ...frame, positions: [] });
  assert.ok(Object.values(view).every(Number.isFinite));
  assert.ok(view.scale > 0);
});

// ---------------------------------------------------------------------------
// Elimination takeover: the spectator smoother must start at the LAST
// BATTLE CAMERA view (seeded via activate(battleView)) and glide toward the
// first survivor instead of snapping from the constructor placeholder.
// ---------------------------------------------------------------------------

test('elimination takeover eases from the last battle camera toward the survivor without a snap', () => {
  const { controller } = setup(); // survivors [0,1,2,3]; local slot 0 at (-40, 0)
  // The renderer's last battle camera was following the eliminated slot 0
  // with the same tight follow framing the spectator uses.
  const battleView: CameraView = { centerX: -40, centerY: 8, scale: 4.5 };
  controller.activate(battleView);
  assert.equal(controller.followedIndex, 1, 'takeover picks the first other survivor');

  const dt = frame.dtSeconds; // 1/60
  const followTarget = computeFollowCamera(frame.positions[1] as { x: number; y: number }, {
    viewWidth: frame.viewWidth,
    viewHeight: frame.viewHeight,
    scale: 4.5,
    verticalOffset: 8,
  });
  // SmoothedCamera rate is 7; replicate its exact first-frame blend.
  const t = 1 - Math.exp(-7 * dt);
  const expectedFirst: CameraView = {
    centerX: battleView.centerX + (followTarget.centerX - battleView.centerX) * t,
    centerY: battleView.centerY + (followTarget.centerY - battleView.centerY) * t,
    scale: battleView.scale + (followTarget.scale - battleView.scale) * t,
  };

  const first = controller.update(frame);
  assert.ok(
    Math.abs(first.centerX - expectedFirst.centerX) < 1e-12 &&
      Math.abs(first.centerY - expectedFirst.centerY) < 1e-12 &&
      Math.abs(first.scale - expectedFirst.scale) < 1e-12,
    'the first spectator frame must be one easing step from the battle view, not a snap to the target',
  );
  // A snap would have landed exactly on followTarget on frame one; the
  // takeover frame must still be visibly near the eliminated fighter's view.
  assert.ok(first.centerX < -20, `first frame still leaves the battle neighborhood (x=${first.centerX})`);
  assert.ok(Math.abs(first.centerY - battleView.centerY) < 4);

  // Every subsequent frame moves in bounded steps and converges on the
  // followed survivor — the smooth glide completes rather than stalling.
  let previous = first;
  for (let i = 0; i < 60; i++) {
    const view = controller.update(frame);
    const step = Math.hypot(view.centerX - previous.centerX, view.centerY - previous.centerY);
    assert.ok(step < 12, `frame-to-frame jump too large (${step}) — a camera teleport`);
    previous = view;
  }
  assert.ok(Math.abs(previous.centerX - followTarget.centerX) < 1);
  assert.ok(Math.abs(previous.centerY - followTarget.centerY) < 1);
  assert.ok(Math.abs(previous.scale - followTarget.scale) < 1e-6);
});

test('elimination activation triggered by the local slot flipping eliminated takes over from the battle view', () => {
  const { controller, adapter, setSurvivors } = setup([0, 1, 2, 3]);
  assert.equal(controller.isActive, false);
  // Main's transform seam does exactly this check once per rendered frame.
  const battleView: CameraView = { centerX: -40, centerY: 8, scale: 4.5 };
  setSurvivors([1, 2, 3]); // slot 0 is eliminated
  assert.equal(adapter.status(0).eliminated, true);
  if (!controller.isActive && adapter.status(0).eliminated) {
    controller.activate(battleView);
  }
  assert.equal(controller.isActive, true);
  assert.equal(controller.followedIndex, 1);
  const first = controller.update(frame);
  assert.ok(Math.hypot(first.centerX - battleView.centerX, first.centerY - battleView.centerY) < 8);
});

// ---------------------------------------------------------------------------
// Reconnect: the cyclic list is rebuilt from the current alive roster; the
// previous focus survives when alive and 顺延-advances when it was lost.
// ---------------------------------------------------------------------------

test('reconnect resync rebuilds the list and advances past an eliminated preferred target (顺延)', () => {
  const { controller, setSurvivors } = setup([0, 1, 2, 3, 4]);
  controller.activate(); // list [1,2,3,4], focus 1
  controller.cycleNext(); // focus 2
  controller.cycleNext(); // focus 3 — the survivor the spectator cared about
  assert.equal(controller.followedIndex, 3);
  assert.deepEqual([...controller.targetList], [1, 2, 3, 4]);

  // During the network outage slot 3 is eliminated; the post-reconnect
  // authoritative roster is [0,1,2,4].
  setSurvivors([0, 1, 2, 4]);
  const focus = controller.resyncAfterReconnect();
  assert.equal(focus, 4, 'lost preferred target must 顺延 to the next alive slot');
  assert.equal(controller.followedIndex, 4);
  assert.deepEqual([...controller.targetList], [1, 2, 4], 'the shared list is rebuilt once');

  // TAB after reconnect cycles the SAME rebuilt list (4 -> 1 -> 2 -> 4),
  // never the stale pre-reconnect order.
  controller.cycleNext();
  assert.equal(controller.followedIndex, 1);
  controller.cycleNext();
  assert.equal(controller.followedIndex, 2);
  controller.cycleNext();
  assert.equal(controller.followedIndex, 4);
});

test('reconnect resync keeps the preferred target when it is still alive', () => {
  const { controller } = setup([0, 1, 2, 3]);
  controller.activate(); // focus 1
  controller.cycleNext(); // focus 2
  assert.equal(controller.resyncAfterReconnect(), 2);
  assert.equal(controller.followedIndex, 2);
  assert.deepEqual([...controller.targetList], [1, 2, 3]);
});

test('reconnect with an empty survivor roster resolves null and keeps updating without throwing', () => {
  const { controller, setSurvivors } = setup([0, 1, 2, 3]);
  controller.activate();
  controller.cycleNext();
  setSurvivors([]); // everyone eliminated / match just ended

  assert.doesNotThrow(() => {
    assert.equal(controller.resyncAfterReconnect(), null);
    assert.equal(controller.followedIndex, null);
    controller.cycleNext();
    assert.equal(controller.followedIndex, null);
    const view = controller.update({ ...frame, positions: [] });
    assert.ok(Object.values(view).every(Number.isFinite));
    assert.ok(view.scale > 0);
  });
});

// ---------------------------------------------------------------------------
// TAB and O must share one roster: toggling overview never resets or forks
// the cyclic order the TAB cursor is walking.
// ---------------------------------------------------------------------------

test('TAB cycling and O overview share the same target list and cursor', () => {
  const { controller } = setup([0, 1, 2, 3]);
  controller.activate(); // cursor on 1
  controller.cycleNext(); // cursor on 2
  assert.deepEqual([...controller.targetList], [1, 2, 3]);

  controller.toggleOverview(); // O -> overview
  assert.equal(controller.currentMode, 'overview');
  assert.deepEqual([...controller.targetList], [1, 2, 3], 'O must not rebuild or replace the list');
  controller.update(frame); // overview frame computes a finite view
  assert.equal(controller.followedIndex, 2, 'the follow cursor is untouched while in overview');

  controller.toggleOverview(); // O -> follow
  assert.equal(controller.currentMode, 'follow');
  assert.equal(controller.followedIndex, 2, 'returning from O keeps the TAB-chosen focus');

  controller.cycleNext();
  assert.equal(controller.followedIndex, 3, 'TAB continues the shared cycle from the preserved cursor');
  controller.cycleNext();
  assert.equal(controller.followedIndex, 1);
});

// ---------------------------------------------------------------------------
// Teardown: dispose() releases focus/roster/easing and the instance can never
// re-activate; the composition root builds a fresh controller per match.
// ---------------------------------------------------------------------------

test('dispose releases the focus and roster and permanently stops the controller', () => {
  const { controller } = setup();
  controller.activate({ centerX: 100, centerY: 100, scale: 5 });
  controller.cycleNext();
  controller.cycleNext();
  assert.equal(controller.isActive, true);
  assert.equal(controller.followedIndex, 3);
  assert.equal(controller.targetList.length, 3);

  controller.dispose();
  assert.equal(controller.isActive, false);
  assert.equal(controller.followedIndex, null);
  assert.equal(controller.targetList.length, 0);

  // A disposed controller must not resurrect (no stale focus/easing next
  // match); calls after dispose are safe no-ops.
  controller.activate({ centerX: 0, centerY: 0, scale: 2 });
  assert.equal(controller.isActive, false);
  assert.equal(controller.followedIndex, null);
  assert.doesNotThrow(() => controller.cycleNext());
  assert.equal(controller.followedIndex, null);
  assert.doesNotThrow(() => controller.toggleOverview());
});

test('deactivate remains reusable for a fresh activation and clears the prior cursor', () => {
  const { controller, setSurvivors } = setup();
  controller.activate();
  controller.cycleNext();
  assert.equal(controller.followedIndex, 2);
  controller.deactivate();
  assert.equal(controller.isActive, false);
  assert.equal(controller.followedIndex, null);
  setSurvivors([0, 3]);
  controller.activate();
  assert.equal(controller.isActive, true);
  assert.equal(controller.followedIndex, 3, 're-activation rebuilds from the current roster');
});
