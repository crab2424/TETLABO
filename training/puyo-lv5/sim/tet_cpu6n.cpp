// ─────────────────────────────────────────────
// sim/tet_cpu6n.cpp — テト CPU lv7（本番 public/cpu/tet/lv7/engine、clys がもと・MIT）を native で呼ぶ
//   開発中の呼び名「lv6n」のまま（シミュのレベル 36・プリセット lv6n_*）
//   本番 wasm と同じ lv7_wasm.cpp の lv6Search をそのまま使う。名前空間 tetlv6n に包んで取り込む
//   （Board 等の名前が clys・ほかの CPU と衝突しないように）。C++20 が要るので build.sh で別にコンパイルする。
//   設計 source_assets/memory/cpu/tet/lv6-phase1-search-design.md
// ─────────────────────────────────────────────
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <bit>
#include <bitset>
#include <cassert>
#include <chrono>
#include <climits>
#include <cmath>
#include <functional>
#include <iostream>
#include <mutex>
#include <optional>
#include <random>
#include <stdalign.h>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>

// シミュの盤面は 25 段（250 個。y=-5〜19）のまま（本番 wasm は 40 段。lv7_wasm.cpp LV7_BOARD_ROWS）
#define LV7_BOARD_ROWS 25
#define lv7_malloc tetlv6n_lv7_malloc
#define lv7_free   tetlv6n_lv7_free
#define lv7Search  tetlv6n_lv7Search
#define lv7Search2 tetlv6n_lv7Search2
namespace tetlv6n {
#include "../../../public/cpu/tet/lv7/engine/core/bag.cpp"
#include "../../../public/cpu/tet/lv7/engine/core/board.cpp"
#include "../../../public/cpu/tet/lv7/engine/core/move.cpp"
#include "../../../public/cpu/tet/lv7/engine/core/state.cpp"
#include "../../../public/cpu/tet/lv7/engine/ai/beam.cpp"
#include "../../../public/cpu/tet/lv7/engine/ai/eval.cpp"
#include "../../../public/cpu/tet/lv7/engine/ai/layer.cpp"
#include "../../../public/cpu/tet/lv7/engine/ai/path.cpp"
#include "../../../public/cpu/tet/lv7/engine/ai/threat.cpp"
#include "../../../public/cpu/tet/lv7/engine/ai/garbage.cpp"
#include "../../../public/cpu/tet/lv7/engine/lv7_wasm.cpp"
}
#undef lv7_malloc
#undef lv7_free
#undef lv7Search
#undef lv7Search2

namespace tsim {

void cpuSearchLv6n(const uint8_t board[250], const int* queue, int nQueue, int hold, int bagAfter, int b2b, int ren,
                   int incoming, const int* weights, int nWeights, int width, int depth, int thinkMs, int* out,
                   int outLen) {
    tetlv6n::tetlv6n_lv7Search(board, queue, nQueue, hold, bagAfter, b2b, ren, incoming, weights, nWeights, width,
                               depth, thinkMs, out, outLen);
}

void cpuSearchLv6n2(const uint8_t board[250], const int* queue, int nQueue, int hold, int bagAfter, int b2b, int ren,
                    int incoming, const int* weights, int nWeights, int width, int depth, int thinkMs, const int* ctx,
                    int ctxLen, int* out, int outLen) {
    tetlv6n::tetlv6n_lv7Search2(board, queue, nQueue, hold, bagAfter, b2b, ren, incoming, weights, nWeights, width,
                                depth, thinkMs, ctx, ctxLen, out, outLen);
}

// 形勢判断の学習データ用（eval_trace.cpp）：ctx の「相手」の盤面で LV7 の相手火力の見積もり（estimate_threat）だけを回す。
//   重みは既定に [64] threat_width・[65] threat_ms・[66] ren_width・[72] ren_ms を入れる。out は 160 個（[96..147] に結果）
//   設計 source_assets/memory/mode/eval_vs/eval-vs-design.md §4.2
void cpuThreatLv7(const int* ctx, int ctxLen, int threatWidth, int threatMs, int renWidth, int renMs, int* out160) {
    using namespace tetlv6n;
    for (int i = 0; i < 160; i++) out160[i] = 0;
    Ctx c = parse_ctx(ctx, ctxLen);
    if (!c.has_opp) return;
    int w[eval::WEIGHT_LEN];
    for (int i = 0; i < eval::WEIGHT_LEN; i++) w[i] = eval::DEFAULT_WEIGHTS[i];
    w[64] = threatWidth; w[65] = threatMs; w[66] = renWidth; w[72] = renMs;
    const eval::Weight wt = eval::from_array(w, eval::WEIGHT_LEN);
    beam::g_no_hold = false;
    move::g_zone_rules = false;
    const double start = beam::now_ms();
    estimate_threat(c, wt, start, start + 1000, out160);
}

const int* lv6nDefaultWeights() { return tetlv6n::eval::DEFAULT_WEIGHTS; }
int lv6nWeightsLen() { return tetlv6n::eval::WEIGHT_LEN; }

} // namespace tsim
