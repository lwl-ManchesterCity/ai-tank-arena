import { BOUNCE_EFFECT_TICKS, BULLET_RADIUS, TICK_RATE } from '../shared/constants';
import type { PublicState, TankState } from '../shared/types';

const TAU = Math.PI * 2;

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
}

function polygon(ctx: CanvasRenderingContext2D, points: Array<[number, number]>): void {
  ctx.beginPath();
  points.forEach(([x, y], index) => index === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y));
  ctx.closePath();
}

export class BattleRenderer {
  private readonly context: CanvasRenderingContext2D;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D is unavailable');
    this.context = context;
  }

  draw(state: PublicState): void {
    const ctx = this.context;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (this.canvas.width !== state.width * ratio || this.canvas.height !== state.height * ratio) {
      this.canvas.width = state.width * ratio;
      this.canvas.height = state.height * ratio;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, state.width, state.height);
    this.drawMap(state);
    this.drawStrategy(state);
    for (const obstacle of state.obstacles) this.drawObstacle(obstacle);
    this.drawBounceEffects(state);
    this.drawHitMarkers(state);
    for (const bullet of state.bullets) this.drawBullet(bullet);
    const orderedTanks = [...state.tanks].sort((a, b) => Number(a.alive) - Number(b.alive) || a.y - b.y);
    for (const tank of orderedTanks) this.drawTank(state, tank);
    this.drawExplosions(state);
  }

  private drawMap(state: PublicState): void {
    const ctx = this.context;
    ctx.fillStyle = '#e9e9eb';
    ctx.fillRect(0, 0, state.width, state.height);

    ctx.strokeStyle = '#242424';
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, state.width - 8, state.height - 8);
  }

  private drawObstacle(obstacle: PublicState['obstacles'][number]): void {
    const ctx = this.context;
    ctx.fillStyle = obstacle.kind === 'brick' ? '#9b6952' : '#242424';
    ctx.fillRect(obstacle.x, obstacle.y, obstacle.width, obstacle.height);
  }

  private drawStrategy(state: PublicState): void {
    if (!state.strategy) return;
    const ctx = this.context;
    const zone = state.strategy.controlZone;
    const holder = state.tanks.find((tank) => tank.id === zone.holderId);
    const color = zone.contested ? '#b67b2d' : holder?.color ?? '#677e9c';
    ctx.save();
    ctx.fillStyle = `${color}18`;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.arc(zone.x, zone.y, zone.radius, 0, TAU); ctx.fill(); ctx.stroke();
    ctx.setLineDash([]);
    if (zone.progressTicks > 0) {
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(zone.x, zone.y, zone.radius, -Math.PI / 2, -Math.PI / 2 + TAU * zone.progressTicks / zone.ticksPerPoint); ctx.stroke();
    }
    ctx.textAlign = 'center';
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.fillStyle = '#50617a';
    ctx.fillText(zone.contested ? '争夺中' : holder ? `${holder.name} 占领` : '控制区', zone.x, zone.y - zone.radius - 8);
    for (const pack of state.strategy.repairPacks) {
      ctx.strokeStyle = pack.available ? '#228568' : '#8fa39e';
      ctx.lineWidth = 1;
      ctx.setLineDash(pack.available ? [] : [3, 4]);
      ctx.beginPath(); ctx.arc(pack.x, pack.y, pack.radius, 0, TAU); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = pack.available ? '#e6f5ed' : '#e0e5e3';
      roundedRect(ctx, pack.x - 9, pack.y - 9, 18, 18, 4); ctx.fill(); ctx.stroke();
      ctx.fillStyle = pack.available ? '#228568' : '#8fa39e';
      ctx.fillRect(pack.x - 5, pack.y - 1.5, 10, 3);
      ctx.fillRect(pack.x - 1.5, pack.y - 5, 3, 10);
      if (!pack.available && pack.nextSpawnTick !== null) {
        ctx.font = '500 10px system-ui, sans-serif';
        ctx.fillText(`${Math.max(0, Math.ceil((pack.nextSpawnTick - state.tick) / TICK_RATE))}s`, pack.x, pack.y + pack.radius + 13);
      }
    }
    ctx.restore();
  }

  private drawBounceEffects(state: PublicState): void {
    const ctx = this.context;
    ctx.save();
    ctx.strokeStyle = '#b98037';
    ctx.lineWidth = 1.5;
    for (const effect of state.bounceEffects ?? []) {
      const age = state.tick - effect.tick;
      if (age < 0 || age > BOUNCE_EFFECT_TICKS) continue;
      ctx.globalAlpha = 0.75 * (1 - age / (BOUNCE_EFFECT_TICKS + 1));
      const size = 3 + age * 0.4;
      ctx.beginPath();
      if (effect.flipX) {
        ctx.moveTo(effect.x, effect.y - size); ctx.lineTo(effect.x, effect.y + size);
      }
      if (effect.flipY) {
        ctx.moveTo(effect.x - size, effect.y); ctx.lineTo(effect.x + size, effect.y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawBullet(bullet: PublicState['bullets'][number]): void {
    const ctx = this.context;
    ctx.save();
    const speed = Math.hypot(bullet.vx, bullet.vy);
    if (speed > 0) {
      ctx.strokeStyle = '#626770';
      ctx.lineWidth = 1.3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(bullet.x, bullet.y);
      ctx.lineTo(bullet.x + bullet.vx / speed * 6, bullet.y + bullet.vy / speed * 6);
      ctx.stroke();
    }
    ctx.fillStyle = '#292a2c';
    ctx.beginPath();
    ctx.arc(bullet.x, bullet.y, BULLET_RADIUS, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  private drawTank(state: PublicState, tank: TankState): void {
    const ctx = this.context;
    if (!tank.alive) {
      this.drawWreck(tank);
      return;
    }
    const fired = state.events.some((event) => event.type === 'shot' && state.tick - event.tick <= 1 && event.message.startsWith(tank.name));
    ctx.save();
    ctx.translate(tank.x, tank.y);
    ctx.rotate(tank.angle);

    // Simple top-down silhouette: square hull, round turret and short gun.
    const outline = this.shade(tank.color, -65);
    ctx.fillStyle = outline;
    ctx.fillRect(-14, -15, 26, 4);
    ctx.fillRect(-14, 11, 26, 4);
    ctx.fillRect(2, -3.5, 19, 7);
    ctx.fillStyle = this.shade(tank.color, -30);
    ctx.fillRect(3, -2, 17, 4);
    ctx.fillStyle = tank.color;
    ctx.fillRect(-13, -12, 26, 24);
    ctx.strokeStyle = outline;
    ctx.lineWidth = 2;
    ctx.strokeRect(-13, -12, 26, 24);
    ctx.fillStyle = this.shade(tank.color, -20);
    ctx.beginPath(); ctx.arc(0, 0, 7, 0, TAU); ctx.fill();
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    if (fired) {
      ctx.fillStyle = '#f6bd5a';
      polygon(ctx, [[21, -3], [28, 0], [21, 3]]); ctx.fill();
    }
    ctx.restore();
    this.drawTankLabel(tank);
  }

  private drawTankLabel(tank: TankState): void {
    const ctx = this.context;
    const label = tank.name.replace(' 测试算法', '');
    ctx.save();
    ctx.textAlign = 'center';
    ctx.font = '600 10px system-ui, -apple-system, "PingFang SC", sans-serif';
    ctx.fillStyle = tank.color;
    ctx.fillText(label, tank.x, tank.y - 25);

    ctx.fillStyle = '#ffffffd9';
    roundedRect(ctx, tank.x - 20, tank.y + 25, 40, 5, 2.5); ctx.fill();
    ctx.fillStyle = tank.hp > 1 ? tank.color : '#d65b55';
    roundedRect(ctx, tank.x - 19, tank.y + 26, 38 * (tank.hp / 3), 3, 1.5); ctx.fill();
    ctx.restore();
  }

  private drawWreck(tank: TankState): void {
    const ctx = this.context;
    ctx.save();
    ctx.translate(tank.x, tank.y);
    ctx.rotate(tank.angle);
    ctx.globalAlpha = 0.48;
    ctx.fillStyle = '#666d73';
    ctx.fillRect(-14, -15, 26, 4);
    ctx.fillRect(-14, 11, 26, 4);
    ctx.fillRect(2, -3, 19, 6);
    ctx.fillStyle = '#90979d';
    ctx.fillRect(-13, -12, 26, 24);
    ctx.strokeStyle = '#666d73';
    ctx.lineWidth = 2;
    ctx.strokeRect(-13, -12, 26, 24);
    ctx.fillStyle = '#747c82';
    ctx.beginPath(); ctx.arc(0, 0, 7, 0, TAU); ctx.fill();
    ctx.restore();
  }

  private drawHitMarkers(state: PublicState): void {
    const ctx = this.context;
    for (const event of state.events) {
      const age = state.tick - event.tick;
      if (event.type !== 'hit' || age < 0 || age > 6) continue;
      const tank = state.tanks.find((candidate) => event.message.endsWith(candidate.name));
      if (!tank) continue;
      ctx.save();
      ctx.globalAlpha = 0.65 * (1 - age / 6);
      ctx.strokeStyle = '#c45f4d';
      ctx.lineWidth = 1.5;
      const radius = 9 + age * 1.4;
      for (let index = 0; index < 4; index++) {
        const angle = index * Math.PI / 2 + Math.PI / 4;
        ctx.beginPath();
        ctx.moveTo(tank.x + Math.cos(angle) * radius, tank.y + Math.sin(angle) * radius);
        ctx.lineTo(tank.x + Math.cos(angle) * (radius + 6), tank.y + Math.sin(angle) * (radius + 6));
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawExplosions(state: PublicState): void {
    const ctx = this.context;
    for (const event of state.events) {
      const age = state.tick - event.tick;
      if (event.type !== 'kill' || age < 0 || age > 10) continue;
      const victim = state.tanks.find((tank) => event.message.endsWith(tank.name));
      if (!victim) continue;
      const progress = age / 10;
      ctx.save();
      ctx.globalAlpha = (1 - progress) * 0.8;
      if (age < 4) {
        const glow = ctx.createRadialGradient(victim.x, victim.y, 2, victim.x, victim.y, 22 + progress * 22);
        glow.addColorStop(0, '#fff4c9');
        glow.addColorStop(0.35, '#e8b265aa');
        glow.addColorStop(1, '#d59b5500');
        ctx.fillStyle = glow;
        ctx.beginPath(); ctx.arc(victim.x, victim.y, 22 + progress * 22, 0, TAU); ctx.fill();
      }
      ctx.strokeStyle = '#9ba2a8';
      ctx.lineWidth = 1.5 * (1 - progress);
      ctx.beginPath(); ctx.arc(victim.x, victim.y, 14 + progress * 35, 0, TAU); ctx.stroke();
      ctx.fillStyle = '#7f878e';
      for (let index = 0; index < 7; index++) {
        const angle = index * TAU / 7;
        const distance = 10 + progress * 38;
        ctx.fillRect(victim.x + Math.cos(angle) * distance - 1.5, victim.y + Math.sin(angle) * distance - 1.5, 3, 3);
      }
      ctx.restore();
    }
  }

  private shade(hex: string, amount: number): string {
    const value = Number.parseInt(hex.slice(1), 16);
    const r = Math.max(0, Math.min(255, (value >> 16) + amount));
    const g = Math.max(0, Math.min(255, ((value >> 8) & 0xff) + amount));
    const b = Math.max(0, Math.min(255, (value & 0xff) + amount));
    return `rgb(${r}, ${g}, ${b})`;
  }
}
