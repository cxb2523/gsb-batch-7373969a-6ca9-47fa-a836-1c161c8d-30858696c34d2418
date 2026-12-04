// MatchAdapter backed directly by a live NetMatch client. This is the
// online counterpart of SimMatchAdapter (sim-adapter.ts): the spectator
// controller talks to the SAME MatchAdapter interface in local and online
// matches, so takeover, cyclic targeting, reconnect rebuild and empty-roster
// handling are one code path with identical behaviour.
//
// It reads NetMatch's currentSnapshots() -- the decoded authoritative
// snapshots with the predicted local seat substituted, the same source the
// HUD uses -- and keeps zero bookkeeping of its own. The structural source
// interface is declared here (rather than importing NetMatch, which pulls
// in the browser renderer/network stack) so this module stays unit-testable
// under Node's type-stripping test loader.
import type { FighterSnapshot } from '@bash-fighter/sim';
import type { FighterMatchStatus, MatchAdapter } from './types.ts';

export interface SpectatorNetSource {
  currentSnapshots(): readonly FighterSnapshot[];
}

export class NetMatchAdapter implements MatchAdapter {
  private readonly source: SpectatorNetSource;

  constructor(source: SpectatorNetSource) {
    this.source = source;
  }

  // Read live on every access: the adapter is constructed before the online
  // matchStart/snapshots exist, so a cached count would stay 0 for the whole
  // session.
  get fighterCount(): number {
    return this.source.currentSnapshots().length;
  }

  // No cross-tick bookkeeping needed: snapshot FighterState carries the real
  // eliminated / eliminatedTick / placement / koCount fields.
  update(): void {}

  status(index: number): FighterMatchStatus {
    const s = this.source.currentSnapshots()[index];
    if (!s) {
      // Unknown/out-of-range slot: treat as gone rather than throwing so a
      // late frame against a rebuilt roster can never crash the camera.
      return { eliminated: true, eliminationTick: null, placement: null, koCount: 0 };
    }
    return {
      eliminated: s.eliminated,
      eliminationTick: s.eliminated ? s.eliminatedTick : null,
      placement: s.placement > 0 ? s.placement : null,
      koCount: s.koCount,
    };
  }

  survivorIndices(): number[] {
    const snapshots = this.source.currentSnapshots();
    const out: number[] = [];
    for (let i = 0; i < snapshots.length; i++) {
      if (!snapshots[i]?.eliminated) out.push(i);
    }
    return out;
  }

  // The online frame already carries the live shrinking blast rect
  // (RenderFrame.liveArenaBounds, built by NetMatch.render from renderSim),
  // and main.ts passes that straight into the controller input, so the
  // adapter has nothing separate to report.
  liveArenaBounds(): null {
    return null;
  }

  // Match-over gating for the camera lifecycle is driven by main.ts's
  // onMatchOver / teardown paths; the camera policy itself only needs the
  // roster.
  isMatchOver(): boolean {
    return false;
  }
}
