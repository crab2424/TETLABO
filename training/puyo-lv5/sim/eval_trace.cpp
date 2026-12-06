// ─────────────────────────────────────────────
// sim/eval_trace.cpp — 形勢判断 AI の学習データ（E0）
//   CPU 同士の対戦を回し、ゲーム内時間 sampleMs ごとに「画面に見えている情報だけ」から両者の特徴量を取り、
//   最後の勝敗と一緒に CSV へ書く。組合せは 0=テト×テト 1=テト×ぷよ 2=ぷよ×ぷよ。
//   設計: source_assets/memory/mode/eval_vs/eval-vs-design.md §4.2・§8
//
//   見える情報だけ（D4）：
//     テト … 盤面・いまのミノ・HOLD・NEXT 5・予告（internal を除く）・REN・BtB・ゲージ。相手火力の見積もりも NEXT 5 まで
//     ぷよ … 盤面・予告（非表示の 500ms 段階を除く）・連鎖中の盤面（連鎖は盤面だけで決まる）
//   ぷよの dbg_*（CPU の探索結果）は CPU が見えない NEXT も使うので「参考」の列（モデルに入れるかは E1 で決める）。
// ─────────────────────────────────────────────
#include "sim.h"
#include "tet.h"

#include <algorithm>
#include <atomic>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

using namespace sim;
using namespace tsim;

namespace {

template <class F>
void parallelFor(int n, int nThreads, F fn) {
    if (nThreads <= 0) nThreads = (int)std::max(1u, std::thread::hardware_concurrency());
    nThreads = std::min(nThreads, std::max(1, n));
    std::atomic<int> next(0);
    auto worker = [&]() {
        for (int i; (i = next.fetch_add(1)) < n;) fn(i);
    };
    if (nThreads == 1) { worker(); return; }
    std::vector<std::thread> ts;
    for (int t = 0; t < nThreads; t++) ts.emplace_back(worker);
    for (auto& t : ts) t.join();
}

// ── テトの特徴量 ──
constexpr int TF_LEN = 34;
const char* TF_NAMES[TF_LEN] = {
    "h_max", "h_mid", "holes", "bump", "well",            // 盤面
    "inc_ready", "inc_wait", "inc_n",                       // 予告（ready／未 ready の量・件数）
    "ren", "b2b", "gauge", "internal", "margin",            // 状態
    "a1", "a2", "a3", "a4", "a6", "a8",                     // 方法 A：最善の筋の火力の累計
    "m1", "m3", "m6", "m8", "a_depth",                      // 方法 A：撃てる火力の累計の最大・読めた手数
    "ren_vis_len", "ren_vis_atk", "ren_mc_runs", "ren_len_mean10", "ren_len_max", "ren_atk_mean10", "ren_atk_max",
    "threat_ms10", "pieces", "hold_empty",
};

int colHeight(const uint16_t* r, int x) {
    for (int y = 0; y < TROWS; y++) if ((r[y] >> x) & 1) return TROWS - y;
    return 0;
}
bool tSolid(const uint16_t* r, int x, int y) {
    if (x < 0 || x >= TCOLS || y >= TROWS) return true;
    if (y < 0) return false;
    return (r[y] >> x) & 1;
}
int simpleHoles(const uint16_t* r) {   // 上にブロックがある空きマス（T-slot の除外はしない）
    int h = 0;
    uint16_t above = 0;
    for (int y = 0; y < TROWS; y++) {
        h += __builtin_popcount(above & ~r[y] & 0x3FF);
        above |= r[y];
    }
    return h;
}

// p の局面を「相手」として見る ctx（TetPlayer::buildLv7Ctx の相手の部分と同じ並び。自分の予告は 0 件）
int threatCtx(const TetPlayer& p, double t, int* ctx) {
    std::memset(ctx, 0, sizeof(int) * TET_LV7_CTX_MAX);
    ctx[0] = 1;
    ctx[16] = -1;
    ctx[18] = 0;
    const int boardAt = 19;
    if (p.dead || p.cur < 0) return boardAt;
    ctx[1] = 1;
    ctx[2] = p.cur;
    ctx[3] = p.hold;
    const int n = std::min<int>(5, (int)p.queue.size());
    ctx[4] = n;
    for (int i = 0; i < n; i++) ctx[5 + i] = p.queue[i];
    ctx[12] = p.b2b ? 1 : 0;
    ctx[13] = p.ren;
    int inc = 0;
    for (const auto& g : p.garbageQueue) if (!(t < g.internalUntil)) inc += g.amount;
    ctx[14] = inc;
    ctx[15] = p.marginStep(t);
    int bag = 0;
    for (int v : p.bag) bag |= 1 << v;
    for (int i = (int)p.queue.size() - 1; i >= n; i--) {
        if (bag == 0x7F) bag = 0;
        bag |= 1 << p.queue[i];
    }
    ctx[17] = bag == 0x7F ? 0 : bag;
    for (int i = 0; i < 250; i++) ctx[boardAt + i] = (p.rows[i / 10] >> (i % 10)) & 1;
    return boardAt + 250;
}

int g_threatWidth = 64, g_threatMs = 4, g_renWidth = 32, g_renMs = 11;   // 本番 5ms・15ms を native の速さで割った値（lv7-threat §11.1）

void tetFeatures(const TetPlayer& p, double t, int* f) {
    std::memset(f, 0, sizeof(int) * TF_LEN);
    int hs[TCOLS];
    for (int x = 0; x < TCOLS; x++) hs[x] = colHeight(p.rows, x);
    int mx = 0, mid = 0, bump = 0, well = 0;
    for (int x = 0; x < TCOLS; x++) mx = std::max(mx, hs[x]);
    for (int x = 3; x <= 6; x++) mid = std::max(mid, hs[x]);
    for (int x = 0; x + 1 < TCOLS; x++) bump += std::abs(hs[x] - hs[x + 1]);
    for (int x = 0; x < TCOLS; x++) {   // 一番深い井戸（両隣との差の小さい方）
        int l = x > 0 ? hs[x - 1] : 99, r = x + 1 < TCOLS ? hs[x + 1] : 99;
        well = std::max(well, std::min(l, r) - hs[x]);
    }
    f[0] = mx; f[1] = mid; f[2] = simpleHoles(p.rows); f[3] = bump; f[4] = std::min(well, 20);
    for (const auto& g : p.garbageQueue) {
        if (t < g.internalUntil) continue;   // 非表示（ぷよから届いた stage1）は見えない
        if (g.ready || t >= g.readyAt) f[5] += g.amount; else f[6] += g.amount;
        f[7]++;
    }
    f[8] = p.ren; f[9] = p.b2b ? 1 : 0; f[10] = p.pendingAttack; f[11] = p.pendingInternal; f[12] = p.marginStep(t);
    if (!p.dead && p.cur >= 0) {
        int ctx[TET_LV7_CTX_MAX];
        const int len = threatCtx(p, t, ctx);
        int out[160];
        cpuThreatLv7(ctx, len, g_threatWidth, g_threatMs, g_renWidth, g_renMs, out);
        const int* a = out + 98;
        const int* m = out + 106;
        f[13] = a[0]; f[14] = a[1]; f[15] = a[2]; f[16] = a[3]; f[17] = a[5]; f[18] = a[7];
        f[19] = m[0]; f[20] = m[2]; f[21] = m[5]; f[22] = m[7]; f[23] = out[97];
        f[24] = out[116]; f[25] = out[117]; f[26] = out[118]; f[27] = out[119]; f[28] = out[120];
        f[29] = out[121]; f[30] = out[122]; f[31] = out[114];
    }
    f[32] = p.st.pieces;
    f[33] = p.hold < 0 ? 1 : 0;
}

// ── ぷよの特徴量 ──
constexpr int PF_LEN = 31;
const char* PF_NAMES[PF_LEN] = {
    "h1", "h2", "h3", "h4", "h5", "h6", "puyos", "ojama",
    "ign_chains", "ign_score", "ign_need",                            // 同色を 1〜3 個足して起こせる最大連鎖（ツモに依らない）
    "chain_on", "chain_count", "chain_full_ojama", "chain_end_ms",    // 連鎖中（盤面で決まる）
    "q_ready", "q_wait", "q_n",                                       // 予告（非表示を除く）
    "rate", "turns", "max_chain_so_far",
    "dbg_pot_score", "dbg_sel_chains", "dbg_fire_chains", "dbg_fire_score", "dbg_reach_depth",   // 参考：CPU の探索
    "waste_leftover", "waste_excess", "empty_cells", "gen_ojama", "pending_fire",
};

void puyoFeatures(const Player& p, double t, long long* f) {
    std::memset(f, 0, sizeof(long long) * PF_LEN);
    int puyos = 0, oj = 0, empty = 0;
    for (int c = 0; c < COLS; c++) {
        int h = 0;
        for (int r = 0; r < TOTAL_ROWS; r++) {
            uint8_t v = p.field.v[r][c];
            if (v == 0) { if (r >= HIDDEN) empty++; continue; }
            if (v == 6) oj++; else puyos++;
            if (r >= HIDDEN) h++;
        }
        f[c] = h;
    }
    f[6] = puyos; f[7] = oj;
    Ignite ign = bestIgnition(p.field);
    f[8] = ign.chains; f[9] = ign.score; f[10] = ign.need;
    if (p.chainCount > 0) {
        f[11] = 1; f[12] = p.chainCount; f[13] = p.chainFullOjama;
        const double te = p.chainEndTime();
        f[14] = te > t ? (long long)(te - t) : 0;
    }
    for (const auto& g : p.garbageQueue) {
        if (t < g.internalUntil) continue;
        if (g.ready || t >= g.readyAt) f[15] += g.amount; else f[16] += g.amount;
        f[17]++;
    }
    f[18] = p.rateAt(t); f[19] = p.stats.turns; f[20] = p.stats.maxChain;
    for (int k = 0; k < 5; k++) f[21 + k] = p.evalDbg[k];
    BoardWaste w = boardWaste(p.field, ign);
    f[26] = w.leftover; f[27] = w.excess; f[28] = empty; f[29] = p.generatedOjamaTotal; f[30] = p.pendingFire;
}

// ── 書き出し ──
std::mutex g_mu;
FILE* g_out = nullptr;

struct Row { double t; std::string feat; };

void flushGame(int kind, uint32_t seed, int k, int lvA, int lvB, int winner, double ms, const std::vector<Row>& rows) {
    std::string s;
    char head[160];
    for (const auto& r : rows) {
        std::snprintf(head, sizeof head, "%d,%u,%d,%d,%d,%d,%.0f,%.0f", kind, seed, k, lvA, lvB, winner, ms, r.t);
        s += head;
        s += r.feat;
        s += "\n";
    }
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_out) { std::fwrite(s.data(), 1, s.size(), g_out); std::fflush(g_out); }
}

void appendTet(std::string& s, const TetPlayer& p, double t) {
    int f[TF_LEN];
    tetFeatures(p, t, f);
    for (int i = 0; i < TF_LEN; i++) { s += ','; s += std::to_string(f[i]); }
}
void appendPuyo(std::string& s, const Player& p, double t) {
    long long f[PF_LEN];
    puyoFeatures(p, t, f);
    for (int i = 0; i < PF_LEN; i++) { s += ','; s += std::to_string(f[i]); }
}

// ── 席の設定 ──
//   レベル 36（LV7）：本番相当の幅 256・深さ 32・締め切り 56ms（wasm 80ms 相当）・確定 NEXT 40（phase0.py lv6n_w256_t56）
void setupTet(TetPlayer& p, int level) {
    p.setLevel(level);
    if (level == TET_LV6N) { p.queueLen = 40; p.clysWidth = 256; p.clysDepth = 32; p.clysThinkMs = 56; }
}

int g_sampleMs = 500;
GameSettings g_gs;

// テト×テト（tet_api.cpp runTvt と同じ進め方。標本はイベントの前に取る）
void gameTvt(uint32_t s, int k, int lvA, int lvB, double maxMs, std::vector<Row>& rows, int& winner, double& endMs) {
    uint32_t tumo0 = s, tumo1 = s ^ 0x9e3779b9u;   // 両者別ツモ（同じレベル同士の鏡写しを避ける）
    uint32_t hole0 = s * 2654435761u + 1u, hole1 = s * 2246822519u + 2u;
    TetPlayer a(tumo0, hole0), b(tumo1, hole1);
    setupTet(a, lvA);
    setupTet(b, lvB);
    a.marginTimeMs = b.marginTimeMs = g_gs.marginTimeMs;
    a.vsTet = b.vsTet = true;
    a.opp = &b; b.opp = &a;
    a.onSendTet = [&](double t, int n) { b.receiveFromTet(n, t); };
    b.onSendTet = [&](double t, int n) { a.receiveFromTet(n, t); };
    a.start(0);
    b.start(0);
    const bool aFirst = (k == 0);
    double nextSample = g_sampleMs;
    winner = -1;
    endMs = 0;
    while (true) {
        if (!a.dead && !a.planned()) a.plan();
        if (!b.dead && !b.planned()) b.plan();
        if (a.dead || b.dead) { winner = (a.dead && b.dead) ? -1 : a.dead ? 1 : 0; endMs = std::max(a.now, b.now); break; }
        double ta = a.plannedT(), tb = b.plannedT();
        bool aTurn = aFirst ? (ta <= tb) : (ta < tb);
        double now = aTurn ? ta : tb;
        if (now > maxMs) { winner = -1; endMs = now; break; }
        while (nextSample <= now) {
            Row r{nextSample, ""};
            appendTet(r.feat, a, nextSample);
            appendTet(r.feat, b, nextSample);
            rows.push_back(std::move(r));
            nextSample += g_sampleMs;
        }
        TetPlayer& p = aTurn ? a : b;
        TetPlayer& o = aTurn ? b : a;
        p.commit();
        if (p.dead) {
            if (!o.dead && o.planned() && o.plannedT() <= now) o.commit();
            winner = o.dead ? -1 : (aTurn ? 1 : 0);
            endMs = now;
            break;
        }
    }
}

// テト×ぷよ（player.cpp runMatchVsTet と同じ進め方）。A＝テト、B＝ぷよ。winner 0=テト勝ち 1=ぷよ勝ち
void gameTvp(uint32_t s, int k, int lvTet, const PolicyParams& pp, double maxMs, std::vector<Row>& rows, int& winner,
             double& endMs) {
    GameSettings gs = g_gs;
    gs.maxGameMs = maxMs;
    Player pl(pp, gs, s);
    TetPlayer tp(s * 2654435761u + 12345u, s * 2246822519u + 2u);
    setupTet(tp, lvTet);
    tp.marginTimeMs = gs.marginTimeMs;
    pl.tet = &tp;
    tp.onSend = [&](double t, int oj) { pl.receiveFromTet(oj, t); };
    tp.start(0);
    const bool puyoFirst = (k == 1);
    double nextSample = g_sampleMs;
    winner = -1;
    double now = 0;
    while (true) {
        if (!tp.dead && !tp.planned()) tp.plan();
        if (tp.dead) { winner = 1; now = tp.now; break; }
        double tt = tp.planned() ? tp.plannedT() : 1e18;
        double pt = pl.nextT();
        bool puyoTurn = puyoFirst ? (pt <= tt) : (pt < tt);
        now = puyoTurn ? pt : tt;
        if (now > maxMs) { winner = -1; break; }
        while (nextSample <= now) {
            Row r{nextSample, ""};
            appendTet(r.feat, tp, nextSample);
            appendPuyo(r.feat, pl, nextSample);
            rows.push_back(std::move(r));
            nextSample += g_sampleMs;
        }
        if (puyoTurn) {
            pl.step(nullptr);
            if (pl.dead()) {
                if (!tp.dead && tp.planned() && tp.plannedT() <= now) tp.commit();
                winner = tp.dead ? -1 : 0;
                break;
            }
        } else {
            tp.commit();
            if (tp.dead) {
                while (!pl.dead() && pl.nextT() <= now) pl.step(nullptr);
                winner = pl.dead() ? -1 : 1;
                break;
            }
        }
    }
    endMs = now;
}

// ぷよ×ぷよ（player.cpp runMatch と同じ進め方。両者別ツモ）
void gamePvp(uint32_t s, int k, const PolicyParams& ppa, const PolicyParams& ppb, double maxMs, std::vector<Row>& rows,
             int& winner, double& endMs) {
    GameSettings gs = g_gs;
    gs.maxGameMs = maxMs;
    uint32_t s0 = s, s1 = s ^ 0x9e3779b9u;
    Player pa(ppa, gs, s0), pb(ppb, gs, s1);
    Player* P[2] = {&pa, &pb};
    double nextSample = g_sampleMs;
    winner = -1;
    double now = 0;
    while (true) {
        int i = (P[0]->nextT() <= P[1]->nextT()) ? 0 : 1;
        Player* p = P[i];
        Player* o = P[1 - i];
        now = p->nextT();
        if (now > maxMs) { winner = -1; break; }
        while (nextSample <= now) {
            Row r{nextSample, ""};
            appendPuyo(r.feat, pa, nextSample);
            appendPuyo(r.feat, pb, nextSample);
            rows.push_back(std::move(r));
            nextSample += g_sampleMs;
        }
        p->step(o);
        if (p->dead()) {
            while (!o->dead() && o->nextT() <= now) o->step(p);
            winner = o->dead() ? -1 : (1 - i);
            break;
        }
    }
    endMs = now;
}

std::string header(int kind) {
    std::string s = "kind,seed,k,lv_a,lv_b,winner,end_ms,t";
    auto add = [&](const char* pre, const char* const* names, int n) {
        for (int i = 0; i < n; i++) { s += ','; s += pre; s += names[i]; }
    };
    if (kind == 0) { add("a_", TF_NAMES, TF_LEN); add("b_", TF_NAMES, TF_LEN); }
    else if (kind == 1) { add("a_", TF_NAMES, TF_LEN); add("b_", PF_NAMES, PF_LEN); }
    else { add("a_", PF_NAMES, PF_LEN); add("b_", PF_NAMES, PF_LEN); }
    return s + "\n";
}

} // namespace

extern "C" {

// 形勢判断の学習データ（E0）。kind 0=テト×テト（lvA, lvB）1=テト×ぷよ（lvA＝テト、ppB＝ぷよ）2=ぷよ×ぷよ（ppA, ppB）。
//   1シードにつき2局（k=0,1。k=1 は別の乱数・同時刻の先後を入れ替え）。append=0 なら見出し行から書き直す。sampleMs ごとに1行。
//   返り値＝書いた行数。outGame[(i*2+k)*3 + {0,1,2}] = winner, end_ms, rows
long long eval_trace_run(int kind, int lvA, int lvB, const int* ppA, const int* ppB, int nSeeds, const uint32_t* seeds,
                         double maxMs, int marginTimeMs, int sampleMs, int nThreads, const char* path, int append,
                         double* outGame) {
    initTetShapes();
    g_gs = GameSettings();
    g_gs.marginTimeMs = marginTimeMs;
    g_sampleMs = sampleMs > 0 ? sampleMs : 500;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_out = std::fopen(path, append ? "a" : "w");
        if (!g_out) return -1;
        if (!append) { std::string h = header(kind); std::fwrite(h.data(), 1, h.size(), g_out); }
    }
    PolicyParams A{}, B{};
    if (ppA) A = PolicyParams::fromPacked(ppA);
    if (ppB) B = PolicyParams::fromPacked(ppB);
    std::atomic<long long> total(0);
    parallelFor(nSeeds * 2, nThreads, [&](int job) {
        const int i = job / 2, k = job % 2;
        // 席を入れ替えるだけだと同じレベル同士では同じ局の鏡写しになるので、k=1 は別の乱数（同時刻の先後も入れ替える）
        const uint32_t s = k ? (seeds[i] * 2654435761u) ^ 0x7f4a7c15u : seeds[i];
        std::vector<Row> rows;
        int winner = -1;
        double ms = 0;
        if (kind == 0) gameTvt(s, k, lvA, lvB, maxMs, rows, winner, ms);
        else if (kind == 1) gameTvp(s, k, lvA, B, maxMs, rows, winner, ms);
        else gamePvp(s, k, A, B, maxMs, rows, winner, ms);
        flushGame(kind, s, k, lvA, lvB, winner, ms, rows);
        total += (long long)rows.size();
        if (outGame) { double* o = outGame + (size_t)job * 3; o[0] = winner; o[1] = ms; o[2] = (double)rows.size(); }
    });
    std::lock_guard<std::mutex> lk(g_mu);
    std::fclose(g_out);
    g_out = nullptr;
    return total.load();
}

// 見積もりの設定（スレッドを立てる前に）。0 以下は変えない
void eval_trace_set_threat(int width, int ms, int renWidth, int renMs) {
    if (width > 0) g_threatWidth = width;
    if (ms > 0) g_threatMs = ms;
    if (renWidth > 0) g_renWidth = renWidth;
    if (renMs > 0) g_renMs = renMs;
}

} // extern "C"
