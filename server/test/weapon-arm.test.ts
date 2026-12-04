import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weaponDropForMatch } from '../src/weapon-arm.ts';
import { Match, type MatchEvents } from '../src/match.ts';

test('arms alternate in blocks of four so each rotation slot lands in both arms', () => {
  const arms = Array.from({ length: 16 }, (_, i) => weaponDropForMatch(i + 1, undefined));
  assert.deepEqual(arms.slice(0, 8), [true, true, true, true, false, false, false, false]);
  for (let slot = 0; slot < 4; slot++) {
    const seen = new Set([0, 1, 2, 3].map((block) => arms[block * 4 + slot]));
    assert.equal(seen.size, 2);
  }
});

test('WEAPON_DROP_SPLIT=0 gives every match the bat', () => {
  for (let n = 1; n <= 8; n++) assert.equal(weaponDropForMatch(n, '0'), true);
});

function startedMatch(weaponDrop: boolean): Match {
  const events: MatchEvents = {
    onSnapshot: () => {}, onPhaseChange: () => {}, onMatchEnd: () => {}, onSeatGraceExpired: () => {},
  } as unknown as MatchEvents;
  const match = new Match(`weapon-arm-${weaponDrop}`, 2, 1, events);
  match.weaponDrop = weaponDrop;
  match.addSeat('human-a', false);
  match.addSeat('bot-1', true);
  match.start();
  match.stop();
  return match;
}

test('an off-arm match starts the human without a bat; an on-arm match gives one', () => {
  const off = (startedMatch(false).sim as NonNullable<Match['sim']>).getMatchSettings();
  assert.deepEqual(off.weaponSlots, []);
  assert.equal(off.weaponOnRespawn, false);
  const on = (startedMatch(true).sim as NonNullable<Match['sim']>).getMatchSettings();
  assert.equal(on.weaponSlots.length, 1);
  assert.equal(on.weaponOnRespawn, true);
});
