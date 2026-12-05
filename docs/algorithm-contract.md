# 算法接口与后续真实模型接入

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
- 开局在可通行区域按种子随机生成位置和朝向，坦克相距至少 160。90 秒结束时按存活、生命、对敌伤害、击杀依次比较；完全相同或无人存活为平局。
- 算法每 tick 接收一次观测；父进程对 Worker 决策设置 20ms 超时，实际结果也可能受调度影响。
- 输入只包含自己的状态、存活敌人和场上子弹；没有随机 API 调用需求，算法应保持确定性。

## 接入真实模型的步骤（需用户确认后另行实施）

1. 确认 DeepSeek、GPT、Grok、Qwen 的完整模型 ID 和 OpenCode Go 调用入口。
2. 在项目外的受控生成环境调用模型，提示词必须包含上面的完整契约、游戏规则和禁用 API 列表。
3. 将每个模型返回的单个 `bot.js` 写入对应目录，备份现有测试算法。
4. 更新对应 `metadata.json`：填写 `modelId`、生成时间、prompt 版本、校验结果，将 `source` 从 `builtin-test` 改为实际来源。
5. 运行 `npm run validate:bots` 和 `npm test`。不得跳过沙箱与非法动作测试。
6. 运行 `npm run battle:repeat`，确认固定种子复现，再运行 `npm run battle:1v1` 比较算法质量。
7. 只有四份算法全部通过后，才替换页面参赛算法。生成过程与比赛进程必须分离。

生成脚本不得写入 API Key，不得把 Key 注入 Worker 或比赛环境。不得在 `decide`、引擎、Worker 或页面中加入实时模型调用。

## 安全边界

`vm` 用于限制脚本全局对象，Worker 用于超时终止和故障隔离；该组合不是运行恶意代码的绝对安全边界。只应加载经过静态校验、人工审阅和沙箱测试的算法。第一版不承诺防御恶意原生代码攻击或资源耗尽型拒绝服务。
