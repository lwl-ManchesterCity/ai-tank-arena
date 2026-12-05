# 坦克算法对战竞技场

四个本地坦克算法在独立 Worker 中实时对战。比赛期间不调用任何大模型，也不发起模型 API 请求。

当前参赛者是 **DeepSeek、GPT、Grok、Qwen 四个内置测试算法**，不是真实模型生成结果。真实模型生成阶段尚未执行。

## 环境与安装

- Node.js 20 或更高版本
- npm

```bash
npm install
```

## 启动页面

```bash
npm run dev
```

打开 <http://127.0.0.1:5177>。页面支持开始、暂停、继续、重置、1×/2×/4× 速度、种子输入、四车混战和 DeepSeek vs GPT 双车对战。

生产构建与启动：

```bash
npm run build
NODE_ENV=production npm start
```

默认地址仍为 <http://127.0.0.1:5177>，可用 `HOST` 和 `PORT` 环境变量修改。

## 测试与算法校验

```bash
npm test                # 全部自动化测试
npm run typecheck       # TypeScript 检查
npm run validate:bots   # 加载四份算法并验证多组观测
npm run build           # 类型检查并构建页面
```

## 对战命令

```bash
npm run battle                          # 一场四车混战
npm run battle:repeat                   # 相同种子连续三场，检查复现
npm run battle:1v1                      # 六组 1v1，每组交换出生位置，共十二场
npm run battle -- --seed 42 --repeat 5  # 自定义种子和重复次数
npm run battle -- --mode duel --out results/duel.json
```

结果默认保存到 `results/match-<时间戳>.json`，包含每场排名、伤害、击杀、命中率、存活时间、算法异常、超时、非法动作、总排名和对战矩阵。

CLI 使用有界决策屏障，结果不受浏览器和操作系统调度影响；相同种子与相同算法可复现相同比赛。页面服务端使用非阻塞 Worker 调度，物理循环不等待算法返回。

## 规则

- 地图 960×640，四车自由混战，单局最长 90 秒。
- 坦克生命 3，圆形碰撞体，移动 90 像素/秒，射击冷却 0.6 秒。
- 固定 30 tick/s；子弹速度为 300 像素/秒，没有时间寿命限制，碰到墙体或地图边界会反弹；命中任意坦克（包括发射者）后消失。
- 最后存活者获胜；时间结束按存活、生命、伤害、击杀排序。
- 相同种子控制出生位置扰动；引擎随机数全部来自封装的 mulberry32。
- 算法同步返回 `{ move, turn, fire }`，非法输出回退为停止、不转向、不开火。

## 架构

```text
Canvas 页面 ── WebSocket ── 本地服务器 / 固定步长引擎
                                  │
                                  ├─ 每个算法一个 Worker
                                  ├─ vm 脚本隔离
                                  ├─ 20ms 父进程超时，5ms 函数执行限制
                                  └─ 异常、超时、非法动作回退
```

主要代码：

- `src/engine/`：物理、碰撞、伤害、计时、种子随机数。
- `src/sandbox/`：算法加载、静态校验、Worker 池、超时与回退。
- `src/server/`：WebSocket、实时调度、确定性 CLI 比赛、循环赛统计。
- `src/client/`：Canvas 渲染、控制面板、血量、战斗记录和赛后统计。
- `bots/`：四个内置测试算法及元数据。
- `tests/`：引擎、沙箱、完整混战、复现、1v1 和 WebSocket 测试。

## 已知问题

1. **实时调度与严格复现的边界**：页面以 30 tick/s 推进且不等待 Worker，超时或繁忙时使用回退动作，因此极端负载下的页面比赛可能不同于 CLI 确定性比赛。正式比较请使用 `npm run battle:repeat`；1× 速度下四个内置算法均能在限制内完成。
2. **4× 速度会超过 Worker 吞吐**：页面可能记录 “Previous decision is still running”，该轮使用默认停止动作，并记录一条繁忙诊断，不判定算法超时。正常验收使用 1×。
3. **沙箱不是恶意代码的绝对安全边界**：只加载已审阅算法；`vm` 不防御恶意原生代码或资源耗尽攻击。
4. **暂停/恢复不保存 Worker 在途结果**：恢复后从当前引擎状态继续，旧在途结果会被忽略。
5. 第一版没有回放文件、账号、联机、云端部署或真实模型生成脚本。

## 后续接入真实模型

完整步骤和统一 prompt 内容见 [docs/algorithm-contract.md](docs/algorithm-contract.md)。必须由用户确认模型 ID 和调用入口后再实施；接入过程不得进入战斗循环。

多种子评测：`npm run battle -- --mode ffa --seed 100 --repeat 10 --vary-seeds`。留空 `--vary-seeds` 时重复同一种子用于复现检查；1v1 同样可使用多种子。
