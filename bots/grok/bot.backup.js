// Built-in deterministic test algorithm: flanking movement with bullet dodges.
function decide(observation) {
  const self = observation.self;
  let target = observation.enemies[0];
  for (const enemy of observation.enemies) {
    if (Math.hypot(enemy.x - self.x, enemy.y - self.y) < Math.hypot(target.x - self.x, target.y - self.y)) target = enemy;
  }
  if (!target) return { move: 'stop', turn: 'none', fire: false };
  const aim = Math.atan2(target.y - self.y, target.x - self.x);
  const delta = Math.atan2(Math.sin(aim - self.angle), Math.cos(aim - self.angle));
  let dodge = 0;
  for (const bullet of observation.bullets) {
    const dx = bullet.x - self.x;
    const dy = bullet.y - self.y;
    const along = dx * bullet.vx + dy * bullet.vy;
    const distanceSquared = dx * dx + dy * dy;
    if (along < 0 && distanceSquared < 180 * 180) dodge += dx * bullet.vy - dy * bullet.vx > 0 ? 1 : -1;
  }
  return {
    move: Math.sin(observation.tick / 24) > 0.65 ? 'backward' : 'forward',
    turn: dodge > 0 ? 'left' : dodge < 0 ? 'right' : delta > 0.05 ? 'right' : delta < -0.05 ? 'left' : 'none',
    fire: Math.abs(delta) < 0.18 && self.cooldown <= 0.01,
  };
}
