// ─────────────────────────────────────────────
// cpu6.js
// 6手読みCPU（NEXT1〜5、HOLD考慮） - Wasm Worker 非同期連携版
// ★2026-10-27: PC（パーフェクトクリア）探索 Worker を外した（旧「7」キーの PC 探索なしを標準の lv6 にした）。
//   探索・重みは main（v2.3）の版。新しい探索は lv7（cpu/tet/lv7/cpu7.js）
// ─────────────────────────────────────────────

window.CPU6 = class {
    // ★ 思考用 worker の URL（CpuWorkerPool が使い回す。ロード画面の prewarm もこれを見る）。
    //   wasm を再ビルドしたらここの ?v= を上げること。
    static WORKER_URLS = [
        'cpu/tet/lv6/wasm/cpu_worker6.js?v=33',
    ];

    // ── ZONE（VERSUS）の発動中だけの調整。どちらも 1 手ごとに読むので、このファイルを書き換えるか、
    //    コンソールから CPU6.ZONE_WEIGHTS.early.lineClear = 500 のように変えれば次の手から効く（wasm の作り直しは不要）。
    //    設計 tetlabo-zone-versus-cpu-design.md §26
    //
    // 発動中だけ上書きする重み。名前は下の this.weights と同じ。書いていない名前はふだんの値のまま。
    //   early … 前半（ZONE 段が earlyLines 未満で、終盤でない）
    //   late  … それ以外（earlyLines 段から先と終盤）
    // 例: early: { lineClear: 500 } … 前半の 1 段消しを減らす（点は lineClear ×（段数 − 2）なので 1 段消しは減点）
    static ZONE_WEIGHTS = {
        early: {
        },
        late: {
        },
    };
    // 探索（native/cpu6.cpp）の ZONE の決まり。ここの値がそのまま使われる
    static ZONE_PARAMS = {
        earlyLines: 15,   // 前半とみなす ZONE 段数（未満）。前半は段を消すこと自体の加点（lineValue）を足さない。0 で前半なし
        nearHeight: 19,   // 終盤とみなす高さ（ZONE 段＋その上の積み。枠は 20 段）
        nearMoves: 8,     // 終盤とみなす残り手数
        lineValue: 400,   // 前半を過ぎてからの段の加点（終了時の火力 1 段あたりの点。大きいほど段数を優先）
    };

    constructor(gameInstance) {
        this.game = gameInstance;
        this.isActive = false;
        this.isAutoPlay = true; 
        this.currentMino = null;
        this.baseScore = 0;     

        this.lastGhostState = null;
        this.pendingGhostState = null;
        this.isCalculatingSingle = false;

        this.weights = {
            lineClear: 100,
            hole: -55, 
            heightLimit: -560, 
            step3Plus: -20, 
            flat: 4,
            step1Good: 3, 
            step1Bad: -2, 
            step2: -24, 
            groundedBonus: 72, 
            touchingBonus: 36,   
            //underSpace: -6, 
            //singleWell: 5, 
            //multiWell: -170,
            
            iWell: 200,           
            iWellOver: -800,      
            blocksOverHole: -85,

            line4: 1000,
            downstackGood: 120,
            downstackBad: -600,

            tSlotTsd: 2000,       // ★Phase2: 実行可能なTSD(2ライン)スロットの先読みポテンシャル（旧tsdShape[17]）
            tSlotReady: 750,     // ★Phase2: TSDスロットは出来たが両脇未充填(建設途中)の地形ボーナス（旧tsdShapeOver[18]）
            tSlotTss: 150,       // ★Phase2: 実行可能なTSS(1ライン)スロットの先読みポテンシャル（旧tsdFillBonus[19]）

            tssClear: 256,
            tsdClear: 2560,
            tstClear: 6000,      // ★Phase1追加：TST(3ライン T-spin)消去ボーナス。TSDより上位
            tsdHolePenalty: -60, // ★Phase2: 現在未使用(旧TSDスコアリング廃止に伴い)。[22]の枠は保持
            pureHole: -100,         

            comboBonus: 20,   
            btbKeep: 496,     
            renCutPenalty: -200,

            tsmMiniPenalty: -100,      
            tMinoNoClearPenalty: -300, 

            tsdSetup: 100,         
            tsdSetupOver: -400,   

            slopeBonus: 72,       
            slopePenalty: -36,    

            centerDip: 100,         // ★追加：凹みが中央(列3~6)にあるとボーナス、端にあるとペナルティ

            b2bHold: 150,           // ★追加[35]：配置後もBtBを保持している盤面への静的ボーナス（CC back_to_back相当）

            tSlotTst: 8000,          // ★Phase3追加[36]：T-slot先読みでTST(3ライン)スロット発見時の加点（CC tslot[3]相当・暫定/要チューニング）

            tSlotReadyFin: 10,      // ★追加[37]：fin スロットの建設途中(0ライン)加点。tSlotReady[18](sky/TSD用)から分離（初期値は従来同値）
            tSlotReadyTst: 6000,     // ★追加[38]：tst_twist スロットの建設途中(0ライン)加点。TST能動化のため tSlotReady より高めに設定（暫定/要チューニング）

            holeWellMask: 1,        // [39] 4-LINES 用の穴の除外（native/eval.cpp）。0=旧 1=除外しない 2=井戸の中の 4 段。2026-11-29 A/B で 1 を採用（対旧 0.542）

            P1_WEIGHT: 1.0,
        };

        this.worker = CpuWorkerPool.acquire(this.constructor.WORKER_URLS[0]); // ★v=15: getAllPlacements世代スタンプ化で再ビルド
        this.workerReady = false;
        this.isCalculating = false;

        this.isExecutingAction = false; 
        this.actionQueue = [];          
        this.actionDelay = 40; 
        this.harddropDelay = 80; 
        
        this.worker.onmessage = (e) => {
            if (e.data.type === 'ready') {
                console.log("🚀 Wasm Worker 6 Ready!"); 
                this.workerReady = true;
            } else if (e.data.type === 'result') {
                // 結果はフレームの入力の所で受け取る（盤面に触るのは game.cpuAction だけ。core/cpu_port.js）
                // 録画には思考の結果も残す（再生中に CPU の考えを出す。game.cpuThink → core/replay.js）
                const res = e.data.result;
                this.game.cpuSchedule(0, () => { this.game.cpuThink(res); this.handleWorkerResult(res); });
            } else if (e.data.type === 'evaluate_single_result') {
                this.isCalculatingSingle = false;
                this.updateEvalDisplay(e.data.score, e.data.diff);
            }
        };

        this.worker.onerror = (err) => {
            console.error("❌ Worker 6 Error: ", err.message, err.filename, err.lineno);
        };

    }

    updateEvalDisplay(score, diff) {
        const evalEl = document.getElementById('eval-value');
        if (evalEl) evalEl.textContent = score;

        const diffEl = document.getElementById('eval-diff');
        if (diffEl) {
            diffEl.style.color = '';
            if (diff > 0) {
                diffEl.textContent = `(+${diff})`;
                diffEl.className = 'eval-diff-plus';
            } else if (diff < 0) {
                diffEl.textContent = `(${diff})`;
                diffEl.className = 'eval-diff-minus';
            } else {
                diffEl.textContent = `(±0)`;
                diffEl.className = '';
                diffEl.style.color = 'var(--text-dim)';
            }
        }
    }

    getGhostY() {
        if (!this.game || !this.game.mino || !this.game.field) return null;
        let m = this.game.mino;
        let ghostY = m.y;
        while (true) {
            let canDrop = true;
            for (let b of m.blocks) {
                let bx = m.x + b.x;
                let by = ghostY + 1 + b.y;
                if (by >= 20) { canDrop = false; break; }
                if (by >= -5) { 
                    if (this.game.field.blocks.some(fb => fb.x === bx && fb.y === by)) {
                        canDrop = false; break;
                    }
                }
            }
            if (!canDrop) break;
            ghostY++;
        }
        return ghostY;
    }

    checkTSpinAt(x, y, rot) {
        if(this.game.mino.type !== 2) return 0; 
        if(!this.game.lastActionWasRotation) return 0;

        const cx = x + this.game.mino.pivot.x - 0.5; 
        const cy = y + this.game.mino.pivot.y - 0.5;
        const px = Math.round(cx);
        const py = Math.round(cy);

        const corners = [
            { x: px - 1, y: py - 1 }, 
            { x: px + 1, y: py - 1 }, 
            { x: px - 1, y: py + 1 }, 
            { x: px + 1, y: py + 1 }, 
        ];

        const occupied = corners.map(c =>
            c.x < 0 || c.x >= 10 || c.y < -5 || c.y >= 20 || this.game.field.has(c.x, c.y)
        );

        let abIdx, cdIdx;
        switch(rot){
            case 0: abIdx = [0, 1]; cdIdx = [2, 3]; break;
            case 1: abIdx = [1, 3]; cdIdx = [0, 2]; break;
            case 2: abIdx = [3, 2]; cdIdx = [1, 0]; break;
            case 3: abIdx = [2, 0]; cdIdx = [3, 1]; break;
            default: return 0;
        }

        const abFilled = abIdx.filter(i => occupied[i]).length;
        const cdFilled = cdIdx.filter(i => occupied[i]).length;

        if(this.game.lastRotUsedPoint5) return 1; 

        if(abFilled === 2 && cdFilled >= 1) return 1; 
        if(cdFilled === 2 && abFilled >= 1) return 2; 

        return 0; 
    }

    executeAction(bestResult) {
        if (!this.isActive) return;
        this.bestEstimate = bestResult;

        if (this.isAutoPlay) {
            if (this.isExecutingAction) return;

            this.isExecutingAction = true;
            if (window.CpuZone) CpuZone.execMark(this); // この手で動かすミノ（途中で置かれたら残りを捨てる）
            // CPU操作中は重力を無効にし、ソフトドロップとの干渉を防ぐ
            if (this.game) this.game.cpuAction('gravity', true);
            this.actionQueue = this.buildActionQueue(bestResult);
            // §22: 次のミノが向き 0 で出せない局面では、探索が選んだ出し方（先行回転・先行ホールド）を
            //   ハードドロップの直前に予約する（固定の直後の出現で使われる。game.cpuAction('spawnPlan')）
            if (bestResult.nextIrs || bestResult.nextIhs) {
                const k = this.actionQueue.findIndex(a => a.type === 'harddrop');
                if (k >= 0) this.actionQueue.splice(k, 0, { type: 'spawnPlan', rot: bestResult.nextIrs, hold: !!bestResult.nextIhs, delay: 0 });
            }

            this.game.cpuSchedule(this.actionDelay, () => {
                this.processActionQueue();
            });
        }
    }

    canDropStraightFromTo(targetX, startY, targetY, targetRot, id) {
        if (!this.game || !this.game.field || !this.game.field.blocks) return false;

        let simMino = new Mino(id);
        for(let i = 0; i < targetRot; i++) simMino.rotate();
        
        let fieldBlocks = this.game.field.blocks;

        for (let y = startY; y <= targetY; y++) {
            for (let b of simMino.blocks) {
                let bx = targetX + b.x;
                let by = y + b.y;
                
                if (bx < 0 || bx >= 10) return false;
                
                if (by >= -5) { 
                    for (let i = 0; i < fieldBlocks.length; i++) {
                        if (fieldBlocks[i].x === bx && fieldBlocks[i].y === by) {
                            return false;
                        }
                    }
                }
            }
        }
        return true;
    }

    // 簡略化した操作列（buildShortActionQueue）を試しに動かし、探索の置き場所に着かなければ path どおりに操作する。
    // 簡略化は「目標の向きが出現位置に収まるか」しか見ないので、2 回転の途中の向きがブロックに当たって
    // キックされると、1 列・1 段ずれた所に置いてしまう（天井近くで起きる。ZONE の発動中に多い。lv7 と同じ対策）
    buildActionQueue(bestResult) {
        const queue = this.buildShortActionQueue(bestResult);
        if (bestResult.action === 'hold' || !bestResult.path || bestResult.path.length === 0) return queue;
        if (this.queueLandsAt(queue, bestResult)) return queue;
        const ACTION_MAP = { 1: 'moveLeft', 2: 'moveRight', 3: 'softDrop', 4: 'rotateCW', 5: 'rotateCCW', 6: 'harddrop' };
        const raw = [];
        for (const a of bestResult.path) {
            if (a === 6) break;
            if (ACTION_MAP[a]) raw.push({ type: ACTION_MAP[a], delay: this.actionDelay });
        }
        raw.push({ type: 'harddrop', delay: this.harddropDelay });
        if (this.queueLandsAt(raw, bestResult)) return raw;
        // §23: path どおりでも着かない。探索の盤面は 25 段（y=-5 より上は ZONE 中ふさがり扱い）なので、
        //   天井近くでゲームが y<-5 へ逃がすキックを探索は使えず、同じ操作でも 1 列ずれる（録画 20261119-0015 の I）。
        //   ゲームの回転・キックそのままで置き場所までの操作を探す
        const found = this.findGamePath(bestResult);
        return found || raw;
    }

    // ゲームの動き（キック込み）で、いまのミノを探索の置き場所へ運ぶ操作列（cpu/tet/cpu_zone.js gamePath。見つからなければ null）
    findGamePath(bestResult) {
        return window.CpuZone ? CpuZone.gamePath(this, bestResult) : null;
    }

    // queue を processActionQueue と同じ動き（回転はキック込み・moveToTargetX は詰まると目標列へ）で試しに動かし、
    // ハードドロップした 4 マスが bestResult（id・rot・x・y）と一致するか。ミノと関係するフラグは元に戻す
    queueLandsAt(queue, bestResult) {
        const g = this.game, m = g.mino;
        if (!m || bestResult.id === undefined || bestResult.id === null) return true;
        const saved = {
            x: m.x, y: m.y, rotation: m.rotation, blocks: m.blocks.map(b => new Block(b.x, b.y, b.type)),
            score: g.score, lowestY: g.lowestY,
            lastActionWasRotation: g.lastActionWasRotation, lastRotUsedPoint5: g.lastRotUsedPoint5,
        };
        let landed = null;
        for (const a of queue) {
            if (a.type === 'rotateCW') g.tryRotate(1, true);
            else if (a.type === 'rotateCCW') g.tryRotate(-1, true);
            else if (a.type === 'moveLeft') { if (g.valid(-1, 0)) m.x--; }
            else if (a.type === 'moveRight') { if (g.valid(1, 0)) m.x++; }
            else if (a.type === 'softDrop') { if (g.valid(0, 1)) m.y++; }
            else if (a.type === 'multiSoftDrop') { while (m.y < a.targetY && g.valid(0, 1)) m.y++; }
            else if (a.type === 'moveToTargetX') {
                while (m.x !== a.targetX) {
                    const d = m.x < a.targetX ? 1 : -1;
                    if (!g.valid(d, 0)) { m.x = a.targetX; break; }
                    m.x += d;
                }
            } else if (a.type === 'harddrop') {
                while (g.valid(0, 1)) m.y++;
                landed = m.blocks.map(b => (b.x + m.x) + ',' + (b.y + m.y)).sort().join(' ');
                break;
            }
        }
        m.x = saved.x; m.y = saved.y; m.rotation = saved.rotation; m.blocks = saved.blocks;
        g.score = saved.score; g.lowestY = saved.lowestY;
        g.lastActionWasRotation = saved.lastActionWasRotation; g.lastRotUsedPoint5 = saved.lastRotUsedPoint5;

        const t = new Mino(bestResult.id);
        for (let i = 0; i < bestResult.rot; i++) t.rotate();
        const want = t.blocks.map(b => (b.x + bestResult.x) + ',' + (b.y + bestResult.y)).sort().join(' ');
        return landed === want;
    }

    buildShortActionQueue(bestResult) {
        let queue = [];
        
        if (bestResult.action === 'hold') {
            queue.push({ type: 'hold', delay: this.actionDelay });
            return queue;
        }

        let path = bestResult.path;
        if (!path || path.length === 0) {
            queue.push({ type: 'moveToTargetX', targetX: bestResult.x, delay: this.actionDelay });
            queue.push({ type: 'harddrop', delay: this.harddropDelay });
            return queue;
        }

        let levelSpeed = 7;
        const fallbackSpeeds = [0, 1000, 793, 618, 473, 355, 262, 190, 135, 94, 64, 43, 28, 18, 11, 7];
        if (typeof LEVEL_SPEEDS !== 'undefined') {
            levelSpeed = LEVEL_SPEEDS[this.game.level] || fallbackSpeeds[this.game.level] || 7;
        } else {
            levelSpeed = fallbackSpeeds[this.game.level] || 7;
        }
        let softDropDelay = levelSpeed / 20;

        const ACTION_MAP = {
            1: 'moveLeft', 2: 'moveRight', 3: 'softDrop',
            4: 'rotateCW', 5: 'rotateCCW', 6: 'harddrop'
        };

        let startX = this.game.mino.x;
        let startY = this.game.mino.y;
        let startRot = this.game.mino.rotation;

        let backupX = this.game.mino.x;
        let backupY = this.game.mino.y;
        let backupRot = this.game.mino.rotation;
        let backupBlocks = this.game.mino.blocks.map(b => new Block(b.x, b.y, b.type));
        let backupScore = this.game.score;
        let backupLowestY = this.game.lowestY;
        let backupLastActionWasRotation = this.game.lastActionWasRotation;
        let backupLastRotUsedPoint5 = this.game.lastRotUsedPoint5;

        let states = [];
        states.push({ x: backupX, y: backupY, rot: backupRot });

        for (let actId of path) {
            if (actId === 1) { if (this.game.valid(-1, 0)) this.game.mino.x--; }
            else if (actId === 2) { if (this.game.valid(1, 0)) this.game.mino.x++; }
            else if (actId === 3) { if (this.game.valid(0, 1)) this.game.mino.y++; }
            else if (actId === 4) { this.game.tryRotate(1, true); }   // 再生はSE抑止
            else if (actId === 5) { this.game.tryRotate(-1, true); }  // 再生はSE抑止
            else if (actId === 6) { break; }
            states.push({ x: this.game.mino.x, y: this.game.mino.y, rot: this.game.mino.rotation });
        }

        this.game.mino.x = backupX;
        this.game.mino.y = backupY;
        this.game.mino.rotation = backupRot;
        this.game.mino.blocks = backupBlocks;
        this.game.score = backupScore;
        this.game.lowestY = backupLowestY;
        this.game.lastActionWasRotation = backupLastActionWasRotation;
        this.game.lastRotUsedPoint5 = backupLastRotUsedPoint5;

        // (x1→x2, y, rot) の水平移動が全て衝突なく通過できるか
        const canMoveHorizontal = (x1, x2, y, rot) => {
            if (x1 === x2) return true;
            const step = x2 > x1 ? 1 : -1;
            for (let tx = x1; tx !== x2 + step; tx += step) {
                if (!this.canDropStraightFromTo(tx, y, y, rot, bestResult.id)) return false;
            }
            return true;
        };

        // (fromX, fromY, fromRot) → (toX, fromY, toRot) に直接到達可能か
        // dropTargetY: 並べ替え後はAC操作(移動・回転)を上の行(fromY)で行うため、
        //   そこからtoX/toRotで dropTargetY まで一直線に落下できるかを必ず検証する。
        //   省略時はfromY（単一行＝落下スパンなし＝従来挙動）。
        //   ※preSdState.y(上の行)だけで折り返しを判定すると、x一致時に
        //     canMoveHorizontalが無条件true・単一行落下も自明trueとなり、
        //     縦の障害物を無視してsd群間の折り返しを潰すバグになる。
        // 'rotate_first' / 'move_first' / null を返す
        const canReachDirectAt = (fromX, fromY, fromRot, toX, toRot, dropTargetY = fromY) => {
            if (this.canDropStraightFromTo(fromX, fromY, fromY, toRot, bestResult.id) &&
                canMoveHorizontal(fromX, toX, fromY, toRot) &&
                this.canDropStraightFromTo(toX, fromY, dropTargetY, toRot, bestResult.id)) {
                return 'rotate_first';
            }
            if (canMoveHorizontal(fromX, toX, fromY, fromRot) &&
                this.canDropStraightFromTo(toX, fromY, dropTargetY, toRot, bestResult.id)) {
                return 'move_first';
            }
            return null;
        };

        // 回転差分をqueueに追加
        const emitRot = (from, to) => {
            const diff = (to - from + 4) % 4;
            if (diff === 1) queue.push({ type: 'rotateCW', delay: this.actionDelay });
            else if (diff === 2) { queue.push({ type: 'rotateCW', delay: this.actionDelay }); queue.push({ type: 'rotateCW', delay: this.actionDelay }); }
            else if (diff === 3) queue.push({ type: 'rotateCCW', delay: this.actionDelay });
        };

        // BtB付きT-spinは即時落下を除外
        let skipInstantDrop = false;
        if (bestResult.tSpinType > 0 && bestResult.clearedLines && bestResult.clearedLines.length > 0 && this.game.backToBack) {
            skipInstantDrop = true;
        }

        // 即時落下判定: スポーン高さから目標位置まで一直線に落下可能か
        const checkInstantDrop = () => {
            if (!this.canDropStraightFromTo(bestResult.x, startY, bestResult.y, bestResult.rot, bestResult.id)) return false;
            return canReachDirectAt(startX, startY, startRot, bestResult.x, bestResult.rot);
        };

        let instantDropOrder = null;
        if (!skipInstantDrop) instantDropOrder = checkInstantDrop();

        if (instantDropOrder) {
            let targetRot = bestResult.rot;
            // O/I/S/Z(id=0,1,5,6)はrot0とrot2が同形のため、現在rotと揃えて回転を省略
            if ([0, 1, 5, 6].includes(bestResult.id) && (bestResult.rot === 2 || bestResult.rot === 0)) {
                if (startRot === 0 || startRot === 2) targetRot = startRot;
            }
            if (instantDropOrder === 'rotate_first') {
                emitRot(startRot, targetRot);
                if (bestResult.x !== startX) queue.push({ type: 'moveToTargetX', targetX: bestResult.x, delay: this.actionDelay });
            } else {
                if (bestResult.x !== startX) queue.push({ type: 'moveToTargetX', targetX: bestResult.x, delay: this.actionDelay });
                emitRot(startRot, targetRot);
            }
            queue.push({ type: 'harddrop', delay: this.harddropDelay });
            return queue;
        }

        // ── SD/AC群分割ベースのパス最適化（連続SDの貪欲マージ対応版）──
        // pathをSD群(連続するSD)とAC群(移動・回転)に分類する。
        // SD群の始点(waypoint)を辿り、ある始点から「上の行で移動・回転 → 一直線落下」で
        // 直接到達できる“最も遠い”後続SD始点まで貪欲にジャンプし、間のSD/AC群をまとめて省略する。
        //   例: sd1→sd2, sd1→sd3 が到達可能なら sd2 を飛ばして sd1→sd3 を1回の落下で行う。
        // canReachDirectAt が縦スパン込み(上の行での横移動掃引＋落下列の衝突)を検証するため、
        // 途中のSD始点を飛ばしても安全。到達不可になった時点で打ち切り、そこを新たな起点とする。
        const groups = [];
        {
            let i = 0;
            while (i < path.length && path[i] !== 6) {
                const isSd = path[i] === 3;
                const start = i;
                while (i < path.length && path[i] !== 6 && (path[i] === 3) === isSd) i++;
                groups.push({ isSd, start, end: i });
            }
        }
        if (groups.length > 0 && groups[groups.length - 1].isSd) {
            groups.pop();
        }

        // (base → end) の移動・回転を順序付きでqueueへ
        const emitReorder = (base, end, order) => {
            if (order === 'rotate_first') {
                emitRot(base.rot, end.rot);
                if (end.x !== base.x) queue.push({ type: 'moveToTargetX', targetX: end.x, delay: this.actionDelay });
            } else {
                if (end.x !== base.x) queue.push({ type: 'moveToTargetX', targetX: end.x, delay: this.actionDelay });
                emitRot(base.rot, end.rot);
            }
        };
        // AC群を raw（path通りの素の操作列）でqueueへ
        const emitRawAC = (acg) => {
            if (!acg) return;
            for (let i = acg.start; i < acg.end; i++) {
                const type = ACTION_MAP[path[i]];
                if (type) queue.push({ type, delay: this.actionDelay });
            }
        };

        // SD群をwaypointとして抽出。各SDの始点状態・底Y・直後のAC群を保持。
        const sd = [];
        let leadAC = null; // 最初のSDより前のAC群（位置決め）
        for (let gi = 0; gi < groups.length; gi++) {
            const g = groups[gi];
            if (g.isSd) {
                const after = (gi + 1 < groups.length && !groups[gi + 1].isSd) ? groups[gi + 1] : null;
                sd.push({ start: states[g.start], bottomY: states[g.end].y, acAfter: after });
            } else if (sd.length === 0) {
                leadAC = g;
            }
        }

        if (sd.length === 0) {
            // SDなし → AC群のみ(高々1つ)。始点→終点で単独直接到達判定。
            for (const g of groups) {
                if (g.isSd) continue;
                const from = states[g.start];
                const to   = states[g.end];
                const order = canReachDirectAt(from.x, from.y, from.rot, to.x, to.rot);
                if (order) emitReorder(from, to, order);
                else emitRawAC(g);
            }
        } else {
            // 先頭AC群：最初のSD始点へ位置決め（落下なし＝単一行判定）
            if (leadAC) {
                const from = states[leadAC.start];
                const to   = states[leadAC.end]; // = sd[0].start
                const order = canReachDirectAt(from.x, from.y, from.rot, to.x, to.rot);
                if (order) emitReorder(from, to, order);
                else emitRawAC(leadAC);
            }

            // ── 連続SDの貪欲マージ ──
            const m = sd.length;
            let cur = 0; // 現在到達しているSD始点index（最初のSD始点に居る）
            while (cur < m - 1) {
                // curから直接到達できる“最も遠い”後続SD始点を、連続到達可能な限り延長して探す
                let best = -1, bestOrder = null;
                for (let j = cur + 1; j <= m - 1; j++) {
                    const order = canReachDirectAt(
                        sd[cur].start.x, sd[cur].start.y, sd[cur].start.rot,
                        sd[j].start.x, sd[j].start.rot, sd[j].start.y
                    );
                    if (order) { best = j; bestOrder = order; }
                    else break; // 到達不可になった時点で打ち切り
                }
                if (best === -1) {
                    // 隣接SD始点へも直接到達不可 → SD_curの落下 + 直後AC群を raw 出力
                    queue.push({ type: 'multiSoftDrop', targetY: sd[cur].bottomY, delay: softDropDelay });
                    emitRawAC(sd[cur].acAfter);
                    cur++;
                } else {
                    // cur→best へジャンプ：上の行で net 移動回転 → bestの始点行まで一直線落下。
                    // 間の sd[cur+1..best-1] とそのAC群は省略される。
                    emitReorder(sd[cur].start, sd[best].start, bestOrder);
                    queue.push({ type: 'multiSoftDrop', targetY: sd[best].start.y, delay: softDropDelay });
                    cur = best;
                }
            }

            // 末尾：最後のSD始点に到達済み → そのSDの落下 + 末尾AC群 raw（後続SDが無く最適化不可）
            queue.push({ type: 'multiSoftDrop', targetY: sd[m - 1].bottomY, delay: softDropDelay });
            emitRawAC(sd[m - 1].acAfter);
        }

        queue.push({ type: 'harddrop', delay: this.harddropDelay });
        return queue;
    }

    processActionQueue() {
        if (!this.isActive || !this.isAutoPlay || this.actionQueue.length === 0) {
            if (this.game && this.isExecutingAction) {
                this.game.cpuAction('gravity', false); // 空キューの場合に重力が停止したままになるのを防ぐ
            }
            this.isExecutingAction = false;
            return;
        }

        // ★ポーズ中はアクションの実行を一時停止し、100msごとに解除を待つ
        if (this.game.isPaused || this.game.state === 'paused') {
            this.game.cpuSchedule(100, () => {
                if (this.isActive && this.isAutoPlay) this.processActionQueue();
            });
            return;
        }

        // ZONE が終わって盤面が下がった（発動中の盤面で決めた手はもう合わない）。操作を捨てて、いまのミノで考え直す
        // 操作の途中で固定猶予・15 回の固定で置かれた（ミノが替わった）ときも同じく捨てて考え直す（CpuZone.execLost）
        if (window.CpuZone && (CpuZone.planStale(this) || CpuZone.execLost(this))) { this.dropStalePlan(); return; }

        const action = this.actionQueue.shift();

        if (!this.game.mino) {
            this.isExecutingAction = false;
            this.actionQueue = [];
            return;
        }

        switch (action.type) {
            case 'hold':
                this.game.cpuAction('hold');
                break;
            case 'rotateCW':
                this.game.cpuAction('rotate', 1);
                break;
            case 'rotateCCW':
                this.game.cpuAction('rotate', -1);
                break;
            case 'moveLeft':
                this.game.cpuAction('move', -1);
                break;
            case 'moveRight':
                this.game.cpuAction('move', 1);
                break;
            case 'softDrop':
                this.game.cpuAction('softDrop');
                break;
            case 'multiSoftDrop':
                if (this.game.mino.y >= action.targetY) {
                    action.delay = 0;
                } else {
                    if (this.game.cpuAction('softDrop')) {
                        this.actionQueue.unshift(action);
                    } else {
                        action.delay = 0;
                    }
                }
                break;
            case 'moveToTargetX':
                // 1 マス寄せる（動けなければ飛ばす）。動いたら移動音
                if (this.game.cpuAction('stepToX', action.targetX, true)) this.actionQueue.unshift(action);
                break;
            case 'harddrop':
                this.game.cpuAction('hardDrop');
                break;
            case 'spawnPlan':
                this.game.cpuAction('spawnPlan', action.rot, action.hold);
                break;
        }

        if (window.CpuZone) CpuZone.execMark(this); // いま動かしているミノ（ホールドで替わった分も）

        if (typeof this.game.drawAll === 'function') {
            this.game.drawAll();
        } else if (typeof this.game.draw === 'function') {
            this.game.draw();
        }

        let delayTime = action.delay !== undefined ? action.delay : this.actionDelay;

        if (this.actionQueue.length > 0) {
            this.game.cpuSchedule(delayTime, () => {
                if (this.isActive && this.isAutoPlay) this.processActionQueue();
            });
        } else {
            // ★待機時間中のポーズにも対応
            const tryFinish = () => {
                if (!this.isActive || !this.isAutoPlay) return;

                if (this.game.isPaused || this.game.state === 'paused') {
                    this.game.cpuSchedule(100, tryFinish);
                    return;
                }

                // 操作完了 → 重力を再開してからisExecutingActionをリセット
                if (this.game) this.game.cpuAction('gravity', false);
                this.isExecutingAction = false;
                if (this.bestMoveData && this.bestMoveData.p1 &&
                    this.game.mino && this.game.mino === this.currentMino) {
                    this.executeAction(this.bestMoveData);
                }
            };
            this.game.cpuSchedule(delayTime, tryFinish);
        }
    }

    // 決めた手を捨てる（ZONE の終了で盤面が動いた。cpu/tet/cpu_zone.js planStale）。次のフレームで updateLoop が
    // いまのミノ（向き・位置はそのまま。探索へ startRot/startX/startY で渡す）について考え直す
    dropStalePlan() {
        this.actionQueue = [];
        this.bestMoveData = null;
        if (this.isExecutingAction) this.game.cpuAction('gravity', false);
        this.isExecutingAction = false;
        CpuZone.planDrop(this);
    }

    initEstimateContainer() {
        const canvasId = this.game.canvasPrefix ? `${this.game.canvasPrefix}-main-canvas` : 'main-canvas';
        const canvas = document.getElementById(canvasId);
        if (!canvas || !canvas.parentNode) return;

        let containerId = `${canvasId}-estimate-overlay`;
        this.estimateContainer = document.getElementById(containerId);

        if (!this.estimateContainer) {
            this.estimateContainer = document.createElement('div');
            this.estimateContainer.id = containerId;
            this.estimateContainer.style.position = 'absolute';
            this.estimateContainer.style.top = '0';
            this.estimateContainer.style.left = '0';
            this.estimateContainer.style.width = '320px';
            this.estimateContainer.style.height = '656px';
            this.estimateContainer.style.pointerEvents = 'none'; 
            this.estimateContainer.style.zIndex = '15'; 
            this.estimateContainer.style.overflow = 'hidden'; 
            canvas.parentNode.appendChild(this.estimateContainer);
        }
    }

    start() {
        this.isActive = true;

        // ★リスタート(game.start の再呼び出し)時に CPU 側の PC 状態を確実にリセットするため
        //   game.start をラップする（DEBUG_BOARD の有無に関わらず常時インストール）。
        //   二重ラップ防止のためフラグで管理。
        if (!this.game._cpu6StartWrapped) {
            const origStart = this.game.start.bind(this.game);
            const self = this;
            this.game.start = function() {
                origStart();
                // 操作途中の状態をリセット
                self.resetState();
                // _initGameState() で field がリセットされた直後にデバッグ盤面を再適用
                if (CPU6.DEBUG_BOARD !== null) {
                    self.game.applyDebugBoard(CPU6.DEBUG_BOARD);
                    if (typeof self.game.drawAll === 'function') self.game.drawAll();
                }
            };
            this.game._cpu6StartWrapped = true;
            this.game._cpu6OrigStart    = origStart;
        }

        // ★デバッグ用初期盤面（CPU6.DEBUG_BOARD が null でなければ適用）
        if (CPU6.DEBUG_BOARD !== null) {
            this.game.applyDebugBoard(CPU6.DEBUG_BOARD);
            // カウントダウン中から盤面が見えるよう即時再描画
            if (typeof this.game.drawAll === 'function') this.game.drawAll();
        }

        this.initEstimateContainer();
        this.game.cpuFrame(() => this.updateLoop());
    }

    // ── 操作途中の状態のリセット（リスタート時に呼ぶ）──
    resetState() {
        this.isExecutingAction = false;
        this.isCalculating = false;
        this.actionQueue = [];
        this.currentMino = null;      // 新しい1ピース目で onMinoSpawned を再発火させる
        if (this.game) this.game.gravityDisabled = false;
    }

    stop() {
        this.isActive = false;
        this.bestMoveData = null;
        // 操作途中でstopされた場合も重力を必ず復元する
        if (this.game) this.game.gravityDisabled = false;
        if (this.estimateContainer) {
            this.estimateContainer.innerHTML = '';
        }
        if (this.worker) {
            this.worker.terminate();
            this.worker = null;
            this.workerReady = false;
        }
        // ★game.start ラップを解除（新しいコントローラが再ラップできるように）
        if (this.game && this.game._cpu6StartWrapped) {
            this.game.start = this.game._cpu6OrigStart;
            delete this.game._cpu6StartWrapped;
            delete this.game._cpu6OrigStart;
        }
    }

    isEvalDisplayVisible() {
        if (!this._evalAreaEl) this._evalAreaEl = document.getElementById('eval-area');
        return !!this._evalAreaEl && this._evalAreaEl.style.display !== 'none';
    }

    updateLoop() {
        if (!this.isActive) return;
        // ZONE（VERSUS）: 発動の判断・発動中の手の速さ（cpu/tet/cpu_zone.js）。ZONE の無い試合では何もしない
        if (window.CpuZone && CpuZone.tick(this, 6)) { this.game.cpuFrame(() => this.updateLoop()); return; }

        if (this.game.mino && this.game.mino !== this.currentMino) {
            this.currentMino = this.game.mino;
            this.onMinoSpawned();
        }

        if (this.game.mino) {
            let gx = this.game.mino.x;
            let gy = this.getGhostY();
            let rot = this.game.mino.rotation;
            let type = this.game.mino.type;

            let stateStr = `${type}_${gx}_${gy}_${rot}`;
            if (this.lastGhostState !== stateStr) {
                this.lastGhostState = stateStr;
                this.pendingGhostState = { type, rot, x: gx, y: gy };
            }

            // ★EVAL表示(#eval-area)が非表示の間は評価Worker通信自体をスキップする（トリガー=表示状態）
            if (this.pendingGhostState && !this.isCalculating && !this.isCalculatingSingle && this.isEvalDisplayVisible()) {
                let p = this.pendingGhostState;
                this.pendingGhostState = null;
                this.requestSingleEvaluation(p.type, p.rot, p.x, p.y);
            }
        }

        this.game.cpuFrame(() => this.updateLoop());
    }

    // この手の思考に使う重み。ZONE（VERSUS）の発動中は ZONE_WEIGHTS を重ねる（元の this.weights は変えない）
    currentWeights() {
        const g = this.game;
        if (!g || !g.zoneActive || !g.isVersusMode) return this.weights;
        const Z = this.constructor.ZONE_WEIGHTS || {};
        return Object.assign({}, this.weights, this.isZoneEarly() ? Z.early : Z.late);
    }

    // 前半か。探索（cpu6.cpp の g_zoneEarly）と同じ決め方
    isZoneEarly() {
        const g = this.game, P = this.constructor.ZONE_PARAMS;
        if (g.zoneLines >= P.earlyLines) return false;
        let top = 20;
        for (const b of g.field.blocks) if (b.y < top) top = b.y;
        if (20 - top >= P.nearHeight) return false;   // ZONE 段も盤面の底にあるので、これが ZONE 段込みの高さ
        const left = window.CpuZone ? CpuZone.movesLeft(g, 6) : 0;
        return !(left > 0 && left <= P.nearMoves);
    }

    requestSingleEvaluation(type, rot, x, y) {
        if (!this.workerReady) return;
        this.isCalculatingSingle = true;

        let boardBuffer = new Uint8Array(250);
        this.game.field.blocks.forEach(b => {
            // ZONE の試合は枠の上 20 段まで積める。探索は 25 段なので、枠の上 6 段目より上は最上段にたたむ
            // （その列は天井まで埋まっている、と読む。探索は出現位置から落とす手しか作らないので置き方は変わらない）
            let by = Math.max(0, b.y + 5);
            if (by >= 0 && by < 25 && b.x >= 0 && b.x < 10) {
                boardBuffer[by * 10 + b.x] = 1; 
            }
        });
        // ZONE の発動中は印を付ける（探索が ZONE 段を消えない床として読む。cpu/tet/cpu_zone.js）
        if (window.CpuZone) CpuZone.stampBoard(boardBuffer, this.game);

        const w = this.currentWeights();
        let weightsArray = new Int32Array([
            w.lineClear, w.hole, w.heightLimit,
            w.step3Plus, w.flat, w.step1Good, 
            w.step1Bad, w.step2, w.groundedBonus, 
            w.touchingBonus, 
            w.iWell, w.iWellOver, w.blocksOverHole,
            w.line4, w.downstackGood, w.downstackBad,
            Math.round(w.P1_WEIGHT * 100), 
            w.tSlotTsd,                    // [17] ★Phase2改名
            w.tSlotReady,                  // [18] ★Phase2改名
            w.tSlotTss,                    // [19] ★Phase2改名
            w.tssClear,                    
            w.tsdClear,                    
            w.tsdHolePenalty,              
            w.pureHole,                    
            w.comboBonus,                  
            w.btbKeep,
            w.renCutPenalty,
            w.tsmMiniPenalty,
            w.tMinoNoClearPenalty,
            w.tsdSetup,
            w.tsdSetupOver,
            w.slopeBonus,
            w.slopePenalty,
            w.centerDip,             // ★追加 [33]
            w.tstClear,              // ★Phase1: [34]（旧fireを置換。C++ EvalWeights.tstClear）
            w.b2bHold,               // ★追加 [35]
            w.tSlotTst,              // ★Phase3追加 [36]
            w.tSlotReadyFin,         // ★追加 [37]
            w.tSlotReadyTst,         // ★追加 [38]
            w.holeWellMask           // [39]
        ]);

        const currentRen = this.game.ren || 0;
        const currentBtB = this.game.backToBack ? 1 : 0;

        let tSpinType = this.checkTSpinAt(x, y, rot);

        this.worker.postMessage({
            ceiling: window.CpuZone ? CpuZone.ceilingData(this.game) : null, // 天井（2026-12-08）
            type: 'evaluate_single',
            boardBuffer: boardBuffer,
            minoType: type,
            rot: rot,
            x: x,
            y: y + 5, 
            weightsArray: weightsArray,
            ren: currentRen,
            backToBack: currentBtB,
            tSpinType: tSpinType 
        });
    }

    onMinoSpawned() {
        const diffEl = document.getElementById('eval-diff');
        if (diffEl) diffEl.textContent = '';

        const mino = this.game.mino;
        if (!mino) return;

        // ★追加：古い評価結果を破棄して、tryFinishによる誤った再実行（無限ホールド等）を防ぐ
        this.bestMoveData = null;

        // beam ワーカー未ロード時
        if (!this.workerReady) {
            // ★ v2.2.3 G: 旧「700ms 後にその場でハードドロップ」は出現位置での即置き＝自滅手だったので廃止。
            //   ready まで待つ（currentMino を戻して updateLoop に次フレームで再試行させる）。
            this.currentMino = null;
            return;
        }

        if (this.isCalculating) return;

        let boardBuffer = new Uint8Array(250);
        this.game.field.blocks.forEach(b => {
            // ZONE の試合は枠の上 20 段まで積める。探索は 25 段なので、枠の上 6 段目より上は最上段にたたむ
            // （その列は天井まで埋まっている、と読む。探索は出現位置から落とす手しか作らないので置き方は変わらない）
            let by = Math.max(0, b.y + 5);
            if (by >= 0 && by < 25 && b.x >= 0 && b.x < 10) {
                boardBuffer[by * 10 + b.x] = 1;
            }
        });
        // ZONE の発動中は印を付ける（探索が ZONE 段を消えない床として読む。cpu/tet/cpu_zone.js）
        if (window.CpuZone) CpuZone.stampBoard(boardBuffer, this.game);

        const w = this.currentWeights();
        let weightsArray = new Int32Array([
            w.lineClear, w.hole, w.heightLimit,
            w.step3Plus, w.flat, w.step1Good,
            w.step1Bad, w.step2, w.groundedBonus,
            w.touchingBonus,
            w.iWell, w.iWellOver, w.blocksOverHole,
            w.line4, w.downstackGood, w.downstackBad,
            Math.round(w.P1_WEIGHT * 100),
            w.tSlotTsd,                    // [17] ★Phase2改名
            w.tSlotReady,                  // [18] ★Phase2改名
            w.tSlotTss,                    // [19] ★Phase2改名
            w.tssClear,
            w.tsdClear,
            w.tsdHolePenalty,
            w.pureHole,
            w.comboBonus,
            w.btbKeep,
            w.renCutPenalty,
            w.tsmMiniPenalty,
            w.tMinoNoClearPenalty,
            w.tsdSetup,
            w.tsdSetupOver,
            w.slopeBonus,
            w.slopePenalty,
            w.centerDip,             // ★追加 [33]
            w.tstClear,              // ★Phase1: [34]（旧fireを置換。C++ EvalWeights.tstClear）
            w.b2bHold,               // ★追加 [35]
            w.tSlotTst,              // ★Phase3追加 [36]
            w.tSlotReadyFin,         // ★追加 [37]
            w.tSlotReadyTst,         // ★追加 [38]
            w.holeWellMask           // [39]
        ]);
        // §22: ZONE の発動中は [40..] に終了時の火力表（7777・段数の数・表。cpu_zone.js zoneTable）
        const zt = window.CpuZone ? CpuZone.zoneTable(this.game) : null;
        if (zt) {
            const P = this.constructor.ZONE_PARAMS;
            const wa = new Int32Array(42 + zt.length + 5);
            wa.set(weightsArray, 0);
            wa[40] = 7777;
            wa[41] = zt.length;
            wa.set(zt, 42);
            // §26: 表の後ろに ZONE の決まり（7778・前半の段数・終盤の高さ・終盤の手数・段の加点）
            wa.set([7778, P.earlyLines, P.nearHeight, P.nearMoves, P.lineValue], 42 + zt.length);
            weightsArray = wa;
        }

        // VS 設定で HOLD なしの試合は、探索に「HOLD できない・中身なし」を渡す（2 手目より先でも HOLD を使わない。v2.6.2 A）

        const holdOk = typeof this.game._holdAllowed !== 'function' || this.game._holdAllowed();

        let holdType = this.game.holdMino !== null ? this.game.holdMino.type : -1;

        if (!holdOk) holdType = -1;

        const currentRen = this.game.ren || 0;
        const currentBtB = this.game.backToBack ? 1 : 0;
        // ★着弾予定のおじゃまライン数（生存判定 pick_move 用）。ready+unready 合計（internalは除外＝ゲージ表示と一致）
        const incoming = this.getIncomingGarbage();

        this.isCalculating = true;
        if (window.CpuZone) CpuZone.planMark(this); // この盤面で決める（ZONE が終わって動いたら考え直す）
        // VS 設定 DAMAGE ON CLEAR が OFF の試合は、消去した手では予告が着弾しない（game/tet/board.js）。
        //   探索の「着弾で天井を超えないか」の選び直しで、消す手を安全と読ませる（ビット 1）
        const garbageFlags = (this.game.isVersusMode && this.game.vsGarbageDamageOnClear === false) ? 1 : 0;
        this.worker.postMessage({
            ceiling: window.CpuZone ? CpuZone.ceilingData(this.game) : null, // 天井（2026-12-08）
            type: 'calculate',
            garbageFlags,
            boardBuffer: boardBuffer,
            currentType: mino.type,
            holdType: holdType,
            next1: this.game.nextQueue[0].type,
            next2: this.game.nextQueue[1].type,
            next3: this.game.nextQueue[2].type,
            next4: this.game.nextQueue[3].type,
            next5: this.game.nextQueue[4].type,
            next6: this.game.nextQueue[5] ? this.game.nextQueue[5].type : 0, // ★深さ8対応
            next7: this.game.nextQueue[6] ? this.game.nextQueue[6].type : 0, // ★深さ8対応
            next8: this.game.nextQueue[7] ? this.game.nextQueue[7].type : 0, // ★深さ8対応
            canHold: (holdOk && this.game.canHold) ? 1 : 0,
            weightsArray: weightsArray,
            ren: currentRen,
            backToBack: currentBtB,
            incoming: incoming,
            // ZONE の発動中: 時間切れまでに置ける見込みの手数（探索が時間切れを ZONE 終了として読む。cpu_zone.js）
            zoneMovesLeft: window.CpuZone ? CpuZone.movesLeft(this.game, 6) : 0,
            // §22: 先行回転で出たミノは、その向き・位置から手を作る（内部座標 y+5）
            startRot: mino.rotation || 0,
            startX: mino.x,
            startY: mino.y + 5
        });
    }

    // ── ★着弾予定のおじゃまライン数を集計（ready=確定 + unready=猶予中。internalは除外）──
    //   Cold Clear の pick_move 相当（生存判定）に渡す。garbage.js の updateGarbageGauge と同じ集計基準。
    getIncomingGarbage() {
        if (!this.game || !this.game.garbageQueue) return 0;
        let total = 0;
        this.game.garbageQueue.forEach(g => {
            if (g.internal) return;
            total += g.amount;
        });
        return total;
    }

    handleWorkerResult(res) {
        this.isCalculating = false;
        // 考えている間に ZONE が終わって盤面が下がった。この結果は捨てて、いまのミノで考え直す
        if (window.CpuZone && CpuZone.planStale(this)) { this.dropStalePlan(); return; }


        let actionInt = res[0];
        
        if (actionInt === -1) {
            this.bestMoveData = null;
            if (this.isAutoPlay && this.isActive) {
                const tryDropFallback = () => {
                    if (!this.isActive || this.game.mino !== this.currentMino) return;
                    if (this.game.isPaused || this.game.state === 'paused') {
                        this.game.cpuSchedule(100, tryDropFallback);
                        return;
                    }
                    this.game.cpuAction('hardDrop');
                };
                // ZONE の発動中は待たずに落とす（待つと ZONE の時間だけ減る。cpu/tet/cpu_zone.js noMoveDelay）
                this.game.cpuSchedule(window.CpuZone ? CpuZone.noMoveDelay(this, 700) : 700, tryDropFallback);
            }
            return;
        }

        let bestMove = {
            action: actionInt === 1 ? 'hold' : 'play',
            score: res[1],
            diff: res[2], 
            p1: (res[3] >= 0 && res[3] <= 6) ? { id: res[3], rot: res[4], x: res[5], y: res[6] - 5, spawnY: res[7] - 5 } : null,
            p2: (res[8] >= 0 && res[8] <= 6) ? { id: res[8], rot: res[9], x: res[10], y: res[11] - 5 } : null,
            
            tSpinType: res[12], 
            isTSpin: (res[12] > 0), 

            p3: (res[13] >= 0 && res[13] <= 6) ? { id: res[13], rot: res[14], x: res[15], y: res[16] - 5 } : null,
            p4: (res[17] >= 0 && res[17] <= 6) ? { id: res[17], rot: res[18], x: res[19], y: res[20] - 5 } : null,
            p5: (res[21] >= 0 && res[21] <= 6) ? { id: res[21], rot: res[22], x: res[23], y: res[24] - 5 } : null, 
            p6: (res[25] >= 0 && res[25] <= 6) ? { id: res[25], rot: res[26], x: res[27], y: res[28] - 5 } : null, 
            
            // §22: 次のミノの出し方（先行回転 0/1/-1・先行ホールド）。今のミノを落とす前に予約する
            nextIrs: res.length > 44 ? res[43] : 0,
            nextIhs: res.length > 44 ? res[44] : 0,
            zoneEnd: res.length > 46 ? res[46] : 0, // ZONE を終えると決めた（これ以上消せない）

            totalScore: res[29] || 0,
            step1Score: res[30] || 0,
            step2Score: res[31] || 0,
            step3Score: res[32] || 0,
            step4Score: res[33] || 0,
            step5Score: res[34] || 0, 
            step6Score: res[35] || 0, 
        };

        if(bestMove.p1) {
            bestMove.id = bestMove.p1.id; 
            bestMove.rot = bestMove.p1.rot; 
            bestMove.x = bestMove.p1.x; 
            bestMove.y = bestMove.p1.y;
            bestMove.spawnY = bestMove.p1.spawnY;
        }

        let actions = [];
        if (res.length >= 43) {
            for (let i = 0; i < 64; i++) {
                let idx = Math.floor(i / 10);
                let shift = (i % 10) * 3;
                let act = (res[36 + idx] >> shift) & 0x7;
                if (act === 0) break; 
                actions.push(act);
                if (act === 6) break; 
            }
        }
        bestMove.path = actions;

        this.bestMoveData = bestMove;

        if (bestMove.p1) {
            let simMino1 = new Mino(bestMove.p1.id);
            for(let i = 0; i < bestMove.p1.rot; i++) simMino1.rotate();
            let droppedBlocks1 = simMino1.blocks.map(b => ({ x: b.x + bestMove.p1.x, y: b.y + bestMove.p1.y }));
            bestMove.clearedLines = this.getClearedLines(this.game.field.blocks, droppedBlocks1);
        }

        this.updateEvalDisplay(bestMove.score, bestMove.diff);

        if (this.game.currentMode === 'test') {
            this.renderEstimatePlace(); 
        }

        if (this.isAutoPlay && this.isActive && this.game.mino === this.currentMino && bestMove.p1) {
            this.executeAction(bestMove);
        } else if (!bestMove.p1 && window.CpuZone) {
            // 探索が「初手で出せない」死に枝を返した（手を持たない）。ZONE の発動中は自由落下で固定されないので、
            // 何もしないとそのまま止まる。その場で落とす（cpu/tet/cpu_zone.js dropIfNoMove。ZONE 以外は今までどおり）
            CpuZone.dropIfNoMove(this);
        }
    }

    getClearedLines(fieldBlocks, minoBlocks) {
        let blocks = [];
        for (let i = 0; i < fieldBlocks.length; i++) blocks.push({ x: fieldBlocks[i].x, y: fieldBlocks[i].y });
        for (let i = 0; i < minoBlocks.length; i++) blocks.push({ x: minoBlocks[i].x, y: minoBlocks[i].y });
        
        let clearedRowIndices = [];
        for (let r = -5; r < 20; r++) { 
            let rowCount = blocks.filter(b => b.y === r).length;
            if (rowCount === 10) { 
                clearedRowIndices.push(r);
            }
        }
        return clearedRowIndices;
    }

    renderEstimatePlace() {
        if (!this.estimateContainer) this.initEstimateContainer();
        if (!this.estimateContainer) return;

        this.estimateContainer.innerHTML = '';

        if (!this.isActive || !this.bestMoveData) return;

        const steps = [
            { data: this.bestMoveData.p1, name: 'step1' },
            { data: this.bestMoveData.p2, name: 'step2' },
            { data: this.bestMoveData.p3, name: 'step3' },
            { data: this.bestMoveData.p4, name: 'step4' },
            { data: this.bestMoveData.p5, name: 'step5' }, 
            { data: this.bestMoveData.p6, name: 'step6' }  
        ];

        let simField = Array.from({ length: 25 }, () => Array(10).fill(0));
        this.game.field.blocks.forEach(b => {
            let by = b.y + 5;
            if (by >= 0 && by < 25 && b.x >= 0 && b.x < 10) simField[by][b.x] = 1;
        });

        let yMap = {};
        for (let i = -10; i < 20; i++) yMap[i] = i;

        for (let i = 0; i < steps.length; i++) {
            const step = steps[i];
            if (!step.data) continue;

            this.createEstimateBlocks(step.data, step.name, yMap);

            let simMino = new Mino(step.data.id);
            for(let r = 0; r < step.data.rot; r++) simMino.rotate();
            let droppedBlocks = simMino.blocks.map(b => ({ x: b.x + step.data.x, y: b.y + step.data.y }));

            for (let b of droppedBlocks) {
                let by = b.y + 5; 
                if (by >= 0 && by < 25 && b.x >= 0 && b.x < 10) simField[by][b.x] = 1;
            }

            let clearedSimLines = [];
            for (let y = 0; y < 25; y++) {
                let isFull = true;
                for (let x = 0; x < 10; x++) {
                    if (simField[y][x] === 0) { isFull = false; break; }
                }
                if (isFull) clearedSimLines.push(y);
            }

            if (clearedSimLines.length > 0) {
                for (let y of clearedSimLines) {
                    for (let ty = y; ty > 0; ty--) simField[ty] = [...simField[ty - 1]];
                    simField[0] = Array(10).fill(0);
                }

                let newYMap = {};
                let currentY_sim = 19;
                for (let y_old_sim = 19; y_old_sim >= -10; y_old_sim--) {
                    if (clearedSimLines.includes(y_old_sim + 5)) continue; 
                    newYMap[currentY_sim] = yMap[y_old_sim];
                    currentY_sim--;
                }
                while(currentY_sim >= -10) {
                     newYMap[currentY_sim] = yMap[currentY_sim] || currentY_sim;
                     currentY_sim--;
                }
                yMap = newYMap;
            }
        }
    }

    createEstimateBlocks(pData, stepClass, yMap) {
        let simMino = new Mino(pData.id);
        for(let i = 0; i < pData.rot; i++) simMino.rotate();

        const opacityMap = { 'step1': 0.9, 'step2': 0.5, 'step3': 0.5, 'step4': 0.5, 'step5': 0.5, 'step6': 0.5 };
        const bgOpacityMap = { 'step1': 0.3, 'step2': 0.2, 'step3': 0.1, 'step4': 0.1, 'step5': 0.1, 'step6': 0.1 };
        const zIndexMap = { 'step1': '6', 'step2': '5', 'step3': '4', 'step4': '3', 'step5': '2', 'step6': '1' };

        const colorMap = {
            0: { border: `rgba(0, 240, 240, ${opacityMap[stepClass]})`, bg: `rgba(0, 240, 240, ${bgOpacityMap[stepClass]})` }, 
            1: { border: `rgba(240, 240, 0, ${opacityMap[stepClass]})`, bg: `rgba(240, 240, 0, ${bgOpacityMap[stepClass]})` }, 
            2: { border: `rgba(160, 0, 240, ${opacityMap[stepClass]})`, bg: `rgba(160, 0, 240, ${bgOpacityMap[stepClass]})` }, 
            3: { border: `rgba(0, 0, 240, ${opacityMap[stepClass]})`,   bg: `rgba(0, 0, 240, ${bgOpacityMap[stepClass]})` },   
            4: { border: `rgba(240, 160, 0, ${opacityMap[stepClass]})`, bg: `rgba(240, 160, 0, ${bgOpacityMap[stepClass]})` }, 
            5: { border: `rgba(0, 240, 0, ${opacityMap[stepClass]})`,   bg: `rgba(0, 240, 0, ${bgOpacityMap[stepClass]})` },   
            6: { border: `rgba(240, 0, 0, ${opacityMap[stepClass]})`,   bg: `rgba(240, 0, 0, ${bgOpacityMap[stepClass]})` }    
        };
        const colors = colorMap[pData.id] || { border: `rgba(255, 255, 255, ${opacityMap[stepClass]})`, bg: `rgba(255, 255, 255, ${bgOpacityMap[stepClass]})` };

        simMino.blocks.forEach(block => {
            let drawX = block.x + pData.x;
            let drawY = block.y + pData.y;

            if (yMap && yMap[drawY] !== undefined) drawY = yMap[drawY];

            if (drawY >= -5 && drawY < 20) {
                let div = document.createElement('div');
                div.className = `cpu-estimate-block ${stepClass}`;
                
                div.style.position = 'absolute';
                div.style.width = '32px';
                div.style.height = '32px';
                div.style.boxSizing = 'border-box';
                div.style.borderWidth = '2px';
                div.style.borderStyle = 'solid';
                div.style.borderRadius = '2px';
                
                div.style.backgroundColor = colors.bg;
                div.style.borderColor = colors.border;
                div.style.zIndex = zIndexMap[stepClass];

                div.style.left = `${drawX * 32}px`;
                div.style.top = `${(drawY + 0.5) * 32}px`; 
                
                this.estimateContainer.appendChild(div);
            }
        });
    }
};

// ─────────────────────────────────────────────
// ★デバッグ用初期盤面
//   null にすると無効（通常プレイ）
//   1 = ブロックあり、0 = なし
//   行0 = 最上段（y=0）、列0 = 左端（x=0）
// ─────────────────────────────────────────────
    CPU6.DEBUG_BOARD =　null;
// 使うときは以下のコメントを外して値を編集する:
    
