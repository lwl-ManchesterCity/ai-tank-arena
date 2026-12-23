import { version } from '../../package.json';
import { interpolateState } from './interpolation';
import { LeaderboardView } from './leaderboard';
import { StaticReplayPlayer, type ReplayIndexItem } from './replay-player';
import './style.css';
import type { ClientCommand, MatchResult, PublicState, Ruleset, ServerMessage, TankState } from '../shared/types';
import { TICK_RATE } from '../shared/constants';
import { BattleRenderer } from './renderer';

const STATIC_MODE = import.meta.env.VITE_STATIC_MODE === 'true';

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('Missing #app');

app.innerHTML = `
  <div class="app-shell">
    <header class="topbar">
      <div class="topbar-left">
        <div class="brand">
          <span class="brand-mark" aria-hidden="true"><span></span></span>
          <strong class="brand-title">TANK ARENA</strong>
          <span class="version-pill">v${version}</span>
        </div>
        <span class="topbar-divider" aria-hidden="true"></span>
        <nav class="view-tabs" aria-label="主视图切换">
          <button type="button" id="tab-arena" class="seg-btn active">${STATIC_MODE ? '精选回放' : '实时战场'}</button>
          <button type="button" id="tab-report" class="seg-btn">
            <span>赛后报告</span>
            <span id="report-badge" class="report-badge" hidden><i></i>已出炉</span>
          </button>
          <button type="button" id="tab-leaderboard" class="seg-btn">模型天梯</button>
        </nav>
      </div>

      <div class="telemetry-pill">
        <span id="phase" class="phase-tag idle"><i></i>${STATIC_MODE ? '加载回放' : '等待开始'}</span>
        <span class="sep">|</span>
        <span id="time" class="mono">00:00 <small>/ 01:30</small></span>
        <span class="sep">|</span>
        <span class="mono">TICK <strong id="tick">0</strong></span>
      </div>

      <div class="topbar-right">
        <span id="status-toast" class="status-toast" hidden></span>
        <span class="connection"><span id="connection" class="dot ${STATIC_MODE ? 'online' : ''}"></span><span id="connection-text">${STATIC_MODE ? '在线静态演示' : '连接中'}</span></span>
      </div>
    </header>

    <main id="view-arena" class="arena-container">
      <!-- 1A. Static Showcase Replay Selector (GitHub Pages mode) -->
      <section class="panel showcase-bar" id="showcase-bar" ${STATIC_MODE ? '' : 'hidden'}>
        <div class="showcase-head">
          <div class="showcase-copy">
            <strong>精选实战回放</strong>
            <span id="showcase-subtitle">零后端纯浏览器回放 · 真实 AI 引擎录制</span>
          </div>
          <div id="showcase-pills" class="showcase-pills"></div>
        </div>
        <div class="showcase-scrubber">
          <span class="mono scrubber-label">进度</span>
          <input type="range" id="replay-scrubber" min="0" max="100" value="0" />
          <span id="replay-frame-info" class="mono scrubber-label">0 / 0</span>
        </div>
      </section>

      <!-- 1B. Collapsible Config Drawer (Local live mode) -->
      <section class="panel config-drawer" id="config-drawer" ${STATIC_MODE ? 'hidden' : ''}>
        <button type="button" id="config-toggle" class="config-summary" aria-expanded="false" aria-controls="config-body">
          <span class="config-summary-left">
            <strong class="config-title">对局配置</strong>
            <span id="config-summary-text" class="config-summary-text">四车混战 · 标准对战 · DeepSeek / GPT / Grok / Qwen</span>
          </span>
          <span class="config-toggle-indicator"><span id="config-toggle-label">展开配置</span> <i class="chevron">▾</i></span>
        </button>

        <div id="config-body" class="config-body" hidden>
          <div class="config-row">
            <div class="config-field">
              <span class="field-label">对战模式</span>
              <div class="seg-group" id="mode-seg" role="group" aria-label="对战模式">
                <button type="button" data-mode="ffa" class="seg-btn active">四车混战</button>
                <button type="button" data-mode="duel" class="seg-btn">1v1 单挑</button>
              </div>
            </div>

            <div class="config-field">
              <span class="field-label">玩法规则</span>
              <div class="seg-group" id="ruleset-seg" role="group" aria-label="玩法规则">
                <button type="button" data-ruleset="standard" class="seg-btn active">标准对战</button>
                <button type="button" data-ruleset="strategy" class="seg-btn">战略对战</button>
              </div>
            </div>
          </div>

          <div class="config-models">
            <div class="config-models-head">
              <span class="field-label">参赛模型 <small id="model-hint">选择 4 个不同模型</small></span>
              <span id="selected-count" class="mono count-pill">已选 4 / 4</span>
            </div>
            <div class="model-chip-grid" id="model-list"></div>
          </div>
        </div>
      </section>

      <!-- 2. Unified Compact Player HUD Strip -->
      <div class="hud-strip" id="scoreboard"></div>

      <!-- 3. Control Dock directly above the battlefield -->
      <section class="panel control-dock">
        <div class="dock-left">
          <button type="button" id="start" class="btn-primary"><span>▶</span> ${STATIC_MODE ? '重播本场' : '开始对战'}</button>
          <button type="button" id="pause-toggle" class="btn-secondary" ${STATIC_MODE ? '' : 'disabled'}><span>Ⅱ</span> 暂停</button>
          <button type="button" id="replay-seed" class="btn-ghost" title="复用当前局的种子和阵容重新对战" disabled ${STATIC_MODE ? 'hidden' : ''}>⟲ 同局复盘</button>
          <button type="button" id="reset" class="btn-ghost" title="重置比赛" ${STATIC_MODE ? 'hidden' : ''}>↻ 重置</button>
        </div>

        <div class="dock-right">
          <button type="button" id="tactical-toggle" class="btn-ghost" aria-pressed="false" title="开关战术透视：反弹瞄准激光线、撞击预警与意图标签">战术透视</button>
          <button type="button" id="trail-toggle" class="btn-ghost toggle-active" aria-pressed="true" title="开关子弹归属颜色与尾迹">弹道着色</button>
          <span class="dock-label">倍速</span>
          <div class="seg-group speed-seg" id="speed-seg" role="group" aria-label="播放速度">
            <button type="button" data-speed="1" class="seg-btn active">1×</button>
            <button type="button" data-speed="2" class="seg-btn">2×</button>
            <button type="button" data-speed="4" class="seg-btn">4×</button>
          </div>
          <button type="button" id="goto-report" class="btn-secondary report-shortcut" hidden>查看本场报告 →</button>
        </div>
      </section>

      <!-- 4. Battlefield & Battle Feed aligned at the exact same top edge -->
      <div class="battle-row">
        <section class="panel stage-panel">
          <div class="canvas-frame">
            <canvas id="battle" aria-label="坦克对战战场"></canvas>
            <div id="kill-banner" class="kill-banner" hidden></div>
          </div>
          <div class="stage-status-bar">
            <div id="strategy-info" class="strategy-inline"></div>
            <div class="match-progress-inline">
              <span id="alive" class="mono">4 <small>/ 4 存活</small></span>
              <div class="progress-track"><span id="match-progress"></span></div>
            </div>
          </div>
        </section>

        <aside class="feed-column">
          <section class="panel feed-panel">
            <div class="panel-head">
              <h2>战况记录</h2>
              <span id="feed-meta" class="panel-meta">实时事件</span>
            </div>
            <div id="events" class="events"><p class="empty">等待战斗开始</p></div>
            <details class="diagnostics-box">
              <summary>
                <span>算法诊断</span>
                <span id="diagnostic-count" class="diag-pill">0 异常</span>
              </summary>
              <div id="diagnostics" class="diagnostics"><p class="empty">暂无异常，所有算法运行在独立 Worker 中。</p></div>
            </details>
          </section>
        </aside>
      </div>
    </main>

    <main id="view-report" class="report-layout" hidden>
      <div id="results-content" class="report-container">
        <section class="panel report-empty">
          <div class="empty-icon">◷</div>
          <h2>尚未产生本场报告</h2>
          <p>完成一场对战后，这里会展示完整排名、对敌伤害、自伤、命中率、算法耗时、战略数据与 SHA-256 版本指纹。</p>
          <button type="button" id="empty-back-arena" class="btn-secondary">← 返回实时战场</button>
        </section>
      </div>
      <section class="panel history-panel" id="history-panel" ${STATIC_MODE ? 'hidden' : ''}>
        <div class="panel-head">
          <h2>最近对战历史</h2>
          <span class="panel-meta">自动读取 results/live-*.json</span>
        </div>
        <div id="history-list" class="history-list"><p class="empty">正在读取历史记录…</p></div>
      </section>
    </main>

    <main id="view-leaderboard" class="report-layout" hidden>
      <div id="leaderboard-content" class="report-container"></div>
    </main>
  </div>
`;

const canvas = document.querySelector<HTMLCanvasElement>('#battle')!;
const renderer = new BattleRenderer(canvas);
const leaderboardView = new LeaderboardView(document.querySelector<HTMLDivElement>('#leaderboard-content')!);
const connection = document.querySelector<HTMLSpanElement>('#connection')!;
const connectionText = document.querySelector<HTMLSpanElement>('#connection-text')!;
const statusToast = document.querySelector<HTMLSpanElement>('#status-toast')!;

interface HistoryEntry {
  file: string;
  savedAt: number;
  result: MatchResult;
}

let latestState: PublicState | null = null;
let latestResult: MatchResult | null = null;
let historyItems: HistoryEntry[] = [];
let lastMatchConfig: { seed: number; botIds: string[]; mode: 'ffa' | 'duel'; ruleset: Ruleset } | null = null;
let socket: WebSocket;
let selectedIds = ['deepseek', 'gpt', 'grok', 'qwen'];
let savedFfaIds = ['deepseek', 'gpt', 'grok', 'qwen'];
let currentMode: 'ffa' | 'duel' = 'ffa';
let currentRuleset: Ruleset = 'standard';
let currentSpeed = 1;
let configExpanded = false;
let activeTab: 'arena' | 'report' | 'leaderboard' = 'arena';
let selectionDirty = false;
let lastPauseStatus: PublicState['status'] | null = null;
let staticPlayer: StaticReplayPlayer | null = null;

let previousState: PublicState | null = null;
let receivedAt = 0;
let animationFrame: number | null = null;
let lastPanelUpdate = 0;
let toastTimer: number | undefined;

function requiredBotCount(): number {
  return currentMode === 'duel' ? 2 : 4;
}

function normalizeSelectionForMode(mode: 'ffa' | 'duel'): void {
  if (mode === 'duel') {
    if (selectedIds.length === 4) savedFfaIds = [...selectedIds];
    selectedIds = selectedIds.slice(0, 2);
  } else {
    const pool = [...selectedIds];
    for (const id of savedFfaIds) {
      if (pool.length >= 4) break;
      if (!pool.includes(id)) pool.push(id);
    }
    for (const bot of latestState?.availableBots ?? []) {
      if (pool.length >= 4) break;
      if (bot.available && !pool.includes(bot.id)) pool.push(bot.id);
    }
    selectedIds = pool.slice(0, 4);
  }
}

function showToast(message: string): void {
  statusToast.textContent = message;
  statusToast.hidden = false;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { statusToast.hidden = true; }, 3200);
}

function setConfigExpanded(expanded: boolean): void {
  configExpanded = expanded;
  const body = document.querySelector<HTMLDivElement>('#config-body')!;
  const toggle = document.querySelector<HTMLButtonElement>('#config-toggle')!;
  const label = document.querySelector<HTMLSpanElement>('#config-toggle-label')!;
  body.hidden = !expanded;
  toggle.setAttribute('aria-expanded', String(expanded));
  toggle.classList.toggle('expanded', expanded);
  label.textContent = expanded ? '收起配置' : '展开配置';
}

function switchTab(tab: 'arena' | 'report' | 'leaderboard'): void {
  activeTab = tab;
  document.querySelector<HTMLElement>('#view-arena')!.hidden = tab !== 'arena';
  document.querySelector<HTMLElement>('#view-report')!.hidden = tab !== 'report';
  document.querySelector<HTMLElement>('#view-leaderboard')!.hidden = tab !== 'leaderboard';
  document.querySelector('#tab-arena')!.classList.toggle('active', tab === 'arena');
  document.querySelector('#tab-report')!.classList.toggle('active', tab === 'report');
  document.querySelector('#tab-leaderboard')!.classList.toggle('active', tab === 'leaderboard');
  if (tab === 'report' && !STATIC_MODE) void loadHistory();
  if (tab === 'leaderboard') void leaderboardView.ensureLoaded();
  if (tab === 'arena' && !STATIC_MODE && latestState && animationFrame === null) {
    animationFrame = requestAnimationFrame(renderFrame);
  }
}

function updateConfigSummary(): void {
  const modeLabel = currentMode === 'duel' ? '1v1 单挑' : '四车混战';
  const rulesLabel = currentRuleset === 'strategy' ? '战略对战' : '标准对战';
  const names = selectedIds.map((id) => latestState?.availableBots?.find((b) => b.id === id)?.name ?? id);
  const lineup = currentMode === 'duel' ? names.join(' vs ') : names.join(' / ');
  document.querySelector('#config-summary-text')!.textContent = `${modeLabel} · ${rulesLabel} · ${lineup || '未选模型'}`;
}

function syncSegmentedControls(): void {
  document.querySelectorAll<HTMLButtonElement>('#mode-seg button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === currentMode);
  });
  document.querySelectorAll<HTMLButtonElement>('#ruleset-seg button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.ruleset === currentRuleset);
  });
  document.querySelectorAll<HTMLButtonElement>('#speed-seg button').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.speed) === currentSpeed);
  });
}

function renderModels(state: PublicState): void {
  const models = state.availableBots;
  if (!models) return;
  const limit = requiredBotCount();
  document.querySelector('#selected-count')!.textContent = `已选 ${selectedIds.length} / ${limit}`;
  document.querySelector('#model-hint')!.textContent = currentMode === 'duel' ? '选择 2 个不同模型进行单挑' : '选择 4 个不同模型';
  document.querySelector('#model-list')!.innerHTML = models.map((bot) => {
    const index = selectedIds.indexOf(bot.id);
    const selected = index !== -1;
    const tag = currentMode === 'duel' ? `P${index + 1}` : `#${index + 1}`;
    const badge = !bot.available ? '待接入' : selected ? tag : '+';
    return `<button type="button" class="model-chip ${selected ? 'selected' : ''}" data-model="${bot.id}" style="--model:${bot.color}" ${bot.available ? '' : 'disabled'} aria-pressed="${selected}">
      <span class="chip-left"><i class="chip-dot"></i><span class="chip-name">${bot.name}</span></span>
      <span class="chip-badge mono">${badge}</span>
    </button>`;
  }).join('');
  updateConfigSummary();
}

function renderFrame(now: number): void {
  animationFrame = null;
  if (!latestState) return;
  const duration = 1000 / (30 * Math.max(1, latestState.speed));
  const progress = Math.min(1, (now - receivedAt) / duration);
  renderer.draw(previousState ? interpolateState(previousState, latestState, progress) : latestState);
  if (latestState.status === 'running' && progress < 1 && activeTab === 'arena') {
    animationFrame = requestAnimationFrame(renderFrame);
  }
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
      const modeChanged = !old || old.mode !== message.state.mode;
      previousState = old;
      latestState = message.state;
      currentMode = message.state.mode;
      currentRuleset = message.state.ruleset ?? 'standard';
      currentSpeed = message.state.speed;
      if (modeChanged) normalizeSelectionForMode(currentMode);
      syncSegmentedControls();
      if (!old || JSON.stringify(old.availableBots) !== JSON.stringify(message.state.availableBots) || modeChanged) {
        renderModels(message.state);
      } else {
        updateConfigSummary();
      }
      receivedAt = performance.now();
      if (animationFrame === null && activeTab === 'arena') animationFrame = requestAnimationFrame(renderFrame);
      if (!old || old.status !== message.state.status || message.state.tick <= old.tick || receivedAt - lastPanelUpdate >= 100) {
        updateState(message.state);
        lastPanelUpdate = receivedAt;
      }
    } else if (message.type === 'results') {
      latestResult = message.results[0];
      lastMatchConfig = {
        seed: latestResult.seed,
        botIds: [...latestResult.botIds],
        mode: latestResult.mode,
        ruleset: latestResult.ruleset,
      };
      document.querySelector<HTMLButtonElement>('#replay-seed')!.disabled = false;
      showResults(latestResult);
      void loadHistory();
    } else if (message.type === 'error') {
      showToast(message.message);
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

function tankHudCard(tank: TankState, rank: number, state: PublicState): string {
  const stats = state.stats[tank.id];
  const isStrategy = Boolean(state.strategy);
  return `<article class="hud-card ${tank.alive ? '' : 'destroyed'}" style="--model:${tank.color}">
    <div class="hud-top">
      <div class="hud-id">
        <span class="rank-pill mono">#${rank}</span>
        <strong>${shortName(tank.name)}</strong>
      </div>
      <span class="hud-hp mono">${tank.hp}<small>/3</small></span>
    </div>
    <div class="hp-pips">${[1, 2, 3].map((hp) => `<i class="${tank.hp >= hp ? 'filled' : ''}"></i>`).join('')}</div>
    <div class="hud-meta">
      <span>伤 <b>${stats?.damage ?? 0}</b> · 杀 <b>${stats?.kills ?? 0}</b></span>
      ${isStrategy
        ? `<span>控 <b>${stats?.controlPoints ?? 0}</b> · 修 <b>${stats?.repairsCollected ?? 0}</b></span>`
        : `<span>${tank.alive ? '作战中' : '已击毁'}</span>`}
    </div>
  </article>`;
}

function updateStrategyInfo(state: PublicState): void {
  const panel = document.querySelector<HTMLDivElement>('#strategy-info')!;
  if (!state.strategy) {
    const modeTitle = state.mode === 'duel' ? '1v1 单挑' : '四车自由混战';
    panel.innerHTML = `<span class="strategy-chip muted">${modeTitle} · 标准对战</span>`;
    return;
  }
  const zone = state.strategy.controlZone;
  const holder = state.tanks.find((tank) => tank.id === zone.holderId);
  const progress = Math.round(zone.progressTicks / zone.ticksPerPoint * 100);
  const zoneStatus = zone.contested ? '争夺中' : holder ? `${shortName(holder.name)} · ${progress}%` : '无人占领';
  panel.innerHTML = `<span class="strategy-chip"><i class="zone-dot"></i>控制区 <b>${zoneStatus}</b></span>
    ${state.strategy.repairPacks.map((pack) => {
      const label = pack.id === 'west' ? '西侧修复' : '东侧修复';
      const status = pack.available ? '可拾取' : pack.nextSpawnTick === null ? '已耗尽' : `${Math.max(0, Math.ceil((pack.nextSpawnTick - state.tick) / TICK_RATE))}s`;
      return `<span class="strategy-chip ${pack.available ? 'ready' : ''}"><i class="repair-plus">+</i>${label} <b>${status}</b></span>`;
    }).join('')}`;
}

function eventBadge(type: PublicState['events'][number]['type']): { label: string; cls: string } {
  switch (type) {
    case 'end': return { label: '胜出', cls: 'end' };
    case 'kill': return { label: '击毁', cls: 'kill' };
    case 'control': return { label: '占点', cls: 'control' };
    case 'repair': return { label: '修复', cls: 'repair' };
    default: return { label: '命中', cls: 'hit' };
  }
}

function updateKillBanner(state: PublicState): void {
  const banner = document.querySelector<HTMLDivElement>('#kill-banner');
  if (!banner) return;
  let recentKill: PublicState['events'][number] | undefined;
  for (let i = state.events.length - 1; i >= 0; i--) {
    const ev = state.events[i];
    const age = state.tick - ev.tick;
    if (age > 65) break;
    if (ev.type === 'kill' && age >= 0) {
      recentKill = ev;
      break;
    }
  }
  if (!recentKill) {
    banner.hidden = true;
    return;
  }
  const parts = recentKill.message.split(' 击毁 ');
  const killerTank = parts[0] ? state.tanks.find((t) => t.name === parts[0]) : undefined;
  const victimTank = parts[1] ? state.tanks.find((t) => t.name === parts[1]) : undefined;
  const isSelf = killerTank && victimTank && killerTank.id === victimTank.id;

  banner.hidden = false;
  if (isSelf && killerTank) {
    banner.innerHTML = `<span class="kb-tag self">自毁</span><i class="kb-dot" style="background:${killerTank.color}"></i><strong>${shortName(killerTank.name)}</strong><span class="kb-verb">被自己的反弹弹击毁</span>`;
  } else if (killerTank && victimTank) {
    banner.innerHTML = `<span class="kb-tag">击毁</span><i class="kb-dot" style="background:${killerTank.color}"></i><strong>${shortName(killerTank.name)}</strong><span class="kb-verb">淘汰</span><i class="kb-dot" style="background:${victimTank.color}"></i><strong>${shortName(victimTank.name)}</strong>`;
  } else {
    banner.innerHTML = `<span class="kb-tag">击毁</span><strong>${recentKill.message}</strong>`;
  }
}

function renderScoreboard(state: PublicState): void {
  const strip = document.querySelector<HTMLDivElement>('#scoreboard')!;
  const previewMode = state.status === 'idle' || (state.status === 'finished' && selectionDirty);

  if (previewMode) {
    const slots = requiredBotCount();
    strip.classList.toggle('duel', slots === 2);
    const isStrategy = currentRuleset === 'strategy';
    strip.innerHTML = Array.from({ length: slots }, (_, index) => {
      const id = selectedIds[index];
      const tag = slots === 2 ? `P${index + 1}` : `#${index + 1}`;
      const bot = id ? state.availableBots?.find((item) => item.id === id) : undefined;
      if (!bot) {
        return `<article class="hud-card placeholder">
          <div class="hud-top">
            <div class="hud-id">
              <span class="rank-pill mono">${tag}</span>
              <strong>待选择模型</strong>
            </div>
            <span class="hud-hp mono">—</span>
          </div>
          <div class="hp-pips"><i></i><i></i><i></i></div>
          <div class="hud-meta"><span>请在上方点击模型加入</span><span>未就绪</span></div>
        </article>`;
      }
      return `<article class="hud-card" style="--model:${bot.color}">
        <div class="hud-top">
          <div class="hud-id">
            <span class="rank-pill mono">${tag}</span>
            <strong>${shortName(bot.name)}</strong>
          </div>
          <span class="hud-hp mono">3<small>/3</small></span>
        </div>
        <div class="hp-pips"><i class="filled"></i><i class="filled"></i><i class="filled"></i></div>
        <div class="hud-meta">
          <span>伤 <b>0</b> · 杀 <b>0</b></span>
          ${isStrategy ? '<span>控 <b>0</b> · 修 <b>0</b></span>' : '<span>准备就绪</span>'}
        </div>
      </article>`;
    }).join('');
    return;
  }

  const ranked = [...state.tanks].sort((a, b) =>
    Number(b.alive) - Number(a.alive) ||
    b.hp - a.hp ||
    state.stats[b.id].damage - state.stats[a.id].damage ||
    (state.stats[b.id].controlPoints ?? 0) - (state.stats[a.id].controlPoints ?? 0) ||
    state.stats[b.id].kills - state.stats[a.id].kills,
  );
  strip.classList.toggle('duel', state.tanks.length === 2);
  strip.innerHTML = ranked.map((tank, index) => tankHudCard(tank, index + 1, state)).join('');
}

function updateState(state: PublicState): void {
  if (state.status === 'running') selectionDirty = false;
  if (state.tick > 0 || lastMatchConfig) {
    document.querySelector<HTMLButtonElement>('#replay-seed')!.disabled = false;
  }
  renderScoreboard(state);

  document.querySelector('#tick')!.textContent = String(state.tick);
  document.querySelector('#time')!.innerHTML = `${formatTime(state.elapsed)} <small>/ ${formatTime(state.duration)}</small>`;
  const aliveCount = state.tanks.filter((tank) => tank.alive).length;
  document.querySelector('#alive')!.innerHTML = `${aliveCount} <small>/ ${state.tanks.length} 存活</small>`;
  document.querySelector<HTMLSpanElement>('#match-progress')!.style.width = `${Math.min(100, state.elapsed / state.duration * 100)}%`;

  const phase = document.querySelector('#phase')!;
  const phaseLabel = { idle: '等待开始', running: '战斗中', paused: '已暂停', finished: '比赛结束' }[state.status];
  phase.innerHTML = `<i></i>${phaseLabel}`;
  phase.className = `phase-tag ${state.status}`;

  const pauseBtn = document.querySelector<HTMLButtonElement>('#pause-toggle')!;
  if (!STATIC_MODE && state.status !== lastPauseStatus) {
    lastPauseStatus = state.status;
    if (state.status === 'running') {
      pauseBtn.disabled = false;
      pauseBtn.innerHTML = '<span>Ⅱ</span> 暂停';
    } else if (state.status === 'paused') {
      pauseBtn.disabled = false;
      pauseBtn.innerHTML = '<span>▷</span> 继续';
    } else {
      pauseBtn.disabled = true;
      pauseBtn.innerHTML = '<span>Ⅱ</span> 暂停';
    }
  }

  updateStrategyInfo(state);
  updateKillBanner(state);

  const feedMeta = document.querySelector<HTMLSpanElement>('#feed-meta');
  if (STATIC_MODE && staticPlayer) {
    if (feedMeta) feedMeta.textContent = '点击跳转前 2 秒';
    const allEvents = staticPlayer.getAllKeyEvents();
    document.querySelector('#events')!.innerHTML = allEvents.length
      ? allEvents.map((event) => {
          const badge = eventBadge(event.type);
          const future = event.tick > state.tick;
          const active = Math.abs(event.tick - state.tick) <= 45;
          return `<button type="button" class="event-row clickable ${future ? 'future' : ''} ${active ? 'current' : ''}" data-tick="${event.tick}" title="跳至事件前 2 秒">
            <time class="mono">${formatTime(event.tick / 30)}</time>
            <span class="event-tag ${badge.cls}">${badge.label}</span>
            <span class="event-msg">${event.message}</span>
          </button>`;
        }).join('')
      : '<p class="empty">暂无关键事件</p>';
  } else {
    if (feedMeta) feedMeta.textContent = '实时事件';
    const events = state.events.filter((event) => event.type !== 'shot').slice(-18).reverse();
    document.querySelector('#events')!.innerHTML = events.length
      ? events.map((event) => {
          const badge = eventBadge(event.type);
          return `<div class="event-row"><time class="mono">${formatTime(event.tick / 30)}</time><span class="event-tag ${badge.cls}">${badge.label}</span><span class="event-msg">${event.message}</span></div>`;
        }).join('')
      : '<p class="empty">等待战斗开始</p>';
  }

  const errors = Object.entries(state.errors);
  const diagPill = document.querySelector('#diagnostic-count')!;
  diagPill.textContent = `${errors.length} 异常`;
  diagPill.classList.toggle('has-error', errors.length > 0);
  document.querySelector('#diagnostics')!.innerHTML = errors.length
    ? errors.map(([id, error]) => `<p class="diag-item"><strong>${id}</strong><span>${error}</span></p>`).join('')
    : '<p class="empty">暂无异常，所有算法运行在独立 Worker 中。</p>';
}

function botMeta(id: string): { name: string; color: string } {
  const fromCatalog = latestState?.availableBots?.find((item) => item.id === id);
  if (fromCatalog) return { name: shortName(fromCatalog.name), color: fromCatalog.color };
  const fromTanks = latestState?.tanks.find((item) => item.id === id);
  if (fromTanks) return { name: shortName(fromTanks.name), color: fromTanks.color };
  return { name: id, color: '#94a3b8' };
}

function replayMatch(config: { seed: number; botIds: string[]; mode: 'ffa' | 'duel'; ruleset: Ruleset }): void {
  currentMode = config.mode;
  currentRuleset = config.ruleset;
  selectedIds = [...config.botIds];
  if (config.mode === 'ffa' && selectedIds.length === 4) savedFfaIds = [...selectedIds];
  selectionDirty = false;
  syncSegmentedControls();
  if (latestState) {
    renderModels(latestState);
    renderScoreboard(latestState);
  }
  send({ type: 'mode', mode: config.mode });
  send({ type: 'ruleset', ruleset: config.ruleset });
  send({ type: 'start', seed: config.seed, botIds: config.botIds });
  setConfigExpanded(false);
  switchTab('arena');
}

async function loadHistory(): Promise<void> {
  const listEl = document.querySelector<HTMLDivElement>('#history-list');
  if (!listEl) return;
  try {
    const response = await fetch('/api/history');
    if (!response.ok) throw new Error('Failed to load history');
    const data = await response.json() as { items: HistoryEntry[] };
    historyItems = data.items ?? [];
    if (!historyItems.length) {
      listEl.innerHTML = '<p class="empty">暂无网页对战历史记录</p>';
      return;
    }
    listEl.innerHTML = historyItems.map((entry, index) => {
      const r = entry.result;
      const winner = r.winnerId ? botMeta(r.winnerId) : null;
      const timeStr = new Date(entry.savedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
      const lineup = r.botIds.map((id) => botMeta(id).name).join(' · ');
      return `<div class="history-row">
        <div class="history-main">
          <span class="history-winner">${winner ? `<i class="table-dot" style="--model:${winner.color}"></i><strong>${winner.name}</strong>` : '<strong>平局</strong>'}</span>
          <span class="history-tags">${r.mode === 'duel' ? '1v1' : '4车'} · ${r.ruleset === 'strategy' ? '战略' : '标准'}</span>
          <span class="history-lineup">${lineup}</span>
        </div>
        <div class="history-actions">
          <span class="history-meta mono">${r.durationSeconds.toFixed(1)}s · ${timeStr}</span>
          <button type="button" class="btn-ghost history-view" data-index="${index}">查看</button>
          <button type="button" class="btn-secondary history-replay" data-index="${index}">复盘重赛</button>
        </div>
      </div>`;
    }).join('');
  } catch {
    listEl.innerHTML = '<p class="empty">暂时无法读取历史记录</p>';
  }
}

function showResults(result: MatchResult, markFresh = true): void {
  const { stats, ranking } = result;
  const winner = result.winnerId ? botMeta(result.winnerId) : null;
  const strategic = result.ruleset === 'strategy';
  const modeLabel = result.mode === 'duel' ? '1v1 单挑' : '四车混战';
  const winnerColor = winner?.color ?? '#64748b';

  if (markFresh) {
    document.querySelector<HTMLElement>('#report-badge')!.hidden = false;
    document.querySelector<HTMLButtonElement>('#goto-report')!.hidden = false;
  }

  document.querySelector('#results-content')!.innerHTML = `
    <section class="panel report-hero">
      <div class="hero-left">
        <span class="winner-badge" style="background:${winnerColor}">${winner ? '1' : '='}</span>
        <div>
          <div class="hero-sub">本场胜者 · ${strategic ? '战略对战' : '标准对战'} · ${modeLabel}</div>
          <div class="hero-title">${winner ? winner.name : '平局'}</div>
        </div>
      </div>
      <div class="hero-right">
        <span class="hero-stat mono"><small>用时</small><strong>${result.durationSeconds.toFixed(1)}s</strong></span>
        <span class="hero-stat mono"><small>峰值子弹</small><strong>${result.peakBullets}</strong></span>
        <span class="hero-stat mono"><small>SEED</small><strong>${result.seed}</strong></span>
        <button type="button" id="report-replay" class="btn-primary">⟲ 复盘重赛</button>
        <button type="button" id="report-back-arena" class="btn-secondary">← 返回战场</button>
      </div>
    </section>

    <section class="panel report-table-panel">
      <div class="panel-head">
        <h2>详细对战数据</h2>
        <span class="panel-meta mono">模式：${result.provenance?.mode === 'live' ? '实时观战' : '批量评测'} · 规则指纹 ${result.provenance?.rulesHash.slice(0, 12) ?? '未记录'}</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>排名</th><th>模型</th><th>存活</th><th>对敌伤害</th><th>承受</th><th>自伤</th><th>击杀</th><th>自毁</th>
              ${strategic ? '<th>控制积分</th><th>修复包</th>' : ''}
              <th>移动距离</th><th>受阻秒数</th><th>命中率</th><th>平均耗时</th><th>超时 / 非法</th>
            </tr>
          </thead>
          <tbody>
            ${ranking.map((id, index) => {
              const item = stats[id];
              const meta = botMeta(id);
              return `<tr>
                <td class="mono">${String(index + 1).padStart(2, '0')}</td>
                <td class="model-cell"><i class="table-dot" style="--model:${meta.color}"></i><strong>${meta.name}</strong></td>
                <td class="mono">${item.survivedSeconds.toFixed(1)}s</td>
                <td class="mono"><b>${item.damage}</b></td>
                <td class="mono">${item.damageTaken}</td>
                <td class="mono">${item.selfDamage}</td>
                <td class="mono">${item.kills}</td>
                <td class="mono">${item.selfDestructs}</td>
                ${strategic ? `<td class="mono">${item.controlPoints}</td><td class="mono">${item.repairsCollected}</td>` : ''}
                <td class="mono">${item.distanceTravelled.toFixed(0)}</td>
                <td class="mono">${(item.blockedMoveTicks / 30).toFixed(1)}s</td>
                <td class="mono">${item.shots ? (item.hits / item.shots * 100).toFixed(1) : '0.0'}%</td>
                <td class="mono">${item.averageExecutionMs.toFixed(2)}ms</td>
                <td class="mono">${item.timeouts} / ${item.invalidActions}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    </section>

    <section class="panel report-meta-grid">
      <div class="meta-block">
        <h3>参赛算法版本指纹（SHA-256）</h3>
        <div class="hash-grid mono">
          ${Object.entries(result.provenance?.algorithmHashes ?? {}).map(([id, hash]) =>
            `<div class="hash-item"><span>${id}</span><span>${hash.slice(0, 12)}</span></div>`,
          ).join('')}
        </div>
      </div>
      <div class="meta-block">
        <h3>关键时间线</h3>
        <div class="timeline-list mono">
          ${result.timeline.length
            ? result.timeline.map((event) => `<div><span>${formatTime(event.tick / 30)}</span> ${event.message}</div>`).join('')
            : '<div class="empty">无关键事件</div>'}
        </div>
      </div>
    </section>
  `;

  document.querySelector('#report-back-arena')?.addEventListener('click', () => switchTab('arena'));
  document.querySelector('#report-replay')?.addEventListener('click', () => replayMatch({
    seed: result.seed,
    botIds: [...result.botIds],
    mode: result.mode,
    ruleset: result.ruleset,
  }));
}

function clearResultsPanel(): void {
  latestResult = null;
  document.querySelector<HTMLElement>('#report-badge')!.hidden = true;
  document.querySelector<HTMLButtonElement>('#goto-report')!.hidden = true;
  document.querySelector('#results-content')!.innerHTML = `
    <section class="panel report-empty">
      <div class="empty-icon">◷</div>
      <h2>尚未产生本场报告</h2>
      <p>完成一场对战后，这里会展示完整排名、对敌伤害、自伤、命中率、算法耗时、战略数据与 SHA-256 版本指纹。</p>
      <button type="button" id="empty-back-arena" class="btn-secondary">← 返回实时战场</button>
    </section>
  `;
  document.querySelector('#empty-back-arena')?.addEventListener('click', () => switchTab('arena'));
}

// Event Listeners
document.querySelector('#tab-arena')!.addEventListener('click', () => switchTab('arena'));
document.querySelector('#tab-report')!.addEventListener('click', () => switchTab('report'));
document.querySelector('#tab-leaderboard')!.addEventListener('click', () => switchTab('leaderboard'));
document.querySelector('#goto-report')!.addEventListener('click', () => switchTab('report'));
document.querySelector('#empty-back-arena')?.addEventListener('click', () => switchTab('arena'));

document.querySelector('#config-toggle')!.addEventListener('click', () => setConfigExpanded(!configExpanded));

document.querySelector('#model-list')!.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-model]');
  if (!button || button.disabled || !latestState) return;
  const id = button.dataset.model!;
  const limit = requiredBotCount();
  if (selectedIds.includes(id)) {
    selectedIds = selectedIds.filter((item) => item !== id);
  } else if (selectedIds.length < limit) {
    selectedIds = [...selectedIds, id];
  } else {
    showToast(`已选满 ${limit} 个模型，请先取消一个`);
    return;
  }
  if (currentMode === 'ffa' && selectedIds.length === 4) savedFfaIds = [...selectedIds];
  selectionDirty = true;
  renderModels(latestState);
  renderScoreboard(latestState);
});

document.querySelector('#mode-seg')!.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-mode]');
  if (!button) return;
  const next = button.dataset.mode as 'ffa' | 'duel';
  if (next === currentMode) return;
  currentMode = next;
  normalizeSelectionForMode(next);
  selectionDirty = true;
  syncSegmentedControls();
  if (latestState) {
    renderModels(latestState);
    renderScoreboard(latestState);
  }
  send({ type: 'mode', mode: next });
  clearResultsPanel();
});

document.querySelector('#ruleset-seg')!.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-ruleset]');
  if (!button) return;
  const next = button.dataset.ruleset as Ruleset;
  if (next === currentRuleset) return;
  currentRuleset = next;
  syncSegmentedControls();
  updateConfigSummary();
  if (latestState) renderScoreboard(latestState);
  send({ type: 'ruleset', ruleset: next });
  clearResultsPanel();
});

document.querySelector('#speed-seg')!.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-speed]');
  if (!button) return;
  const next = Number(button.dataset.speed);
  currentSpeed = next;
  syncSegmentedControls();
  if (STATIC_MODE) staticPlayer?.setSpeed(next);
  else send({ type: 'speed', speed: next });
});

document.querySelector('#start')!.addEventListener('click', () => {
  if (STATIC_MODE) {
    staticPlayer?.restart();
    return;
  }
  const limit = requiredBotCount();
  if (selectedIds.length !== limit) {
    setConfigExpanded(true);
    showToast(`请先选择 ${limit} 个不同的参赛模型`);
    return;
  }
  selectionDirty = false;
  send({ type: 'mode', mode: currentMode });
  send({ type: 'ruleset', ruleset: currentRuleset });
  send({ type: 'start', botIds: selectedIds });
  clearResultsPanel();
  setConfigExpanded(false);
  switchTab('arena');
});

document.querySelector('#pause-toggle')!.addEventListener('click', () => {
  if (STATIC_MODE) {
    staticPlayer?.togglePlay();
    return;
  }
  if (latestState?.status === 'running') send({ type: 'pause' });
  else if (latestState?.status === 'paused') send({ type: 'resume' });
});

document.querySelector('#reset')!.addEventListener('click', () => {
  send({ type: 'reset' });
  clearResultsPanel();
});

document.querySelector('#replay-seed')!.addEventListener('click', () => {
  if (lastMatchConfig) {
    replayMatch(lastMatchConfig);
  } else if (latestState) {
    replayMatch({
      seed: latestState.seed,
      botIds: latestState.tanks.map((tank) => tank.id),
      mode: latestState.mode,
      ruleset: latestState.ruleset ?? 'standard',
    });
  }
});

document.querySelector('#tactical-toggle')!.addEventListener('click', (event) => {
  const button = event.currentTarget as HTMLButtonElement;
  renderer.showTacticalOverlay = !renderer.showTacticalOverlay;
  button.classList.toggle('toggle-active', renderer.showTacticalOverlay);
  button.setAttribute('aria-pressed', String(renderer.showTacticalOverlay));
  if (STATIC_MODE) staticPlayer?.redrawCurrent();
  else if (latestState) renderer.draw(latestState);
});

document.querySelector('#trail-toggle')!.addEventListener('click', (event) => {
  const button = event.currentTarget as HTMLButtonElement;
  renderer.showBulletTrails = !renderer.showBulletTrails;
  button.classList.toggle('toggle-active', renderer.showBulletTrails);
  button.setAttribute('aria-pressed', String(renderer.showBulletTrails));
  if (STATIC_MODE) staticPlayer?.redrawCurrent();
  else if (latestState) renderer.draw(latestState);
});

document.querySelector('#history-list')!.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const viewBtn = target.closest<HTMLButtonElement>('.history-view');
  if (viewBtn) {
    const item = historyItems[Number(viewBtn.dataset.index)];
    if (item) {
      showResults(item.result, false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    return;
  }
  const replayBtn = target.closest<HTMLButtonElement>('.history-replay');
  if (replayBtn) {
    const item = historyItems[Number(replayBtn.dataset.index)];
    if (item) {
      replayMatch({
        seed: item.result.seed,
        botIds: [...item.result.botIds],
        mode: item.result.mode,
        ruleset: item.result.ruleset,
      });
    }
  }
});

function initStaticShowcase(): void {
  const pillsEl = document.querySelector<HTMLDivElement>('#showcase-pills')!;
  const subtitleEl = document.querySelector<HTMLSpanElement>('#showcase-subtitle')!;
  const scrubber = document.querySelector<HTMLInputElement>('#replay-scrubber')!;
  const frameInfo = document.querySelector<HTMLSpanElement>('#replay-frame-info')!;
  const pauseBtn = document.querySelector<HTMLButtonElement>('#pause-toggle')!;

  const renderPills = (items: ReplayIndexItem[], activeId: string) => {
    const active = items.find((i) => i.id === activeId);
    if (active) subtitleEl.textContent = `${active.subtitle} · 胜者：${active.winnerName}`;
    pillsEl.innerHTML = items.map((item) =>
      `<button type="button" data-replay="${item.id}" class="seg-btn ${item.id === activeId ? 'active' : ''}">${item.title.split(' · ')[0]}</button>`,
    ).join('');
  };

  staticPlayer = new StaticReplayPlayer(renderer, {
    onIndexLoaded: (items, activeId) => renderPills(items, activeId),
    onState: (state, frameIndex, totalFrames) => {
      latestState = state;
      updateState(state);
      scrubber.max = String(Math.max(0, totalFrames - 1));
      scrubber.value = String(frameIndex);
      frameInfo.textContent = `${frameIndex + 1} / ${totalFrames}`;
    },
    onResult: (result) => {
      latestResult = result;
      showResults(result, true);
      const replayBtn = document.querySelector<HTMLButtonElement>('#report-replay');
      if (replayBtn) {
        replayBtn.textContent = '⟲ 重播本场';
        replayBtn.onclick = () => {
          staticPlayer?.restart();
          switchTab('arena');
        };
      }
    },
    onPlayStateChange: (playing) => {
      pauseBtn.disabled = false;
      pauseBtn.innerHTML = playing ? '<span>Ⅱ</span> 暂停' : '<span>▷</span> 播放';
    },
  });

  pillsEl.addEventListener('click', (event) => {
    const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-replay]');
    if (!btn) return;
    void staticPlayer?.selectReplay(btn.dataset.replay!, true);
  });

  scrubber.addEventListener('input', () => {
    staticPlayer?.seek(Number(scrubber.value));
  });

  document.querySelector('#events')!.addEventListener('click', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLButtonElement>('button.event-row[data-tick]');
    if (!row) return;
    const tick = Number(row.dataset.tick);
    if (Number.isFinite(tick)) {
      staticPlayer?.seekToTick(Math.max(0, tick - 2 * TICK_RATE), true);
    }
  });

  void staticPlayer.init().catch(() => {
    showToast('无法加载精选回放，请检查 showcase 数据文件');
  });
}

if (STATIC_MODE) {
  initStaticShowcase();
} else {
  connect();
  void loadHistory();
}
