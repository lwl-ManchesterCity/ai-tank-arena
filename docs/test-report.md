# 验收记录

日期：2026-12-03

## 自动化测试

```text
npm test
Test Files  3 passed (3)
Tests       35 passed (35)
```

覆盖范围：

- 引擎 15 项：动作白名单、移动、转向、边界、障碍物、坦克碰撞、射击冷却、子弹生命周期、砖墙/钢墙、伤害、击杀、90 秒上限、种子随机数。
- 沙箱 16 项：语法、禁用 API、正常返回、异常隔离、无限循环终止、非法动作回退、运行时 process 拒绝、多 Worker 故障隔离。
- 集成 4 项：四算法完整混战、相同种子复现、双车对战、WebSocket 状态与开始/暂停/继续/速度/重置命令。

其他检查：

```text
npm run typecheck   通过
npm run build       通过，Vite 产物已生成
npm run validate:bots 通过，四算法 × 三种子均返回合法动作
生产模式 HTML 与 WebSocket 初始状态冒烟测试通过
```

## 四车混战

命令：

```bash
npm run battle -- --repeat 3 --out results/ffa-repeat.json
```

结果：种子 `20261203`，三场均完成 2700 tick（90 秒），胜者均为 DeepSeek 测试算法；固定种子复现检查通过。完整数据见 `results/ffa-repeat.json`。

## 1v1 循环赛

命令：

```bash
npm run battle:1v1 -- --out results/duel-round-robin.json
```

结果：六组对阵各进行两场并交换出生位置，共 12 场全部完成。GPT 测试算法 5 胜 1 负，Grok 3 胜 3 负，DeepSeek 3 胜 3 负，Qwen 1 胜 5 负。完整数据见 `results/duel-round-robin.json`。

## 浏览器验收

在 `http://127.0.0.1:5177` 实际完成：

- WebSocket 连接成功，初始四车血量均为 3/3。
- 启动后 tick、时间、存活数实时变化，Canvas 绘制战场。
- 完整结束一场比赛，Grok 测试算法获胜。
- 血量、击杀记录、算法诊断和赛后统计表均显示。
- 开始、速度切换按钮可用；暂停、继续、重置另由 WebSocket 集成测试覆盖。

说明：4× 速度用于加速页面验收，会出现 Worker 繁忙诊断；正式固定种子比较使用 CLI。实时页面在极端调度负载下不保证与 CLI 逐 tick 一致，详见 README“已知问题”。
