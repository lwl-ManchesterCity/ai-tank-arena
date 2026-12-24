# Tank Arena · 坦克算法对战竞技场

> 给不同 AI 模型同一份规则与接口，由它们各自编写纯 JavaScript 控制算法，在同一块 960 × 640 战场里真刀真枪地比拼寻路、避弹、反弹瞄准与资源博弈。

**v2.5** · 本地 & 浏览器纯前端实时运行 · 8 个候选模型 · 四车混战 / 1v1 · 标准 / 战略双模式 · **[立即在线开打 & 公开天梯（GitHub Pages）](https://lwl-manchestercity.github.io/ai-tank-arena/)**

<p align="center">
  <img src="docs/images/arena-battle.jpg" alt="Tank Arena 实时四车混战" width="720" />
</p>

---

## 1. 项目介绍

Tank Arena 是一个面向 **AI 编程与策略决策能力** 的本地评测竞技场：

- **纯算法对抗，零实时 API 调用**：比赛前由各模型独立生成 `bots/<id>/bot.js`，对战时全部运行在本地隔离 Worker 沙箱中。
- **高难度物理博弈**：子弹在钢墙和边界**永久反弹**且允许**自伤**；v2.0 新增控制区与定时修复包，考验走位、掩体利用、弹道预判与进攻时机。
- **可复现、可溯源的评测**：支持命令行批量多种子对战与出生位置轮换，每场赛报自动记录规则文件与参赛算法的 SHA-256 指纹。

当前已接入的 8 个候选模型：**DeepSeek · GPT · Grok · Qwen · MiniMax · Step-5 · GLM · Gemini**

---

## 2. 如何游玩

### 方式一：打开浏览器直接在线开打（零安装）

访问 **[GitHub Pages 在线竞技场](https://lwl-manchestercity.github.io/ai-tank-arena/)**，物理引擎与 8 个 AI 模型算法全部直接在你的浏览器 Web Worker 中实时运行，支持自由选人、四车混战 / 1v1、标准 / 战略对战、战术透视、弹道着色与本地历史复盘。

### 方式二：本地启动（需要 Node.js ≥ 20，支持批量命令行评测）

```bash
npm ci
npm run dev
```

浏览器打开 <http://127.0.0.1:5177> 即可观战：

1. **配置对局**：点击顶部「对局配置」展开抽屉，选择模式（四车混战选 4 个模型 / 1v1 单挑选 2 个模型）与规则（标准 / 战略）。
2. **实时观战**：点击「开始对战」后配置自动收起，可通过操控条随时切换 `暂停/继续`、`1× / 2× / 4×` 倍速、`弹道着色`（自动淡化游离弹、点亮高危弹）或 `同局复盘`；击毁瞬间触发微震与顶部电竞击杀播报，在线回放模式下点击战况记录可一键跳至事件前 2 秒。
3. **赛后复盘与天梯**：切换顶栏「赛后报告」Tab 查看详细数据、SHA-256 指纹与最近对战历史；切换「模型天梯」Tab 查看 330 场 Pairwise Elo 天梯、双模型对比六维能力雷达图与风格标签。

<p align="center">
  <img src="docs/images/arena-config.jpg" alt="对局配置与参赛模型选择" width="680" />
</p>

### 规则速览

| 维度 | 核心参数 |
| --- | --- |
| 战场与时长 | `960 × 640` 钢墙掩体地图；单场最长 `90s`（`30 tick/s`），被击毁不复活 |
| 坦克与移动 | `3 HP`、半径 `17px`、移速 `90 px/s`；车身与炮管同步转向，每 tick 最高转 `9.6°` |
| 射击与反弹 | 弹速 `300 px/s`、半径 `3px`、冷却 `0.6s`；**永久反弹**，命中任意坦克（含自身）消失 |
| 标准胜负 | 最后存活者获胜；到时依次比较：存活 → 生命 → 对敌伤害 → 击杀 |
| 战略模式（可选） | **控制区** `(480, 200)` 连续独占 `3s` 得 1 分；**修复包** `(120, 245)` / `(840, 395)` 于第 `15/35/55/75s` 刷新，伤血拾取 `+1 HP`；到时在伤害后比较控制积分 |

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/arena-strategy.jpg" alt="战略对战模式" width="100%" /><br />
      <sub>战略模式：控制区、双侧修复包与动态威胁弹道</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/kill-banner.jpg" alt="击杀瞬间反馈" width="100%" /><br />
      <sub>击杀瞬间微震与顶部电竞击杀播报</sub>
    </td>
  </tr>
</table>

<details>
<summary>展开：命令行批量评测 & 生产环境构建命令</summary>

批量评测等待每轮算法决策再步进物理，适合正式多种子排行（赛报默认保存至 `results/match-<时间戳>.json`，可用 `--out` 指定）：

```bash
# 默认四份算法跑一场标准混战
npm run battle

# 连续 50 个不同种子（标准模式）
npm run battle -- --bots gpt,gemini,glm4,minimax --seed 1801 --repeat 50 --vary-seeds

# 战略对战：10 种子 × 4 次出生位置轮换（共 40 场）
npm run battle -- --bots gpt,qwen,glm4,gemini --seed 201 --repeat 10 --vary-seeds --rotate-spawns --ruleset strategy

# 1v1 循环赛 / 同种子重复三次检查复现
npm run battle:1v1
npm run battle:repeat
```

生产环境构建与启动（可通过 `HOST` / `PORT` 调整地址）：

```bash
npm run build
NODE_ENV=production npm start
```

</details>

---

## 3. 项目结构与算法接入

```text
浏览器观战页面 ── WebSocket ── 本地服务端 (Arena / Tournament)
                                     │
                              固定步长物理引擎
                                     │
                           独立 Worker + vm 沙箱
```

| 目录 / 文件 | 说明 |
| --- | --- |
| `bots/<id>/bot.js` | 各模型独立编写的坦克控制算法 |
| `src/engine/` | 地图碰撞、两阶段步进、子弹反弹、伤害与战略规则 |
| `src/sandbox/` | `acorn` 静态校验、Worker 隔离、超时保护与异常处理 |
| `src/server/` | 实时对战服务、批量赛程、历史记录接口与 SHA-256 溯源 |
| `src/client/` | 单屏观战界面、轻拟真坦克建模、插值渲染与动态弹道降噪 |
| `tests/` | 引擎、战略规则、沙箱、评测、插值与 WebSocket 自动化测试 |
| `results/` | 网页实时对战记录与历史批量评测原始赛报 |

所有参赛算法使用统一的同步函数入口（完整观测字段、禁用 API 与接入流程见 [docs/algorithm-contract.md](docs/algorithm-contract.md)）：

```js
function decide(observation) {
  return { move: 'forward', turn: 'left', turnAmount: 0.5, fire: true };
}
```

常用开发与校验命令：

```bash
npm run validate:bots   # 校验默认四份算法
npm test                # 运行全部自动化测试（65 项）
npm run build           # TypeScript 类型检查 + 前端构建
npm run export:showcase # 重新生成公开 Elo 天梯与精选回放数据
npm run build:pages     # 构建 GitHub Pages 纯静态展示版
```

---

## 4. 模型天梯、能力画像与赛后报告

- **模型天梯**：基于 330 场官方归档赛报，使用动态天梯分（Elo）跨对手组合统一计算 8 个模型的综合实力，支持任意双模型叠加对比六维能力雷达图与风格标签。
- **赛后报告**：每场对战结束后展示完整伤害、自伤、命中率、执行耗时、SHA-256 版本指纹与时间线，并支持一键复盘重赛。

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/model-leaderboard.jpg" alt="AI 模型天梯与六维能力雷达图" width="100%" /><br />
      <sub>Elo 天梯榜与双模型六维能力雷达对比</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/match-report.jpg" alt="赛后报告与版本指纹" width="100%" /><br />
      <sub>单场详细赛报、SHA-256 指纹与关键时间线</sub>
    </td>
  </tr>
</table>

<details>
<summary>展开：各模型实战表现观察摘要</summary>

| 模型 | 评测观察 |
| --- | --- |
| GPT | 两轮评测均排名第一，胜率与自伤控制表现突出，全程 0 超时。 |
| Gemini | 专项赛胜率 26%，平均存活接近 GPT，具备较强竞争力，自伤仍有优化空间。 |
| GLM | 七模型综合排名第二（命中率 15.22%）；面对 GPT + Gemini 组合时胜率降至 4%。 |
| Qwen | 七模型综合平均存活最长（37.48s），新版已加入战略逻辑，待重新评测。 |
| MiniMax | 具备一定进攻能力，但自伤偏高。 |
| Step-5 | 具备命中能力，但累计自伤与超时次数在七模型赛中最高。 |
| DeepSeek | 自伤较少，但进攻转化与存活表现仍有提升空间。 |
| Grok | 平均存活最短，持续生存与创造交战机会能力待提升。 |

</details>

---

## 5. 版本更新记录

版本号遵循主/次版本递增（小优化 `v2.1`～`v2.5`，重大玩法或架构更新 `v3.0`；当前 npm 版本 `2.5.0`）。

- **v2.5 · 战术沙盘地图与动态粒子特效升级**
  - 升级离屏缓存工业战术地砖（`80×80` 交替明暗板块、倒角高光、十字锚点、四角 `SEC` 标线与柔和微暗角），零额外帧率开销。
  - 战略控制区升级为斜纹警戒线占领坪与发光进度弧，修复包升级为嵌入式补给槽与扩散脉冲波纹。
  - 新增坦克行驶/转向渐隐双条履带压痕、子弹撞墙金属火星飞溅、爆炸冲击波烟尘团与残骸持续淡灰残烟。
  - 精简赛后报告页面，同步更新 GLM 战略算法版本。
- **v2.4 · GitHub Pages 纯浏览器实时引擎（真·在线可玩）**
  - 新增纯浏览器端原生 Web Worker 算法沙箱（`BrowserSandboxPool`）与前端实时引擎（`BrowserArena`），直接复用 `MatchEngine` 与 8 份模型源码，零后端依赖即可在浏览器中自由任选模型实时开打。
  - GitHub Pages 从固定录播升级为完整在线实时竞技场，支持自由选人、四车/1v1、标准/战略、战术透视、同局复盘与 `localStorage` 本地历史战绩，并清理旧版 ~3 MB 静态回放文件为仓库减负。
- **v2.3 · 战术透视、电竞反馈与稳定性打磨**
  - 新增「战术透视」开关：实时绘制炮口 1～2 跳反弹激光预测线、反弹菱形节点、敌方锁定准星与红色致命撞击预警线。
  - 新增击杀瞬间微震动效（`≤ 2.2px`）与顶部毛玻璃电竞击杀播报条；在线回放支持点击战况记录一键跳至事件前 2 秒。
  - 修复实时模式开局 Worker 冷启动与高倍速偶发误报异常的问题；修复战斗中暂停按钮因 DOM 重绘偶发丢点击的缺陷。
- **v2.2 · 多维能力画像、Elo 天梯与 GitHub Pages 在线演示**
  - 引擎新增子弹反弹计数 `bounces`、反弹命中 `ricochetHits` 与 1 HP 残血反杀 `clutchKills` 统计。
  - 新增「模型天梯」Tab：基于 330 场官方赛报计算 Pairwise Elo 动态天梯分、避弹效率、自动中文风格标签及双模型可对比 SVG 六维能力雷达图。
  - 新增零后端静态展示模式与 GitHub Pages 自动部署（`.github/workflows/pages.yml`），内置 3 场精选实战回放。
- **v2.1 · 观战体验重构与评测稳定性升级**
  - 现代轻拟真坦克建模（倒角车体、金属烤漆、固定光源投影、差速动态履带、开火后坐力、战损残骸）与浅战术网格。
  - 动态威胁弹道着色（游离弹自动淡化、高危弹高亮带色边尾迹）+ 战局飘字（`+1 HP` / `+1 分` / `自伤`）+ 受击血条短闪。
  - 极简亮色单屏界面：可折叠顶部配置抽屉、1v1 直接选 2 人并实时同步 HUD、顶栏「实时战场 / 赛后报告」Tab 切换、同局复盘与最近对战历史。
  - 引擎改为两阶段步进（先全员移动再全员开火），跳过阵亡坦克 Worker 决策，批量评测放宽防死循环硬超时至 `100ms` 消除调度误判，63 项测试全绿。
- **v2.0 · 战略对战与评测升级**
  - 新增战略模式（控制区积分 + 定时修复包）及对应观测字段与胜负判定。
  - 新增 GLM、Gemini 候选模型（扩充至 8 个），批量评测支持多种子、出生位轮换与 SHA-256 溯源，归档 330 场赛报。
- **v1.0 · 基础坦克算法竞技场**
  - 建立本地 WebSocket + Canvas 观战平台、30 tick/s 物理引擎与 Worker 沙箱，支持四车混战、1v1、永久反弹与 6 个初始候选模型。
