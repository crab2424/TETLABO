"""形勢判断 E1 その2：小さな MLP（2 層）で当てはめ、ロジスティック回帰（fit.py）と同じ物差しで測る。

    python3 training/eval-vs/fit_mlp.py              # 3組
    python3 training/eval-vs/fit_mlp.py --kind tvt --hidden 32

- 入力は片側の特徴量 g（fit.py の tet_side / puyo_side）と「相手の攻めが自分の余裕を越える分」の交差項。
- 対称な組（tvt・pvp）は logit = h(A,B) − h(B,A)。1P と 2P を入れ替えると勝率がちょうど 1−p になる。
- テト×ぷよは logit = h(テト, ぷよ)（非対称）。
- 学習 seed%5∈{2,3,4}、早期打ち切り seed%5==1、検証 seed%5==0（fit.py と同じ検証）。
- 線形では「決着直前にしか効かない項（REN の火力など）」が 10 秒以上前の局面でも勝率を大きく振ってしまう
  （tvt の 10 秒以上前 Brier が定数より悪い）。MLP なら「相手が危ないときだけ効く」を表せるかを見る。
- 結果は runs/<kind>_mlp.json（重み・標準化）と runs/report_mlp.md。

設計: source_assets/memory/mode/eval_vs/eval-vs-design.md §13
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch

import fit

OUT = fit.OUT


def side_inputs(kind: str, d, dbg: bool) -> tuple[np.ndarray, np.ndarray | None, list[str]]:
    """対称な組は (A 視点の入力, B 視点の入力, 名前)、tvp は (入力, None, 名前)。"""
    if kind in ("tvt", "pvp"):
        side = fit.tet_side if kind == "tvt" else (lambda dd, p: fit.puyo_side(dd, p, dbg))
        ga, gb = side(d, "a_"), side(d, "b_")

        def press(me, op):
            if kind == "tvt":
                return [np.maximum(op["a6"] + me["inc"] - me["surv"] + 4, 0),
                        np.maximum(op["ren_atk"] * op["ren_sign"] + me["inc"] - me["surv"], 0)]
            return [np.maximum(op["chain_rows"] + op["ign_rows"] + me["q"] - me["surv"], 0)]

        keys = list(ga)
        xa = [ga[k] for k in keys] + [gb[k] for k in keys] + press(ga, gb) + press(gb, ga)
        xb = [gb[k] for k in keys] + [ga[k] for k in keys] + press(gb, ga) + press(ga, gb)
        npress = len(press(ga, gb))
        names = [f"me_{k}" for k in keys] + [f"op_{k}" for k in keys] + \
                [f"press_me{i}" for i in range(npress)] + [f"press_op{i}" for i in range(npress)]
        return np.stack(xa, 1), np.stack(xb, 1), names
    X, names, _ = fit.design(kind, d, "dbg" if dbg else "base")
    return X, None, names


class Net(torch.nn.Module):
    def __init__(self, n: int, hidden: int, sym: bool):
        super().__init__()
        self.sym = sym
        self.h = torch.nn.Sequential(torch.nn.Linear(n, hidden), torch.nn.Tanh(),
                                     torch.nn.Linear(hidden, hidden), torch.nn.Tanh(),
                                     torch.nn.Linear(hidden, 1))

    def forward(self, xa, xb=None):
        s = self.h(xa).squeeze(-1)
        if self.sym:
            s = s - self.h(xb).squeeze(-1)
        return s


def train(kind: str, d, dbg: bool, hidden: int, epochs: int, report: list[str], tag: str):
    y = (d["winner"].to_numpy() == 0).astype(np.float32)
    s5 = d["seed"].to_numpy() % 5
    tr, va, te = s5 >= 2, s5 == 1, s5 == 0
    far = (d["end_ms"] - d["t"]).to_numpy() >= fit.HORIZON_MS
    xa, xb, names = side_inputs(kind, d, dbg)
    sym = xb is not None
    ref = np.vstack([xa[tr], xb[tr]]) if sym else xa[tr]   # 対称な組は両視点で同じ標準化（崩すと対称でなくなる）
    mu, sd = ref.mean(0), ref.std(0)
    sd[sd < 1e-9] = 1.0
    za = torch.tensor((xa - mu) / sd, dtype=torch.float32)
    zb = torch.tensor((xb - mu) / sd, dtype=torch.float32) if sym else None
    yt = torch.tensor(y)
    torch.manual_seed(0)
    net = Net(za.shape[1], hidden, sym)
    opt = torch.optim.Adam(net.parameters(), lr=2e-3, weight_decay=1e-5)
    lossf = torch.nn.BCEWithLogitsLoss()
    idx_tr = np.where(tr)[0]
    idx_va = torch.tensor(np.where(va)[0])

    def pred(idx):
        with torch.no_grad():
            s = net(za[idx], zb[idx] if sym else None)
            return torch.sigmoid(s).numpy()

    best, best_state, bad = 1e9, None, 0
    for ep in range(epochs):
        net.train()
        perm = np.random.default_rng(ep).permutation(idx_tr)
        for i in range(0, len(perm), 4096):
            b = torch.tensor(perm[i:i + 4096])
            opt.zero_grad()
            loss = lossf(net(za[b], zb[b] if sym else None), yt[b])
            loss.backward()
            opt.step()
        net.eval()
        pv = pred(idx_va)
        vl = fit.metrics(pv, y[va])["logloss"]
        if vl < best - 1e-5:
            best, best_state, bad = vl, {k: v.clone() for k, v in net.state_dict().items()}, 0
        else:
            bad += 1
            if bad >= 4:
                break
    net.load_state_dict(best_state)
    idx_te = torch.tensor(np.where(te)[0])
    p = pred(idx_te)
    yte, fte = y[te], far[te]
    m_all, m_far = fit.metrics(p, yte), fit.metrics(p[fte], yte[fte])
    report.append(f"| {tag} | {m_all['brier']} | {m_all['logloss']} | {m_all['ece']} | "
                  f"{m_far['brier']} | {m_far['logloss']} | {m_far['ece']} |")
    left = ((d["end_ms"] - d["t"]).to_numpy() / 1000)[te]
    res = {"tag": tag, "all": m_all, "far": m_far, "epochs": ep + 1, "hidden": hidden, "names": names,
           "mu": mu.tolist(), "sd": sd.tolist(), "sym": sym,
           "state": {k: v.numpy().tolist() for k, v in net.state_dict().items()}}
    extra = {"p": p, "y": yte, "far": fte, "left": left, "game": (d["seed"].astype(str) + "_" + d["k"].astype(str)).to_numpy()[te]}
    return res, extra


def run(kind: str, hidden: int, epochs: int, report: list[str]) -> None:
    d = fit.load(kind)
    if d is None:
        return
    report.append(f"## {kind}（MLP {hidden}×{hidden}）\n")
    report.append("| モデル | 全体 Brier | logloss | ECE | 10秒以上前 Brier | logloss | ECE |")
    report.append("|---|---|---|---|---|---|---|")
    outs = []
    for dbg in ([False] if kind == "tvt" else [False, True]):
        tag = "mlp_dbg" if dbg else "mlp"
        res, ex = train(kind, d, dbg, hidden, epochs, report, tag)
        (OUT / f"{kind}_{tag}.json").write_text(json.dumps(res))
        outs.append((tag, ex))
    tag, ex = outs[0]
    p, y, far, left = ex["p"], ex["y"], ex["far"], ex["left"]
    report.append("\n決着までの残り別（mlp・検証）:\n")
    report.append("| 残り | 局面 | Brier | 正解の向き |")
    report.append("|---|---|---|---|")
    for lo, hi in ((0, 3), (3, 10), (10, 30), (30, 1e9)):
        m = (left >= lo) & (left < hi)
        if m.any():
            acc = float(((p[m] > 0.5) == (y[m] > 0.5)).mean())
            report.append(f"| {lo}〜{'' if hi > 1e8 else hi}秒 | {m.sum()} | {np.mean((p[m] - y[m]) ** 2):.4f} | {acc:.3f} |")
    report.append("\n較正（mlp・検証・10秒以上前）:\n")
    report.append("| 予測 | 局面 | 予測の平均 | 実際 |")
    report.append("|---|---|---|---|")
    for lab, n, pm, ym in fit.calib_table(p[far], y[far]):
        report.append(f"| {lab} | {n} | {pm:.3f} | {ym:.3f} |")
    g = ex["game"]
    order = np.lexsort((np.arange(len(g)), g))
    dp = np.abs(np.diff(p[order]))[g[order][1:] == g[order][:-1]]
    report.append(f"\n0.5 秒ごとの変化：中央値 {np.median(dp) * 100:.1f}%・90% 点 {np.percentile(dp, 90) * 100:.1f}%・"
                  f"最大 {dp.max() * 100:.0f}%\n")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--kind", choices=list(fit.FILES), default=None)
    ap.add_argument("--hidden", type=int, default=32)
    ap.add_argument("--epochs", type=int, default=40)
    args = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    report = ["# 形勢判断 E1 その2（MLP）の結果\n", "検証＝seed % 5 == 0。10秒以上前＝決着まで 10 秒以上ある局面。\n"]
    for k in ([args.kind] if args.kind else list(fit.FILES)):
        run(k, args.hidden, args.epochs, report)
        print("\n".join(report[-40:]), flush=True)
    (OUT / "report_mlp.md").write_text("\n".join(report) + "\n")


if __name__ == "__main__":
    main()
