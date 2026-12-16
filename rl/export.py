"""Rebuild both released policies from numeric tensors. No training or pickle."""
import base64
import hashlib
import json
from pathlib import Path
import subprocess

import numpy as np

HERE = Path(__file__).resolve().parent
LAYERS = ("e1", "e2", "b1", "b2", "enc", "norm", "res", "wx", "wh", "mix", "head")


def pack(archive):
    weights = {}
    with np.load(archive, allow_pickle=False) as tensors:
        if len(tensors.files) != 2 * len(LAYERS) or sum(x.size for x in tensors.values()) != 317125:
            raise ValueError("Unexpected tensor count or size")
        for key in LAYERS:
            w = tensors[key + ".weight"]
            bias = tensors[key + ".bias"]
            if w.dtype != np.float32 or bias.dtype != np.float32 or w.shape[0] != bias.size:
                raise ValueError(f"Invalid tensors for {key}")
            if key == "norm":
                weights[key] = [w.tolist(), bias.tolist()]
                continue
            scale = np.maximum(np.abs(w).max(axis=1) / np.float32(127), np.float32(1e-10))
            q = np.clip(np.rint(w / scale[:, None]), -127, 127).astype(np.int8)
            weights[key] = [w.shape[1], w.shape[0], base64.b64encode(q).decode("ascii"),
                            scale.tolist(), bias.tolist()]
    return json.dumps(weights, separators=(",", ":"), allow_nan=False)


def build(version):
    def source(file):
        return (HERE / file).read_text(encoding="utf-8")

    sensor = subprocess.check_output(
        ["node", "-e", "process.stdout.write(require('./try_projection.cjs')"
         ".convert(require('fs').readFileSync('sensor.js','utf8')))"], cwd=HERE
    ).decode("utf-8")
    action = source("action.js").replace("TEMPERATURE", "0.16").replace(
        "STYLE", "Math.floor(Math.random()*3)"
    )
    weights = pack(HERE / f"{version.lower()}.npz")
    program = (
        f"// @name Paradox\n// @description {version} RL · Continuous recurrent PPO, local inference\n"
        f"{action}\n{sensor}\n{source('actor.js')}\nconst paradoxActor=initActor({weights});\n"
    )
    return program.encode("utf-8")


if __name__ == "__main__":
    for name in ("V6", "V6.1"):
        data = build(name)
        original = HERE.parent / "models" / f"Paradox-{name}-RL.js"
        if data != original.read_bytes():
            raise SystemExit(f"Export differs from {original.name}")
        print(original.name, hashlib.sha256(data).hexdigest(), "byte-identical")
