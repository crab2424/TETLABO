#include "placement.h"
#include <cmath>
#include <cstring>
#include <algorithm>

// BFS の状態の表: ミノの基準点 y（内部座標）を -BFS_OFF〜BFS_H-BFS_OFF-1 まで持つ。
//   天井がゲームの y=-20（内部 -15）まで上がったので、上へ広げた（もとは y+5・35 段。2026-12-08）
static const int BFS_OFF = 20;
static const int BFS_H = 55;

const int KICK_I_CW[4][5][2] = {
    {{0,0}, {-2,0}, {1,0}, {-2,1}, {1,-2}},
    {{0,0}, {-1,0}, {2,0}, {-1,-2}, {2,1}},
    {{0,0}, {2,0}, {-1,0}, {2,-1}, {-1,2}},
    {{0,0}, {1,0}, {-2,0}, {1,2}, {-2,-1}}
};
const int KICK_I_CCW[4][5][2] = {
    {{0,0}, {-1,0}, {2,0}, {-1,-2}, {2,1}},  // 0→3: ✓
    {{0,0}, {2,0}, {-1,0}, {2,-1}, {-1,2}},  // 1→0: fix (was [3]の値)
    {{0,0}, {1,0}, {-2,0}, {1,2}, {-2,-1}},  // 2→1: ✓
    {{0,0}, {-2,0}, {1,0}, {-2,1}, {1,-2}}   // 3→2: fix (was [1]の値)
};
const int KICK_OTHER_CW[4][5][2] = {
    {{0,0}, {-1,0}, {-1,-1}, {0,2}, {-1,2}},
    {{0,0}, {1,0}, {1,1}, {0,-2}, {1,-2}},
    {{0,0}, {1,0}, {1,-1}, {0,2}, {1,2}},
    {{0,0}, {-1,0}, {-1,1}, {0,-2}, {-1,-2}}
};
const int KICK_OTHER_CCW[4][5][2] = {
    {{0,0}, {1,0}, {1,-1}, {0,2}, {1,2}},    // 0→3: -CW[3] ✓
    {{0,0}, {1,0}, {1,1}, {0,-2}, {1,-2}},   // 1→0: -CW[0] (fix: was [3]の値)
    {{0,0}, {-1,0}, {-1,-1}, {0,2}, {-1,2}}, // 2→1: -CW[1] ✓
    {{0,0}, {-1,0}, {-1,1}, {0,-2}, {-1,-2}} // 3→2: -CW[2] (fix: was [1]の値)
};

struct BFSState {
    int x, y, rot;
    bool lastActionWasRotation;
    bool lastRotUsedPoint5;
};

struct ParentInfo {
    int8_t x, y, rot, action;
};

// 出現位置（実機 game/tet/rotation.js _placeAtSpawn と同じ）。内部座標（y は実機 +5）で起点を返す。
//   irsDir 0     … 向き 0。出現位置 → だめなら 1 段上
//   irsDir 1/-1  … 先行回転（右/左）。回した形の一番下のブロックを実機 y=0（内部 5）に置く → だめなら 1 段上
bool spawnPose(const Board& b, int pieceType, int irsDir, int& rot, int& x, int& y) {
    rot = irsDir == 1 ? 1 : (irsDir == -1 ? 3 : 0);
    x = COLS / 2 - 2;
    if (irsDir == 0) {
        y = (pieceType == 0) ? 4 : 3;
    } else {
        int bottom = -100;
        for (int i = 0; i < 4; i++) bottom = std::max(bottom, PRECALC_MINO_BLOCKS[pieceType][rot][i].y);
        y = 5 - bottom;
    }
    for (int dy = 0; dy <= 1; dy++) {
        GridBlock blk[4];
        for (int i = 0; i < 4; i++) {
            blk[i].x = PRECALC_MINO_BLOCKS[pieceType][rot][i].x + x;
            blk[i].y = PRECALC_MINO_BLOCKS[pieceType][rot][i].y + y - dy;
        }
        if (isValidPlacement(b, blk)) { y -= dy; return true; }
    }
    return false;
}

std::vector<Placement> getAllPlacements(const Board& baseBoard, int pieceType, int spawnY) {
    int rot, x, y;
    (void)spawnY;
    if (!spawnPose(baseBoard, pieceType, 0, rot, x, y)) return {};
    return getAllPlacementsFrom(baseBoard, pieceType, rot, x, y);
}

// 起点（向き・位置。内部座標で、盤面に重ならないこと）から BFS で全部の置き方を作る
std::vector<Placement> getAllPlacementsFrom(const Board& baseBoard, int pieceType, int startRot, int startX, int startY) {
    std::vector<Placement> placements;
    placements.reserve(64);

    // ★最適化: 呼び出しごとに2660要素×3配列をmemset/ループで初期化していたのをやめ、
    //   世代スタンプ方式にした（呼び出しごとに generation をインクリメントし、
    //   スタンプが現在の generation と一致するかどうかで「今回のBFSで書き込み済みか」を判定する）。
    //   意味的にはmemsetによる全クリアと同一（int32が一周するのは実運用上あり得ない）。
    // thread_local: 学習シミュ(training/puyo-lv5)のスレッド並列用。wasm では static と同じ
    static thread_local int visitedStamp[4][BFS_H][19];
    static thread_local int foundStamp[4][BFS_H][19];
    static thread_local int parentStamp[4][BFS_H][19];
    static thread_local ParentInfo parent[4][BFS_H][19];
    static thread_local int generation = 0;
    ++generation;

    int spawnX = startX;
    int spawnY = startY;
    int initialRot = startRot;

    static thread_local BFSState bfsQueue[4 * BFS_H * 19]; // 状態は 1 回ずつしか入らない
    int qHead = 0, qTail = 0;

    bfsQueue[qTail++] = {spawnX, spawnY, initialRot, false, false};
    if (spawnY + BFS_OFF >= 0 && spawnY + BFS_OFF < BFS_H && spawnX + 4 >= 0 && spawnX + 4 < 19) {
        visitedStamp[initialRot][spawnY + BFS_OFF][spawnX + 4] = generation;
    }

    while(qHead < qTail) {
        BFSState curr = bfsQueue[qHead++];

        GridBlock blocks_down[4];
        for(int i=0; i<4; i++) {
            blocks_down[i].x = PRECALC_MINO_BLOCKS[pieceType][curr.rot][i].x + curr.x;
            blocks_down[i].y = PRECALC_MINO_BLOCKS[pieceType][curr.rot][i].y + curr.y + 1;
        }
        bool canMoveDown = isValidPlacement(baseBoard, blocks_down);

        if (!canMoveDown) {
            if (curr.y + BFS_OFF >= 0 && curr.y + BFS_OFF < BFS_H && curr.x + 4 >= 0 && curr.x + 4 < 19) {
                if (foundStamp[curr.rot][curr.y + BFS_OFF][curr.x + 4] != generation) {
                    foundStamp[curr.rot][curr.y + BFS_OFF][curr.x + 4] = generation;

                    GridBlock droppedBlocks[4];
                    for(int i=0; i<4; i++) {
                        droppedBlocks[i].x = PRECALC_MINO_BLOCKS[pieceType][curr.rot][i].x + curr.x;
                        droppedBlocks[i].y = PRECALC_MINO_BLOCKS[pieceType][curr.rot][i].y + curr.y;
                    }
                    // ZONE の発動中: 盤面（25 段）より上にブロックが出る置き方は盤面に残せないので候補にしない
                    //   （天井をゲームに合わせてそこへ動けるようにした後も、置き場所は従来どおり。2026-12-08）
                    bool aboveBoard = false;
                    for (int i = 0; i < 4; i++) if (droppedBlocks[i].y < 0) aboveBoard = true;
                    if (!(aboveBoard && baseBoard.zone >= 0)) {

                    Board simBoard = baseBoard;
                    for(int i=0; i<4; i++) {
                        simBoard.set(droppedBlocks[i].x, droppedBlocks[i].y);
                    }
                    PlacementInfo info = calcPlacementInfo(baseBoard, droppedBlocks);
                    int cleared = simBoard.checkLineAndClear();

                    int tSpinType = 0;
                    if (pieceType == 2 && curr.lastActionWasRotation) {
                        float cx = curr.x + MINO_TEMPLATES[pieceType].pivotX - 0.5f;
                        float cy = curr.y + MINO_TEMPLATES[pieceType].pivotY - 0.5f;
                        int px = std::round(cx), py = std::round(cy);

                        int corners[4][2] = {{px-1, py-1}, {px+1, py-1}, {px-1, py+1}, {px+1, py+1}};
                        bool occupied[4];
                        for(int i=0; i<4; i++) occupied[i] = baseBoard.has(corners[i][0], corners[i][1]);

                        int abIdx[2], cdIdx[2];
                        if (curr.rot == 0) { abIdx[0]=0; abIdx[1]=1; cdIdx[0]=2; cdIdx[1]=3; }
                        else if (curr.rot == 1) { abIdx[0]=1; abIdx[1]=3; cdIdx[0]=0; cdIdx[1]=2; }
                        else if (curr.rot == 2) { abIdx[0]=3; abIdx[1]=2; cdIdx[0]=1; cdIdx[1]=0; }
                        else if (curr.rot == 3) { abIdx[0]=2; abIdx[1]=0; cdIdx[0]=3; cdIdx[1]=1; }

                        int abFilled = 0, cdFilled = 0;
                        if(occupied[abIdx[0]]) abFilled++;
                        if(occupied[abIdx[1]]) abFilled++;
                        if(occupied[cdIdx[0]]) cdFilled++;
                        if(occupied[cdIdx[1]]) cdFilled++;

                        if (curr.lastRotUsedPoint5) tSpinType = 1;
                        else if (abFilled == 2 && cdFilled >= 1) tSpinType = 1; // Normal T-Spin
                        else if (cdFilled == 2 && abFilled >= 1) tSpinType = 2; // Mini T-Spin
                    }

                    uint8_t path[64];
                    int pathLen = 0;
                    int traceX = curr.x, traceY = curr.y, traceRot = curr.rot;
                    while(true) {
                        if (traceY + BFS_OFF < 0 || traceY + BFS_OFF >= BFS_H || traceX + 4 < 0 || traceX + 4 >= 19) break;
                        if (parentStamp[traceRot][traceY + BFS_OFF][traceX + 4] != generation) break;
                        ParentInfo& pInfo = parent[traceRot][traceY + BFS_OFF][traceX + 4];
                        if (pathLen < 63) path[pathLen++] = (uint8_t)pInfo.action;
                        traceX = pInfo.x; traceY = pInfo.y; traceRot = pInfo.rot;
                    }
                    for (int i=0; i < pathLen / 2; i++) {
                        uint8_t tmp = path[i];
                        path[i] = path[pathLen - 1 - i];
                        path[pathLen - 1 - i] = tmp;
                    }
                    path[pathLen++] = 6;

                    Placement p;
                    p.rot = curr.rot; p.x = curr.x; p.y = curr.y; p.spawnY = spawnY;
                    p.linesCleared = cleared;
                    p.isFullyGrounded = info.isFullyGrounded;
                    p.touchingCount = info.touchingCount;
                    for(int i=0; i<4; i++) p.blocks[i] = droppedBlocks[i];
                    p.tSpinType = tSpinType;
                    for(int i=0; i<pathLen; i++) p.path[i] = path[i];
                    p.pathLength = pathLen;

                    placements.push_back(p);
                    }
                }
            }
        }

        auto tryPush = [&](int nx, int ny, int nrot, bool isRot, bool isPoint5, int action) {
            if (ny + BFS_OFF >= 0 && ny + BFS_OFF < BFS_H && nx + 4 >= 0 && nx + 4 < 19) {
                if (visitedStamp[nrot][ny + BFS_OFF][nx + 4] != generation) {
                    visitedStamp[nrot][ny + BFS_OFF][nx + 4] = generation;
                    parent[nrot][ny + BFS_OFF][nx + 4] = { (int8_t)curr.x, (int8_t)curr.y, (int8_t)curr.rot, (int8_t)action };
                    parentStamp[nrot][ny + BFS_OFF][nx + 4] = generation;
                    bfsQueue[qTail++] = {nx, ny, nrot, isRot, isPoint5};
                }
            }
        };

        if (canMoveDown) tryPush(curr.x, curr.y + 1, curr.rot, false, false, 3);

        GridBlock blocks_left[4];
        for(int i=0; i<4; i++) {
            blocks_left[i].x = PRECALC_MINO_BLOCKS[pieceType][curr.rot][i].x + curr.x - 1;
            blocks_left[i].y = PRECALC_MINO_BLOCKS[pieceType][curr.rot][i].y + curr.y;
        }
        if (isValidPlacement(baseBoard, blocks_left)) tryPush(curr.x - 1, curr.y, curr.rot, false, false, 1);

        GridBlock blocks_right[4];
        for(int i=0; i<4; i++) {
            blocks_right[i].x = PRECALC_MINO_BLOCKS[pieceType][curr.rot][i].x + curr.x + 1;
            blocks_right[i].y = PRECALC_MINO_BLOCKS[pieceType][curr.rot][i].y + curr.y;
        }
        if (isValidPlacement(baseBoard, blocks_right)) tryPush(curr.x + 1, curr.y, curr.rot, false, false, 2);

        for (int rotDir : {1, -1}) {
            int toRot = (curr.rot + (rotDir == 1 ? 1 : 3)) % 4;
            int actionId = (rotDir == 1) ? 4 : 5;
            bool isI = (pieceType == 0);
            const int (*table)[2] = isI ? (rotDir == 1 ? KICK_I_CW[curr.rot] : KICK_I_CCW[curr.rot])
                                        : (rotDir == 1 ? KICK_OTHER_CW[curr.rot] : KICK_OTHER_CCW[curr.rot]);

            for (int i = 0; i < 5; i++) {
                int kx = table[i][0];
                int ky = table[i][1];
                GridBlock blocks_rot[4];
                for(int j=0; j<4; j++) {
                    blocks_rot[j].x = PRECALC_MINO_BLOCKS[pieceType][toRot][j].x + curr.x + kx;
                    blocks_rot[j].y = PRECALC_MINO_BLOCKS[pieceType][toRot][j].y + curr.y + ky;
                }
                if (isValidPlacement(baseBoard, blocks_rot)) {
                    bool usedPoint5 = (i == 4);
                    tryPush(curr.x + kx, curr.y + ky, toRot, true, usedPoint5, actionId);
                    break;
                }
            }
        }
    }

    return placements;
}
