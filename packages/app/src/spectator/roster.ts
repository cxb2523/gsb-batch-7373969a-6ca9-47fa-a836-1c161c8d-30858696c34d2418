// The ONE cyclic spectator-target list. TAB cycling and the follow branch
// of the O (overview) toggle both read/advance THIS list; the overview mode
// only changes how the camera frames the survivors and never keeps a
// parallel roster, so the two controls can never disagree about order or
// about who the current focus is.
//
// The list is rebuilt wholesale from the authoritative alive-slot roster at
// activation and after every reconnect (and reconciled each frame by the
// controller). Rebuilding rather than patching keeps it identical between
// the local offline Match path and the online NetMatch path, which both
// feed the same MatchAdapter shape.
export class SpectatorRoster {
  private targets: number[] = [];
  private cursor = -1;

  /** The current cyclic order (slot indices, local seat excluded). The
   *  array is replaced on every rebuild; callers must not mutate it. */
  get list(): readonly number[] {
    return this.targets;
  }

  get size(): number {
    return this.targets.length;
  }

  /** The slot the camera is currently following, or null with an empty list. */
  get current(): number | null {
    return this.cursor >= 0 ? (this.targets[this.cursor] ?? null) : null;
  }

  indexOf(slot: number): number {
    return this.targets.indexOf(slot);
  }

  /**
   * Rebuild the cyclic list from the current alive slot indices.
   *
   * `localSlot` is the spectator's own seat and is always excluded (it is
   * eliminated on the takeover path anyway, but the filter keeps the policy
   * defensive and makes the local/online adapters behave the same).
   *
   * `preferred` is the focus the camera held before the rebuild — the tracked
   * target across a reconnect or a mid-match elimination. Rules:
   *  - preferred still alive -> the cursor stays on it (the spectator's
   *    chosen survivor is never stolen by a roster refresh);
   *  - preferred gone -> the cursor advances to the next alive slot with a
   *    larger index, wrapping to the first slot (顺延到下一个存活者);
   *  - no preferred -> the first survivor is selected;
   *  - nobody alive -> the list is empty and the result is null.
   *
   * Returns the resolved focus slot, or null when the roster is empty.
   */
  rebuild(
    aliveSlots: readonly number[],
    localSlot: number,
    preferred: number | null,
  ): number | null {
    this.targets = aliveSlots.filter((slot) => slot !== localSlot).slice();
    if (this.targets.length === 0) {
      this.cursor = -1;
      return null;
    }

    const kept = preferred === null ? -1 : this.targets.indexOf(preferred);
    if (kept >= 0) {
      this.cursor = kept;
      return this.targets[kept] ?? null;
    }

    if (preferred === null) {
      this.cursor = 0;
      return this.targets[0] ?? null;
    }

    // The preferred target was eliminated (or vanished from the authoritative
    // roster): 顺延 to the next survivor in slot order, wrapping around.
    let advanced = this.targets.findIndex((slot) => slot > preferred);
    if (advanced === -1) advanced = 0;
    this.cursor = advanced;
    return this.targets[advanced] ?? null;
  }

  /** Advance the cursor one step cyclically (TAB). An empty list stays
   *  empty and returns null instead of throwing. */
  next(): number | null {
    if (this.targets.length === 0) {
      this.cursor = -1;
      return null;
    }
    this.cursor = this.cursor < 0 ? 0 : (this.cursor + 1) % this.targets.length;
    return this.targets[this.cursor] ?? null;
  }

  /** Drop every target and the cursor — match end, leaving the match or
   *  component destruction must not leave a previous focus behind. */
  clear(): void {
    this.targets = [];
    this.cursor = -1;
  }
}
