# Paradox

迷宫坦克游戏的单文件 JavaScript 策略。从规则寻路、小型运动预测器到循环强化学习，仓库保留了可以直接运行的版本、模型参数，以及能从逐局记录复算的实验结果。

**[阅读发展史](docs/HISTORY.md)** · [C++ 本地测评](benchmark/README.md) · [分批成绩](evidence/RESULTS.md) · [接口示例](examples/step.cjs) · [RL 浮点权重](rl/README.md) · [Hybrid 构建](hybrid/README.md)

## 选一个版本

| 用途 | 文件 | 选择依据 |
|---|---|---|
| 常规单挑 | [V6.1 RL](models/Paradox-V6.1-RL.js) | 317,125 参数的循环策略，支持连续动作。第二轮常规单挑胜场最多，收益集中在少数对手 |
| 多人混战、开启友伤的组队 | [V5.1 Compact](models/Paradox-V5.1-Compact.js) | 规则规划结合小型预测网络。第二轮多人表现更好，单文件为 97,953 字节 |
| 加载器要求显式声明两个参数 | [V5.1 两参数版](models/Paradox-V5.1-2arg.js) | 入口声明为 `update(state, memory)` |
| 研究无神经网络的规划 | [V7 Algorithm 候选 A](experiments/Paradox-V7-A.js) | 独立开发样本，尚未按正式版验收 |
| 比较迁移与蒸馏 | [Hybrid Port / XL](hybrid/README.md) | 提供适配器和构建脚本，上游权重单独取得 |

### 运行

在兼容的游戏脚本加载器中，一次只加载一个文件。`models/` 里的脚本已经内嵌所需参数，运行时不需要网络、GPU、包管理器或 Python。仓库不含游戏本体。

在仓库根目录用 Node.js 24 运行以下命令，可以先看一次动作输出，再校验文件摘要和接口。

```sh
node examples/step.cjs
node tools/check.cjs
```

每局为每名玩家创建独立的 `memory = {}`，跨帧复用。每个决策帧调用 `update(world, me, memory)`，返回 `{ move, turn, shoot }`。前两项是 −1 到 1 的数，最后一项是布尔值。旧接口把 `me` 放进第一个参数。完整字段和合成局面见[最小示例](examples/step.cjs)。RL 有采样，同一输入可返回不同动作。

## 本地批量测评

[测评器](benchmark/README.md)沿用固定版本的 game-benchmark 引擎，用 C++ 加速网络推理，支持多线程循环赛、近身开局、组队和混战。在同一台机器的两个工作线程上，V6.1 对 V6 的 24 场对局耗时中位数从 9.98 秒降至 2.31 秒。纯规则策略继续使用 JS。[分场景计时与限制](benchmark/PERFORMANCE.md)

按[首次安装说明](benchmark/README.md)准备好引擎和编译环境后，在仓库根目录运行以下命令。第一条跑 64 场换边对局，第二条逐局核对 JS 和 C++ 模式下的动作、状态摘要与成绩。

```sh
node benchmark/cli.cjs --bots "v6.1,v5.1" --maps 32 --workers 4
node benchmark/cli.cjs --bots "v6.1,v6" --maps 12 --seed 926012 --workers 2 --warmup 4 --rounds 4 --compare
```

## 如何理解胜率

下表只比较 [RL 第二轮的同批对局](evidence/rl2.csv)。常规单挑使用 64 张新图、21 个对手和两个出生位。胜率以全部场次为分母，平局不计胜。多人局按每版实际胜场展示。

| 场景 | 每版局数 | V5.1 Compact | V6 RL | V6.1 RL |
|---|---:|---:|---:|---:|
| 常规单挑 | 2,688 | 90.40% | 91.37% | **92.63%** |
| 近身开局 | 1,008 | **83.04%** | 82.64% | 82.14% |
| 3 对 3，关友伤 | 126 | **105** | 94 | 104 |
| 3 对 3，开友伤 | 126 | **101** | 91 | 88 |
| 16 人混战 | 126 | **61** | 35 | 41 |

加粗仅标出样本中的最高值。V6.1 常规单挑比 Compact 多赢 60 场，但面对其中 12 个对手时胜场更少。把地图和对手一起重抽，胜率差的中间 95% 为 −2.83 至 +8.00 个百分点。[发展史](docs/HISTORY.md)拆解了这 60 场的来源，以及哪些改动在对照实验中有效。

所有成绩来自本地模拟。部分对手参加过训练或开发，线上排名与跨设备耗时未验证。V6.1 在旧版 `single` 场景没有按断言首帧出手。一次本地 Chrome 测试中，5,400 次调用有一次达到 5.2 毫秒。[已知限制与测量摘要](evidence/experiments.json)

## 复核与再利用

- [逐局统计](evidence/README.md)包含匿名对手、地图种子、座位、胜负和个人统计。`python tools/results.py` 重算成绩、配对差值与区间。
- [RL 导出](rl/README.md)保留 V6 和 V6.1 的完整浮点策略张量。`python rl/export.py` 重新量化并与发布脚本逐字节比较。两条 Python 命令均需 NumPy。
- [历史源码](archive/)和[历代 Paradox 单文件](models/)按原始快照保存。模型名从 V5 起固定为 **Paradox**，版本号与构建方式另列。[SHA256SUMS](SHA256SUMS)可用于核对文件。

项目自有代码和模型参数采用 [MIT 许可](LICENSE)。[Hybrid 的来源与上游许可](hybrid/README.md)单列。仓库不分发第三方游戏引擎、其他参赛者的脚本或完整训练环境。
