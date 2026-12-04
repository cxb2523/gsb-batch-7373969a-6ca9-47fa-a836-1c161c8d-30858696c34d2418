// Source-level pins for the spectator camera lifecycle wiring. main.ts is a
// browser entry (mounts DOM, imports the Pixi-backed renderer) and cannot be
// imported by node:test, so -- exactly like spectate-chip.test.ts and
// spectator-waiting-screen.test.ts -- the cross-module wiring is asserted as
// text. The policy itself is covered by spectator-controller.test.ts,
// spectator-roster.test.ts and spectator-net-adapter.test.ts; this file guards
// that the composition root actually connects local and online modes to the
// SAME controller, the reconnect hook, and the teardown release paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const main = readFileSync(join(here, '../src/main.ts'), 'utf8');
const netMatch = readFileSync(join(here, '../src/net-match.ts'), 'utf8');
const controller = readFileSync(join(here, '../src/spectator/controller.ts'), 'utf8');
const roster = readFileSync(join(here, '../src/spectator/roster.ts'), 'utf8');

test('local and online matches construct the same SpectatorController behind their adapters', () => {
  assert.match(main, /import \{ NetMatchAdapter \} from '\.\/spectator\/net-adapter\.ts';/);
  assert.match(main, /new SimMatchAdapter\(localMatch\)/);
  assert.match(main, /new NetMatchAdapter\(net\)/);

  const beginLocal = main.slice(main.indexOf('async function beginMatch'));
  const beginOnline = main.slice(main.indexOf('async function beginOnlineMatch'));
  assert.match(beginLocal, /spectator = new SpectatorController\(adapter, LOCAL_SLOT,/);
  assert.match(beginOnline, /spectator = new SpectatorController\(netAdapter, -1,/);
});

test('NetMatch exposes the transformFrame seam and routes frames through it', () => {
  assert.match(netMatch, /transformFrame\?\(frame: RenderFrame\): RenderFrame;/);
  assert.match(
    netMatch,
    /this\.renderer\.render\(this\.events\.transformFrame \? this\.events\.transformFrame\(frame\) : frame\);/,
  );

  const beginOnline = main.slice(main.indexOf('async function beginOnlineMatch'));
  assert.match(beginOnline, /transformFrame: \(frame\) =>/);
  // The online seam performs the same elimination/watcher activation with the
  // renderer's last battle camera as the takeover seed.
  assert.match(beginOnline, /currentSpectator\.activate\(currentNet\.renderer\.lastCamera\)/);
  assert.match(beginOnline, /currentSpectator\.update\(\{/);
  // It feeds the live interpolated frame positions and frame arena.
  assert.match(beginOnline, /const positions = frame\.fighters\.map\(\(f\) => \(\{ x: f\.x, y: f\.y \}\)\);/);
  assert.match(beginOnline, /const arena = frame\.liveArenaBounds \?\? STATIC_ARENA;/);
});

test('a successful reconnect rebuilds the shared roster via resyncAfterReconnect', () => {
  assert.match(
    main,
    /if \(detail === 'reconnected'\) spectator\?\.resyncAfterReconnect\(\);/,
    'the onStateChange reconnect detail must trigger the roster rebuild',
  );
  assert.match(controller, /resyncAfterReconnect\(\): number \| null/);
  assert.match(roster, /rebuild\(\s*aliveSlots: readonly number\[\],\s*localSlot: number,\s*preferred: number \| null,/);
});

test('TAB and O both drive the single module controller and its shared roster', () => {
  assert.match(main, /e\.code === 'Tab' && spectator\?\.isActive/);
  assert.match(main, /spectator\.cycleNext\(\)/);
  assert.match(main, /e\.code === 'KeyO' && spectator\?\.isActive/);
  assert.match(main, /spectator\.toggleOverview\(\)/);
  // The controller owns exactly one roster and TAB advances its cursor;
  // there is no second survivor list maintained for cycling.
  assert.match(controller, /private readonly roster = new SpectatorRoster\(\)/);
  assert.match(controller, /this\.roster\.next\(\)/);
  assert.match(controller, /get targetList\(\): readonly number\[\]/);
});

test('spectator state is released at match end and in every match teardown path', () => {
  assert.match(main, /function releaseSpectator\(\): void/);
  assert.match(main, /spectator\?\.dispose\(\);/);
  assert.match(main, /spectator = null;/);
  assert.match(controller, /dispose\(\): void/);
  assert.match(controller, /this\.roster\.clear\(\)/);

  // Definition plus the four call sites: online teardown, online
  // onMatchOver, local teardown, local onMatchOver.
  const callSites = main.match(/releaseSpectator\(\)/g) ?? [];
  assert.ok(callSites.length >= 5, `expected the definition + 4 release call sites, found ${callSites.length}`);

  // Both begin paths release the previous session BEFORE constructing the
  // new match/controller (the release call sits in the teardown block).
  const beginOnline = main.slice(main.indexOf('async function beginOnlineMatch'));
  assert.ok(
    beginOnline.indexOf('releaseSpectator();') >= 0 &&
      beginOnline.indexOf('releaseSpectator();') < beginOnline.indexOf('const net = new NetMatch('),
    'beginOnlineMatch must release spectator state while tearing down the previous match',
  );
  const beginLocal = main.slice(main.indexOf('async function beginMatch'));
  assert.ok(
    beginLocal.indexOf('releaseSpectator();') >= 0 &&
      beginLocal.indexOf('releaseSpectator();') < beginLocal.indexOf('const localMatch: Match = new Match('),
    'beginMatch must release spectator state while tearing down the previous match',
  );
});

test('local elimination takeover seeds from the renderer last camera like online', () => {
  const beginLocal = main.slice(main.indexOf('async function beginMatch'));
  assert.match(beginLocal, /currentSpectator\.activate\(localMatch\.renderer\.lastCamera\)/);
  assert.match(beginLocal, /currentSpectator\.update\(\{/);
});
