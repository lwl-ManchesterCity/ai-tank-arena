import type { Obstacle } from './types';

// Six-pixel steel walls divide the arena into open lanes and defensible positions.
export function createObstacles(): Obstacle[] {
  const wall = (x: number, y: number, width: number, height: number): Obstacle =>
    ({ x, y, width, height, kind: 'steel' });
  return [
    // Spawn screens interrupt immediate shots, with routes around their ends.
    wall(477, 0, 6, 120),
    wall(477, 520, 6, 120),
    wall(0, 317, 125, 6),
    wall(835, 317, 125, 6),
    // Four staggered L-shaped positions: shelter, corners and two exits.
    wall(140, 160, 160, 6),
    wall(294, 166, 6, 65),
    wall(660, 160, 160, 6),
    wall(660, 166, 6, 65),
    wall(140, 474, 160, 6),
    wall(294, 409, 6, 65),
    wall(660, 474, 160, 6),
    wall(660, 409, 6, 65),
    // Central strongpoints and gaps create crossing routes and firing angles.
    wall(370, 245, 100, 6),
    wall(370, 251, 6, 55),
    wall(490, 389, 100, 6),
    wall(584, 334, 6, 55),
    wall(430, 317, 100, 6),
    // Side screens give a flanking tank cover without closing the lane.
    wall(195, 245, 6, 90),
    wall(759, 305, 6, 90),
  ];
}
