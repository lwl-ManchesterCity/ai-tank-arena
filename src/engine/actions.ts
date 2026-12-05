import { DEFAULT_ACTION } from '../shared/constants';
import type { TankAction } from '../shared/types';

export function parseAction(value: unknown): { action: TankAction; valid: boolean } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { action: { ...DEFAULT_ACTION }, valid: false };
  }
  const candidate = value as Record<string, unknown>;
  const valid =
    (candidate.move === 'forward' || candidate.move === 'backward' || candidate.move === 'stop') &&
    (candidate.turn === 'left' || candidate.turn === 'right' || candidate.turn === 'none') &&
    typeof candidate.fire === 'boolean' &&
    (candidate.turnAmount === undefined || (typeof candidate.turnAmount === 'number' && Number.isFinite(candidate.turnAmount) && candidate.turnAmount >= 0 && candidate.turnAmount <= 1));
  if (!valid) return { action: { ...DEFAULT_ACTION }, valid: false };
  const action: TankAction = { move: candidate.move as TankAction['move'], turn: candidate.turn as TankAction['turn'], fire: candidate.fire as boolean };
  if (candidate.turnAmount !== undefined) action.turnAmount = candidate.turnAmount as number;
  return { action, valid: true };
}
