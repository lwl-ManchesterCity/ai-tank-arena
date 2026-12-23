import type { LeaderboardDataset, ModelProfile, RadarScores } from '../shared/analytics';

interface LeaderboardFile {
  generatedAt: string;
  datasets: LeaderboardDataset[];
}

const AXES: Array<{ key: keyof RadarScores; label: string }> = [
  { key: 'firepower', label: '火力输出' },
  { key: 'evasion', label: '生存避弹' },
  { key: 'ricochet', label: '反弹几何' },
  { key: 'strategy', label: '战略机动' },
  { key: 'discipline', label: '风控防自伤' },
  { key: 'efficiency', label: '代码效率' },
];

function polarPoint(cx: number, cy: number, radius: number, index: number, total: number): [number, number] {
  const angle = -Math.PI / 2 + (index * Math.PI * 2) / total;
  return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius];
}

function renderRadarSvg(primary: ModelProfile, compare?: ModelProfile): string {
  const size = 280;
  const cx = size / 2;
  const cy = size / 2;
  const maxR = 92;
  const rings = [25, 50, 75, 100];

  const gridPolygons = rings.map((pct) => {
    const pts = AXES.map((_, i) => polarPoint(cx, cy, (maxR * pct) / 100, i, AXES.length).map((n) => n.toFixed(1)).join(',')).join(' ');
    return `<polygon points="${pts}" fill="none" stroke="#e4e7ec" stroke-width="1" />`;
  }).join('');

  const axisLines = AXES.map((axis, i) => {
    const [x, y] = polarPoint(cx, cy, maxR, i, AXES.length);
    const [lx, ly] = polarPoint(cx, cy, maxR + 24, i, AXES.length);
    return `
      <line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#e4e7ec" stroke-width="1" />
      <text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="600" fill="#4b5563">${axis.label}</text>
    `;
  }).join('');

  const polygonFor = (profile: ModelProfile, dashed = false) => {
    const pts = AXES.map((axis, i) => {
      const val = profile.radar[axis.key];
      return polarPoint(cx, cy, (maxR * val) / 100, i, AXES.length).map((n) => n.toFixed(1)).join(',');
    }).join(' ');
    const dots = AXES.map((axis, i) => {
      const val = profile.radar[axis.key];
      const [x, y] = polarPoint(cx, cy, (maxR * val) / 100, i, AXES.length);
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2" fill="${profile.color}" stroke="#ffffff" stroke-width="1.4" />`;
    }).join('');
    return `
      <polygon points="${pts}" fill="${profile.color}" fill-opacity="${dashed ? '0.13' : '0.22'}" stroke="${profile.color}" stroke-width="2" ${dashed ? 'stroke-dasharray="4 3"' : ''} />
      ${dots}
    `;
  };

  return `<svg viewBox="0 0 ${size} ${size}" class="radar-svg" role="img" aria-label="${primary.name} 六维能力雷达图">
    ${gridPolygons}
    ${axisLines}
    ${compare ? polygonFor(compare, true) : ''}
    ${polygonFor(primary, false)}
  </svg>`;
}

export class LeaderboardView {
  private datasets: LeaderboardDataset[] = [];
  private activeDatasetId = 'all-official';
  private primaryId = '';
  private compareId = '';
  private loaded = false;

  constructor(private readonly container: HTMLElement) {}

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.container.innerHTML = '<section class="panel report-empty"><p>正在加载 Elo 天梯与能力画像…</p></section>';
    try {
      const response = await fetch('./showcase/leaderboard.json');
      if (!response.ok) throw new Error('Unable to fetch leaderboard.json');
      const data = (await response.json()) as LeaderboardFile;
      this.datasets = data.datasets ?? [];
      if (this.datasets.length) {
        this.activeDatasetId = this.datasets[0].id;
        this.primaryId = this.datasets[0].profiles[0]?.id ?? '';
        this.compareId = this.datasets[0].profiles[1]?.id ?? '';
      }
      this.loaded = true;
      this.render();
    } catch {
      this.container.innerHTML = '<section class="panel report-empty"><h2>无法加载天梯数据</h2><p>请先运行 <code>npm run export:showcase</code> 生成公开排行榜数据。</p></section>';
    }
  }

  private currentDataset(): LeaderboardDataset | undefined {
    return this.datasets.find((d) => d.id === this.activeDatasetId) ?? this.datasets[0];
  }

  private render(): void {
    const dataset = this.currentDataset();
    if (!dataset || !dataset.profiles.length) {
      this.container.innerHTML = '<section class="panel report-empty"><p>暂无天梯数据</p></section>';
      return;
    }
    const primary = dataset.profiles.find((p) => p.id === this.primaryId) ?? dataset.profiles[0];
    this.primaryId = primary.id;
    const compare = this.compareId && this.compareId !== primary.id
      ? dataset.profiles.find((p) => p.id === this.compareId)
      : undefined;

    this.container.innerHTML = `
      <section class="panel lb-header">
        <div class="lb-title-group">
          <h2>AI 模型天梯与能力画像</h2>
          <p>${dataset.description}</p>
        </div>
        ${this.datasets.length > 1 ? `<div class="seg-group lb-dataset-seg" id="lb-dataset-seg">
          ${this.datasets.map((d) => `<button type="button" data-dataset="${d.id}" class="seg-btn ${d.id === dataset.id ? 'active' : ''}">${d.label}</button>`).join('')}
        </div>` : `<span class="count-pill mono">${dataset.label}</span>`}
      </section>

      <div class="lb-grid">
        <section class="panel lb-table-panel">
          <div class="panel-head">
            <h2>Elo 排行榜</h2>
            <span class="panel-meta">点击任意模型查看画像 · 共 ${dataset.totalMatches} 场</span>
          </div>
          <div class="table-wrap">
            <table class="lb-table">
              <thead>
                <tr>
                  <th>排名</th><th>模型</th><th title="动态实力天梯分（起步 1500 分）：击败强敌加分多，输给弱敌扣分多，适合跨对手组合对比">天梯分 (Elo) ⓘ</th><th>胜率</th><th>场均存活</th><th>场均伤害</th><th>自伤/场</th><th>避弹效率</th><th>风格标签</th>
                </tr>
              </thead>
              <tbody>
                ${dataset.profiles.map((p, index) => {
                  const isPrimary = p.id === primary.id;
                  const isCompare = compare?.id === p.id;
                  return `<tr class="lb-row ${isPrimary ? 'is-primary' : ''} ${isCompare ? 'is-compare' : ''}" data-profile="${p.id}">
                    <td class="mono">${String(index + 1).padStart(2, '0')}</td>
                    <td class="model-cell"><i class="table-dot" style="--model:${p.color}"></i><strong>${p.name}</strong></td>
                    <td class="mono elo-cell"><strong>${p.elo}</strong></td>
                    <td class="mono">${(p.winRate * 100).toFixed(1)}% <small>(${p.wins}/${p.matches})</small></td>
                    <td class="mono">${p.avgSurvivalSec.toFixed(1)}s</td>
                    <td class="mono">${p.avgDamage.toFixed(2)}</td>
                    <td class="mono">${p.avgSelfDamage.toFixed(2)}</td>
                    <td class="mono">${p.evasionEfficiency.toFixed(1)}</td>
                    <td><span class="style-tag">${p.styleTag}</span></td>
                  </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
        </section>

        <section class="panel lb-radar-panel">
          <div class="panel-head">
            <h2>六维能力雷达</h2>
            <label class="compare-select-wrap">
              <span>对比</span>
              <select id="lb-compare-select">
                <option value="">无对比</option>
                ${dataset.profiles.filter((p) => p.id !== primary.id).map((p) =>
                  `<option value="${p.id}" ${compare?.id === p.id ? 'selected' : ''}>${p.name} (${p.elo})</option>`,
                ).join('')}
              </select>
            </label>
          </div>

          <div class="radar-legend">
            <span class="legend-item"><i style="background:${primary.color}"></i><strong>${primary.name}</strong> <small class="mono">Elo ${primary.elo}</small></span>
            ${compare ? `<span class="legend-item dashed"><i style="background:${compare.color}"></i><strong>${compare.name}</strong> <small class="mono">Elo ${compare.elo}</small></span>` : ''}
          </div>

          <div class="radar-wrap">
            ${renderRadarSvg(primary, compare)}
          </div>

          <div class="profile-summary-card" style="--model:${primary.color}">
            <div class="profile-summary-head">
              <strong>${primary.name}</strong>
              <span class="style-tag accent">${primary.styleTag}</span>
            </div>
            <p>${primary.styleSummary}</p>
            <div class="profile-axis-grid">
              ${AXES.map((axis) => `
                <div class="axis-pill">
                  <span>${axis.label}</span>
                  <strong class="mono">${primary.radar[axis.key]}${compare ? `<small> vs ${compare.radar[axis.key]}</small>` : ''}</strong>
                </div>
              `).join('')}
            </div>
          </div>
        </section>
      </div>
    `;

    this.container.querySelector('#lb-dataset-seg')?.addEventListener('click', (event) => {
      const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-dataset]');
      if (!btn) return;
      this.activeDatasetId = btn.dataset.dataset!;
      this.render();
    });

    this.container.querySelectorAll<HTMLTableRowElement>('.lb-row').forEach((row) => {
      row.addEventListener('click', () => {
        const id = row.dataset.profile!;
        if (id === this.primaryId) return;
        if (id === this.compareId) this.compareId = this.primaryId;
        this.primaryId = id;
        this.render();
      });
    });

    this.container.querySelector<HTMLSelectElement>('#lb-compare-select')?.addEventListener('change', (event) => {
      this.compareId = (event.target as HTMLSelectElement).value;
      this.render();
    });
  }
}
