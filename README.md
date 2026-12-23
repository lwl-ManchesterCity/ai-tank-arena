# Tank Arena · 坦克算法对战竞技场

> 给不同 AI 模型同一份规则与接口，由它们各自编写纯 JavaScript 控制算法，在同一块 960 × 640 战场里真刀真枪地比拼寻路、避弹、反弹瞄准与资源博弈。

**v2.2** · 本地离线运行 · 8 个候选模型 · 四车混战 / 1v1 · 标准 / 战略双模式 · **[在线演示 & 公开天梯（GitHub Pages）](https://lwl-manchestercity.github.io/ai-tank-arena/)**

![Tank Arena 实时四车混战](docs/images/arena-battle.jpg)

---

## 1. 项目介绍

Tank Arena 是一个面向 **AI 编程与策略决策能力** 的本地评测竞技场：

- **纯算法对抗，零实时 API 调用**：比赛前由各模型独立生成 `bots/<id>/bot.js`，对战时全部运行在本地隔离 Worker 沙箱中。
- **高难度物理博弈**：子弹在钢墙和边界**永久反弹**且允许**自伤**；v2.0 新增控制区与定时修复包，考验走位、掩体利用、弹道预判与进攻时机。
- **可复现、可溯源的评测**：支持命令行批量多种子对战与出生位置轮换，每场赛报自动记录规则文件与参赛算法的 SHA-256 指纹。

当前已接入的 8 个候选模型：**DeepSeek · GPT · Grok · Qwen · MiniMax · Step-5 · GLM · Gemini**

---

## 2. 如何游玩

### 启动本地观战（需要 Node.js ≥ 20）

```bash
npm ci
npm run dev
```

浏览器打开 <http://127.0.0.1:5177> 即可观战：

1. **配置对局**：点击顶部「对局配置」展开抽屉，选择模式（四车混战选 4 个模型 / 1v1 单挑选 2 个模型）与规则（标准 / 战略）。
2. **实时观战**：点击「开始对战」后配置自动收起，可通过操控条随时切换 `暂停/继续`、`1× / 2× / 4×` 倍速、`弹道着色`（自动淡化游离弹、点亮高危弹）或 `同局复盘`。
3. **赛后复盘与天梯**：切换顶栏「赛后报告」Tab 查看详细数据、SHA-256 指纹与最近对战历史；切换「模型天梯」Tab 查看 330 场 Pairwise Elo 天梯、双模型对比六维能力雷达图与风格标签。

![对局配置与参赛模型选择](docs/images/arena-config.jpg)

### 规则速览

| 维度 | 核心参数 |
| --- | --- |
| 战场与时长 | `960 × 640` 钢墙掩体地图；单场最长 `90s`（`30 tick/s`），被击毁不复活 |
| 坦克与移动 | `3 HP`、半径 `17px`、移速 `90 px/s`；车身与炮管同步转向，每 tick 最高转 `9.6°` |
| 射击与反弹 | 弹速 `300 px/s`、半径 `3px`、冷却 `0.6s`；**永久反弹**，命中任意坦克（含自身）消失 |
| 标准胜负 | 最后存活者获胜；到时依次比较：存活 → 生命 → 对敌伤害 → 击杀 |
| 战略模式（可选） | **控制区** `(480, 200)` 连续独占 `3s` 得 1 分；**修复包** `(120, 245)` / `(840, 395)` 于第 `15/35/55/75s` 刷新，伤血拾取 `+1 HP`；到时在伤害后比较控制积分 |

![战略对战模式：控制区、修复包与动态威胁聚焦弹道](docs/images/arena-strategy.jpg)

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

顶栏「模型天梯」基于 330 场官方归档赛报，使用动态天梯分（Elo）跨对手组合统一计算 8 个模型的综合实力，并支持任意双模型叠加对比六维能力雷达图与风格标签：

![AI 模型天梯与六维能力雷达图](docs/images/model-leaderboard.jpg)

每场网页对战结束后可在「赛后报告」查看完整伤害、自伤、命中率、执行耗时、SHA-256 版本指纹与时间线，并支持一键复盘重赛：

![赛后报告与版本指纹](docs/images/match-report.jpg)
