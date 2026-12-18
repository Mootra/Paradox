# 第一代 RL（R1）：从浮点策略到单文件 JS

[回到项目](../README.md) · [自训练与算力架构](../docs/TRAINING.md) · [选型与评测](../docs/HISTORY.md) · [当前局限](../docs/HISTORY.md#当前局限) · [实验摘要](../evidence/experiments.json)

本目录仅保存**第一代循环 RL（`R1`：`V6` 与 `V6.1`）**的浮点策略张量与导出代码。后续于 `2026-12-17` 至 `2026-12-18` 开展的第二代纯 RL 1v1 路线 `R2A / R2B`（`1,861,098` 参 Actor，Transformer + `GRU-384`）位于独立本地目录，其架构、进度与局限见[发展史](../docs/HISTORY.md)，权重与训练代码暂未随本仓库分发。

两个 NPZ 文件保存对应检查点的全部策略张量。每份有 22 个 float32 数组，共 317,125 个数。转换时逐个核对了数组名、形状和数值，原始 PyTorch 检查点的 SHA-256 保存在实验摘要中。NPZ 可用 `allow_pickle=False` 读取。

| 文件 | 主策略累计有效决策 | 对应单文件 |
|---|---:|---|
| [v6.npz](v6.npz) | 180,013,621 | [V6 RL](../models/Paradox-V6-RL.js) |
| [v6.1.npz](v6.1.npz) | 200,407,937 | [V6.1 RL](../models/Paradox-V6.1-RL.js) |

## 核对导出

在仓库根目录运行以下命令。复核环境为 Python 3.13、NumPy 2.5.5 和 Node.js 24。无须显卡或 PyTorch。

```sh
python rl/export.py
```

[导出器](export.py)按输出通道量化线性层权重，保留浮点偏置、缩放因子和归一化参数。它在内存中拼接 [动作入口](action.js)、[感知](sensor.js)、[几何修正](projection.js) 与 [JS 策略网络](actor.js)，逐字节对照 `models/` 中的原件。两份 JS 的动作采样温度都为 0.16。导出器不会改写发布文件。

## 读取 PyTorch 模型

在 `rl/` 目录，用安装了 NumPy 和 PyTorch 的 Python 运行下例。训练时使用 PyTorch 2.11。示例输入是全零张量，只检查接口和维度。

```python
import numpy as np
import torch
from policy import Actor

actor = Actor().eval()
with np.load("v6.1.npz", allow_pickle=False) as arrays:
    actor.load_state_dict({k: torch.from_numpy(arrays[k]) for k in arrays.files})
with torch.inference_mode():
    parameters, hidden = actor(torch.zeros(1, 256), torch.zeros(1, 128))
print(parameters.shape, hidden.shape)  # [1, 5], [1, 128]
```

输入由 64 个全局与自身特征、4 组各 20 个其他玩家特征、8 组各 14 个动态物体特征组成。两类集合分别用共享编码器、最大池化和平均池化处理。残差层与 128 维 GRU 输出两项连续动作的均值、出手 logit 和两项对数标准差。最终动作还经过采样、可用动作掩码与短时几何修正。新一局要重置隐状态。

## 训练范围

[policy.py](policy.py)保留策略、价值网、辅助头和 PPO 损失定义。历史训练以 64 帧采样，切为 32 帧连续片段，折扣系数 0.996，GAE 参数 0.965，裁剪范围 0.18。对手池混合当时策略、历史快照、独立挑战者、外部脚本和合成策略。计步只累计参加主策略更新的存活玩家决策。

发布的张量仅供策略推理与研究。价值网、优化器状态、完整训练环境及对手池未随仓库分发。这里只能从所选参数复建部署脚本，无法直接续跑原训练。
