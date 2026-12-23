import { BOUNCE_EFFECT_TICKS, BULLET_RADIUS, FIRE_COOLDOWN, TANK_RADIUS, TICK_RATE } from '../shared/constants';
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

function hashSeed(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
  return hash;
}

interface TrackMotion {
  x: number;
  y: number;
  angle: number;
  leftPhase: number;
  rightPhase: number;
}

export class BattleRenderer {
  private readonly context: CanvasRenderingContext2D;
  private readonly trackMotion = new Map<string, TrackMotion>();
  showBulletTrails = true;
  showTacticalOverlay = false;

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

    // Subtle 2px screen shake (~130ms) on tank destruction for esports impact.
    let shakeX = 0;
    let shakeY = 0;
    for (let i = state.events.length - 1; i >= 0; i--) {
      const ev = state.events[i];
      const age = state.tick - ev.tick;
      if (age > 4) break;
      if (ev.type === 'kill' && age >= 0) {
        const mag = 2.2 * (1 - age / 4.5);
        const phase = (state.tick * 2.7 + ev.tick * 1.3);
        shakeX = Math.cos(phase) * mag;
        shakeY = Math.sin(phase * 1.4) * mag;
        break;
      }
    }
    ctx.save();
    if (shakeX !== 0 || shakeY !== 0) ctx.translate(shakeX, shakeY);
    this.drawMap(state);
    this.drawStrategy(state);
    for (const obstacle of state.obstacles) this.drawObstacleShadow(obstacle);
    for (const obstacle of state.obstacles) this.drawObstacle(obstacle);
    if (this.showTacticalOverlay) this.drawTacticalOverlay(state);
    this.drawBounceEffects(state);
    this.drawHitMarkers(state);
    const ownerColors = new Map(state.tanks.map((tank) => [tank.id, tank.color]));
    const aliveTanks = state.tanks.filter((tank) => tank.alive);
    for (const bullet of state.bullets) {
      const threat = this.showBulletTrails ? this.bulletThreat(bullet, aliveTanks) : 1;
      this.drawBullet(bullet, ownerColors.get(bullet.ownerId), threat);
    }
    const orderedTanks = [...state.tanks].sort((a, b) => Number(a.alive) - Number(b.alive) || a.y - b.y);
    for (const tank of orderedTanks) this.drawTank(state, tank);
    this.drawExplosions(state);
    this.drawFloatingTexts(state);
    ctx.restore();
  }

  private drawMap(state: PublicState): void {
    const ctx = this.context;
    ctx.fillStyle = '#e9e9eb';
    ctx.fillRect(0, 0, state.width, state.height);

    // Subtle tactical grid aligned to arena center for spatial depth without visual clutter.
    ctx.strokeStyle = 'rgba(36, 42, 54, 0.038)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 40; x < state.width; x += 40) {
      ctx.moveTo(x, 8);
      ctx.lineTo(x, state.height - 8);
    }
    for (let y = 40; y < state.height; y += 40) {
      ctx.moveTo(8, y);
      ctx.lineTo(state.width - 8, y);
    }
    ctx.stroke();

    ctx.strokeStyle = '#262930';
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, state.width - 8, state.height - 8);
  }

  private drawObstacleShadow(obstacle: PublicState['obstacles'][number]): void {
    const ctx = this.context;
    ctx.fillStyle = 'rgba(15, 23, 36, 0.13)';
    ctx.fillRect(obstacle.x + 2.2, obstacle.y + 2.6, obstacle.width, obstacle.height);
  }

  private drawObstacle(obstacle: PublicState['obstacles'][number]): void {
    const ctx = this.context;
    ctx.fillStyle = obstacle.kind === 'brick' ? '#9b6952' : '#262930';
    ctx.fillRect(obstacle.x, obstacle.y, obstacle.width, obstacle.height);
    // Subtle top-left bevel highlight matching the fixed top-left light source.
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(obstacle.x, obstacle.y, obstacle.width, Math.min(1.5, obstacle.height));
    ctx.fillRect(obstacle.x, obstacle.y, Math.min(1.5, obstacle.width), obstacle.height);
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

  private bulletThreat(bullet: PublicState['bullets'][number], aliveTanks: TankState[]): number {
    if (!aliveTanks.length) return 0;
    const speedSq = bullet.vx * bullet.vx + bullet.vy * bullet.vy;
    let maxThreat = 0;
    for (const tank of aliveTanks) {
      const rx = tank.x - bullet.x;
      const ry = tank.y - bullet.y;
      const dist = Math.hypot(rx, ry);
      // Close-range proximity threat.
      const nearThreat = dist < 115 ? Math.min(1, (115 - dist) / 65) : 0;
      let approachThreat = 0;
      if (speedSq > 1) {
        const t = Math.max(0, Math.min(0.65, (rx * bullet.vx + ry * bullet.vy) / speedSq));
        if (t > 0) {
          const minDist = Math.hypot(rx - bullet.vx * t, ry - bullet.vy * t);
          if (minDist < 72) {
            const distFactor = Math.min(1, (72 - minDist) / 42);
            const timeFactor = Math.min(1, (0.68 - t) / 0.45);
            approachThreat = distFactor * timeFactor;
          }
        }
      }
      const combined = Math.max(nearThreat, approachThreat);
      if (combined > maxThreat) maxThreat = combined;
      if (maxThreat >= 1) return 1;
    }
    return maxThreat;
  }

  private drawBullet(bullet: PublicState['bullets'][number], ownerColor?: string, threat = 1): void {
    const ctx = this.context;
    ctx.save();
    const speed = Math.hypot(bullet.vx, bullet.vy);

    if (this.showBulletTrails) {
      const alpha = 0.34 + threat * 0.66;
      const radius = BULLET_RADIUS * (0.8 + threat * 0.2);
      ctx.globalAlpha = alpha;

      if (speed > 0 && threat > 0.12 && ownerColor) {
        const ux = bullet.vx / speed;
        const uy = bullet.vy / speed;
        const tailLen = 8 + threat * 10;
        const tailX = bullet.x - ux * tailLen;
        const tailY = bullet.y - uy * tailLen;
        const grad = ctx.createLinearGradient(tailX, tailY, bullet.x, bullet.y);
        grad.addColorStop(0, `${ownerColor}00`);
        grad.addColorStop(1, `${ownerColor}cc`);
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.6 + threat * 1.1;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tailX, tailY);
        ctx.lineTo(bullet.x, bullet.y);
        ctx.stroke();

        // Short forward direction tick only for threatening bullets.
        ctx.strokeStyle = '#626770';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(bullet.x, bullet.y);
        ctx.lineTo(bullet.x + ux * (4 + threat * 2.5), bullet.y + uy * (4 + threat * 2.5));
        ctx.stroke();
      }

      // Subtle outer halo on imminent threats.
      if (threat > 0.7 && ownerColor) {
        ctx.fillStyle = `${ownerColor}38`;
        ctx.beginPath();
        ctx.arc(bullet.x, bullet.y, radius + 2.6, 0, TAU);
        ctx.fill();
      }

      ctx.fillStyle = threat > 0.25 ? '#262930' : '#646c78';
      ctx.beginPath();
      ctx.arc(bullet.x, bullet.y, radius, 0, TAU);
      ctx.fill();
      if (ownerColor && threat > 0.2) {
        ctx.strokeStyle = ownerColor;
        ctx.lineWidth = 1.1 + threat * 0.4;
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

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

  private updateTrackMotion(tank: TankState): TrackMotion {
    const prev = this.trackMotion.get(tank.id);
    if (!prev || Math.hypot(tank.x - prev.x, tank.y - prev.y) > 48) {
      const fresh: TrackMotion = { x: tank.x, y: tank.y, angle: tank.angle, leftPhase: 0, rightPhase: 0 };
      this.trackMotion.set(tank.id, fresh);
      return fresh;
    }
    const dx = tank.x - prev.x;
    const dy = tank.y - prev.y;
    const forward = dx * Math.cos(tank.angle) + dy * Math.sin(tank.angle);
    const dAngle = Math.atan2(Math.sin(tank.angle - prev.angle), Math.cos(tank.angle - prev.angle));
    const turnSpin = dAngle * 11;
    prev.leftPhase += forward + turnSpin;
    prev.rightPhase += forward - turnSpin;
    prev.x = tank.x;
    prev.y = tank.y;
    prev.angle = tank.angle;
    return prev;
  }

  private drawTank(state: PublicState, tank: TankState): void {
    const ctx = this.context;
    if (!tank.alive) {
      this.drawWreck(tank);
      return;
    }
    const motion = this.updateTrackMotion(tank);
    // Smooth barrel recoil immediately after firing based on remaining cooldown.
    const recoilWindow = 0.2;
    const sinceShot = FIRE_COOLDOWN - tank.cooldown;
    const recoil = tank.cooldown > 0 && sinceShot >= 0 && sinceShot < recoilWindow
      ? Math.pow(1 - sinceShot / recoilWindow, 1.6)
      : 0;
    const rx = -recoil * 3.2;

    let flash = 0;
    for (let i = state.events.length - 1; i >= 0; i--) {
      const event = state.events[i];
      const age = state.tick - event.tick;
      if (age > 2) break;
      if (event.type === 'shot' && age >= 0 && event.message.startsWith(tank.name)) {
        flash = Math.max(0, 1 - age * 0.42);
        break;
      }
    }

    // Fixed top-left light source ground shadow in world space.
    ctx.save();
    ctx.translate(tank.x + 2.2, tank.y + 2.8);
    ctx.rotate(tank.angle);
    ctx.fillStyle = 'rgba(15, 23, 36, 0.22)';
    roundedRect(ctx, -15.5, -15.5, 31, 31, 4.5);
    ctx.fill();
    roundedRect(ctx, 4 + rx, -2.6, 17, 5.2, 1.5);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.translate(tank.x, tank.y);
    ctx.rotate(tank.angle);

    const dark = this.shade(tank.color, -78);
    const midDark = this.shade(tank.color, -34);
    const light = this.mix(tank.color, 255, 255, 255, 0.34);
    const specular = this.mix(tank.color, 255, 255, 255, 0.62);

    // Animated tracks (left = -y, right = +y in local space).
    const tracks: Array<{ y: number; phase: number }> = [
      { y: -15.2, phase: motion.leftPhase },
      { y: 10.2, phase: motion.rightPhase },
    ];
    for (const track of tracks) {
      ctx.fillStyle = '#2a2f38';
      roundedRect(ctx, -15, track.y, 30, 5, 1.8);
      ctx.fill();
      ctx.strokeStyle = '#181c22';
      ctx.lineWidth = 0.8;
      ctx.stroke();

      ctx.save();
      roundedRect(ctx, -14.5, track.y + 0.5, 29, 4, 1.4);
      ctx.clip();
      ctx.fillStyle = '#48505e';
      const spacing = 4.2;
      const offset = ((track.phase % spacing) + spacing) % spacing;
      for (let x = -18 + offset; x < 18; x += spacing) {
        ctx.fillRect(x, track.y + 0.6, 1.8, 3.8);
      }
      ctx.restore();
    }

    // Sculpted beveled armored hull.
    polygon(ctx, [
      [-13.5, -11.4], [10.5, -11.4], [14.6, -7.8], [14.6, 7.8],
      [10.5, 11.4], [-13.5, 11.4], [-15.2, 8.2], [-15.2, -8.2],
    ]);
    const hullGrad = ctx.createLinearGradient(-12, -12, 12, 12);
    hullGrad.addColorStop(0, light);
    hullGrad.addColorStop(0.45, tank.color);
    hullGrad.addColorStop(1, midDark);
    ctx.fillStyle = hullGrad;
    ctx.fill();
    ctx.strokeStyle = dark;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Inner upper deck highlight bevel.
    polygon(ctx, [
      [-12, -9.2], [9.2, -9.2], [12.4, -6.2], [12.4, 6.2],
      [9.2, 9.2], [-12, 9.2], [-13.2, 6.8], [-13.2, -6.8],
    ]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.lineWidth = 0.85;
    ctx.stroke();

    // Rear engine deck & cooling louvers.
    ctx.fillStyle = 'rgba(18, 24, 36, 0.22)';
    roundedRect(ctx, -12.6, -6.8, 5.2, 13.6, 1.2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(15, 20, 30, 0.45)';
    ctx.lineWidth = 0.9;
    for (let gy = -5; gy <= 5; gy += 2.5) {
      ctx.beginPath();
      ctx.moveTo(-11.8, gy);
      ctx.lineTo(-8.2, gy);
      ctx.stroke();
    }

    // Front sloped glacis & subtle headlights.
    ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
    polygon(ctx, [[9.8, -8.8], [13.5, -6.4], [13.5, 6.4], [9.8, 8.8]]);
    ctx.fill();
    ctx.fillStyle = '#fff9db';
    ctx.beginPath();
    ctx.arc(12.8, -6.2, 1.15, 0, TAU);
    ctx.arc(12.8, 6.2, 1.15, 0, TAU);
    ctx.fill();

    // Turret drop shadow on hull.
    ctx.fillStyle = 'rgba(15, 23, 36, 0.24)';
    ctx.beginPath();
    ctx.ellipse(0.8, 1.2, 9.5, 8.2, 0, 0, TAU);
    ctx.fill();

    // Metallic cylinder gun barrel with recoil.
    const barGrad = ctx.createLinearGradient(0, -2.5, 0, 2.5);
    barGrad.addColorStop(0, this.shade(tank.color, -15));
    barGrad.addColorStop(0.35, specular);
    barGrad.addColorStop(0.7, midDark);
    barGrad.addColorStop(1, dark);
    ctx.fillStyle = barGrad;
    roundedRect(ctx, 5 + rx, -2.1, 14.5, 4.2, 1);
    ctx.fill();
    ctx.strokeStyle = dark;
    ctx.lineWidth = 0.85;
    ctx.stroke();

    // Muzzle brake.
    ctx.fillStyle = '#2d333d';
    roundedRect(ctx, 18.2 + rx, -2.9, 3.6, 5.8, 0.9);
    ctx.fill();
    ctx.strokeStyle = '#181c22';
    ctx.lineWidth = 0.7;
    ctx.stroke();

    // Gun mantlet.
    ctx.fillStyle = midDark;
    roundedRect(ctx, 5.5 + rx * 0.3, -4.1, 3.6, 8.2, 1.2);
    ctx.fill();
    ctx.strokeStyle = dark;
    ctx.lineWidth = 0.85;
    ctx.stroke();

    // Modern sculpted turret.
    polygon(ctx, [
      [-8.2, -5.8], [4.2, -6.8], [7.8, -3.8], [7.8, 3.8],
      [4.2, 6.8], [-8.2, 5.8], [-9.8, 3.2], [-9.8, -3.2],
    ]);
    const turretGrad = ctx.createRadialGradient(-2.5, -2.5, 1, 0, 0, 11);
    turretGrad.addColorStop(0, specular);
    turretGrad.addColorStop(0.45, tank.color);
    turretGrad.addColorStop(1, midDark);
    ctx.fillStyle = turretGrad;
    ctx.fill();
    ctx.strokeStyle = dark;
    ctx.lineWidth = 1.15;
    ctx.stroke();

    // Commander cupola hatch.
    ctx.fillStyle = light;
    ctx.beginPath();
    ctx.arc(-2.4, -1.6, 2.9, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = dark;
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
    ctx.beginPath();
    ctx.arc(-3.1, -2.3, 0.9, 0, TAU);
    ctx.fill();

    // Turret rear bustle recess.
    ctx.fillStyle = 'rgba(20, 26, 38, 0.28)';
    roundedRect(ctx, -8.8, -3.6, 2.4, 7.2, 0.7);
    ctx.fill();

    // Multi-layered muzzle flash.
    if (flash > 0.05) {
      const fx = 22 + rx;
      ctx.save();
      ctx.globalAlpha = flash;
      const glow = ctx.createRadialGradient(fx + 3, 0, 0.5, fx + 3, 0, 8.5);
      glow.addColorStop(0, '#ffffff');
      glow.addColorStop(0.4, '#ffd262');
      glow.addColorStop(1, 'rgba(255, 140, 40, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(fx + 3, 0, 8.5, 0, TAU);
      ctx.fill();
      polygon(ctx, [[fx, -2.6], [fx + 10.5 * flash, 0], [fx, 2.6]]);
      ctx.fillStyle = '#fff5cc';
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
    this.drawTankLabel(state, tank);
  }

  private drawTankLabel(state: PublicState, tank: TankState): void {
    const ctx = this.context;
    const label = tank.name.replace(' 测试算法', '');
    let hitFlash = false;
    for (let i = state.events.length - 1; i >= 0; i--) {
      const event = state.events[i];
      const age = state.tick - event.tick;
      if (age > 5) break;
      if (event.type === 'hit' && age >= 0 && event.message.endsWith(`命中 ${tank.name}`)) {
        hitFlash = true;
        break;
      }
    }
    ctx.save();
    ctx.textAlign = 'center';
    ctx.font = '600 10px system-ui, -apple-system, "PingFang SC", sans-serif';
    ctx.fillStyle = tank.color;
    ctx.fillText(label, tank.x, tank.y - 25);

    ctx.fillStyle = hitFlash ? '#fee2e2' : '#ffffffd9';
    roundedRect(ctx, tank.x - 20, tank.y + 25, 40, 5, 2.5); ctx.fill();
    if (hitFlash) {
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
    ctx.fillStyle = hitFlash ? '#ef4444' : tank.hp > 1 ? tank.color : '#d65b55';
    roundedRect(ctx, tank.x - 19, tank.y + 26, 38 * (tank.hp / 3), 3, 1.5); ctx.fill();
    ctx.restore();
  }

  private drawWreck(tank: TankState): void {
    const ctx = this.context;
    const tilt = ((hashSeed(tank.id) % 7) - 3) * 0.16 || 0.42;

    // Ground shadow.
    ctx.save();
    ctx.translate(tank.x + 2, tank.y + 2.4);
    ctx.rotate(tank.angle);
    ctx.fillStyle = 'rgba(15, 23, 36, 0.16)';
    roundedRect(ctx, -15.5, -15.5, 31, 31, 4.5);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.translate(tank.x, tank.y);
    ctx.rotate(tank.angle);

    // Scorch mark underneath the wreck.
    const scorch = ctx.createRadialGradient(0, 0, 2, 0, 0, 17);
    scorch.addColorStop(0, 'rgba(20, 22, 26, 0.42)');
    scorch.addColorStop(1, 'rgba(20, 22, 26, 0)');
    ctx.fillStyle = scorch;
    ctx.beginPath();
    ctx.arc(0, 0, 17, 0, TAU);
    ctx.fill();

    // Charred tracks.
    ctx.fillStyle = '#383d45';
    roundedRect(ctx, -15, -15.2, 30, 5, 2); ctx.fill();
    roundedRect(ctx, -15, 10.2, 30, 5, 2); ctx.fill();

    // Charred beveled hull.
    polygon(ctx, [
      [-14, -11], [11, -11], [14.5, -7.5], [14.5, 7.5],
      [11, 11], [-14, 11], [-15.2, 8], [-15.2, -8],
    ]);
    ctx.fillStyle = '#6d747e';
    ctx.fill();
    ctx.strokeStyle = '#3d434c';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Blast crater & soot.
    ctx.fillStyle = 'rgba(25, 28, 33, 0.55)';
    ctx.beginPath();
    ctx.arc(-2, 1, 6.5, 0, TAU);
    ctx.fill();

    // Displaced damaged turret.
    ctx.save();
    ctx.translate(1.5, -1.2);
    ctx.rotate(tilt);
    ctx.fillStyle = '#484e57';
    roundedRect(ctx, 4, -1.8, 13, 3.6, 1); ctx.fill();
    polygon(ctx, [
      [-7, -6], [5, -6.5], [8, -3.5], [8, 3.5],
      [5, 6.5], [-7, 6], [-9, 3.5], [-9, -3.5],
    ]);
    ctx.fillStyle = '#5a616b';
    ctx.fill();
    ctx.strokeStyle = '#31363d';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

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

  private drawFloatingTexts(state: PublicState): void {
    const ctx = this.context;
    const lifetime = 26;
    for (const event of state.events) {
      const age = state.tick - event.tick;
      if (age < 0 || age > lifetime) continue;
      let text = '';
      let color = '#111827';
      let target: TankState | undefined;

      if (event.type === 'repair') {
        target = state.tanks.find((tank) => event.message.startsWith(tank.name));
        text = '+1 HP';
        color = '#059669';
      } else if (event.type === 'control') {
        target = state.tanks.find((tank) => event.message.startsWith(tank.name));
        text = '+1 分';
        color = '#d97706';
      } else if (event.type === 'hit') {
        target = state.tanks.find((tank) => event.message === `${tank.name} 命中 ${tank.name}`);
        if (target) {
          text = '自伤';
          color = '#dc2626';
        }
      }
      if (!target || !text) continue;

      const progress = age / lifetime;
      const y = target.y - 34 - progress * 20;
      ctx.save();
      ctx.globalAlpha = 1 - progress * progress;
      ctx.textAlign = 'center';
      ctx.font = '700 11px system-ui, -apple-system, "PingFang SC", sans-serif';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.strokeText(text, target.x, y);
      ctx.fillStyle = color;
      ctx.fillText(text, target.x, y);
      ctx.restore();
    }
  }

  private traceAimRay(state: PublicState, shooter: TankState, maxBounces = 2, maxDistance = 540): {
    points: Array<{ x: number; y: number; bounce?: boolean }>;
    lockedEnemy?: TankState;
    bouncesBeforeHit: number;
  } {
    let x = shooter.x + Math.cos(shooter.angle) * (TANK_RADIUS + BULLET_RADIUS + 0.5);
    let y = shooter.y + Math.sin(shooter.angle) * (TANK_RADIUS + BULLET_RADIUS + 0.5);
    let dx = Math.cos(shooter.angle);
    let dy = Math.sin(shooter.angle);
    const points: Array<{ x: number; y: number; bounce?: boolean }> = [{ x, y }];
    let remaining = maxDistance;
    let bounces = 0;

    for (let step = 0; step <= maxBounces && remaining > 1; step++) {
      let bestDist = remaining;
      let flipX = false;
      let flipY = false;
      let hitEnemy: TankState | undefined;

      const checkBoundary = (d: number, xAxis: boolean) => {
        if (d < 0.01 || d > bestDist + 1e-6) return;
        if (d < bestDist - 1e-6) { bestDist = d; flipX = false; flipY = false; hitEnemy = undefined; }
        if (xAxis) flipX = true; else flipY = true;
      };
      if (dx > 1e-6) checkBoundary((state.width - BULLET_RADIUS - x) / dx, true);
      if (dx < -1e-6) checkBoundary((BULLET_RADIUS - x) / dx, true);
      if (dy > 1e-6) checkBoundary((state.height - BULLET_RADIUS - y) / dy, false);
      if (dy < -1e-6) checkBoundary((BULLET_RADIUS - y) / dy, false);

      for (const wall of state.obstacles) {
        const rx = wall.x - BULLET_RADIUS;
        const ry = wall.y - BULLET_RADIUS;
        const rw = wall.width + 2 * BULLET_RADIUS;
        const rh = wall.height + 2 * BULLET_RADIUS;
        if ((Math.abs(dx) < 1e-9 && (x < rx || x > rx + rw)) || (Math.abs(dy) < 1e-9 && (y < ry || y > ry + rh))) continue;
        const tx1 = Math.abs(dx) < 1e-9 ? -Infinity : (rx - x) / dx;
        const tx2 = Math.abs(dx) < 1e-9 ? Infinity : (rx + rw - x) / dx;
        const ty1 = Math.abs(dy) < 1e-9 ? -Infinity : (ry - y) / dy;
        const ty2 = Math.abs(dy) < 1e-9 ? Infinity : (ry + rh - y) / dy;
        const tx = Math.min(tx1, tx2);
        const ty = Math.min(ty1, ty2);
        const entry = Math.max(tx, ty);
        const exit = Math.min(Math.max(tx1, tx2), Math.max(ty1, ty2));
        if (entry < 0.01 || entry > exit || entry > bestDist || exit < 0) continue;
        bestDist = entry;
        hitEnemy = undefined;
        flipX = tx >= ty - 1e-6;
        flipY = ty >= tx - 1e-6;
      }

      for (const tank of state.tanks) {
        if (!tank.alive || tank.id === shooter.id) continue;
        const ox = x - tank.x;
        const oy = y - tank.y;
        const b = 2 * (ox * dx + oy * dy);
        const c = ox * ox + oy * oy - (TANK_RADIUS + BULLET_RADIUS) ** 2;
        const disc = b * b - 4 * c;
        if (disc < 0) continue;
        const d = (-b - Math.sqrt(disc)) / 2;
        if (d > 0.01 && d < bestDist) {
          bestDist = d;
          hitEnemy = tank;
          flipX = false;
          flipY = false;
        }
      }

      x += dx * bestDist;
      y += dy * bestDist;
      remaining -= bestDist;

      if (hitEnemy) {
        points.push({ x, y });
        return { points, lockedEnemy: hitEnemy, bouncesBeforeHit: bounces };
      }
      if (!flipX && !flipY) {
        points.push({ x, y });
        break;
      }
      points.push({ x, y, bounce: true });
      if (flipX) dx = -dx;
      if (flipY) dy = -dy;
      bounces++;
      x += Math.sign(dx) * 0.05;
      y += Math.sign(dy) * 0.05;
    }

    return { points, bouncesBeforeHit: bounces };
  }

  private drawTacticalOverlay(state: PublicState): void {
    const ctx = this.context;
    const aliveTanks = state.tanks.filter((tank) => tank.alive);

    // 1. Muzzle ricochet prediction rays for each living tank.
    for (const tank of aliveTanks) {
      const trace = this.traceAimRay(state, tank, 2, 520);
      if (trace.points.length < 2) continue;
      const locked = Boolean(trace.lockedEnemy);
      ctx.save();
      ctx.strokeStyle = tank.color;
      ctx.globalAlpha = locked ? 0.68 : 0.24;
      ctx.lineWidth = locked ? 1.5 : 1;
      ctx.setLineDash(locked ? [6, 4] : [4, 5]);
      ctx.beginPath();
      trace.points.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
      ctx.stroke();
      ctx.setLineDash([]);

      // Highlight bounce nodes when a ricochet shot is lined up.
      if (locked) {
        for (const pt of trace.points) {
          if (!pt.bounce) continue;
          ctx.fillStyle = tank.color;
          ctx.globalAlpha = 0.85;
          ctx.save();
          ctx.translate(pt.x, pt.y);
          ctx.rotate(Math.PI / 4);
          ctx.fillRect(-3, -3, 6, 6);
          ctx.restore();
        }
        // Target reticle on locked enemy.
        const target = trace.lockedEnemy!;
        ctx.strokeStyle = tank.color;
        ctx.globalAlpha = 0.78;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(target.x, target.y, TANK_RADIUS + 5, 0, TAU);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2. Imminent bullet collision warning lines (< 0.48s impact).
    for (const bullet of state.bullets) {
      const speedSq = bullet.vx * bullet.vx + bullet.vy * bullet.vy;
      if (speedSq < 1) continue;
      for (const tank of aliveTanks) {
        const rx = tank.x - bullet.x;
        const ry = tank.y - bullet.y;
        const t = (rx * bullet.vx + ry * bullet.vy) / speedSq;
        if (t <= 0 || t > 0.48) continue;
        const ix = bullet.x + bullet.vx * t;
        const iy = bullet.y + bullet.vy * t;
        const minDist = Math.hypot(tank.x - ix, tank.y - iy);
        if (minDist > TANK_RADIUS + BULLET_RADIUS + 5) continue;
        // Skip if an obstacle blocks the straight segment between bullet and impact point.
        let blocked = false;
        for (const wall of state.obstacles) {
          const midX = (bullet.x + ix) / 2;
          const midY = (bullet.y + iy) / 2;
          if (midX >= wall.x - 3 && midX <= wall.x + wall.width + 3 && midY >= wall.y - 3 && midY <= wall.y + wall.height + 3) {
            blocked = true;
            break;
          }
        }
        if (blocked) continue;
        ctx.save();
        ctx.strokeStyle = 'rgba(220, 38, 38, 0.55)';
        ctx.lineWidth = 1.15;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(bullet.x, bullet.y);
        ctx.lineTo(ix, iy);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.strokeStyle = 'rgba(220, 38, 38, 0.72)';
        ctx.beginPath();
        ctx.arc(ix, iy, 4.5, 0, TAU);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  private shade(hex: string, amount: number): string {
    const value = Number.parseInt(hex.slice(1), 16);
    const r = Math.max(0, Math.min(255, (value >> 16) + amount));
    const g = Math.max(0, Math.min(255, ((value >> 8) & 0xff) + amount));
    const b = Math.max(0, Math.min(255, (value & 0xff) + amount));
    return `rgb(${r}, ${g}, ${b})`;
  }

  private mix(hex: string, tr: number, tg: number, tb: number, ratio: number): string {
    const value = Number.parseInt(hex.slice(1), 16);
    const r = Math.round((value >> 16) + (tr - (value >> 16)) * ratio);
    const g = Math.round(((value >> 8) & 0xff) + (tg - ((value >> 8) & 0xff)) * ratio);
    const b = Math.round((value & 0xff) + (tb - (value & 0xff)) * ratio);
    return `rgb(${r}, ${g}, ${b})`;
  }
}
