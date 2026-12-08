#pragma once

#include "board.h"

namespace move
{

constexpr i8 SRS_LUT[2][4][5][2] = {
    {
        {{ 0, 0 }, { -1, 0 }, { 2, 0 }, { -1, 0 }, { 2, 0 }},
        {{ -1, 0 }, { 0, 0 }, { 0, 0 }, { 0, 1 }, { 0, -2 }},
        {{ -1, 1 }, { 1, 1 }, { -2, 1 }, { 1, 0 }, { -2, 0 }},
        {{ 0, 1 }, { 0, 1 }, { 0, 1 }, { 0, -1 }, { 0, 2 }},
    },
    {
        {{ 0, 0 }, { 0, 0 }, { 0, 0 }, { 0, 0 }, { 0, 0 }},
        {{ 0, 0 }, { 1, 0 }, { 1, -1 }, { 0, 2 }, { 1, 2 }},
        {{ 0, 0 }, { 0, 0 }, { 0, 0 }, { 0, 0 }, { 0, 0 }},
        {{ 0, 0 }, { -1, 0 }, { -1, -1 }, { 0, 2 }, { -1, 2 }},
    }
};

constexpr i8 LOCK_HEIGHT_LUT[7][4] = {
    { 19, 21, 19, 20 },
    { 19, 20, 20, 20 },
    { 19, 20, 20, 20 },
    { 19, 20, 20, 19 },
    { 19, 20, 20, 20 },
    { 19, 20, 20, 20 },
    { 19, 20, 20, 20 }
};

class Placement
{
public:
    i8 x;
    i8 y;
    piece::Rotation r;
    piece::Type type;
    // TETLABO lv7: T をこの位置へ「最後に回転して」置けるか（rotation.js checkTSpin の「直前が回転」）。
    //   0=回転では着かない 1=回転で着く 2=回転で着き、その回転で SRS の5番目のキック（Point 5）を使える
    //   比較（==）・ハッシュには含めない
    u8 spin = 0;
    // TETLABO lv7 §22: この置き方を先行回転で出したミノから作ったか（0=向き 0 から 1=右 -1=左）。比較・ハッシュには含めない
    i8 irs = 0;
public:
    Placement() : x(0), y(0), r(piece::Rotation::UP), type(piece::Type::NONE) {};
    Placement(i8 x, i8 y, piece::Rotation r, piece::Type type) : x(x), y(y), r(r), type(type) {};
    Placement(u16 hash);
public:
    bool operator == (const Placement& other);
    bool operator != (const Placement& other);
public:
    bool is_colliding(Board& board);
    bool is_tspin(Board& board);
    // TETLABO lv7: 0=なし 1=T-spin 2=mini（rotation.js checkTSpin。spin が 0 なら 0）
    i32 get_tspin_type(Board& board);
    bool is_above_stack(Board& board);
public:
    Placement get_normalize();
    u16 get_hash();
public:
    void place(Board& board);
    void normalize();
    void print();
};

class Map
{
public:
    u64 data[4][10] = { 0 };
public:
    bool get(i8 x, i8 y, piece::Rotation r);
    void set(i8 x, i8 y, piece::Rotation r);
    void unset(i8 x, i8 y, piece::Rotation r);
    void clear();
};

bool move_right(Placement& piece, Map& collision);

bool move_left(Placement& piece, Map& collision);

bool move_cw(Placement& piece, Map& collision);

bool move_ccw(Placement& piece, Map& collision);

bool move_rotate(Placement& piece, piece::Rotation new_r, Map& collision);

// TETLABO lv7: 回転して使ったキックの番号（0〜4）を返す版。失敗は -1
i32 move_rotate_kick(Placement& piece, piece::Rotation new_r, Map& collision);

void move_drop(Placement& piece, Map& collision);

bool is_convex(const Board& board, const Map& map_collision);

// TETLABO lv7: ZONE の発動中の決まりで手を作るか（lv7_wasm.cpp search が自分の探索の間だけ立てる）。
//   立っている間は ①LOCK_HEIGHT_LUT（全ブロック枠外＝Lock Out の手を作らない決まり）を外す
//   ②盤面の上限（engine の y=39＝TETLABO の y=-20）より上へ出る位置をふさぐ。下がっているときは今までと全く同じ
extern bool g_zone_rules;
// 動ける一番上の段（engine の y。2026-12-08）: TETLABO の topLimit に合わせる。-1 = 渡されていない（学習シミュ・古い JS）
//   ので従来どおり（ZONE の発動中だけ y=39 でふさぐ）。ふつうの試合は 24（TETLABO の y=-5）、ZONE の試合は 39（y=-20）
extern i8 g_top_row;

std::vector<Placement> generate(const Board& board, piece::Type type);

// TETLABO lv7 §22: start の位置・向きから作る（先行回転で出ているミノ。盤面が低くても速い作り方は使わない）
std::vector<Placement> generate(const Board& board, piece::Type type, const Placement* start);

// TETLABO lv7 §22: 向き 0 で出現できないか（出現位置と 1 段上が両方ふさがっている。rotation.js _placeAtSpawn）
bool spawn_blocked(const Board& board, piece::Type type);

// TETLABO lv7 §22: 先行回転（dir 1=右 -1=左）で出たときの位置（rotation.js _placeAtSpawn: 回した形の一番下を
//   TETLABO の y=0 に置き、ふさがっていれば 1 段上）。出せなければ false
bool irs_spawn(const Board& board, piece::Type type, i32 dir, Placement& out);

// TETLABO lv7 §22: 新しく出るミノの置き方。向き 0 で出せればふつうに作る。出せず allow_irs なら先行回転の右・左から作る
//   （どちらから作ったかは Placement::irs に残す）
std::vector<Placement> generate_spawn(const Board& board, piece::Type type, bool allow_irs);

void expand(const Placement& piece, Map& collision, Map& visited, Map& locked, std::vector<Placement>& result,
            Map& spin, Map& spin5);

constexpr i8 get_srs_x(const piece::Type& piece, const piece::Rotation& r, i32 kick)
{
    return SRS_LUT[piece != piece::Type::I][static_cast<u8>(r)][kick][0];
};

constexpr i8 get_srs_x(i32 index, const piece::Rotation& r, i32 kick)
{
    return SRS_LUT[index][static_cast<u8>(r)][kick][0];
};

constexpr i8 get_srs_y(const piece::Type& piece, const piece::Rotation& r, i32 kick)
{
    return SRS_LUT[piece != piece::Type::I][static_cast<u8>(r)][kick][1];
};

constexpr i8 get_srs_y(i32 index, const piece::Rotation& r, i32 kick)
{
    return SRS_LUT[index][static_cast<u8>(r)][kick][1];
};

constexpr i8 get_lock_height(const piece::Type& piece, const piece::Rotation& r)
{
    return LOCK_HEIGHT_LUT[static_cast<u8>(piece)][static_cast<u8>(r)];
};

inline void bench()
{
    using namespace std;

    Board board;

    auto bench = [&] (Board b) {
        const int count = 1000000;

        for (int8_t t = 0; t < 7; ++t) {
            int64_t time = 0;
            int32_t c = 0;

            std::vector<int64_t> lists;
            lists.reserve(count);

            for (int i = 0; i < count; ++i) {
                auto time_start = chrono::high_resolution_clock::now();
                auto m = move::generate(b, piece::Type(t));
                auto time_stop = chrono::high_resolution_clock::now();

                auto dt = chrono::duration_cast<chrono::nanoseconds>(time_stop - time_start).count();

                c += m.size();
                time += dt;
                lists.push_back(dt);
            }

            time = time / count;
            c = c / count;

            uint64_t sd = 0;
            uint64_t max = 0;
            uint64_t min = UINT64_MAX;

            for (auto dt : lists) {
                sd += (dt - time) * (dt - time);
                max = std::max(max, uint64_t(dt));
                min = std::min(min, uint64_t(dt));
            }

            sd = sd / count;

            cout << "    piece: " << piece::to_char(piece::Type(t)) << "    time: " << time << " ns" << "    stdev: " << std::sqrt(sd) << "    min: " << min << " ns"  << "    max: " << max << " ns" << "    count: " << c << endl;
        }
    };

    board[9] = 0b00111111;
    board[8] = 0b00111111;
    board[7] = 0b00011111;
    board[6] = 0b00000111;
    board[5] = 0b00000001;
    board[4] = 0b00000000;
    board[3] = 0b00001101;
    board[2] = 0b00011111;
    board[1] = 0b00111111;
    board[0] = 0b11111111;

    cout << "BOARD TSPIN" << endl;
    bench(board);

    board[9] = 0b111111111;
    board[8] = 0b111111111;
    board[7] = 0b011111111;
    board[6] = 0b011111111;
    board[5] = 0b000111111;
    board[4] = 0b000100110;
    board[3] = 0b010000001;
    board[2] = 0b011110111;
    board[1] = 0b011111111;
    board[0] = 0b011111111;

    cout << "BOARD DT CANNON" << endl;
    bench(board);
    
    board[9] = 0b000011111111;
    board[8] = 0b000011000000;
    board[7] = 0b110011001100;
    board[6] = 0b110011001100;
    board[5] = 0b110011001100;
    board[4] = 0b110011001100;
    board[3] = 0b110011001100;
    board[2] = 0b110000001100;
    board[1] = 0b110000001100;
    board[0] = 0b111111111100;

    cout << "BOARD TERRIBLE" << endl;
    bench(board);

    board[9] = 0b00000;
    board[8] = 0b00011;
    board[7] = 0b00011;
    board[6] = 0b00011;
    board[5] = 0b00111;
    board[4] = 0b01111;
    board[3] = 0b01111;
    board[2] = 0b11111;
    board[1] = 0b11111;
    board[0] = 0b11111;

    cout << "BOARD CONVEX" << endl;
    bench(board);
};

};