import type { PublicState } from '../shared/types';

// Only interpolate adjacent running ticks from the same match and playback speed.
export function interpolateState(previous: PublicState, current: PublicState, progress: number, maxTickGap = 1): PublicState {
  const t = Math.max(0, Math.min(1, progress));
  const gap = current.tick - previous.tick;
  if (previous.status !== 'running' || current.status !== 'running' || gap < 1 || gap > maxTickGap ||
      previous.seed !== current.seed || previous.mode !== current.mode || previous.ruleset !== current.ruleset || previous.speed !== current.speed) return current;
  const tanks = new Map(previous.tanks.map((tank) => [tank.id, tank]));
  const bullets = new Map(previous.bullets.map((bullet) => [bullet.id, bullet]));
  return {
    ...current,
    tanks: current.tanks.map((tank) => {
      const old = tanks.get(tank.id);
      if (!old || !old.alive || !tank.alive) return tank;
      const delta = Math.atan2(Math.sin(tank.angle - old.angle), Math.cos(tank.angle - old.angle));
      return { ...tank, x: old.x + (tank.x - old.x) * t, y: old.y + (tank.y - old.y) * t, angle: old.angle + delta * t };
    }),
    bullets: current.bullets.map((bullet) => {
      const old = bullets.get(bullet.id);
      // A changed velocity indicates a bounce; snap to avoid drawing through a wall.
      if (!old || Math.abs(old.vx - bullet.vx) > 0.001 || Math.abs(old.vy - bullet.vy) > 0.001) return bullet;
      return { ...bullet, x: old.x + (bullet.x - old.x) * t, y: old.y + (bullet.y - old.y) * t };
    }),
  };
}
