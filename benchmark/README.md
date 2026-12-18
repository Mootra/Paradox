# Paradox 本地测评

[回到项目](../README.md) · [自训练与算力架构](../docs/TRAINING.md) · [计时与复现](PERFORMANCE.md) · [C++ 核心](kernels.cpp) · [回归用例](test.cjs) · [当前局限](../docs/HISTORY.md#当前局限)

用固定地图比较策略。赛场来自 [huxint/game-benchmark 的固定提交](https://github.com/huxint/game-benchmark/tree/b312f7ab5fed889d0d29a603abe4200977c2de5e/src/engine)，与 Paradox V7 开发时保存的五个引擎源文件一致。沿用它的地图生成、碰撞、命令校验和胜负判定，C++ 加速策略中的神经网络计算。对局在本机运行，不会向赛场提交代码或成绩。

## 第一次运行

从 Paradox 仓库根目录开始。需要 Node.js 24、npm 和 C++17 编译器。Windows 使用 64 位 MinGW-w64，确保同一套工具链的 `g++.exe` 和 `dlltool.exe` 位于 PATH 中。

```sh
cd benchmark
npm ci --ignore-scripts
npm run prepare-engine
npm run build
npm test
node cli.cjs --bots "v6.1,v5.1" --maps 32 --seed 1001 --workers 4
```

最后一行跑 32 个种子，每个种子交换一次座位，共 64 场。以后从 `benchmark/` 直接运行最后一行即可。输出依次列出每个选手的执行方式、批次耗时和每秒场数、胜平负、胜率、击杀、自伤淘汰和误伤队友次数。胜率以全部出场次数为分母。

- `npm ci` 只安装锁定版本的 Node-API 头文件。`npm run prepare-engine` 下载五个 TypeScript 文件，也可用 `node engine.cjs /path/to/game-benchmark` 从本地检出目录读取。每次加载都会统一换行并检查 SHA-256。第一次准备后可离线运行。
- 编译器可用 `CXX` 指定，Windows 还可设置 `DLLTOOL`。构建默认针对本机 CPU。换机器请重新构建，也可以使用 `node build.cjs --portable` 关闭本机指令集优化。原生模块和赛场源码保存在本地 `.cache/`。
- 仅运行 JS 对照组可跳过 npm 依赖和编译，在准备好引擎后执行 `node cli.cjs --backend js`。Node 24 的类型擦除 API 可能输出实验性功能提示。
- 默认仅接受已登记 SHA-256 的脚本。加载自己的文件可用 `node cli.cjs --trusted --bots "./mine.js,v6.1"`。**只运行你检查过的代码。** 工作线程可访问 Node 环境和本机文件，无法隔离不可信脚本。

## 排赛与导出

```sh
node cli.cjs --bots "v6.1,v6,v5.1" --maps 16 --out league.json
node cli.cjs --bots "v6.1,v5.1" --near 97 --maps 16 --size 15x9
node cli.cjs --mode team --bots "v5.1,v6.1,v7a,v6,v4.1,v5" --ff --maps 8
node cli.cjs --mode ffa --bots "v5.1,v6.1,v7a,v6" --maps 16
node cli.cjs --help
```

| 模式 | 座位与场次 | 默认游戏时长上限 |
|---|---|---|
| `duel` | 每对选手在每个种子各打两场，交换座位。`--near` 指定近身起点距离，单位为像素 | 45 秒 |
| `team` | 依次交替分队，第一、三、五位同队。每个种子打两场，第二场互换两队位置。`--ff` 开启友伤 | 90 秒 |
| `ffa` | 每个种子一场，下一张图循环移动一位。地图数取人数的倍数可平衡座位 | 90 秒 |

`--seed` 是起始种子，之后逐张加一。`--seconds` 修改游戏时长上限，超时未分胜负按平局计。`--workers` 默认按可用内存和处理器数量选择，至多四个，手动最多 64 个。程序按完成顺序派发下一场，结果按赛程顺序保存。单次工作线程请求超过 120 秒会终止整批并报错。

`--out` 只创建新文件。JSON 中的 `meta` 记录引擎提交、Node 版本、CPU、脚本摘要与实际内核。`jobs[i].slots` 按座位列出选手下标，`results[i].winner` 是获胜座位下标，组队时取获胜队首位，平局为 −1。`stats` 按座位记录决策次数、出手、击杀、自伤淘汰和误伤队友次数。`scores` 汇总到选手。重复计时时，`results` 和 `scores` 只保留首轮，`passes` 保存每轮用时，非对照模式下的多轮成绩也保存在 `passes`。

## 加速范围

| 输入 | 实际执行 |
|---|---|
| `v6`、`v6.1` | C++ 执行量化网络的全连接层，JS 保留循环状态更新和动作采样 |
| `port`、`xl` | C++ 执行 Hybrid 中的矩阵计算。先按 [Hybrid 说明](../hybrid/README.md)在仓库根目录构建两个脚本 |
| `v5`、`v5.1` | C++ 执行三层预测器。`v5.1` 指 Compact，普通版和两参数版可用文件路径加载 |
| `v3`、`v4`、`v4.1`、`v7a`、自行修改或后续未归档的文件 | 保留 JS，仍可多线程跑不同对局。`v7a` 指候选 A；`V7`（`C` / `V7.1 D`）、`V8`、`H-B` 与 `R2A / R2B` 等后续脚本未随本仓库分发，且无专用 `kernels.cpp` 加速，需使用 `--trusted` 传入本地路径运行 |

[适配器](native.cjs)按脚本内容校验，只在内存中替换已知函数。每个线程复用已打包的权重，每场、每个座位单独创建记忆和随机数流。SIMD 的不同通道并行计算多个输出，用双精度按原脚本顺序累加，禁用快速浮点重排和乘加融合。这样可以避免舍入变化在后续几百次决策中放大。

## 如何验证结果

```sh
node cli.cjs --bots "v6.1,v6" --maps 12 --seed 926012 --workers 2 --warmup 4 --rounds 4 --compare
node cli.cjs --bots "v6.1,v5.1" --maps 8 --profile --clock real
```

- `npm test` 首先把 JS 结果和[旧测评器独立记录的 15 场](reference.json)对照，覆盖常规、近身、开关友伤的组队和 16 人混战。每行记录获胜座位、结束时的物理帧号、各座位的五项统计。随后用 C++ 模式正序、倒序各跑一次，核对每局的动作、状态摘要与统计。另有矩阵边界、尾列、偏移量和赛程测试。
- `--compare` 在相同线程数、相同种子下交替安排两种后端。每个决策回合将校验后的动作及回合结束时的主要场上状态写入 SHA-256，逐局比较摘要、结束帧、胜负和统计，任一不符就报错。只在比较模式下计算摘要。
- 默认 `--clock fixed` 将策略直接使用的 `Date.now()` 固定为零，按座位给 `Math.random()` 播种。模拟时间照常推进。`--clock real` 允许策略按实际用时提前结束搜索，结果可能受负载影响。`--profile` 分开统计各选手决策、状态构造和赛场推进时间。两者都不能和 `--compare` 同用。
- 本地评测不模拟线上脚本隔离和超时处罚。原始 `V6` 实验与后续 `V7` 赛场快照存在版本差异，且此处固定的引擎提交不包含后续房间的四类新地形与新出生逻辑。复核历史胜率请用[保存的逐局记录](../evidence/README.md)，这里的计时用于比较同一批新对局。
