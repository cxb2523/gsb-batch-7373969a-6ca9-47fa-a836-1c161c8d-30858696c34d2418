import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SpectatorRoster } from '../src/spectator/roster.ts';

test('rebuild with no preferred target selects the first survivor excluding the local seat', () => {
  const roster = new SpectatorRoster();
  assert.equal(roster.rebuild([0, 1, 2, 3], 0, null), 1);
  assert.deepEqual([...roster.list], [1, 2, 3]);
  assert.equal(roster.current, 1);
  assert.equal(roster.size, 3);
});

test('rebuild keeps the preferred focus when it is still alive', () => {
  const roster = new SpectatorRoster();
  roster.rebuild([0, 1, 2, 3, 4], 0, null);
  roster.next(); // -> 2
  roster.next(); // -> 3
  assert.equal(roster.current, 3);

  // A rebuild (e.g. per-frame reconciliation or reconnect) must not steal
  // the spectator's chosen survivor just because the list was reconstructed.
  assert.equal(roster.rebuild([0, 1, 2, 3, 4], 0, roster.current), 3);
  assert.equal(roster.current, 3);
  assert.deepEqual([...roster.list], [1, 2, 3, 4]);
});

test('rebuild 顺延-es past an eliminated preferred target to the next higher slot and wraps', () => {
  const roster = new SpectatorRoster();
  // Preferred slot 3 is gone; alive order is [0,1,2,4] with local seat 0.
  assert.equal(roster.rebuild([0, 1, 2, 4], 0, 3), 4);
  assert.equal(roster.current, 4);
  assert.deepEqual([...roster.list], [1, 2, 4]);

  // Preferred slot 4 (the last slot) gone -> wrap to the first survivor.
  assert.equal(roster.rebuild([0, 1, 2, 3], 0, 4), 1);
  assert.equal(roster.current, 1);
});

test('rebuild with an empty alive roster yields null and all cycling stays safe', () => {
  const roster = new SpectatorRoster();
  roster.rebuild([0, 1, 2], 0, null);
  assert.equal(roster.rebuild([], 0, 1), null);
  assert.equal(roster.current, null);
  assert.equal(roster.size, 0);
  assert.equal(roster.next(), null);
  assert.doesNotThrow(() => roster.next());
});

test('next cycles in rebuilt order and clear fully resets cursor and list', () => {
  const roster = new SpectatorRoster();
  roster.rebuild([0, 1, 3], 0, null); // [1,3]
  assert.equal(roster.next(), 3);
  assert.equal(roster.next(), 1);
  assert.equal(roster.next(), 3);

  roster.clear();
  assert.equal(roster.current, null);
  assert.deepEqual([...roster.list], []);
  assert.equal(roster.next(), null);

  // A later rebuild starts a fresh cycle from the first survivor.
  assert.equal(roster.rebuild([2, 5, 7], -1, null), 2);
  assert.equal(roster.next(), 5);
  assert.equal(roster.next(), 7);
  assert.equal(roster.next(), 2);
});

test('a seatless spectator (localSlot -1) keeps every alive slot in the list', () => {
  const roster = new SpectatorRoster();
  assert.equal(roster.rebuild([0, 1, 2], -1, null), 0);
  assert.deepEqual([...roster.list], [0, 1, 2]);
});
