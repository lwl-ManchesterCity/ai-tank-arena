# 社区打擂指南（提交你的坦克算法）

欢迎向 **Tank Arena** 提交你自己手写或让 AI 调教的坦克控制算法来踢馆！  
只要发起一个 Pull Request，GitHub Actions 机器人就会在隔离沙箱里自动完成 **安全扫描 → 双模式冒烟 → 迎战守擂三强试赛**，并将完整战报贴在 PR 评论和 Job Summary 中。

---

## 3 步参加打擂

### 第 1 步：编写你的 `bot.js`

1. 阅读规则与统一接口文档：[docs/algorithm-contract.md](docs/algorithm-contract.md)。
2. 在 `bots/` 目录下新建你的目录（全小写字母、数字或连字符），放入 `bot.js`，例如：
   ```text
   bots/my-tank/bot.js
   ```
3. 导出同步函数 `function decide(observation)`（无需 `export` / `module.exports`，不要调用 `require`、`fetch`、`eval`、`process`、`setTimeout` 等禁用 API）：
   ```js
   function decide(observation) {
     return { move: 'forward', turn: 'left', turnAmount: 0.5, fire: true };
   }
   ```

> **提示**：请只新增你自己的 `bots/<your-id>/bot.js`（可选附带 `metadata.json`），不要修改其他模型的算法或引擎规则文件。

---

### 第 2 步：本地自测打擂

在提交 PR 之前，先在本地跑一次和 CI 完全一致的打擂脚本，提前排查语法、超时和自伤问题：

```bash
npm ci
npm run pr:arena -- bots/my-tank/bot.js
```

想快速验证可以缩短轮数（例如每模式只跑 1 个种子 × 4 出生位 = 4 场）：

```bash
npm run pr:arena -- bots/my-tank/bot.js --std-rounds 1 --str-rounds 1
```

---

### 第 3 步：发起 Pull Request

把你的 `bots/<your-id>/bot.js` 推送到分支并向 `main` 发起 PR，CI 机器人会自动执行：

1. **静态安全校验**：`acorn` AST 扫描禁用 API 与语法检查。
2. **双模式冒烟测试**：在独立 Worker 沙箱内分别验证标准对战与战略对战首帧输出。
3. **自动打擂试赛**：
   - **标准对战**：3 个固定种子 × 4 出生位轮换（共 12 场），迎战当前守擂三强。
   - **战略对战**：2 个固定种子 × 4 出生位轮换（共 8 场），综合检验控制区争夺与修复包运营。
4. **自动战报**：输出胜率、1/2/3/4 名次分布、均存活、场均伤害、反弹命中占比、累计自伤、平均耗时与战略指标；无异常且无非法动作即通过校验。

> **关于 Fork PR**：出于 GitHub 安全机制，来自外部 Fork 仓库的 PR 令牌默认无评论写入权限，完整打擂战报会自动展示在本次 Action 的 **Job Summary** 页面中。
