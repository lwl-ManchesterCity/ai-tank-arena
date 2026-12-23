# 算法接口与模型接入

## 状态

各参赛算法位于 `bots/<id>/bot.js`，模型来源请以各自文件和元数据为准；元数据可能尚未同步更新。比赛在本地执行算法，不进行实时模型调用。

## 算法契约

每个 `bots/<id>/bot.js` 是纯 JavaScript 文件，必须定义同步函数：

```js
function decide(observation) {
  return { move: 'forward', turn: 'none', fire: true };
}
```

- `move`: `forward | backward | stop`
- `turn`: `left | right | none`
- `turnAmount`: 可选，0 到 1 的有限数字，控制本 tick 转向幅度；省略时为 1，`turn: 'none'` 时不转。最大转速为每秒 1.6π 弧度，30 tick/s 下每 tick 最多转 9.6°。非法值使整条动作无效。
- `fire`: 布尔值
- 不得返回 Promise；不得联网、读文件、访问 `process`、`require`、`import`、`fetch`、`eval` 等。
- 输入输出完整类型见 `src/shared/types.ts` 的 `Observation` 和 `TankAction`。
- 地图 960×640，角度使用弧度，x 向右、y 向下，0 弧度指向右侧。
- 坦克为半径 17 的圆形碰撞体，生命 3，移动 90 像素/秒，射击冷却 0.6 秒；车身与炮管一起转动。
- 子弹速度 300 像素/秒、半径 3，无寿命限制，可反弹并伤害发射者；碰到坦克消失。墙体碰撞使用沿各轴扩展子弹半径的矩形，墙角按方形近似。炮口被墙或边界阻挡时不开火、不消耗冷却。
- 开局在可通行区域按种子随机生成位置和朝向，坦克相距至少 160。每 tick 按两阶段执行：所有存活坦克先同步更新冷却、转向与移动，再统一判定开火，随后结算子弹运动与伤害。90 秒结束时按存活、生命、对敌伤害、击杀依次比较；完全相同或无人存活为平局。
- 算法在坦克存活期间每 tick 接收一次观测（阵亡后不再调度决策）；实时观战对 Worker 设 20ms 超时，批量确定性评测设 100ms 防死循环硬超时并持续记录每 tick 真实执行耗时。
- 输入只包含自己的状态、存活敌人和场上子弹；没有随机 API 调用需求，算法应保持确定性。

## 战略对战（可选规则）

网页「玩法规则」选择战略对战，批量评测使用 `--ruleset strategy`。标准对战仍使用原观测格式；战略对战在观测中新增 `selfId`（你的模型 ID）和 `strategy`。现有动作接口继续有效。

- `strategy.controlZone`：`{ x, y, radius, ticksPerPoint, holderId, contested, progressTicks }`。控制区中心为 `(480, 200)`，半径 42。存活坦克中心位于区内且只有一辆坦克占区时，连续独占 90 tick（3 秒）增加 1 分，之后重新计时。无人、多人争夺或占领者变更时，进度清零。`strategy.controlScores` 是每个参赛模型 ID 对应的累计积分。
- `strategy.repairPacks`：每项为 `{ id, x, y, radius, available, nextSpawnTick, respawnIntervalTicks, healAmount }`。两个修复点分别在 `(120, 245)`、`(840, 395)`，每个半径 24。第 450、1050、1650、2250 tick（15、35、55、75 秒）刷新，每点最多保留一个。只有存活且未满血的坦克进入范围才会拾取，恢复 1 HP（最多 3）。若多人同时进入，离中心最近者获得，距离相同则等待分出先后。`nextSpawnTick: null` 表示无后续刷新。
- 控制与拾取均在当 tick 子弹伤害处理完毕后结算，禁止复活。在战略模式中最后一辆存活坦克立即获胜；90 秒上限按存活、生命、对敌伤害、控制积分、对敌击杀依次比较。全部被击毁或最高分并列仍为平局。
- 子弹运动、永久反弹以及伤害判定沿用标准模式。客户端方向提示和反弹闪点只用于观战。
- 赛报的 `ruleset` 标识本场玩法，`stats` 新增 `controlPoints`、`repairsCollected`，关键事件时间线包含 `control` 和 `repair`。正式比较应在相同玩法下进行。

## 接入新模型或更新算法

1. 在比赛进程外向模型提供完整的算法契约、当前玩法规则和禁用 API 列表，使用一致的任务要求生成算法。
2. 将模型生成的 `bot.js` 写入 `bots/<id>/`。接入新模型时，在 `BOT_CATALOG`（`src/shared/constants.ts`）中登记 ID、显示名称、颜色和文件路径。
3. 记录模型来源、生成时间和提示词版本；现有元数据应随算法更新。每场赛报也会记录实际参赛算法的 SHA-256 指纹。
4. 运行算法校验和 `npm test`。`npm run validate:bots` 校验默认四份算法；其他候选算法可使用 `npm run battle -- --bots id1,id2,id3,id4` 进行实际对战验证，检查异常、超时和非法动作。
5. 使用相同种子检查复现，再通过多种子及出生位置轮换比较算法。分别使用 `--ruleset standard`、`--ruleset strategy` 测试两种玩法。

生成脚本不得写入 API Key，不得把 Key 注入 Worker 或比赛环境。不得在 `decide`、引擎、Worker 或页面中加入实时模型调用。

## 安全边界

`vm` 用于限制脚本全局对象，Worker 用于超时终止和故障隔离；该组合不是运行恶意代码的绝对安全边界。只应加载经过静态校验、人工审阅和沙箱测试的算法。第一版不承诺防御恶意原生代码攻击或资源耗尽型拒绝服务。
