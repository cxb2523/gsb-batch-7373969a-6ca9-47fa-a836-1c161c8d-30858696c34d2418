// Tests for the online MatchAdapter (spectator/net-adapter.ts) and, via the
// same SpectatorController, parity with the local SimMatchAdapter path:
// both feed the identical MatchAdapter interface, so takeover targeting,
// reconnect 顺延 and empty-roster safety are the same code.
//
// NetMatch itself cannot be imported under Node's type-stripping test
// loader (it pulls in the Pixi-backed render package), so the adapter is
// tested against the minimal structural snapshot source it consumes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FighterSnapshot } from '@bash-fighter/sim';
import { NetMatchAdapter } from '../src/spectator/net-adapter.ts';
import { SpectatorController } from '../src/spectator/controller.ts';

type FakeRow = Partial<FighterSnapshot> & { eliminated?: boolean };

function fakeSnapshots(rows: FakeRow[]): readonly FighterSnapshot[] {
  return rows.map(
    (row) =>
      ({
        eliminated: false,
        eliminatedTick: -1,
        placement: 0,
        koCount: 0,
        ...row,
      }) as unknown as FighterSnapshot,
  );
}

const emptyFrame = {
  positions: [] as readonly { x: number; y: number }[],
  viewWidth: 1280,
  viewHeight: 720,
  arena: { minX: -300, maxX: 300, minY: -100, maxY: 200 },
  dtSeconds: 1 / 60,
};

test('NetMatchAdapter maps snapshot fields and reports live survivor indices', () => {
  let snapshots = fakeSnapshots([
    { eliminated: false },
    { eliminated: true, eliminatedTick: 1234, placement: 3, koCount: 2 },
    { eliminated: false, koCount: 1 },
  ]);
  const adapter = new NetMatchAdapter({ currentSnapshots: () => snapshots });

  assert.equal(adapter.fighterCount, 3, 'fighterCount is read live, not cached before matchStart');
  assert.deepEqual(adapter.survivorIndices(), [0, 2]);

  const dead = adapter.status(1);
  assert.equal(dead.eliminated, true);
  assert.equal(dead.eliminationTick, 1234);
  assert.equal(dead.placement, 3);
  assert.equal(dead.koCount, 2);

  const alive = adapter.status(0);
  assert.equal(alive.eliminated, false);
  assert.equal(alive.eliminationTick, null);
  assert.equal(alive.placement, null);

  // Out-of-range slots (a rebuilt roster racing a late frame) must be safe.
  assert.equal(adapter.status(99).eliminated, true);
  assert.equal(adapter.liveArenaBounds(), null);
  assert.equal(adapter.isMatchOver(), false);

  // A fresh snapshot set (e.g. post-reconnect keyframe) is seen immediately.
  snapshots = fakeSnapshots([{ eliminated: true, placement: 1 }, { eliminated: true, placement: 2 }]);
  assert.deepEqual(adapter.survivorIndices(), []);
  assert.equal(adapter.fighterCount, 2);
});

test('online adapter drives the same controller reconnect-顺延 sequence as the local stub', () => {
  let snapshots = fakeSnapshots([
    { eliminated: false },
    { eliminated: false },
    { eliminated: false },
    { eliminated: false },
    { eliminated: false },
  ]);
  const adapter = new NetMatchAdapter({ currentSnapshots: () => snapshots });
  // main.ts wires the online controller with localIndex -1 (real seat is
  // already eliminated when takeover triggers; ?watch= has no seat).
  const controller = new SpectatorController(adapter, -1, { centerX: 0, centerY: 0, scale: 3 });

  controller.activate();
  assert.equal(controller.followedIndex, 0);
  controller.cycleNext();
  assert.equal(controller.followedIndex, 1);
  controller.cycleNext();
  assert.equal(controller.followedIndex, 2, 'TAB walks the shared snapshot-backed list');

  // Reconnect after the followed slot 2 was eliminated during the outage.
  snapshots = fakeSnapshots([
    { eliminated: false },
    { eliminated: false },
    { eliminated: true, placement: 17 },
    { eliminated: false },
    { eliminated: false },
  ]);
  assert.equal(controller.resyncAfterReconnect(), 3, '顺延 to the next alive snapshot slot');
  assert.equal(controller.followedIndex, 3);
  assert.deepEqual([...controller.targetList], [0, 1, 3, 4]);

  // TAB continues on the rebuilt online list.
  controller.cycleNext();
  assert.equal(controller.followedIndex, 4);
  controller.cycleNext();
  assert.equal(controller.followedIndex, 0);

  // Everyone gone (match just ended / empty roster): no throw, finite view.
  snapshots = [];
  assert.equal(controller.resyncAfterReconnect(), null);
  assert.doesNotThrow(() => controller.cycleNext());
  const view = controller.update(emptyFrame);
  assert.ok(Object.values(view).every(Number.isFinite));
  assert.ok(view.scale > 0);
});

test('online takeover seeds the smoother from the renderer camera and converges', () => {
  const snapshots = fakeSnapshots([
    { eliminated: true, placement: 20 }, // the local seat, slot 0, just fell
    { eliminated: false },
    { eliminated: false },
  ]);
  const adapter = new NetMatchAdapter({ currentSnapshots: () => snapshots });
  const controller = new SpectatorController(adapter, -1, { centerX: 0, centerY: 0, scale: 3 });

  // The renderer's last battle camera followed the eliminated seat near the
  // arena edge; the first spectator target is slot 1.
  const battleView = { centerX: -120, centerY: 10, scale: 4.5 };
  controller.activate(battleView);
  assert.equal(controller.followedIndex, 1);

  const positions = [
    { x: -120, y: 2 }, // dead local seat (not a target)
    { x: 40, y: 12 }, // followed survivor
    { x: 90, y: -4 },
  ];
  const first = controller.update({ ...emptyFrame, positions });
  const battleToTarget = Math.hypot(40 - battleView.centerX, 20 - battleView.centerY);
  const firstStep = Math.hypot(
    first.centerX - battleView.centerX,
    first.centerY - battleView.centerY,
  );
  // One exponential easing step at 60fps closes ~11% of the gap: the first
  // frame must move only a small fraction toward the target (a snap would
  // move the whole ~160-unit gap at once).
  assert.ok(firstStep < 0.25 * battleToTarget, `online takeover must glide, first step was ${firstStep}`);
  assert.ok(first.centerX < -100, 'first frame must still start from the battle camera neighborhood');
  let view = first;
  for (let i = 0; i < 90; i++) view = controller.update({ ...emptyFrame, positions });
  assert.ok(Math.abs(view.centerX - 40) < 1, 'camera converges on the followed online survivor');
});
