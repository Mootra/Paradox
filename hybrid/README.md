# Hybrid 移植实验

[回到项目](../README.md) · [发展史](../docs/HISTORY.md) · [对局记录](../evidence/hybrid.csv)

上游为 [Cichlider/killfield 的固定提交](https://github.com/Cichlider/killfield/tree/888c7b6776dde5b772b8fcdbc2c281e6054159ca)。策略元数据指向 `v17b_gs_league_u352.pt`，schema 24。仓库保留[上游许可全文](LICENSE.upstream)、[文件哈希](sources.json)、本地移植代码与 [XL 适配层参数](adapter.json)。上游 `hybrid.bin` 由构建者从原项目取得。

## 本地构建

在仓库根目录用 Node.js 24 运行。第一条命令联网读取固定提交中的 LICENSE、hybrid.json、hybrid.bin，逐一校验 SHA-256。只在本机 `build/` 生成两个 JS。第二条命令在合成状态上做接口检查。

```sh
node hybrid/build.cjs --download
node tools/check.cjs --hybrid
```

如果已有上游检出目录，可执行 `node hybrid/build.cjs /path/to/killfield`。也支持把三个原文件放在同一目录。加 `--check` 仅在内存中构建和核对两份脚本。哈希参见[实验摘要](../evidence/experiments.json)，任何上游输入或输出不匹配都会报错。已有不同内容的同名文件不会被覆盖。

| 输出 | 大小 | 行为 |
|---|---:|---|
| `Paradox-Hybrid-Port.js` | 1,425,671 字节 | 使用上游 261,501 个浮点数，对 18 个离散动作打分 |
| `Paradox-Hybrid-XL.js` | 2,588,375 字节 | 冻结上游网络，增加 822,275 个适配参数，输出连续动作 |

两者使用 [V6.1 的感知与投影代码](../models/Paradox-V6.1-RL.js)，按上游布局构造 1,028 维观测。大图使用局部窗口，在多人局中主要跟踪最近的对手。速度单位、碰撞和多人交互存在近似。XL 用 V6.1 投影前的动作分数做监督训练，部署时不再执行教师的策略网络。

## 来源与分发

移植参考上游的[策略计算](https://github.com/Cichlider/killfield/blob/888c7b6776dde5b772b8fcdbc2c281e6054159ca/viewer/src/hybrid.js)、[观测定义](https://github.com/Cichlider/killfield/blob/888c7b6776dde5b772b8fcdbc2c281e6054159ca/engine/src/duel_obs.rs)和[动作顺序](https://github.com/Cichlider/killfield/blob/888c7b6776dde5b772b8fcdbc2c281e6054159ca/engine/src/score.rs)。两份构建都内嵌上游声明。上游许可范围说明明确提及源码，本仓库不对上游权重另作授权。生成物包含该权重，请在再分发前核对原项目条款。
