"""形勢判断 AI の学習データ（E0）を作る。

    python3 py/eval_trace.py --kind pvp --games 20 --out runs/eval_vs/test_pvp.csv     # 試し
    caffeinate -i python3 py/eval_trace.py --kind tvt --games 5000 --deadline 07:15     # 本番（締め切り JST で打ち切り）

kind: tvt=テト×テト（LV7 同士）/ tvp=テト LV7 × ぷよ lv6 / pvp=ぷよ lv6 同士。
1シードにつき2局（2局目は別の乱数）。ゲーム内 0.5 秒ごとに1行（両者の特徴量＋最後の勝敗）。
--deadline を過ぎたら次のバッチを始めない（途中のバッチは最後まで回す）。
設計: source_assets/memory/mode/eval_vs/eval-vs-design.md §8
"""
from __future__ import annotations

import argparse
import ctypes
import datetime as dt
import json
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import puyosim  # noqa: E402
import tetsim  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
KINDS = {"tvt": 0, "tvp": 1, "pvp": 2}
TET_LV7 = 36
JST = dt.timezone(dt.timedelta(hours=9))


def setup(L) -> None:
    if getattr(L, "_eval_ready", False):
        return
    i32p = ctypes.POINTER(ctypes.c_int32)
    u32p = np.ctypeslib.ndpointer(np.uint32, flags="C_CONTIGUOUS")
    f64p = np.ctypeslib.ndpointer(np.float64, flags="C_CONTIGUOUS")
    L.eval_trace_run.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int, i32p, i32p, ctypes.c_int, u32p,
                                 ctypes.c_double, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_char_p,
                                 ctypes.c_int, f64p]
    L.eval_trace_run.restype = ctypes.c_longlong
    L._eval_ready = True


def ptr(a):
    if a is None:
        return None
    return a.ctypes.data_as(ctypes.POINTER(ctypes.c_int32))


def deadline_ts(s: str | None) -> float | None:
    if not s:
        return None
    hh, mm = map(int, s.split(":"))
    now = dt.datetime.now(JST)
    d = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
    if d <= now:
        d += dt.timedelta(days=1)
    return d.timestamp()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--kind", required=True, choices=KINDS)
    ap.add_argument("--games", type=int, default=20, help="局数（2局/シード）")
    ap.add_argument("--seed0", type=int, default=1)
    ap.add_argument("--batch", type=int, default=48, help="1バッチのシード数")
    ap.add_argument("--max-ms", type=float, default=0, help="0 なら tvt/tvp 300 秒・pvp 600 秒")
    ap.add_argument("--sample-ms", type=int, default=500)
    ap.add_argument("--threads", type=int, default=0)
    ap.add_argument("--deadline", default=None, help="JST の HH:MM。過ぎたら次のバッチを始めない")
    ap.add_argument("--out", default=None)
    ap.add_argument("--tet-a", type=int, default=TET_LV7, help="テトのレベル（tvt の A・tvp のテト）")
    ap.add_argument("--tet-b", type=int, default=TET_LV7, help="テトのレベル（tvt の B）")
    args = ap.parse_args()

    kind = KINDS[args.kind]
    out = Path(args.out) if args.out else ROOT / "runs" / "eval_vs" / f"{args.kind}.csv"
    out.parent.mkdir(parents=True, exist_ok=True)
    max_ms = args.max_ms or (600000.0 if kind == 2 else 300000.0)
    L = puyosim.lib()
    setup(L)
    lva = lvb = 0
    ppa = ppb = None
    if kind == 0:
        lva, lvb = args.tet_a, args.tet_b
    elif kind == 1:
        lva = args.tet_a
        ppb = np.ascontiguousarray(tetsim.vstet_policy("lv6").packed().astype(np.int32))
    else:
        p = np.ascontiguousarray(puyosim.Policy.lv6().packed().astype(np.int32))
        ppa = ppb = p
    dl = deadline_ts(args.deadline)
    n_seeds = (args.games + 1) // 2
    seeds_all = np.arange(args.seed0, args.seed0 + n_seeds, dtype=np.uint32)
    log_path = out.with_suffix(".log.jsonl")
    done_games = 0
    rows_total = 0
    t0 = time.time()
    first = True
    for b0 in range(0, n_seeds, args.batch):
        if dl and time.time() >= dl:
            print(f"締め切り {args.deadline} を過ぎたので止める（{done_games} 局）", flush=True)
            break
        seeds = np.ascontiguousarray(seeds_all[b0:b0 + args.batch])
        og = np.zeros(len(seeds) * 2 * 3, dtype=np.float64)
        tb = time.time()
        rows = L.eval_trace_run(kind, lva, lvb, ptr(ppa), ptr(ppb), len(seeds), seeds, max_ms, 96000,
                                args.sample_ms, args.threads, str(out).encode(), 0 if first else 1, og)
        first = False
        og = og.reshape(-1, 3)
        done_games += len(og)
        rows_total += rows
        el = time.time() - tb
        rec = {"at": dt.datetime.now(JST).isoformat(timespec="seconds"), "seed_from": int(seeds[0]),
               "seed_to": int(seeds[-1]), "games": len(og), "rows": int(rows), "sec": round(el, 1),
               "games_per_sec": round(len(og) / el, 3), "a_win": int((og[:, 0] == 0).sum()),
               "b_win": int((og[:, 0] == 1).sum()), "draw": int((og[:, 0] == -1).sum()),
               "mean_game_s": round(float(og[:, 1].mean()) / 1000, 1)}
        with open(log_path, "a") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        print(f"[{rec['at']}] {done_games}/{n_seeds * 2} 局・{rows_total} 行・{rec['games_per_sec']} 局/秒・"
              f"A {rec['a_win']} B {rec['b_win']} 引分 {rec['draw']}・1局 {rec['mean_game_s']}s", flush=True)
    print(f"完了 {done_games} 局・{rows_total} 行・{time.time() - t0:.0f}s → {out}", flush=True)


if __name__ == "__main__":
    main()
