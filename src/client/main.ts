import { version } from '../../package.json';
import { interpolateState } from './interpolation';
import './style.css';
import type { ClientCommand, PublicState, Ruleset, ServerMessage, TankState } from '../shared/types';
import { TICK_RATE } from '../shared/constants';
import { BattleRenderer } from './renderer';

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('Missing #app');
app.innerHTML = `
  <div class="app-shell">
    <aside class="sidebar">
      <a class="brand" href="#arena" aria-label="坦克算法竞技场首页">
        <span class="brand-mark"><span></span></span>
        <span class="brand-copy"><strong>TANK ARENA</strong><small>算法对战平台</small></span>
      </a>
      <nav class="main-nav" aria-label="主导航">
        <a class="nav-item active" href="#arena"><span class="nav-icon">⌖</span><span>对战竞技场</span><em>LIVE</em></a>
        <a class="nav-item" href="#algorithms"><span class="nav-icon">▦</span><span>参赛算法</span></a>
        <a class="nav-item" href="#results"><span class="nav-icon">◷</span><span>比赛记录</span></a>
      </nav>
      <div class="sidebar-section">
        <div class="sidebar-label">参赛模型 <span id="selected-count">4 / 4</span></div>
        <div class="model-list" id="model-list"></div>
      </div>
      <div class="sidebar-note">
        <span class="note-icon">◇</span>
        <strong>本地离线运行</strong>
        <p>算法在独立 Worker 中执行，对战期间零模型请求。</p>
      </div>
      <div class="sidebar-footer"><span class="dot"></span> 引擎在线 <small>v${version}</small></div>
    </aside>

    <div class="workspace">
      <header class="topbar">
        <div>
          <div class="breadcrumb">工作台 <span>/</span> <strong>对战竞技场</strong></div>
          <h1>模型算法竞技场</h1>
        </div>
        <div class="topbar-meta">
          <span class="offline-pill"><i></i> 本地对战</span>
          <span class="seed-label">SEED <strong id="top-seed">20261203</strong></span>
          <span class="connection"><span id="connection" class="dot"></span><span id="connection-text">连接中</span></span>
        </div>
      </header>

      <main class="content">
        <section class="battle-card panel" id="arena">
          <div class="panel-heading">
            <div class="heading-copy"><span class="eyebrow">BATTLE FIELD</span><h2 id="battle-title">四模型实时混战</h2></div>
            <div class="heading-actions"><span id="phase" class="status-badge idle">等待开始</span><span class="tick-badge">TICK <strong id="tick">0</strong></span></div>
          </div>

          <div class="player-strip" id="scoreboard"></div>

          <div class="stage-toolbar">
            <div class="toolbar-actions">
              <button id="start" class="primary"><span>▶</span> 开始对战</button>
              <button id="pause" class="secondary"><span>Ⅱ</span> 暂停</button>
              <button id="resume" class="secondary"><span>▷</span> 继续</button>
              <button id="reset" class="icon-button" title="重置比赛" aria-label="重置比赛">↻</button>
            </div>
            <div class="stage-caption"><span class="caption-line"></span> SECTOR 07 <span class="caption-dim">/ 960 × 640</span></div>
          </div>

          <div class="canvas-wrap">
            <canvas id="battle" aria-label="坦克对战战场"></canvas>
          </div>
          <div class="strategy-info" id="strategy-info" hidden></div>
          <div class="match-info">
            <div><span>比赛时间</span><strong id="time">00:00 <small>/ 01:30</small></strong></div>
            <div><span>存活单位</span><strong id="alive">4 <small>/ 4</small></strong></div>
            <div><span>当前领先</span><strong id="leader">—</strong></div>
            <div class="progress-track"><span id="match-progress"></span></div>
          </div>
        </section>

        <aside class="right-rail">
          <section class="panel settings-card">
            <div class="rail-heading"><h3>比赛配置</h3><span>CONFIG</span></div>
            <label class="field"><span>对战模式</span><select id="mode"><option value="ffa">四车自由混战</option><option value="duel">所选前两名 1v1</option></select></label>
            <label class="field"><span>玩法规则</span><select id="ruleset"><option value="standard">标准对战</option><option value="strategy">战略对战 · 控制区与修复包</option></select></label>
            <div class="field-row">
              <label class="field"><span>随机种子</span><input id="seed" type="number" placeholder="留空随机生成" min="0" max="4294967295" step="1" /></label>
              <label class="field"><span>播放速度</span><select id="speed"><option value="1">1× 实时</option><option value="2">2× 快速</option><option value="4">4× 极速</option></select></label>
            </div>
            <p class="field-hint">留空每场随机；输入种子可复现比赛</p>
          </section>

          <section class="panel ranking-card">
            <div class="rail-heading"><h3>实时排名</h3><span id="alive-pill">4 ALIVE</span></div>
            <div id="leaderboard" class="leaderboard"></div>
          </section>

          <section class="panel feed-card">
            <div class="rail-heading"><h3>战斗记录</h3><span class="live-text"><i></i> LIVE</span></div>
            <div id="events" class="events"><p class="empty">等待战斗开始</p></div>
          </section>

          <details class="panel diagnostics-card">
            <summary><span>算法诊断</span><span id="diagnostic-count" class="diagnostic-count">0</span></summary>
            <div id="diagnostics" class="diagnostics"><p class="empty">暂无异常</p></div>
          </details>
        </aside>

        <section class="panel results-card" id="results">
          <div class="panel-heading compact"><div class="heading-copy"><span class="eyebrow">MATCH REPORT</span><h2>赛后统计</h2></div><span id="result-state" class="result-state">尚未产生比赛结果</span></div>
          <div id="results-content"><div class="results-empty"><span>◷</span><p>完成一场对战后，这里将展示伤害、击杀、命中率和算法稳定性。</p></div></div>
        </section>

        <section class="panel algorithms-card" id="algorithms">
          <div class="panel-heading compact"><div class="heading-copy"><span class="eyebrow">ALGORITHMS</span><h2>参赛算法</h2></div><span class="result-state">选择参赛模型</span></div>
          <div class="algorithm-grid" id="algorithm-grid"></div>
        </section>
      </main>
      <footer class="workspace-footer"><span>TANK ARENA · 本地算法对战系统</span><span>无网络请求 · 无实时模型决策</span></footer>
    </div>
  </div>`;

const canvas = document.querySelector<HTMLCanvasElement>('#battle')!;
const renderer = new BattleRenderer(canvas);
const connection = document.querySelector<HTMLSpanElement>('#connection')!;
const connectionText = document.querySelector<HTMLSpanElement>('#connection-text')!;
let latestState: PublicState | null = null;
let socket: WebSocket;
let selectedIds = ['deepseek', 'gpt', 'grok', 'qwen'];

function renderModels(state: PublicState): void {
  const models = state.availableBots;
  if (!models) return;
  document.querySelector('#selected-count')!.textContent = `${selectedIds.length} / 4`;
  document.querySelector('#model-list')!.innerHTML = models.map((bot) => `<button type="button" class="model-item ${selectedIds.includes(bot.id) ? 'selected' : ''}" data-model="${bot.id}" ${bot.available ? '' : 'disabled'} aria-pressed="${selectedIds.includes(bot.id)}"><i style="--model:${bot.color}"></i><span>${bot.name}</span><small>${bot.available ? (selectedIds.includes(bot.id) ? '已选' : '选择') : '待接入'}</small></button>`).join('');
  document.querySelector('#algorithm-grid')!.innerHTML = models.map((bot) => `<article><i style="--model:${bot.color}"></i><div><strong>${bot.name}</strong></div><span>${bot.available ? (selectedIds.includes(bot.id) ? '已选择' : '可选择') : '待接入'}</span></article>`).join('');
}

document.querySelector('#model-list')!.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-model]');
  if (!button || button.disabled || !latestState) return;
  const id = button.dataset.model!;
  if (selectedIds.includes(id)) selectedIds = selectedIds.filter((item) => item !== id);
  else if (selectedIds.length < 4) selectedIds = [...selectedIds, id];
  else { connectionText.textContent = '请先取消一名，再选择'; return; }
  renderModels(latestState);
});
let previousState: PublicState | null = null;
let receivedAt = 0;
let animationFrame: number | null = null;
let lastPanelUpdate = 0;

function renderFrame(now: number): void {
  animationFrame = null;
  if (!latestState) return;
  const duration = 1000 / (30 * Math.max(1, latestState.speed));
  const progress = Math.min(1, (now - receivedAt) / duration);
  renderer.draw(previousState ? interpolateState(previousState, latestState, progress) : latestState);
  if (latestState.status === 'running' && progress < 1) animationFrame = requestAnimationFrame(renderFrame);
}

function send(command: ClientCommand): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(command));
}

function connect(): void {
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  socket = new WebSocket(`${protocol}://${location.host}/ws`);
  socket.onopen = () => {
    connection.classList.add('online');
    connectionText.textContent = '已连接';
  };
  socket.onclose = () => {
    connection.classList.remove('online');
    connectionText.textContent = '重连中';
    setTimeout(connect, 1000);
  };
  socket.onerror = () => socket.close();
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data) as ServerMessage;
    if (message.type === 'state') {
      const old = latestState;
      previousState = old;
      latestState = message.state;
      if (!old || JSON.stringify(old.availableBots) !== JSON.stringify(message.state.availableBots)) renderModels(message.state);
      receivedAt = performance.now();
      if (animationFrame === null) animationFrame = requestAnimationFrame(renderFrame);
      // Scoreboards and event lists do not need to rebuild on every simulation tick.
      if (!old || old.status !== message.state.status || message.state.tick <= old.tick || receivedAt - lastPanelUpdate >= 100) {
        updateState(message.state);
        lastPanelUpdate = receivedAt;
      }
    } else if (message.type === 'results') {
      showResults(message.results[0]);
    } else if (message.type === 'error') {
      connectionText.textContent = message.message;
    }
  };
}

function formatTime(seconds: number): string {
  const value = Math.floor(seconds);
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

function shortName(name: string): string {
  return name.replace(' 测试算法', '');
}

function tankCard(tank: TankState): string {
  const stats = latestState?.stats[tank.id];
  return `<article class="player-card ${tank.alive ? '' : 'destroyed'}">
    <div class="player-top"><span class="tank-avatar" style="--model:${tank.color}"><i></i></span><div class="player-name"><strong>${shortName(tank.name)}</strong><span>${tank.alive ? '作战中' : '已击毁'}</span></div><b>${tank.hp}<small>/3</small></b></div>
    <div class="hp-pips">${[1, 2, 3].map((hp) => `<i class="${tank.hp >= hp ? 'filled' : ''}" style="--model:${tank.color}"></i>`).join('')}</div>
    <div class="player-stats"><span>伤害 <b>${stats?.damage ?? 0}</b></span><span>击杀 <b>${stats?.kills ?? 0}</b></span></div>
    ${latestState?.strategy ? `<div class="player-stats strategy-stats"><span>控制 <b>${stats?.controlPoints ?? 0}</b></span><span>修复 <b>${stats?.repairsCollected ?? 0}</b></span></div>` : ''}
  </article>`;
}

function updateStrategyInfo(state: PublicState): void {
  const panel = document.querySelector<HTMLDivElement>('#strategy-info')!;
  panel.hidden = !state.strategy;
  if (!state.strategy) { panel.innerHTML = ''; return; }
  const zone = state.strategy.controlZone;
  const holder = state.tanks.find((tank) => tank.id === zone.holderId);
  const progress = Math.round(zone.progressTicks / zone.ticksPerPoint * 100);
  const zoneStatus = zone.contested ? '争夺中' : holder ? `${holder.name} · ${progress}%` : '无人占领';
  panel.innerHTML = `<span class="strategy-zone"><i></i> 控制区 <b>${zoneStatus}</b></span>
    ${state.strategy.repairPacks.map((pack) => `<span class="strategy-repair"><i>+</i> ${pack.id === 'west' ? '西侧' : '东侧'}修复包 <b>${pack.available ? '可拾取' : pack.nextSpawnTick === null ? '已耗尽' : `${Math.max(0, Math.ceil((pack.nextSpawnTick - state.tick) / TICK_RATE))}秒`}</b></span>`).join('')}
    <span class="strategy-rule">独占 3 秒 +1 分 · 修复 +1 HP · 到时先比生命和对敌伤害，再比控制积分</span>`;
}

function updateState(state: PublicState): void {
  document.querySelector('#scoreboard')!.innerHTML = state.tanks.map(tankCard).join('');
  document.querySelector('#tick')!.textContent = String(state.tick);
  document.querySelector('#time')!.innerHTML = `${formatTime(state.elapsed)} <small>/ ${formatTime(state.duration)}</small>`;
  document.querySelector('#alive')!.innerHTML = `${state.tanks.filter((tank) => tank.alive).length} <small>/ ${state.tanks.length}</small>`;
  document.querySelector('#alive-pill')!.textContent = `${state.tanks.filter((tank) => tank.alive).length} ALIVE`;
  document.querySelector<HTMLSpanElement>('#match-progress')!.style.width = `${Math.min(100, state.elapsed / state.duration * 100)}%`;
  document.querySelector('#top-seed')!.textContent = String(state.seed);
  document.querySelector<HTMLSelectElement>('#mode')!.value = state.mode;
  document.querySelector<HTMLSelectElement>('#ruleset')!.value = state.ruleset ?? 'standard';
  document.querySelector<HTMLSelectElement>('#speed')!.value = String(state.speed);
  document.querySelector('#battle-title')!.textContent = state.mode === 'duel' ? `${state.tanks.map((tank) => tank.name).join(' vs ')} 单挑` : '四模型实时混战';
  const phase = document.querySelector('#phase')!;
  phase.textContent = { idle: '等待开始', running: '战斗中', paused: '已暂停', finished: '比赛结束' }[state.status];
  phase.className = `status-badge ${state.status}`;

  updateStrategyInfo(state);
  const ranked = [...state.tanks].sort((a, b) => Number(b.alive) - Number(a.alive) || b.hp - a.hp || state.stats[b.id].damage - state.stats[a.id].damage || (state.stats[b.id].controlPoints ?? 0) - (state.stats[a.id].controlPoints ?? 0) || state.stats[b.id].kills - state.stats[a.id].kills);
  document.querySelector('#leader')!.textContent = ranked[0] ? shortName(ranked[0].name) : '—';
  document.querySelector('#leaderboard')!.innerHTML = ranked.map((tank, index) => `<div class="rank-row ${tank.alive ? '' : 'out'}"><span class="rank-number">${String(index + 1).padStart(2, '0')}</span><i style="--model:${tank.color}"></i><div><strong>${shortName(tank.name)}</strong><small>${tank.alive ? `${tank.hp} HP` : '已击毁'} · ${state.stats[tank.id].damage} 伤害</small></div><b>${state.stats[tank.id].kills}<small> 击杀</small></b></div>`).join('');

  const events = state.events.filter((event) => event.type !== 'shot').slice(-10).reverse();
  document.querySelector('#events')!.innerHTML = events.length
    ? events.map((event) => `<p class="${event.type}"><time>${formatTime(event.tick / 30)}</time><span>${event.message}</span></p>`).join('')
    : '<p class="empty">等待战斗开始</p>';
  const errors = Object.entries(state.errors);
  document.querySelector('#diagnostic-count')!.textContent = String(errors.length);
  document.querySelector('#diagnostics')!.innerHTML = errors.length
    ? errors.map(([id, error]) => `<p><strong>${id}</strong><span>${error}</span></p>`).join('')
    : '<p class="empty">暂无异常</p>';
}

function showResults(result: import('../shared/types').MatchResult): void {
  const { stats, ranking } = result;
  const winner = latestState?.tanks.find((tank) => tank.id === result.winnerId);
  const strategic = result.ruleset === 'strategy';
  document.querySelector('#result-state')!.textContent = '比赛已结束';
  document.querySelector('#results-content')!.innerHTML = `<div class="result-summary"><span class="trophy">◆</span><div><small>WINNER</small><strong>${winner?.name ?? '平局'}</strong></div><span class="result-seed">${strategic ? '战略对战' : '标准对战'} · SEED ${result.seed} · 峰值子弹 ${result.peakBullets}</span></div><div class="table-wrap"><table>
    <thead><tr><th>排名</th><th>算法</th><th>存活</th><th>对敌伤害</th><th>承受</th><th>自伤</th><th>击杀</th><th>自毁</th>${strategic ? '<th>控制积分</th><th>修复包</th>' : ''}<th>移动距离</th><th>受阻秒数</th><th>命中率</th><th>平均耗时</th><th>超时</th><th>非法</th></tr></thead>
    <tbody>${ranking.map((id, index) => {
      const item = stats[id];
      const tank = latestState?.tanks.find((candidate) => candidate.id === id);
      return `<tr><td>${String(index + 1).padStart(2, '0')}</td><td><i class="table-dot" style="--model:${tank?.color ?? '#94a3b8'}"></i>${tank?.name ?? id}</td><td>${item.survivedSeconds.toFixed(1)}s</td><td>${item.damage}</td><td>${item.damageTaken}</td><td>${item.selfDamage}</td><td>${item.kills}</td><td>${item.selfDestructs}</td>${strategic ? `<td>${item.controlPoints}</td><td>${item.repairsCollected}</td>` : ''}<td>${item.distanceTravelled.toFixed(0)}</td><td>${(item.blockedMoveTicks / 30).toFixed(1)}s</td><td>${item.shots ? (item.hits / item.shots * 100).toFixed(1) : '0.0'}%</td><td>${item.averageExecutionMs.toFixed(2)}ms</td><td>${item.timeouts}</td><td>${item.invalidActions}</td></tr>`;
    }).join('')}</tbody></table></div><details class="match-timeline"><summary>查看对战时间线与版本</summary><p>模式：${result.provenance?.mode === 'live' ? '实时观战' : '批量评测'} · 规则指纹：${result.provenance?.rulesHash.slice(0, 12) ?? '未记录'}</p>${Object.entries(result.provenance?.algorithmHashes ?? {}).map(([id, hash]) => `<p>${id}：${hash.slice(0, 12)}</p>`).join('')}${result.timeline.map((event) => `<p>${formatTime(event.tick / 30)} ${event.message}</p>`).join('')}</details>`;
}

function clearResultsPanel(status = '尚未产生比赛结果'): void {
  document.querySelector('#result-state')!.textContent = status;
  document.querySelector('#results-content')!.innerHTML = '<div class="results-empty"><span>◷</span><p>完成一场对战后，这里将展示伤害、击杀、命中率和算法稳定性。</p></div>';
}

document.querySelector('#start')!.addEventListener('click', () => {
  if (selectedIds.length !== 4) { connectionText.textContent = '请选择 4 个参赛模型'; return; }
  send({ type: 'mode', mode: document.querySelector<HTMLSelectElement>('#mode')!.value as 'ffa' | 'duel' });
  send({ type: 'ruleset', ruleset: document.querySelector<HTMLSelectElement>('#ruleset')!.value as Ruleset });
  const seed = document.querySelector<HTMLInputElement>('#seed')!.value;
  send(seed === '' ? { type: 'start', botIds: selectedIds } : { type: 'start', seed: Number(seed), botIds: selectedIds });
  clearResultsPanel('比赛进行中');
});
document.querySelector('#pause')!.addEventListener('click', () => send({ type: 'pause' }));
document.querySelector('#resume')!.addEventListener('click', () => send({ type: 'resume' }));
document.querySelector('#reset')!.addEventListener('click', () => {
  send({ type: 'reset' });
  clearResultsPanel();
});
document.querySelector('#speed')!.addEventListener('change', (event) => send({ type: 'speed', speed: Number((event.target as HTMLSelectElement).value) }));
document.querySelector('#mode')!.addEventListener('change', (event) => {
  send({ type: 'mode', mode: (event.target as HTMLSelectElement).value as 'ffa' | 'duel' });
  clearResultsPanel();
});
document.querySelector('#ruleset')!.addEventListener('change', (event) => {
  send({ type: 'ruleset', ruleset: (event.target as HTMLSelectElement).value as Ruleset });
  clearResultsPanel();
});
connect();
