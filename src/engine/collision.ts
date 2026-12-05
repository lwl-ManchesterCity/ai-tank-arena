import { TANK_RADIUS } from '../shared/constants';
import type { Obstacle } from '../shared/types';

export function circleIntersectsRect(x: number, y: number, radius: number, rect: Obstacle): boolean {
  const closestX = Math.max(rect.x, Math.min(x, rect.x + rect.width));
  const closestY = Math.max(rect.y, Math.min(y, rect.y + rect.height));
  return (x - closestX) ** 2 + (y - closestY) ** 2 < radius ** 2;
}

export function circlesIntersect(ax: number, ay: number, bx: number, by: number, radius = TANK_RADIUS): boolean {
  return (ax - bx) ** 2 + (ay - by) ** 2 < (radius * 2) ** 2;
}

function segmentIntersectsRect(x1: number, y1: number, x2: number, y2: number, rect: Obstacle): boolean {
  const dx = x2 - x1;
  const dy = y2 - y1;
  let tMin = 0;
  let tMax = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 - rect.x, rect.x + rect.width - x1, y1 - rect.y, rect.y + rect.height - y1];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) tMin = Math.max(tMin, t);
      else tMax = Math.min(tMax, t);
      if (tMin > tMax) return false;
    }
  }
  return true;
}

export function segmentHitsCircle(x1: number, y1: number, x2: number, y2: number, cx: number, cy: number, radius: number): boolean {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((cx - x1) * dx + (cy - y1) * dy) / lengthSquared));
  return (x1 + t * dx - cx) ** 2 + (y1 + t * dy - cy) ** 2 <= radius ** 2;
}

export function segmentHitsObstacle(x1: number, y1: number, x2: number, y2: number, rect: Obstacle): boolean {
  return segmentIntersectsRect(x1, y1, x2, y2, rect);
}
