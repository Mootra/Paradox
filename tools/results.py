"""Recount public game records, validate pairing, and render evidence/RESULTS.md."""
import argparse
from collections import Counter, defaultdict
import csv
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parents[1] / "evidence"
PHASES = {
    "legacy": "早期对照", "components": "V5 组件实验", "v5": "V5 首轮混战",
    "compact": "V5.1 Compact", "rl1": "V6 首轮", "rl2": "V6.1 第二轮",
    "projection": "RL 几何修正对照", "hybrid": "Hybrid 移植", "algorithm": "V7 算法实验",
}
MODES = {
    "normal": "常规单挑", "close": "近身开局", "shift": "变更尺寸", "prospect": "额外对手",
    "teamOff": "组队关友伤", "teamOn": "组队开友伤", "ffa": "16 人混战",
    "direct": "直接交手", "ablation": "组件实验", "projection": "开发图单挑",
}
BASE = {"components": "geometry", "compact": "V4.1", "rl1": "V5.1c",
        "rl2": "V5.1c", "hybrid": "Port", "algorithm": "V6.1"}
FIELDS = "mode,model,seed,seat,opponent,result,self,ally,shots,kills".split(",")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_games(path):
    groups = defaultdict(lambda: defaultdict(dict))
    with path.open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        require(reader.fieldnames == FIELDS, f"Header in {path}")
        for row in reader:
            mode, version, opp = row["mode"], row["model"], row["opponent"]
            require(mode in MODES and row["result"] in {"W", "D", "L"}, row)
            key = (int(row["seed"]), int(row["seat"]), opp)
            require(all(int(row[k]) >= 0 for k in FIELDS[6:]) and key[0] > 0, row)
            require(0 <= key[1] < (16 if mode == "ffa" else 6 if mode.startswith("team") else 2), row)
            group = groups[(mode, opp if mode == "direct" else "")][version]
            require(key not in group, f"Duplicate {path} {mode} {version} {key}")
            group[key] = row
    for (mode, target), models in groups.items():
        first = next(iter(models.values()))
        require(all(g.keys() == first.keys() for g in models.values()), f"Unpaired {path} {mode}")
        if mode not in ("teamOff", "teamOn", "ffa"):
            for seed, seat, opp in first:
                require((seed, 1 - seat, opp) in first, f"Missing side {seed} {opp}")
    return groups


def wins(games):
    return {key: int(row["result"] == "W") for key, row in games.items()}


def interval(a, b):
    # Sample whole maps. The opponent list, both seats and variants stay paired.
    per_map = defaultdict(list)
    for key in a:
        per_map[key[0]].append(a[key] - b[key])
    require(len({len(v) for v in per_map.values()}) == 1, "Unequal map weights")
    effect = np.array([np.mean(per_map[s]) for s in sorted(per_map)])
    rng = np.random.default_rng(9125641)
    draws = rng.choice(effect, size=(20000, len(effect))).mean(axis=1)
    lo, hi = 100 * np.quantile(draws, [0.025, 0.975])
    return f"{100*effect.mean():+.2f} [{lo:+.2f}, {hi:+.2f}]"


def roster_check(group):
    a, b = wins(group["V6.1"]), wins(group["V5.1c"])
    maps = sorted({k[0] for k in a})
    opponents = sorted({k[2] for k in a})
    require((len(maps), len(opponents)) == (64, 21), "Wrong second-round roster")
    z = np.array([[sum(a[m, p, o] - b[m, p, o] for p in [0, 1]) / 2
                   for o in opponents] for m in maps])
    rng = np.random.default_rng(216729)
    rows = rng.multinomial(64, [1/64]*64, size=10000)
    columns = rng.multinomial(21, [1/21]*21, size=10000)
    samples = np.sum((rows @ z) * columns, axis=1) / (64 * 21)
    lo, hi = 100 * np.quantile(samples, [0.025, 0.975])
    delta = z.mean(axis=0)
    text = [f"常规单挑中，V6.1 相对 Compact 在 {sum(delta > 0)} 个对手上多赢，"
            f"{sum(delta == 0)} 个持平，{sum(delta < 0)} 个少赢。"
            f"同时重抽地图与对手后，差值的中间 95% 为 {lo:+.2f} 至 {hi:+.2f} 个百分点。",
            "", "| 对手 | Compact 胜 | V6.1 胜 | 相差场数 |", "|---|---:|---:|---:|"]
    for opp in opponents:
        left, right = (sum(g[k] for k in g if k[2] == opp) for g in (b, a))
        text.append(f"| {opp} | {left} | {right} | {right-left:+d} |")
    return text


def render():
    lines = ["# 分批复算结果", "", "本页由 `python tools/results.py --write` 从同目录 CSV 生成。[字段与方法](README.md) · [发展史](../docs/HISTORY.md)",
             "", "胜率含平局。表末列是相对本批基线的胜率差与按地图配对重抽的 95% 区间，单位为百分点。"
             "直接交手单列，横线表示该行没有另算差值。", ""]
    total = 0
    for phase, title in PHASES.items():
        path = ROOT / (phase + ".csv")
        if not path.exists() and phase == "algorithm":
            continue
        data = read_games(path)
        baseline = BASE.get(phase)
        lines.extend([f"## [{title}]({path.name})", ""])
        if baseline:
            lines.extend([f"本批以 {baseline} 为基线。", ""])
        lines.extend(["| 场景 | 版本 | 地图 | 胜 / 负 / 平 | 胜率 | 自伤 | 误伤 | 未出手落败 | 胜率差与区间 |",
                      "|---|---|---:|---:|---:|---:|---:|---:|---:|"])
        for (kind, target), group in data.items():
            for version, games in group.items():
                count = Counter(row["result"] for row in games.values())
                total += len(games)
                maps = len({key[0] for key in games})
                score = f"{count['W']} / {count['L']} / {count['D']}"
                rate = count["W"] * 100 / len(games)
                self_hits, ally = (sum(int(r[k]) for r in games.values()) for k in ["self", "ally"])
                silent = sum(r["result"] == "L" and int(r["shots"]) == 0 for r in games.values())
                delta = "—"
                if baseline in group and version != baseline and kind != "direct":
                    delta = interval(wins(games), wins(group[baseline]))
                label = MODES[kind] + (" " + target if target else "")
                lines.append(f"| {label} | {version} | {maps} | {score} | {rate:.2f}% | "
                             f"{self_hits} | {ally} | {silent} | {delta} |")
        lines.append("")
        if phase == "rl2":
            lines.extend(roster_check(data["normal", ""]))
            lines.append("")
            group = data["normal", ""]
            diff = interval(wins(group["V6.1"]), wins(group["V6"]))
            lines.extend([f"相对 V6 首版，该批常规单挑的差值与区间为 {diff} 个百分点。", ""])
        if phase == "projection":
            group = data["projection", ""]
            for version in ("V6", "V6.1"):
                diff = interval(wins(group[version]), wins(group[version + "-off"]))
                lines.extend([f"{version} 开启两项修正的差值与区间为 {diff} 个百分点。", ""])
        if phase == "components":
            group = data["ablation", ""]
            inc = interval(wins(group["full"]), wins(group["motion"]))
            lines.extend([f"在运动预测之上增加动作评分，差值与区间为 {inc} 个百分点。", ""])
    lines.append(f"共复算 {total:,} 条对局记录。各批次的问题与抽样条件不同，不计算合并胜率。")
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="refresh the generated Markdown")
    report = ROOT / "RESULTS.md"
    result = render()
    if parser.parse_args().write:
        report.write_bytes(result.encode("utf-8"))
    else:
        require(report.read_text(encoding="utf-8") == result, "RESULTS.md is out of date")
    print(result.splitlines()[-1])
