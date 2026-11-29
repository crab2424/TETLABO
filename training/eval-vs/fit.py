"""形勢判断 AI の E1：シミュの局面（training/puyo-lv5/runs/eval_vs/*.csv）にロジスティック回帰を当てはめて測る。

    python3 training/eval-vs/fit.py                 # 3組すべて（データがある分）
    python3 training/eval-vs/fit.py --kind pvp

- 学習／検証はシードで分ける（seed % 5 == 0 を検証）。引き分けは除く。
- テト×テト・ぷよ×ぷよは「片側の特徴量 g の差 g(A)−g(B)」だけを入力にし、切片なし＝1P と 2P を入れ替えると
  勝率がちょうど 1−p になる（Stockfish WDL と同じ対称性。設計 §4.4）。テト×ぷよは非対称（切片あり）。
- 指標は Brier・log loss・ECE（10 区間）。決着まで 10 秒以上ある局面だけの値を主に見る（設計 §8.3）。
- 結果は training/eval-vs/runs/<kind>_<model>.json（係数・標準化の平均と幅）と report.md。

設計: source_assets/memory/mode/eval_vs/eval-vs-design.md §4・§8
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "training" / "puyo-lv5" / "runs" / "eval_vs"
OUT = Path(__file__).resolve().parent / "runs"
FILES = {"tvt": ["tvt.csv"], "tvp": ["tvp_lv5.csv", "tvp_lv15.csv"], "pvp": ["pvp.csv"]}
HORIZON_MS = 10000


# ── 片側の特徴量（段＝ライン／おじゃま 6 個にそろえる。設計 §4.3）──
def tet_side(d: pd.DataFrame, p: str) -> dict[str, np.ndarray]:
    c = lambda k: d[p + k].to_numpy(np.float64)  # noqa: E731
    surv = 20.0 - c("h_mid")
    inc = c("inc_ready") + c("inc_wait")
    return {
        "surv": surv, "h_max": c("h_max"), "holes": c("holes"), "bump": c("bump"), "well": c("well"),
        "inc": inc, "inc_ready": c("inc_ready"),
        "over": np.maximum(inc - surv + 4, 0),                     # 予告が余裕を食う分
        "a1": c("a1"), "a3": c("a3"), "a6": c("a6"), "a8": c("a8"), "m6": c("m6"),
        "ren_len": c("ren_len_mean10") / 10, "ren_atk": c("ren_atk_mean10") / 10, "ren_atk_max": c("ren_atk_max"),
        "ren_sign": (c("ren_len_mean10") >= 70).astype(np.float64),
        "ren": c("ren"), "b2b": c("b2b"), "gauge": c("gauge"),
    }


def puyo_side(d: pd.DataFrame, p: str, dbg: bool) -> dict[str, np.ndarray]:
    c = lambda k: d[p + k].to_numpy(np.float64)  # noqa: E731
    rate = np.maximum(c("rate"), 1)
    h3 = c("h3")
    hs = np.stack([c(f"h{i}") for i in range(1, 7)], 1)
    q = (c("q_ready") + c("q_wait")) / 6
    surv = 12.0 - h3
    g = {
        "surv": surv, "h_max": hs.max(1), "empty": c("empty_cells") / 6,
        "ign_rows": c("ign_score") / rate / 6, "ign_chains": c("ign_chains"), "ign_need": c("ign_need"),
        "chain_on": c("chain_on"), "chain_rows": c("chain_full_ojama") / 6, "chain_end_s": c("chain_end_ms") / 1000,
        "q": q, "q_ready": c("q_ready") / 6, "over": np.maximum(q - surv + 2, 0),
        "puyos": c("puyos"), "ojama": c("ojama") / 6, "leftover": c("waste_leftover"),
    }
    if dbg:
        g["dbg_pot_rows"] = c("dbg_pot_score") / rate / 6
        g["dbg_fire_rows"] = c("dbg_fire_score") / rate / 6
    return g


TBUCKETS = ((0, 20), (20, 45), (45, 96), (96, 1e9))   # 経過秒（96 秒からマージン）


def design(kind: str, d: pd.DataFrame, variant: str) -> tuple[np.ndarray, list[str], bool]:
    """入力の行列・名前・切片の有無。variant: base（見える情報だけ）/ dbg（ぷよの CPU 探索の参考列も）/ height（高さだけ）/
    time（base の各項を経過時間の帯ごとに別の係数に。差の項のままなので対称性は保つ）"""
    if variant == "time":
        X, names, ic = design(kind, d, "base")
        t = d["t"].to_numpy() / 1000
        blocks, nm = [], []
        for lo, hi in TBUCKETS:
            m = ((t >= lo) & (t < hi)).astype(np.float64)[:, None]
            blocks.append(X * m)
            nm += [f"{n}@{lo}" for n in names]
            if ic:
                blocks.append(m)
                nm.append(f"bias@{lo}")
        return np.hstack(blocks), nm, ic
    cols: dict[str, np.ndarray] = {}
    if kind in ("tvt", "pvp"):
        side = tet_side if kind == "tvt" else (lambda dd, p: puyo_side(dd, p, variant == "dbg"))
        ga, gb = side(d, "a_"), side(d, "b_")
        keys = ["surv", "h_max"] if variant == "height" else list(ga)
        for k in keys:
            cols[k] = ga[k] - gb[k]
        if variant != "height":
            # 相手の攻めが自分の余裕を越える分（交差の項。差を取るので対称のまま）
            if kind == "tvt":
                pa = np.maximum(gb["a6"] + ga["inc"] - ga["surv"] + 4, 0)
                pb = np.maximum(ga["a6"] + gb["inc"] - gb["surv"] + 4, 0)
                cols["press6"] = pb - pa
                pa = np.maximum(gb["ren_atk"] * gb["ren_sign"] + ga["inc"] - ga["surv"], 0)
                pb = np.maximum(ga["ren_atk"] * ga["ren_sign"] + gb["inc"] - gb["surv"], 0)
                cols["press_ren"] = pb - pa
            else:
                pa = np.maximum(gb["chain_rows"] + gb["ign_rows"] + ga["q"] - ga["surv"], 0)
                pb = np.maximum(ga["chain_rows"] + ga["ign_rows"] + gb["q"] - gb["surv"], 0)
                cols["press"] = pb - pa
                cols["big_vs_small"] = np.log1p(ga["ign_rows"]) - np.log1p(gb["ign_rows"])
        return np.stack(list(cols.values()), 1), list(cols), False
    # tvp：A＝テト、B＝ぷよ（非対称）
    gt, gp = tet_side(d, "a_"), puyo_side(d, "b_", variant == "dbg")
    if variant == "height":
        for k in ("surv", "h_max"):
            cols["t_" + k] = gt[k]
            cols["p_" + k] = gp[k]
    else:
        for k, v in gt.items():
            cols["t_" + k] = v
        for k, v in gp.items():
            cols["p_" + k] = v
        cols["press_on_p"] = np.maximum(gt["a6"] / 2 + gp["q"] - gp["surv"], 0)
        cols["press_on_t"] = np.maximum(gp["chain_rows"] + gp["ign_rows"] + gt["inc"] - gt["surv"], 0)
    return np.stack(list(cols.values()), 1), list(cols), True


# ── ロジスティック回帰（ニュートン法・L2）──
def fit_logit(X: np.ndarray, y: np.ndarray, intercept: bool, l2: float = 1e-2, iters: int = 30):
    mu = X.mean(0) if intercept else np.zeros(X.shape[1])
    sd = X.std(0)
    sd[sd < 1e-9] = 1.0
    Z = (X - mu) / sd
    if intercept:
        Z = np.hstack([Z, np.ones((len(Z), 1))])
    w = np.zeros(Z.shape[1])
    n = len(y)
    for _ in range(iters):
        p = 1 / (1 + np.exp(-np.clip(Z @ w, -30, 30)))
        reg = np.r_[w[: X.shape[1]], np.zeros(int(intercept))]
        g = Z.T @ (p - y) / n + l2 * reg / n
        H = (Z * (p * (1 - p))[:, None]).T @ Z / n + np.eye(Z.shape[1]) * l2 / n
        step = np.linalg.solve(H, g)
        w -= step
        if np.abs(step).max() < 1e-7:
            break
    return w, mu, sd


def predict(w, mu, sd, X, intercept):
    Z = (X - mu) / sd
    if intercept:
        Z = np.hstack([Z, np.ones((len(Z), 1))])
    return 1 / (1 + np.exp(-np.clip(Z @ w, -30, 30)))


def metrics(p: np.ndarray, y: np.ndarray) -> dict[str, float]:
    eps = 1e-9
    brier = float(np.mean((p - y) ** 2))
    ll = float(-np.mean(y * np.log(p + eps) + (1 - y) * np.log(1 - p + eps)))
    bins = np.clip((p * 10).astype(int), 0, 9)
    ece = 0.0
    for b in range(10):
        m = bins == b
        if m.any():
            ece += m.mean() * abs(p[m].mean() - y[m].mean())
    return {"brier": round(brier, 4), "logloss": round(ll, 4), "ece": round(float(ece), 4), "n": int(len(y))}


def calib_table(p: np.ndarray, y: np.ndarray) -> list[tuple[str, int, float, float]]:
    out = []
    bins = np.clip((p * 10).astype(int), 0, 9)
    for b in range(10):
        m = bins == b
        if m.sum() > 0:
            out.append((f"{b * 10}-{b * 10 + 10}%", int(m.sum()), float(p[m].mean()), float(y[m].mean())))
    return out


def load(kind: str) -> pd.DataFrame | None:
    fs = [DATA / f for f in FILES[kind] if (DATA / f).exists()]
    if not fs:
        return None
    d = pd.concat([pd.read_csv(f, on_bad_lines="skip") for f in fs], ignore_index=True)
    d = d.dropna().reset_index(drop=True)
    d = d[d["winner"] >= 0].reset_index(drop=True)
    return d


def run(kind: str, report: list[str]) -> None:
    d = load(kind)
    if d is None or len(d) == 0:
        report.append(f"## {kind}\n\nデータなし\n")
        return
    report_run(kind, d, report)
    report_mix(kind, d, report)


def hazard_design(kind: str, d: pd.DataFrame, X: np.ndarray) -> np.ndarray:
    """「決着まで 10 秒を切っているか」を当てる入力。対称な組は向きのない量（両者の小さい方・大きい方・差の絶対値）。"""
    if kind == "tvp":
        return X
    side = tet_side if kind == "tvt" else (lambda dd, p: puyo_side(dd, p, False))
    ga, gb = side(d, "a_"), side(d, "b_")
    return np.stack([np.minimum(ga[k], gb[k]) for k in ga] + [np.maximum(ga[k], gb[k]) for k in ga] +
                    [np.abs(X[:, j]) for j in range(X.shape[1])], 1)


def report_mix(kind: str, d: pd.DataFrame, report: list[str]) -> None:
    """mix：p = h・p_near + (1−h)・p_far。h＝決着まで 10 秒を切っている確率、p_near／p_far は
    それぞれ 10 秒未満／以上の局面だけで当てはめた base。shrink は p_far を定数に置き換えたもの。
    h は向きのない量だけなので、対称な組の 1−p の性質は保つ。"""
    y = (d["winner"].to_numpy() == 0).astype(np.float64)
    te = d["seed"].to_numpy() % 5 == 0
    tr = ~te
    near = (d["end_ms"] - d["t"]).to_numpy() < HORIZON_MS
    X, names, ic = design(kind, d, "base")
    H = hazard_design(kind, d, X)
    wh, muh, sdh = fit_logit(H[tr], near[tr].astype(np.float64), True)
    h = predict(wh, muh, sdh, H, True)
    wn, mun, sdn = fit_logit(X[tr & near], y[tr & near], ic)
    wf, muf, sdf = fit_logit(X[tr & ~near], y[tr & ~near], ic)
    pn, pf = predict(wn, mun, sdn, X, ic), predict(wf, muf, sdf, X, ic)
    c = y[tr & ~near].mean() if ic else 0.5
    hz = metrics(h[te], near[te].astype(np.float64))
    report.append(f"\n決着が近いかの当て（h・検証）：Brier {hz['brier']}・logloss {hz['logloss']}・"
                  f"実際に 10 秒未満の割合 {near[te].mean():.3f}\n")
    report.append("| 混ぜ方 | 全体 Brier | logloss | ECE | 10秒以上前 Brier | logloss | ECE | 10秒未満 Brier |")
    report.append("|---|---|---|---|---|---|---|---|")
    for tag, p in (("mix", h * pn + (1 - h) * pf), ("shrink", h * pn + (1 - h) * c)):
        a, b, n = metrics(p[te], y[te]), metrics(p[te & ~near], y[te & ~near]), metrics(p[te & near], y[te & near])
        report.append(f"| {tag} | {a['brier']} | {a['logloss']} | {a['ece']} | {b['brier']} | {b['logloss']} | {b['ece']} | {n['brier']} |")
        json.dump({"kind": kind, "variant": tag, "names": names, "intercept": ic, "far_const": c,
                   "hazard": {"w": wh.tolist(), "mu": muh.tolist(), "sd": sdh.tolist()},
                   "near": {"w": wn.tolist(), "mu": mun.tolist(), "sd": sdn.tolist()},
                   "far": {"w": wf.tolist(), "mu": muf.tolist(), "sd": sdf.tolist()},
                   "test": a, "test_far": b}, open(OUT / f"{kind}_{tag}.json", "w"), ensure_ascii=False)
    report.append("")


def report_run(kind: str, d: pd.DataFrame, report: list[str]) -> None:
    y = (d["winner"].to_numpy() == 0).astype(np.float64)   # A（tvp はテト）が勝つ
    test = (d["seed"].to_numpy() % 5 == 0)
    far = (d["end_ms"] - d["t"]).to_numpy() >= HORIZON_MS
    tsec = d["t"].to_numpy() / 1000
    games = d.groupby(["seed", "k", "lv_a"]).ngroups
    report.append(f"## {kind}\n\n局数 {games}・局面 {len(d)}（検証 {test.sum()}）・A 勝率（局面の重み） {y.mean():.3f}\n")
    report.append("| モデル | 全体 Brier | logloss | ECE | 10秒以上前 Brier | logloss | ECE |")
    report.append("|---|---|---|---|---|---|---|")
    base_p = np.full(test.sum(), 0.5 if kind != "tvp" else y[~test].mean())
    m0, m1 = metrics(base_p, y[test]), metrics(base_p[far[test]], y[test & far])
    report.append(f"| 定数（{base_p[0]:.3f}） | {m0['brier']} | {m0['logloss']} | {m0['ece']} | {m1['brier']} | {m1['logloss']} | {m1['ece']} |")
    variants = ["height", "base", "time"] + (["dbg"] if kind != "tvt" else [])
    best = None
    for v in variants:
        X, names, ic = design(kind, d, v)
        w, mu, sd = fit_logit(X[~test], y[~test], ic)
        p = predict(w, mu, sd, X[test], ic)
        a, b = metrics(p, y[test]), metrics(p[far[test]], y[test & far])
        report.append(f"| {v} | {a['brier']} | {a['logloss']} | {a['ece']} | {b['brier']} | {b['logloss']} | {b['ece']} |")
        OUT.mkdir(parents=True, exist_ok=True)
        json.dump({"kind": kind, "variant": v, "names": names, "w": w.tolist(), "mu": mu.tolist(), "sd": sd.tolist(),
                   "intercept": ic, "test": a, "test_far": b}, open(OUT / f"{kind}_{v}.json", "w"), ensure_ascii=False, indent=1)
        if v == "base":
            best = (names, w, sd, p, ic)
    # 時間帯別（base）
    names, w, sd, p, ic = best
    yt, tt = y[test], tsec[test]
    report.append("\n時間帯別（base・検証）:\n\n| 経過 | 局面 | Brier | ECE |\n|---|---|---|---|")
    for lo, hi in ((0, 20), (20, 45), (45, 96), (96, 1e9)):
        m = (tt >= lo) & (tt < hi)
        if m.sum() > 50:
            r = metrics(p[m], yt[m])
            report.append(f"| {lo}〜{'' if hi > 1e8 else hi}秒 | {m.sum()} | {r['brier']} | {r['ece']} |")
    rem = (d["end_ms"] - d["t"]).to_numpy()[test] / 1000
    report.append("\n決着までの残り別（base・検証）:\n\n| 残り | 局面 | Brier | 正解の向き |\n|---|---|---|---|")
    for lo, hi in ((0, 3), (3, 10), (10, 30), (30, 1e9)):
        m = (rem >= lo) & (rem < hi)
        if m.sum() > 50:
            r = metrics(p[m], yt[m])
            acc = float(((p[m] > 0.5) == (yt[m] > 0.5)).mean())
            report.append(f"| {lo}〜{'' if hi > 1e8 else hi}秒 | {m.sum()} | {r['brier']} | {acc:.3f} |")
    report.append("\n較正（base・検証・10秒以上前）:\n\n| 予測 | 局面 | 予測の平均 | 実際 |\n|---|---|---|---|")
    pf, yf = p[far[test]], y[test & far]
    for lab, n, pm, ym in calib_table(pf, yf):
        report.append(f"| {lab} | {n} | {pm:.3f} | {ym:.3f} |")
    # 係数（標準化後。大きい順）
    order = np.argsort(-np.abs(w[: len(names)]))
    report.append("\n係数（base・標準化後・絶対値の大きい順）: " +
                  "、".join(f"{names[i]} {w[i]:+.2f}" for i in order[:12]) + "\n")
    # 1手ごとの動き（隣の標本との差の中央値。R3）
    dd = d.loc[test, ["seed", "k", "lv_a"]].copy()
    dd["p"] = p
    jump = dd.groupby(["seed", "k", "lv_a"])["p"].apply(lambda s: s.diff().abs().dropna()).to_numpy()
    if len(jump):
        report.append(f"0.5 秒ごとの変化：中央値 {np.median(jump) * 100:.1f}%・90% 点 {np.quantile(jump, 0.9) * 100:.1f}%・最大 {jump.max() * 100:.0f}%\n")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--kind", choices=list(FILES), action="append")
    args = ap.parse_args()
    kinds = args.kind or list(FILES)
    report = ["# 形勢判断 E1 の結果\n", f"検証＝seed % 5 == 0。10秒以上前＝決着まで {HORIZON_MS // 1000} 秒以上ある局面。\n"]
    for k in kinds:
        run(k, report)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "report.md").write_text("\n".join(report) + "\n")
    print("\n".join(report))


if __name__ == "__main__":
    main()
