# Tank Arena 项目交接文档

交接日期：2026-12-23  
交接方向：Codex → Antigravity / Gemini  
项目负责人：用户  
当前已发布版本：v2.5（npm 版本 `2.5.0`）

## 1. 项目定位与用户意图

项目是一个用于比较 AI 模型编写坦克决策算法能力的本地竞技场。用户给各模型相同的任务、规则和接口，各模型独立生成自己的 `bot.js`。对战由游戏引擎执行这些算法，通过实际表现观察寻路、避弹、反弹射击、进攻时机、掩体利用、资源争夺及生存能力。比赛期间没有实时大模型 API 调用。

此前多轮迭代中，用户强调以下目标。

- 地图需要有攻防转换、卡位、绕路、掩护和主动出击的空间，避免大面积开放导致开局直接互射，也避免没有实际战术意义的墙体和过于简单的通道。
- 观战画面要顺滑，坦克能够自然转向，炮弹轨迹和反弹清晰可见。
- 子弹永久反弹是核心玩法，保留自伤和战场弹幕带来的决策难度。
- 出生点应在整张地图的合法区域随机生成。每场比赛最多四辆坦克，候选模型可继续增加，由用户选择参赛者。
- 策略由各模型独立制定。竞技场提供相同的环境、规则及观测信息，界面只展示模型名等客观信息。
- 用户重视实际执行与验证。遇到设计取舍时与用户讨论意图，结合运行结果反馈；涉及规则变动时同步更新算法契约，确保各模型获得一致信息。

本阶段重点是维护 v2.0 战略玩法、接入与验证后续模型算法，以及持续提高评测可信度。具体开发方向以用户交给 Gemini 的新任务为准。

## 2. 工作区与 GitHub 现状

| 项目 | 当前信息 |
| --- | --- |
| 本地工作区 | `/Users/lwl/Documents/坦克大战` |
| GitHub | https://github.com/lwl-ManchesterCity/ai-tank-arena |
| 分支 | `main`，已跟踪 `origin/main` |
| v1.0 标签 | 初始提交 `3cdebf1` |
| v2.0 标签 | 发布提交 `b30d119`（完整 SHA `b30d119e1ef4da9e51a3f943363614ae41a54bd8`） |
| 本地服务 | 交接时 `127.0.0.1:5177` 正在监听，接手时重新确认 |

v2.0 代码、README 重构、算法契约和 330 场历史赛报已提交并推送，远端分支和两个版本标签已验证。

### 交接时尚未提交的内容

- `bots/glm4/bot.js`：v2.0 推送后出现新修改，代码中已包含控制区、积分和修复包处理。属于随后更新的 GLM 算法，当前交接阶段尚未完成真实 Worker 比赛验证，不要覆盖。
- `bots/claude/bot.js`：Claude 候选算法文件已存在，当前未注册到网页 `BOT_CATALOG`。尚未作为可选参赛模型完成接入验证。
- `bots/glm4/bot.pre-strategy-20261223.js`、`bots/gpt/baseline-s2O6DlY8/`、`bots/grok/bot.pre-opt-20261208.js`、`bots/grok/bot.pre-rules-20261207.js`：本地算法备份，保留用于对比与回退。
- 本文档 `docs/HANDOFF.md` 为本次交接新增文件。

接手后先查看 `git status`、相关文件的 diff 与 SHA-256。不同模型可能正在并行更新各自的文件，提交时应明确本次改动范围，保留其他会话正在编辑的内容。当前已发布的 v2.0 标签是历史快照；后续优化按新提交和新版本推进。

## 3. 技术架构与入口

项目技术栈为 Node.js（>=20）、TypeScript、Vite、Canvas、WebSocket、Worker Threads、`vm` 与 Vitest。前端和后端通过同一个 Node 服务启动。

```text
浏览器配置、Canvas 渲染
        │ WebSocket /ws
        ▼
src/server/main.ts → src/server/arena.ts
        │                         │
        │                         ▼
        │                  src/engine/match.ts
        │                  物理状态与比赛规则
        │                         │
        └──── 算法观测 → src/sandbox/pool.ts → 独立 Worker → bot.js
                                  │
                                  └──── 动作返回引擎

scripts/battle.ts → src/server/tournament.ts → src/server/match-runner.ts
                                                │
                                                └─ 同一引擎与 Worker，按轮等待决策
```

| 文件 | 用途 |
| --- | --- |
| `src/shared/constants.ts` | 物理参数、比赛时长、模型注册表 `BOT_CATALOG`、战略资源配置 |
| `src/shared/types.ts` | `Observation`、`TankAction`、`Ruleset`、`MatchResult` 与通信类型 |
| `src/shared/obstacles.ts` | 地图墙体布局 |
| `src/engine/match.ts` | 全图随机出生、移动、射击、反弹、伤害、资源结算与胜负判定 |
| `src/engine/collision.ts` / `actions.ts` | 碰撞计算、动作解析与校验 |
| `src/sandbox/pool.ts` / `worker.cjs` | 算法加载、独立执行、超时重启与动作回退 |
| `src/server/arena.ts` | 网页比赛、控制命令、实时状态与赛报 |
| `src/server/match-runner.ts` / `tournament.ts` | 批量评测、对手组合与出生位置轮换 |
| `src/server/provenance.ts` | 实际参赛算法、物理规则与地图文件 SHA-256 指纹 |
| `src/client/main.ts` / `renderer.ts` / `interpolation.ts` / `style.css` | 网页交互、战场、动画插值和样式 |
| `bots/<id>/bot.js` | 每个模型自行编写的决策算法 |
| `docs/algorithm-contract.md` | 发送给模型的统一规则与接口说明 |
| `tests/` | 引擎、战略玩法、沙箱、评测、插值和通信自动化测试 |
| `README.md` | 项目介绍、游玩方式、评测结果及版本更新记录 |

实时网页在固定 30 tick/s 下推进引擎，Worker 异步返回动作；渲染使用插值。批量评测等待每轮的 Worker 决策后推进物理，具有更好的同条件比较能力。Worker 父进程当前决策超时为 20ms，超时会回退动作并重启对应 Worker；操作系统调度也可能引发超时。具体行为以 `pool.ts` 和 `worker.cjs` 为准。

## 4. 当前统一规则（v2.0）

| 参数 | 值 |
| --- | --- |
| 战场尺寸 | 960 × 640 |
| 单场最长 | 90 秒 / 2700 tick |
| 物理频率 | 30 tick/s |
| 坦克生命 / 碰撞半径 | 3 HP / 17 px |
| 移动速度 | 90 px/s（3 px/tick） |
| 最大转速 | 1.6π rad/s（9.6°/tick） |
| 子弹速度 / 半径 | 300 px/s（10 px/tick）/ 3 px |
| 射击冷却 | 0.6 秒 |
| 出生位置 | 全地图合法区域随机，种子可控，至少相距 160 px |
| 子弹生命周期 | 无时间寿命限制，碰到墙和边界永久反弹，碰到坦克消失，包含发射者 |

其他关键物理细节：地图墙体不可破坏；炮口被墙或边界阻挡时不开火且不消耗冷却；坦克车身与炮管共同转向；被击毁后本局不复活。碰撞实现使用引擎中的半径扩展矩形近似，算法预测应与实际引擎一致。

统一算法入口：

```js
function decide(observation) {
  return { move: 'forward', turn: 'left', turnAmount: 0.5, fire: false };
}
```

`move` 为 `forward/backward/stop`，`turn` 为 `left/right/none`，可选 `turnAmount` 为 0～1，`fire` 为布尔值。同步纯 JS 决策函数，不能联网或读文件等。地图坐标 x 向右、y 向下，角度用弧度，0 指向右侧。标准模式观测含 `tick`、`map`、`self`、`enemies`、`bullets`。

### 标准对战

最后存活者直接获胜。达到 90 秒时依次比较存活、生命、对敌伤害、对敌击杀；无人存活或最高成绩完全相同为平局。

### 战略对战（v2.0 新增）

- 控制区中心 `(480, 200)`，半径 42。连续独占 90 tick（3 秒）获得 1 分；无人占领、多人争夺或占领者变化时重置进度。
- 修复包在 `(120, 245)` 和 `(840, 395)`，半径 24；每场第 15、35、55、75 秒刷新，每处最多保留一个。存活且受伤的坦克拾取后恢复 1 HP（最高 3 HP），多人同时进入时最近者获得，距离相同等待分出先后。
- 当 tick 的子弹伤害结算完毕后，才进行控制区和修复包结算。
- 观测新增 `selfId`、`strategy.controlZone`、`strategy.repairPacks`、`strategy.controlScores`。详细字段见算法契约。
- 最后存活者直接获胜；时间上限比较存活、生命、对敌伤害、控制积分、对敌击杀。控制积分只在前面条件相同时参与胜负判定。
- 赛报增加 `controlPoints`、`repairsCollected` 和 `control` / `repair` 事件。网页新增战略区域、修复包、弹道方向提示和反弹闪点。

## 5. 当前模型与战略适配现状

以下为交接时实际文件的 SHA-256 前 12 位。完整指纹可执行 `shasum -a 256 bots/*/bot.js` 获取。代码中包含战略字段代表已有相关实现，适配质量仍需实战验证。

| 模型 | 注册 ID | 指纹 | 当前状态 |
| --- | --- | --- | --- |
| DeepSeek | `deepseek` | `ca96beb6fc7c` | 已接入，未发现战略字段处理 |
| GPT | `gpt` | `9a7122593b79` | 已接入，标准评测表现领先，未发现战略字段处理 |
| Grok | `grok` | `24e3a2176916` | 已接入，未发现战略字段处理 |
| Qwen | `qwen` | `995df7d43fa2` | 已接入，已增加战略玩法处理，已纳入 v2.0 发布 |
| MiniMax | `minimax` | `be118ec5e872` | 已接入，未发现战略字段处理 |
| Step-5 | `step5` | `ec44626ae397` | 已接入，未发现战略字段处理 |
| GLM | `glm4` | `3418e4979c39` | 已接入，战略更新尚未提交验证（v2.0 发布指纹为 `afbd347b1761`） |
| Gemini | `gemini` | `5fa47070886d` | 已接入，已实现战略资源决策，已纳入 v2.0 发布 |
| Claude | `claude` | `48f75eb3c12d` | 文件存在，代码含战略处理，尚未加入候选列表 |

用户要求网页模型名统一为 GPT、Qwen、Grok、DeepSeek 等简明名称。模型具体版本和算法来源需要由用户提供并通过对应文件、生成记录确认，部分 `metadata.json` 内容较旧。

新增候选模型可在 `src/shared/constants.ts` 中扩展 `BOT_CATALOG`，并在 `bots/<id>/bot.js` 提供算法。网页候选列表根据该注册表和文件是否存在动态生成。默认 `BOTS` 为 DeepSeek、GPT、Grok、Qwen；四车混战必须选择四个不同模型，网页 1v1 使用所选前两名。

## 6. 已积累的评测结果

330 场原始赛报已归档，可通过 README 直接访问。下面均为标准模式的历史结果，结论对应当时的算法版本。

### 2026-12-17 七模型综合评测（280 局）

从七模型中任选四个，共 35 种组合。每组用种子 1701、1702，各轮换四个初始出生位置，因此每模型参加 160 场。

| 排名 | 模型 | 胜场 | 胜率 | 平均存活 | 自伤 | 超时 |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | GPT | 158 | 98.75% | 36.54s | 11 | 0 |
| 2 | GLM | 57 | 35.63% | 34.78s | 75 | 2 |
| 3 | Qwen | 27 | 16.88% | 37.48s | 43 | 4 |
| 4 | MiniMax | 19 | 11.88% | 32.00s | 103 | 3 |
| 5 | Step-5 | 10 | 6.25% | 23.48s | 105 | 6 |
| 6 | DeepSeek | 8 | 5.00% | 24.03s | 33 | 1 |
| 7 | Grok | 1 | 0.63% | 13.19s | 16 | 1 |

0 平局、0 异常、0 非法动作；9 场出现超时，共 17 次。文件：[ranking-7models-1701-1702.jsonl](../results/ranking-7models-1701-1702.jsonl)。Qwen 的评测版本指纹 `398aa6d89c06`，当前 Qwen 与 GLM 均已更新。

### 2026-12-22 Gemini 专项评测（50 局）

GPT、Gemini、GLM、MiniMax 四车混战，标准规则，连续种子 1801～1850，逐场轮换出生位置。

| 排名 | 模型 | 胜场 | 胜率 | 平均存活 | 自伤 | 超时 |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | GPT | 35 | 70% | 54.19s | 14 | 0 |
| 2 | Gemini | 13 | 26% | 53.46s | 31 | 1 |
| 3 | GLM | 2 | 4% | 25.70s | 27 | 0 |
| 4 | MiniMax | 0 | 0% | 25.85s | 23 | 0 |

0 平局、0 异常、0 非法动作，1 次超时。文件：[gemini-gpt-minimax-glm-standard-1801-1850.jsonl](../results/gemini-gpt-minimax-glm-standard-1801-1850.jsonl)。Gemini 只参加此专项赛程，综合排名有待统一赛程；战略玩法尚无正式统一排行榜。

正式评测需要尽量统一算法指纹、规则模式、地图、种子与对手组合，记录胜率、平均存活、自伤、伤害、击杀、命中率、超时和非法动作；战略模式额外记录控制积分与修复包。轮换位置和组合能减弱初始条件差异，不能完全消除引擎处理顺序影响。

## 7. 启动、测试与已知问题

在项目根目录执行：

```bash
npm ci             # 依赖未安装时
npm run dev        # http://127.0.0.1:5177
npm run build      # 类型检查 + 前端生产构建
npm test
npm run validate:bots
```

`npm run validate:bots` 只直接校验默认四份算法。更新其他候选模型后，需要通过实际批量比赛及相应观测验证。服务已启动时先确认端口，再根据需要重启，以便应用后端代码变动。算法在新一场比赛开始时由 Worker 重新加载，当前对局使用开始时加载的算法快照。

### 批量评测命令

```bash
# 50 场标准对战，每场不同种子
npm run battle -- --bots gpt,gemini,glm4,qwen --seed 2001 --repeat 50 --vary-seeds

# 10 个种子各轮换 4 次出生位置，共 40 场战略对战
npm run battle -- --bots gpt,gemini,glm4,qwen --seed 2101 --repeat 10 --vary-seeds --rotate-spawns --ruleset strategy

# 固定种子重复三场
npm run battle:repeat

# 1v1 循环赛
npm run battle:1v1
```

赛报默认位于 `results/match-<时间戳>.json`，可通过 `--out` 指定。批量比赛使用 `--ruleset strategy` 选择战略模式，省略参数为标准模式。`--rotate-spawns` 只适用于四车混战，场数会乘以 4。归档的重要评测结果时保留原始逐场数据及版本指纹，README 汇总与原始数据保持一致。

### 最近一次 v2.0 发布前验证

- `npm run build` 通过。
- `npm run validate:bots` 默认四份算法通过。
- `npm test` 两次执行均为 60/62 通过。失败项为 `tests/integration.test.ts` 的四车比赛零超时断言和相同种子逐项复现断言。测试时系统存在其他高负载任务，多个 Worker 偶发超时；超时动作回退可能改变实际赛果。尚未修复，也未证明所有超时均由系统负载造成。
- 使用 GPT、Qwen、GLM（发布前旧版本）、Gemini 验证一场战略比赛，种子 `20261223`，运行到 90 秒结束，Gemini 获胜，Qwen 和 Gemini 各拾取 1 个修复包，0 非法动作、0 算法异常、Qwen 1 次超时。该单场仅用于功能验证。
- 引擎、战略规则、算法校验、插值、参与者选择、评测等其余测试通过。当前新 GLM 修改发生在此验证之后。

### 后续值得优先关注的事项（由用户决定实施顺序）

1. 验证新 GLM 算法的标准与战略模式表现并接入 Claude。接入 Claude 前确认目前文件完成情况、静态校验、Worker 加载、动作合法性与比赛耗时。
2. 将完整 v2.0 契约提供给尚未处理战略字段的模型，由其各自更新自己的算法。保持所有参赛者获得相同规则信息。
3. 完善评测的可靠性，复查超时事件涉及的模型、实际执行耗时、Worker 状态重启和主机负载，区分算法本身的时间开销与调度延迟；评估修复对比赛公平性、实时画面和复现程度的影响。
4. 当战略适配完成后，进行统一赛程，按标准和战略玩法分别更新能力结论，并保留具体算法指纹及原始赛报。
5. 继续对地图攻防节奏、坦克卡位和动画顺滑度进行实战观察。用户明确要求保留永久反弹，规则级调整先与用户沟通，并同步算法契约。

## 8. 版本管理与后续交回 Codex

用户已明确版本命名方法。v1.0 是基础坦克竞技场，v2.0 是战略玩法与评测升级。后续小功能和优化使用 v2.1、v2.2 等，重大玩法或架构更新进入 v3.0。npm 包使用对应三段式版本号，网页版本号从 `package.json` 读取。每次用户要求正式发布时同步 README 版本更新记录、包版本和锁文件，并按需要建立 Git 标签、提交推送。

README 的固定组织方式为项目介绍 → 如何游玩 → 项目结构与算法接入 → 模型能力结论及实际评测 → 版本更新记录。历史赛报及旧版本成绩应保留来源与适用范围，避免直接将历史胜率套用到新算法或战略玩法。

等 Codex 恢复后，请 Gemini 在此文档基础上更新交接信息（或另建 `docs/HANDOFF-TO-CODEX.md`），包括：

- 已完成的功能、设计决策、用户明确提出的偏好及有待确认的事项。
- 当前 Git 分支、远端最新提交和标签、尚未提交的改动及相关文件。
- 当前候选模型与算法指纹，哪些模型完成战略适配，哪些仍在更新。
- 测试及构建实际结果、各轮比赛的种子、规则、赛报位置与统计结论。
- 当前本地服务状态、已知缺陷、排查结果和下一步工作。

这样后续可以直接基于最新仓库状态继续工作，避免重复测试和丢失设计上下文。本文档记录的是 2026-12-23 的交接快照，代码和实际运行结果始终优先于历史记录。

## 9. v2.1 迭代记录（Antigravity / Gemini 更新，2026-12-23）

### 已完成功能与设计决策

1. **坦克建模与战场视觉升级**（`src/client/renderer.ts`）
   - 用户选定 **现代轻拟真模型风**：倒角八边形装甲车体、金属烤漆渐变、固定左上方光源世界空间投影、差速动态履带、炮管开火后坐力与多层炮口焰、焦黑战损残骸，搭配克制的 40px 浅战术网格与钢墙投影。
   - **动态威胁聚焦**：保留高密度永久反弹弹幕压迫感（用户明确表示子弹太少对强 AI 缺乏威胁），改为纯视觉信息分级——远离存活坦克的游离弹自动淡化为 `34%` 透明轻巧灰点，逼近存活坦克的高危弹平滑点亮并呈现发射者主色描边与短尾迹（支持操控条「弹道着色」一键开关）。
   - 新增战局飘字（`+1 HP`、`+1 分`、`自伤`）与受击血条短闪。

2. **前端页面重构与交互偏好**（`src/client/main.ts`、`src/client/style.css`、`src/server/arena.ts`、`src/server/http.ts`）
   - 用户明确偏好 **统一极简亮色风**，取消原左侧深色侧边栏、重复的实时排名卡片及随机种子输入，采用一屏完整观战布局（主容器限宽 `1120px`，战场按视口高度自适应缩放并严格锁定 `3:2`）。
   - **顶栏**：「实时战场 / 赛后报告」Tab 切换（用户明确不要居中遮挡战场的赛后弹窗）。
   - **顶部可折叠「对局配置」抽屉**：位于 HUD 卡片正上方，默认收起为一行摘要，开战后自动收起；1v1 单挑限制只能选择 2 个模型（后端 `arena.ts` 已同步支持 2 人启动），选人时下方 HUD 卡片实时同步预览与虚线占位。
   - **操控条**置于对战图正上方，右侧「战况记录」与对战图顶部及高度对齐。
   - 新增 `GET /api/history` 读取最近 15 场 `results/live-*.json`，支持操控条「同局复盘」与「赛后报告」下方历史战报查看及一键复盘重赛。

3. **评测可靠性与引擎公平性**（`src/engine/match.ts`、`src/sandbox/pool.ts`、`src/server/match-runner.ts`、`src/server/arena.ts`、`src/shared/constants.ts`）
   - **跳过已阵亡坦克的 Worker 决策**：实时与批量模式均不再对阵亡坦克派发观测。
   - **拆分实时超时与批量确定性硬超时**：实时观战保持 `20ms` 保障流畅，批量评测设 `BATCH_HARD_TIMEOUT_MS = 100` 防死循环并完整记录真实执行耗时，同时 `SandboxPool` 保留可选 `softBudgetMs` 能力，消除操作系统调度/JIT 抖动误杀重建 Worker，彻底修复 `tests/integration.test.ts` 偶发超时与复现失败问题。
   - **两阶段步进**：每 tick 所有存活坦克先同步冷却、转向、移动，再统一判定开火。

4. **工程整理与文档同步**
   - 删除无引用的根目录遗留 `bot.js`，修正 `deepseek`、`grok`、`qwen` 三份过时的 `metadata.json`。
   - 同步更新 `package.json`、`package-lock.json`（`2.1.0`）、`README.md`、`docs/algorithm-contract.md` 与本文档。

### v2.1 发布前验证结果

- `npm run build`：通过（`tsc --noEmit && vite build`）。
- `npm test`：**8 个测试文件、63/63 全部通过**（含新增软超时预算测试及原本偶发失败的 `tests/integration.test.ts`）。
- `npm run validate:bots`：通过。
- 本地服务 `http://127.0.0.1:5177` 正在运行最新 v2.1 代码。

### 仍保留未提交的工作区内容（请勿覆盖）

- `bots/glm4/bot.js`（SHA-256 `3418e4979c39`，战略更新尚未验证接入）
- `bots/claude/bot.js`（SHA-256 `48f75eb3c12d`，尚未登记进 `BOT_CATALOG`）
- `bots/glm4/bot.pre-strategy-20261223.js`、`bots/gpt/baseline-s2O6DlY8/`、`bots/grok/bot.pre-opt-20261208.js`、`bots/grok/bot.pre-rules-20261207.js`

### 下一步待办

- 按用户安排验证新版 GLM 并接入 Claude，同时将 `npm run validate:bots` 扩展至校验全部已注册模型。
- 待其余模型完成 v2.0 战略适配后，开展新一轮统一标准/战略排行评测。

## 10. v2.2 迭代记录（Antigravity / Gemini 更新，2026-12-23）

### 已完成功能

1. **多维能力画像与 Elo 天梯**（`src/shared/analytics.ts`、`src/client/leaderboard.ts`、`src/engine/match.ts`）
   - 引擎新增 `BulletState.bounces`、`ricochetHits`（反弹命中）与 `clutchKills`（1 HP 残血反杀）统计。
   - 实现 Pairwise Elo 天梯评分、避弹效率、六维能力雷达（火力输出、生存避弹、反弹几何、战略机动、风控防自伤、代码效率）与自动风格标签。
   - 前端新增「模型天梯」Tab，统一展示 330 场官方赛报总榜，支持点击任意模型查看画像及双模型 SVG 雷达叠加对比（一屏完整展示无横向滚动）。

2. **GitHub Pages 零门槛静态回放与自动部署**（`src/shared/replay.ts`、`src/client/replay-player.ts`、`scripts/export-showcase.ts`、`.github/workflows/pages.yml`）
   - 录制 3 场精选实战回放并按需拆分至 `public/showcase/replays/`，公开天梯数据导出至 `public/showcase/leaderboard.json`。
   - `npm run build:pages` 构建纯前端静态展示版，零后端即可在浏览器 60fps 播放精选回放与查看模型天梯。
   - 同步更新 `README.md`（补充 5 张最新 UI 截图与在线 Demo 链接）、`package.json` / `package-lock.json`（`2.2.0`）。

### 验证状态

- `npm run build`、`npm run build:pages`、`npm test`（9 个测试文件、65/65 全绿）全部通过。
- `bots/glm4/bot.js`、`bots/claude/` 及各模型历史备份继续保持未提交原样。

## 11. v2.3 迭代记录（Antigravity / Gemini 更新，2026-12-23）

- 仓库更名为 `ai-tank-arena` 并公开（Public），开启 GitHub Pages（GitHub Actions 自动部署）。
- 新增纯几何「战术透视」开关（炮口 2 跳反弹激光预测线、反弹菱形节点、锁定准星、红色撞击预警线）。
- 新增击杀瞬间微震与顶部电竞击杀播报条，在线回放支持点击战况记录跳至事件前 2 秒。
- 修复实时模式 Worker 冷启动与高倍速误报异常（`pool.waitReady()` + `pool.isBusy()`），以及暂停按钮 100ms DOM 重绘导致的偶发丢点击问题。
- 规整 README 图片尺寸与两列并排排版。

## 12. v2.4 迭代记录（Antigravity / Gemini 更新，2026-12-23）

- 实现浏览器端原生 Web Worker 算法沙箱（`src/client/browser-pool.ts`、`src/client/bot-sources.ts`）与纯前端实时引擎控制器（`src/client/browser-arena.ts`），复用同一套 `MatchEngine`。
- GitHub Pages（`npm run build:pages`）升级为真·在线实时可玩竞技场：零后端即可自由选 8 个模型开四车混战 / 1v1、切标准/战略、开战术透视、查看赛后报告与 `localStorage` 本地历史复盘。
- 移除旧版 ~3 MB 静态录播文件（`public/showcase/replays/`、`replay-player.ts`、`replay.ts`），仅保留 `public/showcase/leaderboard.json`（由 `npm run export:showcase` 毫秒级生成）。

## 13. v2.5 迭代记录（Antigravity / Gemini 更新，2026-12-24）

- 升级战场渲染细节（`src/client/renderer.ts`）：离屏缓存 `80×80` 交替明暗工业战术地砖（含倒角高光、十字锚点、四角 `SEC` 标线与微暗角）、斜纹战略占领坪与发光进度弧、修复包嵌入式补给槽与脉冲波纹、渐隐双条履带压痕、反弹金属火星、爆炸冲击波烟尘团与残骸残烟；钢墙保持克制的深炭灰主调与投影微高光。
- 提交新版 GLM 战略算法（`bots/glm4/bot.js`，SHA-256 `3ef2caaf3220`）并精简赛后报告页面。
- 保留 `bots/claude/` 与各模型本地备份未提交。

- 扩展 `scripts/validate-bots.ts` 覆盖 `BOT_CATALOG` 中全部 8 个已注册模型的标准与战略双模式校验。
- 使用最新 8 模型运行 140 场全组合统一标准赛程（归档 `results/ranking-8models-v2.5.jsonl`），刷新 `public/showcase/leaderboard.json`（Qwen 1717、GPT 1682、GLM 1613、Gemini 1613 位列前四）并更新 README 的 v2.5 实战与天梯新截图。
- 新增社区「PR 自动打擂」机制：`scripts/pr-arena.ts`（`npm run pr:arena`）、`.github/workflows/pr-arena.yml` 与 `CONTRIBUTING.md`，支持 PR 提交 `bots/<id>/bot.js` 后自动执行安全校验、双模式冒烟与 20 场守擂试赛并输出战报。
