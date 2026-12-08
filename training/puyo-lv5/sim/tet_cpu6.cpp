// ─────────────────────────────────────────────
// sim/tet_cpu6.cpp — テト CPU lv6 のビーム探索（本番 public/cpu/tet/lv6/native/*.cpp。2026-10-27 から main の版）を native で呼ぶ
//   本番は6ファイルに分かれているので、1つの翻訳単位にまとめて名前空間 tetcpu6 の中へ #include する
//   （Board などの名前がぷよ側・lv4/lv5 と衝突しないように）。標準ヘッダは名前空間の外で先に読んでおく。
//   extern "C" の関数はマクロで名前を変える（lv4/lv5 と衝突するため）。
//   本番の PC 探索 Worker は廃止した（強化版＋PC はレベル 26。sim/tet_cpu6b.cpp・tet_pc6.cpp）。
//   main の版には searchBestMoveExt・lv6NodeCount が無いので、幅・深さの指定とノード数は強化版（レベル 16）だけ。
// ─────────────────────────────────────────────
#pragma clang fp contract(off)   // tet_cpu5.cpp と同じ理由（wasm は積和を融合しない）

#include <stdint.h>
#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <unordered_map>
#include <utility>
#include <vector>
#include <emscripten.h>

#define my_malloc                   tetcpu6_my_malloc
#define my_free                     tetcpu6_my_free
#define setCeilingWasm              tetcpu6_setCeilingWasm
#define searchBestMoveWasm          tetcpu6_searchBestMoveWasm
#define evaluateSinglePlacementWasm tetcpu6_evaluateSinglePlacementWasm
namespace tetcpu6 {
#include "../../../public/cpu/tet/lv6/native/common.cpp"
#include "../../../public/cpu/tet/lv6/native/board.cpp"
#include "../../../public/cpu/tet/lv6/native/tslot.cpp"
#include "../../../public/cpu/tet/lv6/native/eval.cpp"
#include "../../../public/cpu/tet/lv6/native/placement.cpp"
#include "../../../public/cpu/tet/lv6/native/cpu6.cpp"
}
#undef my_malloc
#undef my_free
#undef setCeilingWasm
#undef searchBestMoveWasm
#undef evaluateSinglePlacementWasm

#include "tet.h"

namespace tsim {

static std::once_flag g_precalc6Once;

void cpuSearchLv6(const uint8_t board[250], int cur, int hold, const int next[8], int canHold,
                  const int* weights, int ren, int b2b, int incoming, int out[TET_OUT_LEN]) {
    std::call_once(g_precalc6Once, []() { tetcpu6::ensurePrecalc(); });
    // 本番は outResult を 48 個書く（[43..47] は §22 の先行回転・ZONE）。シミュの形式（43 個）に合わせて先頭だけ写す
    int full[48];
    tetcpu6::tetcpu6_searchBestMoveWasm(const_cast<uint8_t*>(board), cur, hold, next[0], next[1], next[2], next[3],
                                        next[4], next[5], next[6], next[7], canHold, const_cast<int*>(weights), full,
                                        ren, b2b, incoming,
                                        0, 0, 0, 0, 0); // ZONE なし・ふつうの出現位置・garbageFlags 0（本番の後から足した引数）
    std::memcpy(out, full, sizeof(int) * TET_OUT_LEN);
}

long long lv6NodeCount() { return 0; }   // main の版は数えない

// 盤面に TST 形（lv6 の detectTSTSlot＝第 5 キックで入る縦置き T のスロット）があるか。打ち方の集計用（2026-11-29）
bool lv6HasTstSlot(const uint16_t rows[TROWS]) {
    tetcpu6::Board b;
    for (int y = 0; y < TROWS; y++) b.rows[y] = rows[y];
    uint32_t cols[TCOLS];
    int hs[TCOLS];
    tetcpu6::calcHeights(b, cols, hs);
    return tetcpu6::detectTSTSlot(b, hs).found;
}

} // namespace tsim
