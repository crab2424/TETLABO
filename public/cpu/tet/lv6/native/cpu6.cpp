// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// cpu6: WASM エントリポイント（ビームサーチ本体とJSとの境界）
//   盤面/評価/配置列挙は board / eval / tslot / placement に分離済み。
//   このファイルは SearchState とビームサーチのループ、JSへ渡す結果の整形のみを担う。
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#else
#define EMSCRIPTEN_KEEPALIVE   // ネイティブ単体テスト用：emscripten 非依存でコンパイル可能にする
#endif

#include <stdint.h>
#include <cstdlib>
#include <algorithm>
#include <vector>
#include <unordered_map>

#include "common.h"
#include "board.h"
#include "weights.h"
#include "eval.h"
#include "placement.h"

extern "C" {

EMSCRIPTEN_KEEPALIVE
void* my_malloc(size_t size) { return malloc(size); }

EMSCRIPTEN_KEEPALIVE
void my_free(void* ptr) { free(ptr); }

// 動ける一番上（天井）と枠の上の積みを受け取る（2026-12-08。board.h g_ceilY）。
//   d[0]=ゲームの topLimit（-5 / ZONE の試合は -20）、d[1..15]=ゲームの y=-20〜-6 の各段のブロック（ビット x）。
//   d が null なら従来どおり（JS が渡さないときと学習シミュ）。探索・単発評価の前に毎回呼ぶ（cpu_worker6.js）
EMSCRIPTEN_KEEPALIVE
void setCeilingWasm(const int* d) {
    if (!d) { g_ceilY = CEIL_LEGACY; return; }
    g_ceilY = d[0] + 5;
    for (int i = 0; i < UPPER_ROWS; i++) g_upper[i] = (uint16_t)(d[1 + i] & 0x3FF);
}

// ─────────────────────────────────────────────
// ★ v2.2.3 I: 致死判定と致死ペナルティ（自滅対策）
//   実機(game/tet/board.js)の死亡条件:
//     Block Out … 出現位置(と1段上)が塞がって出せない → getAllPlacements が空
//     Lock Out  … 固定したミノの4ブロック全てが可視外(実機 y<0 = 内部 y<HIDDEN_ROWS)
//   旧実装の不具合:
//     ① 深さを6→8に拡張した際 `100000000 * (7 - step_num)` を据え置き、step7 の死が 0、
//        step8 の死が +1億（強い正）になっていた。
//     ② Block Out の枝は total_score だけ減点し、枝刈り・最終選択のキー beam_score が無減点だった
//        （＝死を全く罰していない）。
//     ③ Lock Out を「どれか1ブロックが内部 y<0」で見ており（実機 y<-5 相当で事実上発生しない）、
//        実機では死ぬ置き方を生存扱いしていた。
//   ペナルティは「早く死ぬほど大きい」かつ「どの深さの死も生存より必ず悪い」。
//   評価値の絶対値は 1e7 未満なので 1e8 刻みで辞書式（生存手数 > 評価値）になる。
static const int SEARCH_MAX_STEP = 8;
static const int HIDDEN_ROWS = 5;

// ZONE の発動中は、全ブロックが枠の上の設置も実機で致命にならない（game/tet/board.js secureMino・ZONE 本編 §15）。
//   探索の入口で盤面の印（先頭バイト 100 以上。cpu/tet/cpu_zone.js stampBoard）を見て立てる。
//   探索の中でも ZONE は続く扱い（ZONE 段の数え方と同じ）なので、1 回の探索のあいだは固定
static bool g_zoneNoLockOut = false;

// ── ZONE の発動中の読み方（設計 tetlabo-zone-versus-cpu-design.md §20）──
//   ・評価は「ZONE 段を除いて、その段数ぶん下げた盤面」で出す（zonePlain）。ZONE 段込みの高さで測ると
//     高さの二乗の減点が全部を上回り、穴を作ってでも最大高さを上げない手ばかりになる。
//   ・次のミノが出せない＝ ZONE が終わって盤面が下がるだけ。ZONE の後が安全（残る段＋予告が致死ライン未満）なら
//     死に枝ではなく「ZONE 終了の終点」として、その時点の点のまま候補に残す（zoneEndSafe）。
//   ・天井が近い／残り手数が少ないとき（g_zoneNear）は、消した段数を第一に見る（ZONE_LINE_BONUS）。
//   ・残り手数（g_zoneMovesLeft。0＝分からない）を使い切った枝も同じ終点。
static int  g_zoneMovesLeft = 0;
static int  g_zoneIncoming  = 0;
static bool g_zoneNear      = false;
// §25: 前半（終盤でなく、ZONE 段がこの段数未満）は段の価値を足さず、ふだんと同じ点で T-Spin・4 ラインを狙う。
//   段の価値はマージン・火力補正の倍率ごと大きくなるので、倍率がかかるほど 1〜2 段消しが T-Spin より上に来ていた
static const int ZONE_EARLY_LINES  = 10;   // 以下 4 つ（EARLY_LINES・NEAR_HEIGHT・NEAR_MOVES・ATK_W）は既定。JS が渡せばそちら（§26）
static bool g_zoneEarly     = false;
static const int ZONE_LINE_BONUS   = 4000; // 終盤: 1 段消すごとの加点（4 ライン 1000・TSD 2560 より上＝段数が第一、火力は次点）
static const int ZONE_NEAR_HEIGHT  = 16;   // 終盤とみなす高さ（ZONE 段＋その上の積み。枠は 20 段）
static const int ZONE_NEAR_MOVES   = 8;    // 終盤とみなす残り手数（探索の深さ）
static const int ZONE_LETHAL       = 19;   // ZONE の後に残る段＋予告がこれ以上なら安全でない（cpu_zone.js lethalHeight と同じ）
static const int ZONE_END_PLY_COMP = 250;
#ifndef ZONE_STEP_DISC_DEF
#define ZONE_STEP_DISC_DEF 0
#endif
#ifndef ZONE_END_SAVE_DEF
#define ZONE_END_SAVE_DEF 2
#endif
static const int ZONE_STEP_DISC = ZONE_STEP_DISC_DEF;         // §22: 消した段の価値を 1 手あたり何 % 引くか（早く消すほうを選ぶ）
static const int ZONE_END_SAVE_MOVES = ZONE_END_SAVE_DEF;    // §22: 出現位置をふさいで終えるのは、時間切れよりこの手数以上早いときだけ  // 終点の枝に足す、残りの手数ぶんの埋め合わせ（1 手の接地・接触の加点の目安）

// ── 先行回転・先行ホールド／ZONE の終了時の火力（設計 tetlabo-zone-versus-cpu-design.md §22）──
//   ・次のミノが向き 0 で出せないときだけ、先行回転（右・左に回した形で出す）と先行ホールド（ホールドのミノ、
//     空なら NEXT の次で出す）を手として作る。どの手で出したかは spawn_irs / spawn_ihs に残し、JS が
//     今のミノを落とす前に予約する（game.cpuAction('spawnPlan')）。向き 0 で出せるときは今までと同じ手だけ。
//   ・ZONE の発動中は、向き 0 で出せない所で「ZONE を終える（わざと出現位置をふさぐ）」も終点として残す。
//   ・ZONE の段の価値は終了時の火力表（JS が段数ごとの合計を渡す。cpu_zone.js zoneTable）の増えぶん × ZONE_ATK_W。
//     20 段から先は表で大きく跳ねるので、届くなら自然にそちらを選ぶ。
//   ・読みの中で、終点より多く消せる生きた枝が無ければ（どう積んでもこれ以上消せない）、終点を選んで ZONE を終える。
#ifndef ZONE_ATK_W_DEF
#define ZONE_ATK_W_DEF 400
#endif
static const int ZONE_ATK_W = ZONE_ATK_W_DEF; // 火力 1 段あたりの点（300/400/600/1000 を測って 400。§22）
// §26: JS（cpu6.js ZONE_PARAMS）が火力表の後ろに付ける値。探索のたびに入れ直す
static const int ZONE_PARAM_MAGIC = 7778;     // 火力表の直後がこれなら、続く 4 個が下の 4 つ
static int  g_zoneEarlyLines = ZONE_EARLY_LINES;
static int  g_zoneNearHeight = ZONE_NEAR_HEIGHT;
static int  g_zoneNearMoves  = ZONE_NEAR_MOVES;
static int  g_zoneAtkW       = ZONE_ATK_W;
static const int ZONE_TABLE_MAGIC = 7777;     // weightsArray[40] がこれなら [41] に段数の数、[42..] に火力表（[39] は holeWellMask）
static int  g_zoneTableN = 0;
static int  g_zoneTable[48];
#ifndef ZONE_GOAL_DEF
#define ZONE_GOAL_DEF 22
#endif
static const int ZONE_GOAL = ZONE_GOAL_DEF;   // 1 段の価値をならす先（この段数までの平均の伸びを下限にする）
static int  g_zoneSlopeX10 = 0;               // 探索の始めの段数から ZONE_GOAL までの、1 段あたりの火力の平均（10 倍）
static inline int zoneTableAt(int L) {
    if (g_zoneTableN <= 0) return 0;
    if (L < 0) L = 0;
    if (L >= g_zoneTableN) L = g_zoneTableN - 1;
    return g_zoneTable[L];
}

static Board zonePlain(const Board& b) {
    if (b.zone <= 0) { Board p = b; p.zone = -1; return p; }
    Board p;
    for (int y = ROWS - 1; y >= b.zone; y--) p.rows[y] = b.rows[y - b.zone];
    return p;
}
// ZONE が終わると、終了時の火力（表の段数 lines の合計）でまず予告を相殺する（game/tet/zone.js）
static inline bool zoneEndSafe(int plainMaxHeight, int lines) {
    const int rem = std::max(g_zoneIncoming - zoneTableAt(lines), 0);
    return plainMaxHeight + rem < ZONE_LETHAL;
}
// step は 1〜9（9 は「8手目の後に次のミノが出せない」）。step1: 9e8 … step9: 1e8（int32 に収まる）
static inline int deathPenalty(int step_num) {
    return 100000000 * (SEARCH_MAX_STEP + 2 - step_num);
}
// 実機の出現判定（game/tet/board.js popMino）。出現位置→1段上の順に試し、どちらも塞がっていれば Block Out。
static bool canSpawnPiece(const Board& b, int pieceType) {
    int spawnY = (pieceType == 0) ? 4 : 3;
    const int spawnX = COLS / 2 - 2;
    for (int dy = 0; dy <= 1; dy++) {
        GridBlock blk[4];
        for (int i = 0; i < 4; i++) {
            blk[i].x = PRECALC_MINO_BLOCKS[pieceType][0][i].x + spawnX;
            blk[i].y = PRECALC_MINO_BLOCKS[pieceType][0][i].y + spawnY - dy;
        }
        if (isValidPlacement(b, blk)) return true;
    }
    return false;
}
// 先行回転（右か左）で出せるか
static bool canSpawnIrs(const Board& b, int pieceType) {
    int r, x, y;
    return spawnPose(b, pieceType, 1, r, x, y) || spawnPose(b, pieceType, -1, r, x, y);
}
static inline bool isLockOut(const GridBlock* blocks) {
    if (g_zoneNoLockOut) return false;
    for (int k = 0; k < 4; k++) if (blocks[k].y >= HIDDEN_ROWS) return false;
    return true;
}

struct SearchState {
    int first_action;
    int hold_mino;
    int next_idx;

    int p1_score;
    int total_score;
    // ★変更：n手目の枝切りキー = 最新盤面評価値 + 1手目からの累積報酬
    // cumulative_event_score : 1手目から現在手までの evalPlacementEvent の累積和
    // beam_score             : 枝切り・最終選択に使うスコア (= 最新 stateScore + cumulative_event_score)
    int cumulative_event_score;
    int beam_score;
    Board board;

    bool has_p[8];      // ★深さ8対応: 6→8 に拡張
    Placement p[8];     // ★深さ8対応: 6→8 に拡張
    int step_score[8];  // ★深さ8対応: 6→8 に拡張
    int p_id[8];        // ★深さ8対応: 6→8 に拡張

    int max_height;

    int ren;
    bool backToBack;

    // ★pick_move(生存)用：1手目を実行した直後の中央列(3,4,5)の最大高さと、その1手の攻撃量(おじゃま相殺ぶん)
    //   着弾おじゃまincomingがある時、これらを使って「中央が天井(20)を超えないか」を判定する。
    int first_center_h;
    int first_attack;
    int first_lines;   // 1 手目で消した段数（DAMAGE ON CLEAR が OFF の試合で、消した手は着弾しない）

    // ★ v2.2.3 I: この枝が死亡(Block Out / Lock Out)で終わったか。pick_move で死に枝を除外するのに使う。
    bool dead;

    // §22: 各手の出し方（先行回転 0/1/-1・先行ホールド 0/1）と、ZONE の終点の種類（0=生きている 1=出現位置をふさいで終える 2=時間切れ）
    int8_t spawn_irs[8];
    int8_t spawn_ihs[8];
    int8_t end_kind;
    int8_t end_step;   // 終点になった手（1 = 初手を置いたら終わる）

    SearchState() {
        first_action = -1;
        hold_mino = -1;
        next_idx = 0;
        p1_score = 0;
        total_score = 0;
        cumulative_event_score = 0;
        beam_score = 0;
        max_height = 0;
        ren = 0;
        backToBack = false;
        first_center_h = 0;
        first_attack = 0;
        first_lines = 0;
        dead = false;
        end_kind = 0;
        end_step = 0;
        for(int i = 0; i < 8; ++i) {  // ★深さ8対応: 6→8
            spawn_irs[i] = 0;
            spawn_ihs[i] = 0;
            has_p[i] = false;
            step_score[i] = 0;
            p_id[i] = -1;
        }
    }
};

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ★重複除去（transposition）: 別経路で「同一の継続状態」に到達した枝を1つに集約する。
//   継続が完全に同じ＝以後の展開・スコア増分が同じになる条件 ＝ (盤面 rows[25] + hold_mino +
//   next_idx + ren + backToBack)。これらが一致する状態は将来も差が広がらないので beam_score 最大の
//   1本だけ残せばよい（first_action 等の経路情報も beam_score 最大の枝のものを採用＝最終選択と整合）。
//   max_height は盤面から一意に決まるためキーに含めない。N/L 分割は維持し各ベクタ内で個別に除去する
//   （消去枝の多様性を壊さないため。N⇔L 跨ぎの稀な同一盤面は除去対象外＝従来どおり両方残す）。
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
static inline uint64_t hashState(const SearchState& s) {
    uint64_t h = 1469598103934665603ULL; // FNV-1a offset basis
    const uint8_t* p = (const uint8_t*)s.board.rows;
    for (size_t i = 0; i < sizeof(s.board.rows); i++) { h ^= p[i]; h *= 1099511628211ULL; }
    auto mix = [&](uint64_t v){ h ^= v + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2); };
    mix((uint32_t)s.hold_mino);
    mix((uint32_t)s.next_idx);
    mix((uint32_t)s.ren);
    mix(s.backToBack ? 1u : 0u);
    return h;
}
static inline bool sameState(const SearchState& a, const SearchState& b) {
    if (a.hold_mino != b.hold_mino || a.next_idx != b.next_idx ||
        a.ren != b.ren || a.backToBack != b.backToBack) return false;
    for (int y = 0; y < ROWS; y++) if (a.board.rows[y] != b.board.rows[y]) return false;
    return true;
}
// v を「同一継続状態は beam_score 最大の1本」に圧縮する。ハッシュ衝突は sameState で厳密検証するので誤集約しない。
static void dedupBeam(std::vector<SearchState>& v) {
    if (v.size() <= 1) return;
    std::unordered_map<uint64_t, int> seen; // hashState → 圧縮後ベクタ内の代表index
    seen.reserve(v.size() * 2);
    size_t out = 0;
    for (size_t i = 0; i < v.size(); i++) {
        uint64_t h = hashState(v[i]);
        auto it = seen.find(h);
        if (it != seen.end() && sameState(v[it->second], v[i])) {
            int idx = it->second;
            if (v[i].beam_score > v[idx].beam_score) v[idx] = v[i]; // より良い枝で代表を置換
        } else {
            int dst = (int)out;
            if (out != i) v[out] = v[i];
            seen[h] = dst; // 真のハッシュ衝突(別状態)時は代表を上書き=以後その旧状態は除去対象外（極稀・無害）
            out++;
        }
    }
    v.resize(out);
}

// weightsArray[0..39] を EvalWeights へ展開する。メンバ順は weightsArray のインデックスと一致。
static inline EvalWeights unpackWeights(const int* weightsArray) {
    return EvalWeights {
        weightsArray[0], weightsArray[1], weightsArray[2], weightsArray[3], weightsArray[4],
        weightsArray[5], weightsArray[6], weightsArray[7], weightsArray[8], weightsArray[9],
        weightsArray[10], weightsArray[11], weightsArray[12], weightsArray[13], weightsArray[14],
        weightsArray[15], weightsArray[16], weightsArray[17], weightsArray[18], weightsArray[19],
        weightsArray[20], weightsArray[21], weightsArray[22], weightsArray[23],
        weightsArray[24], weightsArray[25], weightsArray[26], weightsArray[27], weightsArray[28],
        weightsArray[29], weightsArray[30], weightsArray[31], weightsArray[32],
        weightsArray[33], // centerDip
        weightsArray[34], // tstClear ★Phase1追加
        weightsArray[35], // b2bHold ★追加[35]
        weightsArray[36], // tSlotTst ★Phase3追加[36]
        weightsArray[37], // tSlotReadyFin ★追加[37]
        weightsArray[38], // tSlotReadyTst ★追加[38]
        weightsArray[39]  // holeWellMask [39]
    };
}

EMSCRIPTEN_KEEPALIVE
void evaluateSinglePlacementWasm(
    uint8_t* boardData, int minoType, int rot, int x, int y,
    int* weightsArray, int* outResult,
    int ren, int backToBack, int tSpinType
) {
    ensurePrecalc();

    Board baseBoard;
    for(int i = 0; i < 250; i++) {
        if (boardData[i]) baseBoard.set(i % 10, i / 10);
    }
    // ZONE: 先頭のバイトが 100 以上なら発動中（100 + ZONE 段の数。cpu/tet/cpu_zone.js stampBoard）
    g_zoneNoLockOut = boardData[0] >= 100;
    if (boardData[0] >= 100) { baseBoard.zone = boardData[0] - 100; baseBoard.clear(0, 0); }

    EvalWeights w = unpackWeights(weightsArray);

    // ★分割対応：配置前盤面の評価値（baseScore）を evalBoardState で取得
    int baseMaxHeight = 0;
    // 単発評価(表示/デバッグ用)はNEXT情報を持たないため upcomingT=1 を仮定
    int baseScore = evalBoardState(baseBoard, w, 1, &baseMaxHeight);

    GridBlock blocks[4];
    for(int i=0; i<4; i++) {
        blocks[i].x = PRECALC_MINO_BLOCKS[minoType][rot][i].x + x;
        blocks[i].y = PRECALC_MINO_BLOCKS[minoType][rot][i].y + y;
    }

    Board simBoard = baseBoard;
    for(int i=0; i<4; i++) {
        simBoard.set(blocks[i].x, blocks[i].y);
    }

    PlacementInfo info = calcPlacementInfo(baseBoard, blocks);
    Board beforeClearBoard = simBoard; // ライン消去前の盤面を保存（downstack判定用）
    int cleared = simBoard.checkLineAndClear();

    // ★分割対応：配置後盤面の評価値（stateScore）を evalBoardState で取得
    int stateScore = evalBoardState(simBoard, w, 1, nullptr);

    // ★分割対応：配置イベントの報酬（eventScore）を evalPlacementEvent で取得
    int eventScore = evalPlacementEvent(
        simBoard, beforeClearBoard, cleared, info.isFullyGrounded, info.touchingCount,
        tSpinType, ren, backToBack != 0, blocks, baseMaxHeight, w
    );

    // ★分割後：stepScore = 評価値 * p1Weight + 報酬
    int stepScore = stateScore * w.p1Weight / 100 + eventScore;

    // ★ v2.2.3 I: 実機の Lock Out（4ブロック全て可視外）で判定する
    if (isLockOut(blocks)) stepScore -= deathPenalty(1);

    if (baseMaxHeight <= 14) {
        if (minoType == 2 && cleared == 0) stepScore += w.tMinoNoClearPenalty;
    }

    outResult[0] = stepScore;
    outResult[1] = stepScore - baseScore;
}

EMSCRIPTEN_KEEPALIVE
void searchBestMoveWasm(
    uint8_t* boardData, int currentType, int holdType, int next1, int next2, int next3, int next4, int next5,
    int next6, int next7, int next8, // ★深さ8対応: NEXTを5→8本に拡張
    int canHold,
    int* weightsArray, int* outResult,
    int ren, int backToBack,
    int incoming, // ★着弾予定のおじゃまライン数（生存判定 pick_move 用）。0なら通常選択
    int zoneMovesLeft, // ZONE の発動中: 時間切れまでに置ける見込みの手数（0＝発動していない・分からない）
    int startRot, int startX, int startY, // §22: いまのミノが先行回転で出ているときの向き・位置（内部座標）。startRot<=0 ならふつうの出現位置
    int garbageFlags // ビット 1 = VS 設定 DAMAGE ON CLEAR が OFF（消去した手では予告が着弾しない。古い JS は渡さない＝0）
){
    ensurePrecalc();

    for(int i = 0; i < 48; i++) outResult[i] = -1;
    for(int i = 36; i < 48; i++) outResult[i] = 0;

    Board baseBoard;
    for(int i = 0; i < 250; i++) {
        if (boardData[i]) baseBoard.set(i % 10, i / 10);
    }
    // ZONE: 先頭のバイトが 100 以上なら発動中（100 + ZONE 段の数。cpu/tet/cpu_zone.js stampBoard）
    g_zoneNoLockOut = boardData[0] >= 100;
    if (boardData[0] >= 100) { baseBoard.zone = boardData[0] - 100; baseBoard.clear(0, 0); }

    EvalWeights w = unpackWeights(weightsArray);
    // §22: ZONE の終了時の火力表（段数 0..N-1 の合計火力。発動中だけ JS が付ける）
    g_zoneTableN = 0;
    g_zoneEarlyLines = ZONE_EARLY_LINES;
    g_zoneNearHeight = ZONE_NEAR_HEIGHT;
    g_zoneNearMoves  = ZONE_NEAR_MOVES;
    g_zoneAtkW       = ZONE_ATK_W;
    if (boardData[0] >= 100 && weightsArray[40] == ZONE_TABLE_MAGIC) {
        int n = weightsArray[41];
        if (n > 48) n = 48;
        for (int i = 0; i < n; i++) g_zoneTable[i] = weightsArray[42 + i];
        g_zoneTableN = n > 0 ? n : 0;
        const int* p = weightsArray + 42 + g_zoneTableN;
        if (p[0] == ZONE_PARAM_MAGIC) {
            g_zoneEarlyLines = p[1];
            g_zoneNearHeight = p[2];
            g_zoneNearMoves  = p[3];
            g_zoneAtkW       = p[4];
        }
    }

    // ★深さ8対応: current + next1..next8 + 終端0 = 10要素
    // （holdが空の開幕でインデックスが1ずれるため、深さ8で最大 index=8 を参照する）
    int next_queue[10] = { currentType, next1, next2, next3, next4, next5, next6, next7, next8, 0 };
    auto getSpawnY = [](int type) { return type == 0 ? 4 : 3; };

    // ★Phase2: ある手番から先に「見えているTの本数」を数える（next_queue[from..8] + hold）。
    //   T-slot(TSD/TSS)先読み・TSDセットアップの上限に使う（Tが来ないのに土台を作らせない）。
    auto countUpcomingT = [&](int from, int hold) -> int {
        int n = 0;
        for (int i = (from < 0 ? 0 : from); i <= 8; i++) if (next_queue[i] == 2) n++;
        if (hold == 2) n++;
        return n;
    };

    // ZONE の発動中か。発動中の評価は ZONE 段を除いた盤面で出す（上の zonePlain の説明）
    const bool zn = baseBoard.zone >= 0;
    int baseMaxHeight = 0;
    // ★分割対応：初期盤面の評価値を evalBoardState で取得（初期盤面の upcomingT は全可視キュー+hold）
    int baseScore = evalBoardState(zn ? zonePlain(baseBoard) : baseBoard, w, countUpcomingT(0, holdType), &baseMaxHeight);
    // VS 設定で HOLD なしの試合（JS が canHold=0・holdType=-1 を渡す。v2.6.2 A）: 先行ホールドで出す手も読まない
    const bool holdOff = (canHold == 0 && holdType == -1);
    g_zoneMovesLeft = zn ? (zoneMovesLeft > 0 ? zoneMovesLeft : 0) : 0;
    g_zoneIncoming  = zn ? (incoming > 0 ? incoming : 0) : 0;
    g_zoneNear = zn && (baseBoard.zone + baseMaxHeight >= g_zoneNearHeight
                        || (g_zoneMovesLeft > 0 && g_zoneMovesLeft <= g_zoneNearMoves));
    g_zoneEarly = zn && !g_zoneNear && baseBoard.zone < g_zoneEarlyLines;
    // §22: 表は 20 段から急に伸びるので、8 手の読みでは手前の段の価値が見えない（16 段から 1 段増やしても火力 +1 など）。
    //   いまの段数から ZONE_GOAL 段までの平均の伸びを、1 段の価値の下限にする（先の段の価値を手前にならす）
    g_zoneSlopeX10 = 0;
    if (zn && g_zoneTableN > 0 && baseBoard.zone < ZONE_GOAL) {
        g_zoneSlopeX10 = (zoneTableAt(ZONE_GOAL) - zoneTableAt(baseBoard.zone)) * 10 / (ZONE_GOAL - baseBoard.zone);
    }

    std::vector<SearchState> final_states;
    std::vector<SearchState> current_states;
    std::vector<SearchState> next_states_N;
    std::vector<SearchState> next_states_L;

    const size_t BEAM_WIDTH = 16; // ★探索拡張: 8→16（TST能動化のため幅優先）
    const int P1_WEIGHT_PCT = w.p1Weight;

    final_states.reserve(128);

    // ★ 死んだ枝（Block Out / Lock Out）は、いちばん良い 1 つだけ覚える。
    //   以前は全部 final_states に積んでいた。死んだ枝が最後に効くのは「beam_score 最大の 1 つ」だけ
    //   （下の最終選択。同点は先に見つけた方＝ここでも先勝ち。pick_move は死に枝を飛ばす）なので結果は同じ。
    //   ZONE の発動中は消しても盤面が下がらず、高い盤面では毎手ほぼ全部の置き方が死に枝になるため、
    //   8 手ぶん積むとヒープ（32MB 固定）を使い切って Aborted(OOM) になっていた
    //   （設計 tetlabo-zone-versus-cpu-design.md §14）。
    SearchState bestDead;
    bool hasDead = false;
    auto pushDead = [&](const SearchState& d) {
        if (!hasDead || d.beam_score > bestDead.beam_score) { bestDead = d; hasDead = true; }
    };
    // ZONE 終了の終点（出現できないが ZONE の後は安全・残り手数を使い切った）。いちばん良い 1 つだけ覚える。
    //   死に枝ではないので減点しない。残りの手数ぶんの埋め合わせを足して、深さ 8 まで生きた枝と比べられるようにする
    //   §22: 出現位置をふさいで終える終点は ZONE の段数ごとにいちばん良い 1 つ、時間切れの終点は 1 つ覚える
    //   （「どう積んでもこれ以上消せないなら終える」を段数で比べるため）
    static const int ZMAX = 48;
    std::vector<SearchState> endedByZone(ZMAX); // 1 つが大きい（手の経路込み）のでスタックに置かない
    bool hasEndedZ[ZMAX] = { false };
    SearchState bestTimeout;
    bool hasTimeout = false;
    auto pushEnded = [&](SearchState e, int step_num, int kind) {
        e.beam_score += ZONE_END_PLY_COMP * (SEARCH_MAX_STEP - step_num);
        e.end_kind = (int8_t)kind;
        e.end_step = (int8_t)step_num;
        if (kind == 2) {
            if (!hasTimeout || e.beam_score > bestTimeout.beam_score) { bestTimeout = e; hasTimeout = true; }
            return;
        }
        int L = e.board.zone < 0 ? 0 : (e.board.zone >= ZMAX ? ZMAX - 1 : e.board.zone);
        if (!hasEndedZ[L] || e.beam_score > endedByZone[L].beam_score) { endedByZone[L] = e; hasEndedZ[L] = true; }
    };
    // 1 手目で消す手のうち、いちばん良いもの（DAMAGE ON CLEAR が OFF の試合の着弾の選び直し用。下の pick_move）。
    //   深さ 8 まで残った枝だけを見ると、消す初手の枝が途中で刈られていて選べないことがある（録画 20261125-1924 の枝）
    SearchState firstClear;
    bool hasFirstClear = false;
    current_states.reserve(BEAM_WIDTH * 2);
    next_states_N.reserve(2048);
    next_states_L.reserve(2048);

    // allowIrs: 先行回転で出してよいか（新しく出るミノ。ふつうのホールドで出るミノは向き 0 だけ＝実機と同じ）
    // ihs     : このミノは先行ホールドで出す
    // 戻り値 -1 = 向き 0 で出せなかった（呼び出し側は先行ホールドを試す）
    auto expandState = [&](const SearchState& s, int piece, int new_hold, int new_next_idx, int step_num, bool is_first, int first_action,
                           bool allowIrs, bool ihs) -> int {
        const Board& src = is_first ? baseBoard : s.board;
        std::vector<Placement> p_list;
        bool rot0Blocked = false;
        int sr, sx, sy;
        if (is_first && first_action == 0 && startRot > 0) {
            // いまのミノは先行回転で出ている。実際の向き・位置から作る
            p_list = getAllPlacementsFrom(src, piece, startRot, startX, startY);
        } else if (spawnPose(src, piece, 0, sr, sx, sy)) {
            p_list = getAllPlacementsFrom(src, piece, sr, sx, sy);
        } else {
            rot0Blocked = true;
            if (allowIrs && !is_first) {
                for (int dir : {1, -1}) {
                    if (!spawnPose(src, piece, dir, sr, sx, sy)) continue;
                    auto more = getAllPlacementsFrom(src, piece, sr, sx, sy);
                    for (auto& q : more) {
                        bool dup = false;
                        for (const auto& e : p_list) if (e.rot == q.rot && e.x == q.x && e.y == q.y) { dup = true; break; }
                        if (!dup) { q.spawnIrs = (int8_t)dir; p_list.push_back(q); }
                    }
                }
            }
        }
        if (ihs) for (auto& q : p_list) q.spawnIhs = 1;

        if (p_list.empty()) {
            // Block Out: この手番のミノを出せない＝この手番で死亡
            //   （ZONE の終点は、前の手を置いた所の「次が向き 0 で出せない」で残してある）
            SearchState dead_s = s;
            dead_s.total_score -= deathPenalty(step_num);
            dead_s.beam_score  -= deathPenalty(step_num); // ★ 選択キーにも必ず入れる（旧実装は無減点）
            dead_s.dead = true;
            if (is_first) dead_s.first_action = first_action;
            pushDead(dead_s);
            return -1;
        }

        int pushed_count = 0;
        for(size_t j = 0; j < p_list.size(); j++) {
            const auto& p = p_list[j];

            // ★ v2.2.3 I: 実機の Lock Out（4ブロック全て可視外）。旧 `blocks[k].y < 0` は内部座標で事実上発生しなかった
            bool hasBlockOutside = isLockOut(p.blocks);

            Board simBoard = is_first ? baseBoard : s.board;
            for(int k=0; k<4; k++) {
                simBoard.set(p.blocks[k].x, p.blocks[k].y);
            }
            Board beforeClearBoard = simBoard; // ライン消去前の盤面を保存（downstack判定用）
            simBoard.checkLineAndClear();

            int cur_ren = is_first ? ren : s.ren;
            bool cur_btb = is_first ? (backToBack != 0) : s.backToBack;

            int current_max_height = 0;
            int prevHeight = is_first ? baseMaxHeight : s.max_height;
            int stateScore, eventScore;
            if (zn) {
                // ZONE: 評価は ZONE 段を除いた盤面で（置いたマスも同じ段数だけ下げる）
                const int zBefore = beforeClearBoard.zone > 0 ? beforeClearBoard.zone : 0;
                Board plainAfter = zonePlain(simBoard);
                Board plainBefore = zonePlain(beforeClearBoard);
                GridBlock pb[4];
                for (int k = 0; k < 4; k++) { pb[k].x = p.blocks[k].x; pb[k].y = p.blocks[k].y + zBefore; }
                stateScore = evalBoardState(plainAfter, w, countUpcomingT(new_next_idx, new_hold), &current_max_height);
                eventScore = evalPlacementEvent(
                    plainAfter, plainBefore, p.linesCleared, p.isFullyGrounded, p.touchingCount,
                    p.tSpinType, cur_ren, cur_btb, pb, prevHeight, w
                );
                if (g_zoneEarly) {
                    // §25: 前半は段の価値を足さない（ふだんの消去・T-Spin の点だけ）
                } else if (g_zoneTableN > 0) {
                    // §22: 段の価値は終了時の火力表の増えぶん（20 段から先は表で大きく跳ねる）
                    const int zAfter = simBoard.zone > 0 ? simBoard.zone : 0;
                    // 同じ段数なら早く消すほうを選ぶ（1 手あたり 2% 引く）。時間切れで最後の消去を取りこぼさないように
                    const int disc = std::max(100 - ZONE_STEP_DISC * (step_num - 1), 50);
                    for (int l = zBefore + 1; l <= zAfter; l++) {
                        const int d10 = (zoneTableAt(l) - zoneTableAt(l - 1)) * 10;
                        eventScore += std::max(d10, (g_zoneNear && l <= ZONE_GOAL) ? g_zoneSlopeX10 : 0) * g_zoneAtkW / 10 * disc / 100;
                    }
                } else if (g_zoneNear) {
                    // 表が無いとき（古い JS）: 終盤は消した段数が第一（§20）
                    eventScore += p.linesCleared * ZONE_LINE_BONUS;
                }
            } else {
            // ★分割対応：評価値（盤面の良さ）を evalBoardState で取得
            // ★Phase2: この手番以降に使えるTの本数を T-slot 先読みに渡す（placed後の new_next_idx / new_hold 基準）
            stateScore = evalBoardState(simBoard, w, countUpcomingT(new_next_idx, new_hold), &current_max_height);

            // ★分割対応：報酬（その1手のイベント）を evalPlacementEvent で取得
            eventScore = evalPlacementEvent(
                simBoard, beforeClearBoard, p.linesCleared, p.isFullyGrounded, p.touchingCount,
                p.tSpinType, cur_ren, cur_btb, p.blocks, prevHeight, w
            );
            }

            // ★BtB状態の更新（b2bHold静的ボーナスを stateScore に乗せるため先に算出）
            int next_ren = (p.linesCleared > 0) ? (cur_ren + 1) : 0;
            bool isBtBAction = (p.linesCleared >= 4) || (p.tSpinType > 0 && p.linesCleared > 0);
            bool next_btb = cur_btb;
            if (p.linesCleared > 0) next_btb = isBtBAction;

            // ★#3: 配置後もBtBを保持している盤面への静的ボーナス（CC back_to_back相当）。
            //   盤面評価の一部として stateScore に加算 → stepScore/beam_score 双方へ自然に伝播する。
            //   ※イベント報酬 btbKeep(消去時の一回限り) とは別軸の「BtBを抱えている価値」。
            if (next_btb) stateScore += w.b2bHold;

            // ★#2: T浪費ペナルティ（常時・高さ減衰）。Tをスピンにも消去にも使わず置く手を罰する。
            //   低盤面=満額（Tはスピン用に温存）、高盤面=減衰0（掘りでTを使うのを許容）。CC wasted_t の高さ折衷版。
            //   旧実装は prevHeight<=10 の崖（11以上は無罰）→ 10→18 で線形に減衰する常時罰へ変更。
            int tWastePenalty = 0;
            if (piece == 2 && p.tSpinType == 0 && p.linesCleared == 0) {
                int f = (18 - prevHeight) * 100 / 8; // height<=10:100%, >=18:0%
                if (f > 100) f = 100;
                if (f < 0)   f = 0;
                tWastePenalty = w.tMinoNoClearPenalty * f / 100;
            }

            // ★分割後：stepScore = 評価値 * p1Weight（1手目のみ）+ 報酬（total_score 用、従来互換で保持）
            int stepScore = is_first ? (stateScore * P1_WEIGHT_PCT / 100 + eventScore) : (stateScore + eventScore);

            // ★変更：枝切り・最終選択に使う beam_score を計算
            // beam_score = 最新盤面評価値 + 1手目からの累積報酬の和
            // (n-1手目までの盤面評価値は含まない)
            int cur_cumulative_event = (is_first ? 0 : s.cumulative_event_score) + eventScore;
            // 1手目のみ p1Weight を盤面評価値に掛ける（以降は生の stateScore）
            int cur_beam_score = stateScore + cur_cumulative_event;

            if (hasBlockOutside) stepScore -= deathPenalty(step_num);
            stepScore += tWastePenalty; // ★#2: 常時適用（高さ減衰込み）
            if (prevHeight <= 10) {
                if (cur_ren > 0 && cur_ren <= 2 && p.linesCleared == 0) stepScore += w.renCutPenalty;
            }

            // ★変更：ペナルティ系も beam_score に反映する
            if (hasBlockOutside) cur_beam_score -= deathPenalty(step_num);
            cur_beam_score += tWastePenalty; // ★#2: 常時適用（高さ減衰込み）
            if (prevHeight <= 10) {
                if (cur_ren > 0 && cur_ren <= 2 && p.linesCleared == 0) cur_beam_score += w.renCutPenalty;
            }

            SearchState next_s = s;
            next_s.hold_mino = new_hold;
            next_s.next_idx = new_next_idx;
            next_s.ren = next_ren;
            next_s.backToBack = next_btb;
            next_s.max_height = current_max_height;
            next_s.cumulative_event_score = cur_cumulative_event;
            next_s.beam_score = cur_beam_score;
            if (is_first) {
                next_s.first_action = first_action;
                next_s.p1_score = stateScore; // ★分割対応：旧 score → stateScore に変更
                // ★pick_move(生存)用：この1手を実行した直後(simBoard=配置+ライン消去後)の
                //   中央列(3,4,5)の最大高さと、その1手の攻撃量を記録する。子ノードへはコピーで継承される。
                int center_h = 0;
                for (int cx = 3; cx <= 5; cx++) {
                    for (int y = 0; y < ROWS; y++) {
                        if ((simBoard.rows[y] >> cx) & 1) { // 上から最初に埋まっている行
                            int h = ROWS - y;
                            if (h > center_h) center_h = h;
                            break;
                        }
                    }
                }
                next_s.first_center_h = center_h;
                next_s.first_attack = estimateAttack(p.linesCleared, p.tSpinType, cur_btb, cur_ren);
                next_s.first_lines = p.linesCleared;
            }
            next_s.total_score += stepScore;
            next_s.board = simBoard;
            next_s.p[step_num - 1] = p;
            next_s.has_p[step_num - 1] = true;
            next_s.step_score[step_num - 1] = stepScore;
            next_s.p_id[step_num - 1] = piece;
            next_s.spawn_irs[step_num - 1] = p.spawnIrs;
            next_s.spawn_ihs[step_num - 1] = p.spawnIhs;

            // ★ v2.2.3 I: 次に出るミノ（HOLDに関係なく必ず出現する）が出せない盤面は、その場で
            //   「次の手番で死亡」として final へ送る。ビーム枠を死ぬ枝に使わせず、評価値の低い
            //   生存手が刈られて死ぬ手しか残らない事故を防ぐ。
            if (!hasBlockOutside) {
                int upcoming = new_next_idx < 9 ? next_queue[new_next_idx] : 0;
                if (!canSpawnPiece(simBoard, upcoming)) {
                    // ZONE: 次が向き 0 で出せない＝何もしなければ ZONE 終了。後が安全なら終点として残す（減点なし）
                    const bool endOk = zn && zoneEndSafe(current_max_height, simBoard.zone);
                    if (endOk) pushEnded(next_s, step_num, 1);
                    // §22: 先行回転・先行ホールドで出せるなら、続ける枝としてもビームに残す
                    const int ihsPiece = holdOff ? -1 : (new_hold != -1 ? new_hold : (new_next_idx + 1 < 9 ? next_queue[new_next_idx + 1] : -1));
                    const bool cont = canSpawnIrs(simBoard, upcoming)
                        || (ihsPiece >= 0 && (canSpawnPiece(simBoard, ihsPiece) || canSpawnIrs(simBoard, ihsPiece)));
                    if (!cont) {
                        if (!endOk) {
                            next_s.total_score -= deathPenalty(step_num + 1);
                            next_s.beam_score  -= deathPenalty(step_num + 1);
                            next_s.dead = true;
                            pushDead(next_s);
                        }
                        continue;
                    }
                }
            }

            // ZONE: 残り手数を使い切った＝この手の後に時間切れで ZONE が終わる。その先は読まない
            if (zn && !hasBlockOutside && g_zoneMovesLeft > 0 && step_num >= g_zoneMovesLeft) {
                pushEnded(next_s, step_num, 2);
                continue;
            }

            if (hasBlockOutside) {
                next_s.dead = true;
                pushDead(next_s);
            } else {
                if (p.linesCleared > 0) next_states_L.push_back(next_s);
                else next_states_N.push_back(next_s);
                if (is_first && p.linesCleared > 0 && (!hasFirstClear || next_s.beam_score > firstClear.beam_score)) {
                    firstClear = next_s; hasFirstClear = true;
                }
                pushed_count++;
            }
        }
        return pushed_count;
    };

    auto trimAndMerge = [&]() {
        // ★重複除去（transposition）: partial_sort 前に同一継続状態を集約。ビーム枠を重複に使わせない。
        dedupBeam(next_states_N);
        dedupBeam(next_states_L);
        // ★変更：枝切りの比較キーを total_score → beam_score に変更
        // beam_score = 最新盤面評価値 + 1手目からの累積報酬（n-1手目以前の盤面評価値を含まない）
        if(next_states_N.size() > BEAM_WIDTH) {
            std::partial_sort(next_states_N.begin(), next_states_N.begin() + BEAM_WIDTH, next_states_N.end(),
                [](const SearchState& a, const SearchState& b){ return a.beam_score > b.beam_score; });
            next_states_N.resize(BEAM_WIDTH);
        }
        if(next_states_L.size() > BEAM_WIDTH) {
            std::partial_sort(next_states_L.begin(), next_states_L.begin() + BEAM_WIDTH, next_states_L.end(),
                [](const SearchState& a, const SearchState& b){ return a.beam_score > b.beam_score; });
            next_states_L.resize(BEAM_WIDTH);
        }

        current_states.clear();
        for (const auto& s : next_states_N) current_states.push_back(s);
        for (const auto& s : next_states_L) current_states.push_back(s);

        next_states_N.clear();
        next_states_L.clear();
    };

    SearchState initial_state;
    initial_state.ren = ren;
    initial_state.backToBack = (backToBack != 0);
    initial_state.max_height = baseMaxHeight;

    expandState(initial_state, next_queue[0], holdType, 1, 1, true, 0, false, false);

    if(canHold == 1) {
        int piece;
        int new_hold = next_queue[0];
        int new_next_idx;
        if(holdType != -1) {
            piece = holdType;
            new_next_idx = 1;
        } else {
            piece = next_queue[1];
            new_next_idx = 2;
        }
        expandState(initial_state, piece, new_hold, new_next_idx, 1, true, 1, false, false);
    }

    trimAndMerge();

    for (int depth = 1; depth < 8; depth++) { // ★探索拡張: 深さ 6→8
        int step_num = depth + 1;
        next_states_N.clear();
        next_states_L.clear();

        for (const auto& state : current_states) {
            int cur_mino = state.next_idx < 9 ? next_queue[state.next_idx] : 0; // ★深さ8対応: 境界 6→9

            // ★ v2.2.3 I: 次のミノが出現位置に出られない（Block Out）なら、HOLD する前にその場で死亡。
            //   旧実装は HOLD 側の展開で「別のミノなら出せる」として生存扱いしていた。
            if (expandState(state, cur_mino, state.hold_mino, state.next_idx + 1, step_num, false, -1, true, false) < 0) {
                // §22: 向き 0 で出せない。先行ホールドなら、いまのミノを出さずにホールドのミノ（空なら NEXT の次）を出せる
                if (holdOff) {
                    // HOLD なしの試合: 先行ホールドもできない
                } else if (state.hold_mino != -1) {
                    if (state.hold_mino != cur_mino)
                        expandState(state, state.hold_mino, cur_mino, state.next_idx + 1, step_num, false, -1, true, true);
                } else if (state.next_idx + 1 < 9) {
                    expandState(state, next_queue[state.next_idx + 1], cur_mino, state.next_idx + 2, step_num, false, -1, true, true);
                }
                continue;
            }

            if (state.hold_mino != -1 && state.hold_mino != cur_mino) {
                expandState(state, state.hold_mino, cur_mino, state.next_idx + 1, step_num, false, -1, false, false);
            }
        }

        // ★ v2.2.3 I: 全ての子が死んだ＝current_states は展開済み（死亡は final に記録済み）。

        //   旧実装はこの後 current_states を無罰で final に入れていたため「死ぬ直前で打ち切った枝」が

        //   生存扱いで選ばれていた。

        if (next_states_N.empty() && next_states_L.empty()) { current_states.clear(); break; }

        trimAndMerge();
    }

    if (hasDead) final_states.push_back(bestDead); // 死に枝は生存枝より前（以前の並びと同じ）
    // ZONE 終了の終点（死に枝ではない）
    int endMax = -1;
    for (int L = 0; L < ZMAX; L++) if (hasEndedZ[L]) { final_states.push_back(endedByZone[L]); endMax = L; }
    if (hasTimeout) final_states.push_back(bestTimeout);
    int liveMax = -1;
    for (const auto& state : current_states) {
        final_states.push_back(state);
        if (state.board.zone > liveMax) liveMax = state.board.zone;
    }
    if (hasTimeout && bestTimeout.board.zone > liveMax) liveMax = bestTimeout.board.zone;

    int bestTotalScore = -2000000000;
    const SearchState* bestState = nullptr;

    // ★変更：最終的な最善手選択も beam_score（最新盤面評価値 + 累積報酬）で判断
    for(const auto& state : final_states) {
        if(state.beam_score > bestTotalScore) {
            bestTotalScore = state.beam_score;
            bestState = &state;
        }
    }
    // §22: 読みの中で、出現位置をふさいで終える終点より多く消せる生きた枝が無い＝どう積んでもこれ以上消せない。
    //   いちばん段数の多い終点を選んで ZONE を終える（同じ段数の中では点のいちばん良いもの＝早く終わるほど埋め合わせが多い）
    bool zoneEndChosen = false;
    //   出現位置をふさいで終えるのは、時間切れより ZONE_END_SAVE_MOVES 手以上早く終わるときだけ
    //   （ふさいだミノは ZONE の後も残る。時間がほとんど無いなら時間切れまでふつうに置く）
    if (zn && endMax >= 0 && endMax >= liveMax) {
        for (const auto& state : final_states) {
            if (state.end_kind == 1 && state.board.zone == endMax) {
                if (g_zoneMovesLeft <= 0 || state.end_step + ZONE_END_SAVE_MOVES <= g_zoneMovesLeft) {
                    bestState = &state; zoneEndChosen = true;
                }
                break;
            }
        }
    }

    // ────────────────────────────────────────────────
    // ★Cold Clear の pick_move 相当：着弾おじゃま(incoming)で天井(20)を超える危険があるなら、
    //   評価値が多少落ちても「中央が埋まらない手（消去/掘り手）」を優先採用する。
    //   - safe判定: incoming - その手の攻撃量 + 1手目後の中央列最大高さ <= 20
    //   - safeな手が在れば、その中で beam_score 最大を採用
    //   - 1つもsafeでなければ、攻撃量(spike)最大の手にフォールバック（同点は beam_score 優先）
    //   incoming<=0 のときは全手safe扱い＝従来どおり beam_score 最大が選ばれる。
    // ────────────────────────────────────────────────
    // ZONE の発動中は予告が着弾しないので、この選び直しはしない（高い盤面では全部の手が「危ない」になり、
    // 評価に関係なく初手の火力が最大の手を選んでしまう）
    const bool dmgOff = (garbageFlags & 1) != 0;
    if (!zn && incoming > 0 && bestState != nullptr) {
        const SearchState* bestSafe = nullptr;   int bestSafeScore = -2000000000;
        const SearchState* bestSpike = nullptr;  int bestSpikeAtk = -1; int bestSpikeScore = -2000000000;
        for (const auto& state : final_states) {
            // ★ v2.2.3 I: 死に枝は候補にしない（spike フォールバックが死ぬ手を選んでいた）。
            //   全枝が死ぬ局面では bestState（最も遅く死ぬ手）のまま。
            if (state.dead) continue;
            // DAMAGE ON CLEAR が OFF なら、1 手目で消す手はこの手では着弾しないので安全（2026-11-26。録画 20261125-1924 の枝:
            //   予告 90 段で全部の手が「危ない」→ 火力最大（シングルは 0 で並ぶ）→ 評価の良い消さない手を選び、着弾して負けた）
            bool safe = (dmgOff && state.first_lines > 0)
                     || (incoming - state.first_attack + state.first_center_h <= 20);
            if (safe && state.beam_score > bestSafeScore) {
                bestSafeScore = state.beam_score;
                bestSafe = &state;
            }
            if (state.first_attack > bestSpikeAtk ||
                (state.first_attack == bestSpikeAtk && state.beam_score > bestSpikeScore)) {
                bestSpikeAtk = state.first_attack;
                bestSpikeScore = state.beam_score;
                bestSpike = &state;
            }
        }
        if (bestSafe != nullptr)       bestState = bestSafe;
        // DAMAGE ON CLEAR が OFF: 読みの最後まで残った枝に消す初手が無くても、消せる初手があればそれを打つ（着弾を 1 手延ばす）
        else if (dmgOff && hasFirstClear) bestState = &firstClear;
        else if (bestSpike != nullptr) bestState = bestSpike;
    }

    if(bestState) {
        outResult[0] = bestState->first_action;
        outResult[1] = bestState->p1_score;
        outResult[2] = bestState->p1_score - baseScore;

        outResult[3] = bestState->p_id[0]; outResult[4] = bestState->p[0].rot; outResult[5] = bestState->p[0].x; outResult[6] = bestState->p[0].y; outResult[7] = bestState->p[0].spawnY;

        outResult[12] = bestState->p[0].tSpinType;

        if(bestState->has_p[1]) { outResult[8] = bestState->p_id[1]; outResult[9] = bestState->p[1].rot; outResult[10] = bestState->p[1].x; outResult[11] = bestState->p[1].y; }
        if(bestState->has_p[2]) { outResult[13] = bestState->p_id[2]; outResult[14] = bestState->p[2].rot; outResult[15] = bestState->p[2].x; outResult[16] = bestState->p[2].y; }
        if(bestState->has_p[3]) { outResult[17] = bestState->p_id[3]; outResult[18] = bestState->p[3].rot; outResult[19] = bestState->p[3].x; outResult[20] = bestState->p[3].y; }
        if(bestState->has_p[4]) { outResult[21] = bestState->p_id[4]; outResult[22] = bestState->p[4].rot; outResult[23] = bestState->p[4].x; outResult[24] = bestState->p[4].y; }
        if(bestState->has_p[5]) { outResult[25] = bestState->p_id[5]; outResult[26] = bestState->p[5].rot; outResult[27] = bestState->p[5].x; outResult[28] = bestState->p[5].y; }

        outResult[29] = bestState->total_score;
        outResult[30] = bestState->step_score[0];
        outResult[31] = bestState->has_p[1] ? bestState->step_score[1] : 0;
        outResult[32] = bestState->has_p[2] ? bestState->step_score[2] : 0;
        outResult[33] = bestState->has_p[3] ? bestState->step_score[3] : 0;
        outResult[34] = bestState->has_p[4] ? bestState->step_score[4] : 0;
        outResult[35] = bestState->has_p[5] ? bestState->step_score[5] : 0;

        // §22: 次のミノ（2 手目）の出し方。JS が今のミノを落とす前に予約する（0,0 なら予約しない）
        outResult[43] = bestState->has_p[1] ? bestState->spawn_irs[1] : 0;
        outResult[44] = bestState->has_p[1] ? bestState->spawn_ihs[1] : 0;
        // [45] 選んだ枝: 0=生きている 1=出現位置をふさいで ZONE を終える 2=時間切れ。[46] 終えると決めた（これ以上消せない）
        outResult[45] = bestState->end_kind;
        outResult[46] = zoneEndChosen ? 1 : 0;
        // [47] 選んだ枝の終わりの ZONE 段の数（発動していなければ -1）
        outResult[47] = zn ? bestState->board.zone : -1;

        int finalPath[64];
        int finalPathLen = 0;

        if (bestState->first_action == 1) {
            finalPath[finalPathLen++] = 7;
        }
        for (int i = 0; i < bestState->p[0].pathLength && finalPathLen < 64; i++) {
            finalPath[finalPathLen++] = bestState->p[0].path[i];
        }

        for (int i = 0; i < finalPathLen; i++) {
            int idx = i / 10;
            int shift = (i % 10) * 3;
            outResult[36 + idx] |= (finalPath[i] & 0x7) << shift;
        }
    }
}
} // extern "C"
