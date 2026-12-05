// Built-in deterministic test algorithm: orbit, aim, and avoid incoming fire.
function decide(observation) {
  const self = observation.self;
  let target = observation.enemies[0];
  for (const enemy of observation.enemies) {
    if (enemy.hp < target.hp || (enemy.hp === target.hp && Math.hypot(enemy.x - self.x, enemy.y - self.y) < Math.hypot(target.x - self.x, target.y - self.y))) target = enemy;
  }
  if (!target) return { move: 'stop', turn: 'none', fire: false };
  const distance = Math.hypot(target.x - self.x, target.y - self.y);
  const aim = Math.atan2(target.y - self.y, target.x - self.x);
  const delta = Math.atan2(Math.sin(aim - self.angle), Math.cos(aim - self.angle));
  let danger = false;
  for (const bullet of observation.bullets) {
    const dx = bullet.x - self.x;
    const dy = bullet.y - self.y;
    if (dx * dx + dy * dy < 150 * 150 && dx * bullet.vx + dy * bullet.vy < 0) danger = true;
  }
  return {
    move: danger ? 'forward' : distance > 300 ? 'forward' : distance < 170 ? 'backward' : 'stop',
    turn: delta > 0.035 ? 'right' : delta < -0.035 ? 'left' : 'none',
    fire: Math.abs(delta) < 0.15 && self.cooldown <= 0.01,
  };
}
