// Weapon Drop alternate-match test (2026-11-29): half the matches start
// humans with a bat, half do not, so both arms see the same visitors on
// the same days. Arms alternate in blocks of four created matches so every
// mode in the four-slot rotation (mode-rotation.ts) lands in both arms.
// WEAPON_DROP_SPLIT=0 turns the test off (every match gets the bat).
export function weaponDropForMatch(matchNumber: number, splitEnv = process.env.WEAPON_DROP_SPLIT): boolean {
  if (splitEnv === '0') return true;
  return Math.floor((matchNumber - 1) / 4) % 2 === 0;
}
