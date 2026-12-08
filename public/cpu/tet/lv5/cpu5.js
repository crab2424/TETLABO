// ─────────────────────────────────────────────
// cpu5.js
// 6手読みCPU（NEXT1〜5、HOLD考慮） - Wasm Worker 非同期連携版
// ─────────────────────────────────────────────

window.CPU5 = class {
    // ★ 思考用 worker の URL（CpuWorkerPool が使い回す。ロード画面の prewarm もこれを見る）。
    //   wasm を再ビルドしたらここの ?v= を上げること。
    static WORKER_URLS = [
        'cpu/tet/lv5/cpu_worker5.js?v=8',
    ];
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
            lineClear: 14,
            hole: -40, 
            heightLimit: -56, 
            step3Plus: -128, 
            flat: 4,
            step1Good: 3, 
            step1Bad: -2, 
            step2: -54, 
            groundedBonus: 72, 
            touchingBonus: 36,   
            underSpace: -6, 
            singleWell: 5, 
            multiWell: -170,
            
            iWell: 60,           
            iWellOver: -234,      
            blocksOverHole: -125, 
            
            line4: 500,          
            downstackGood: 68,   
            downstackBad: -3,

            tsdShape: 20,      
            tsdShapeOver: -45, 
            tsdFillBonus: 120,   

            tssClear: 496,       
            tsdClear: 2560,      
            tsdHolePenalty: -6000, 
            pureHole: -50,         

            comboBonus: 20,   
            btbKeep: 496,     
            renCutPenalty: -200,

            tsmMiniPenalty: -1000,      
            tMinoNoClearPenalty: -360, 

            tsdSetup: 30,         
            tsdSetupOver: -100,   

            slopeBonus: 72,       
            slopePenalty: -36,    

            // ★ 2026-10-25 地形強化（cpu5.cpp EvalWeights の T1〜T6。weightsArray[33..46]）
            //   採用＝T1 slopeCap・T3 tsdDirt*・T5 bumpSq（設計 lv5-terrain-design.md §9。他は 0＝無効）
            slopeCap: 4,          // T1 下り坂ペナルティの cond² の上限（0=上限なし）
            slopeWellSkip: 0,     // T1 壁の列がこの深さ以上のIウェルならその側の下り坂を見ない（0=見る）
            edgeWellPct: -25,     // T2 端のIウェルの係数 %
            tsdDirtHole: 10,      // T3 穴1つで T-spin 形の加点を何 % 減らすか
            tsdDirtCover: 4,      // T3 穴の上のブロック1つで何 % 減らすか
            tsdDirtMin: 30,       // T3 減衰の下限 %
            tsdDirtEvent: 0,      // T3 1=TSD 消去の報酬にも掛ける
            fillCap: 0,           // T4 tsdFillBonus の上限（0=上限なし）
            bumpSq: -40,          // T5 段差の二乗項
            holeMaskCells: 0,     // T6a 1=TSD の除外を T-slot の4マスだけに
            coveredCells: 0,      // T6b 穴の上のマス数
            coverMax: 6,          // T6b 上の数え上げの上限
            lidGood: 0,           // T6c 穴に蓋をせず掘れた
            lidBad: 0,            // T6c 穴に蓋をした

            P1_WEIGHT: 1.0,        
        };

        this.worker = CpuWorkerPool.acquire(this.constructor.WORKER_URLS[0]);
        this.workerReady = false;
        this.isCalculating = false;

        this.isExecutingAction = false; 
        this.actionQueue = [];          
        this.actionDelay = 45; 
        this.harddropDelay = 150; 
        
        this.worker.onmessage = (e) => {
            if (e.data.type === 'ready') {
                console.log("🚀 Wasm Worker 5 Ready!"); 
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
            console.error("❌ Worker 5 Error: ", err.message, err.filename, err.lineno);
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
            this.actionQueue = this.buildActionQueue(bestResult);
            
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
        // path は出現位置から読んだ操作なので、ミノが出現位置にいないと（ZONE の終了で考え直した手など）なぞっても着かない。
        //   ゲームの回転・キックそのままで置き場所までの操作を探す（cpu/tet/cpu_zone.js gamePath。lv6 と同じ）
        const found = window.CpuZone ? CpuZone.gamePath(this, bestResult) : null;
        return found || raw;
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

        let bestI = -1;
        for (let i = states.length - 1; i >= 1; i--) {
            let st = states[i];
            if (this.canDropStraightFromTo(st.x, startY, st.y, st.rot, bestResult.id)) {
                let canRotateTop = this.canDropStraightFromTo(startX, startY, startY, st.rot, bestResult.id);
                let canMoveTop = true;
                let step = st.x > startX ? 1 : -1;
                for (let tx = startX; tx !== st.x + step; tx += step) {
                    if (!this.canDropStraightFromTo(tx, startY, startY, st.rot, bestResult.id)) {
                        canMoveTop = false;
                        break;
                    }
                }
                
                if (canRotateTop && canMoveTop) {
                    bestI = i;
                    break;
                }
            }
        }

        const checkInstantDrop = (checkRot) => {
            if (!this.canDropStraightFromTo(startX, startY, startY, checkRot, bestResult.id)) return false;
            let step = bestResult.x > startX ? 1 : -1;
            for (let tx = startX; tx !== bestResult.x + step; tx += step) {
                if (!this.canDropStraightFromTo(tx, startY, startY, checkRot, bestResult.id)) return false;
            }
            return this.canDropStraightFromTo(bestResult.x, startY, bestResult.y, checkRot, bestResult.id);
        };

        let skipInstantDrop = false;
        if (bestResult.tSpinType > 0 && bestResult.clearedLines && bestResult.clearedLines.length > 0 && this.game.backToBack) {
            skipInstantDrop = true;
        }

        if (!skipInstantDrop && checkInstantDrop(bestResult.rot)) {
            let targetRot = bestResult.rot;

            if ([0, 1, 5, 6].includes(bestResult.id) && (bestResult.rot === 2 || bestResult.rot === 0)) {
                if (checkInstantDrop(startRot)) {
                    targetRot = startRot; 
                }
            }
            
            let diff = (targetRot - startRot + 4) % 4; 
            if (diff === 1) queue.push({ type: 'rotateCW', delay: this.actionDelay }); 
            else if (diff === 2) { queue.push({ type: 'rotateCW', delay: this.actionDelay }); queue.push({ type: 'rotateCW', delay: this.actionDelay }); }
            else if (diff === 3) queue.push({ type: 'rotateCCW', delay: this.actionDelay }); 

            if (bestResult.x !== startX) {
                queue.push({ type: 'moveToTargetX', targetX: bestResult.x, delay: this.actionDelay });
            }
            queue.push({ type: 'harddrop', delay: this.harddropDelay });
            return queue;
        }

        if (bestI > 0) {
            let st = states[bestI];
            
            let diff = (st.rot - startRot + 4) % 4; 
            if (diff === 1) queue.push({ type: 'rotateCW', delay: this.actionDelay }); 
            else if (diff === 2) { queue.push({ type: 'rotateCW', delay: this.actionDelay }); queue.push({ type: 'rotateCW', delay: this.actionDelay }); }
            else if (diff === 3) queue.push({ type: 'rotateCCW', delay: this.actionDelay }); 
            
            if (st.x !== startX) {
                queue.push({ type: 'moveToTargetX', targetX: st.x, delay: this.actionDelay });
            }
            
            let dropDist = st.y - startY;
            if (dropDist > 0) {
                queue.push({ type: 'multiSoftDrop', targetY: st.y, delay: softDropDelay });
            }
            
            let hasSoftDropSequence = false;
            let softDropTargetY = -1;
            for (let j = bestI; j < path.length; j++) {
                let actId = path[j];
                let type = ACTION_MAP[actId];
                if (type === 'softDrop') {
                    hasSoftDropSequence = true;
                    softDropTargetY = states[j + 1].y;
                } else {
                    if (hasSoftDropSequence) {
                        queue.push({ type: 'multiSoftDrop', targetY: softDropTargetY, delay: softDropDelay });
                        hasSoftDropSequence = false;
                    }
                    if (type) {
                        let delay = type === 'harddrop' ? this.harddropDelay : this.actionDelay;
                        queue.push({ type: type, delay: delay });
                    }
                }
            }
            if (hasSoftDropSequence) {
                queue.push({ type: 'multiSoftDrop', targetY: softDropTargetY, delay: softDropDelay });
            }
            
            return queue;
        }

        let hasSoftDropSequence = false;
        let softDropTargetY = -1;
        for (let j = 0; j < path.length; j++) {
            let actId = path[j];
            let type = ACTION_MAP[actId];
            if (type === 'softDrop') {
                hasSoftDropSequence = true;
                softDropTargetY = states[j + 1].y;
            } else {
                if (hasSoftDropSequence) {
                    queue.push({ type: 'multiSoftDrop', targetY: softDropTargetY, delay: softDropDelay });
                    hasSoftDropSequence = false;
                }
                if (type) {
                    let delay = type === 'harddrop' ? this.harddropDelay : this.actionDelay;
                    queue.push({ type: type, delay: delay });
                }
            }
        }
        if (hasSoftDropSequence) {
            queue.push({ type: 'multiSoftDrop', targetY: softDropTargetY, delay: softDropDelay });
        }

        return queue;
    }

    processActionQueue() {
        if (!this.isActive || !this.isAutoPlay || this.actionQueue.length === 0) {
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
                this.game.cpuAction('shift', -1, true);
                break;
            case 'moveRight':
                this.game.cpuAction('shift', 1, true);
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
    // いまのミノ（向き・位置はそのまま）について考え直す
    dropStalePlan() {
        this.actionQueue = [];
        this.bestMoveData = null;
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
        this.initEstimateContainer();
        this.game.cpuFrame(() => this.updateLoop());
    }

    stop() {
        this.isActive = false;
        this.bestMoveData = null;
        if (this.estimateContainer) {
            this.estimateContainer.innerHTML = '';
        }
        if (this.worker) {
            this.worker.terminate();
            this.worker = null;
            this.workerReady = false;
        }
    }

    isEvalDisplayVisible() {
        if (!this._evalAreaEl) this._evalAreaEl = document.getElementById('eval-area');
        return !!this._evalAreaEl && this._evalAreaEl.style.display !== 'none';
    }

    updateLoop() {
        if (!this.isActive) return;
        // ZONE（VERSUS）: 発動の判断・発動中の手の速さ（cpu/tet/cpu_zone.js）。ZONE の無い試合では何もしない
        if (window.CpuZone && CpuZone.tick(this, 5)) { this.game.cpuFrame(() => this.updateLoop()); return; }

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

        let weightsArray = new Int32Array([
            this.weights.lineClear, this.weights.hole, this.weights.heightLimit,
            this.weights.step3Plus, this.weights.flat, this.weights.step1Good, 
            this.weights.step1Bad, this.weights.step2, this.weights.groundedBonus, 
            this.weights.touchingBonus, 
            this.weights.iWell, this.weights.iWellOver, this.weights.blocksOverHole,
            this.weights.line4, this.weights.downstackGood, this.weights.downstackBad,
            Math.round(this.weights.P1_WEIGHT * 100), 
            this.weights.tsdShape,                    
            this.weights.tsdShapeOver,                
            this.weights.tsdFillBonus,
            this.weights.tssClear,                    
            this.weights.tsdClear,                    
            this.weights.tsdHolePenalty,              
            this.weights.pureHole,                    
            this.weights.comboBonus,                  
            this.weights.btbKeep,
            this.weights.renCutPenalty,
            this.weights.tsmMiniPenalty,
            this.weights.tMinoNoClearPenalty,
            this.weights.tsdSetup,
            this.weights.tsdSetupOver,
            this.weights.slopeBonus,
            this.weights.slopePenalty,
            this.weights.slopeCap, this.weights.slopeWellSkip, this.weights.edgeWellPct,
            this.weights.tsdDirtHole, this.weights.tsdDirtCover, this.weights.tsdDirtMin, this.weights.tsdDirtEvent,
            this.weights.fillCap, this.weights.bumpSq, this.weights.holeMaskCells,
            this.weights.coveredCells, this.weights.coverMax, this.weights.lidGood, this.weights.lidBad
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

        if (!this.workerReady) {
            // ★ v2.2.3 G: worker 準備前は「700ms 後にその場でハードドロップ」していたが、出現位置での
            //   即置き＝自滅手になり、stop() 後の古いタイマーが次の試合のミノまで落としていた。
            //   ready まで待つ（currentMino を戻して updateLoop に次フレームで再試行させる。その間は重力任せ）。
            this.currentMino = null;
            return;
        }

        if (this.isCalculating) return;
        this.isCalculating = true; 
        if (window.CpuZone) CpuZone.planMark(this); // この盤面で決める（ZONE が終わって動いたら考え直す）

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

        let weightsArray = new Int32Array([
            this.weights.lineClear, this.weights.hole, this.weights.heightLimit,
            this.weights.step3Plus, this.weights.flat, this.weights.step1Good, 
            this.weights.step1Bad, this.weights.step2, this.weights.groundedBonus, 
            this.weights.touchingBonus, 
            this.weights.iWell, this.weights.iWellOver, this.weights.blocksOverHole,
            this.weights.line4, this.weights.downstackGood, this.weights.downstackBad,
            Math.round(this.weights.P1_WEIGHT * 100), 
            this.weights.tsdShape,                    
            this.weights.tsdShapeOver,                
            this.weights.tsdFillBonus,
            this.weights.tssClear,                    
            this.weights.tsdClear,                    
            this.weights.tsdHolePenalty,              
            this.weights.pureHole,                    
            this.weights.comboBonus,                  
            this.weights.btbKeep,
            this.weights.renCutPenalty,
            this.weights.tsmMiniPenalty,
            this.weights.tMinoNoClearPenalty,
            this.weights.tsdSetup,
            this.weights.tsdSetupOver,
            this.weights.slopeBonus,
            this.weights.slopePenalty,
            this.weights.slopeCap, this.weights.slopeWellSkip, this.weights.edgeWellPct,
            this.weights.tsdDirtHole, this.weights.tsdDirtCover, this.weights.tsdDirtMin, this.weights.tsdDirtEvent,
            this.weights.fillCap, this.weights.bumpSq, this.weights.holeMaskCells,
            this.weights.coveredCells, this.weights.coverMax, this.weights.lidGood, this.weights.lidBad
        ]);

        // VS 設定で HOLD なしの試合は、探索に「HOLD できない・中身なし」を渡す（2 手目より先でも HOLD を使わない。v2.6.2 A）

        const holdOk = typeof this.game._holdAllowed !== 'function' || this.game._holdAllowed();

        let holdType = this.game.holdMino !== null ? this.game.holdMino.type : -1;

        if (!holdOk) holdType = -1;

        const currentRen = this.game.ren || 0;
        const currentBtB = this.game.backToBack ? 1 : 0;

        this.worker.postMessage({
            ceiling: window.CpuZone ? CpuZone.ceilingData(this.game) : null, // 天井（2026-12-08）
            type: 'calculate',
            boardBuffer: boardBuffer,
            currentType: mino.type,
            holdType: holdType,
            next1: this.game.nextQueue[0].type,
            next2: this.game.nextQueue[1].type,
            next3: this.game.nextQueue[2].type, 
            next4: this.game.nextQueue[3].type, 
            next5: this.game.nextQueue[4].type, 
            canHold: (holdOk && this.game.canHold) ? 1 : 0,
            weightsArray: weightsArray,
            ren: currentRen,       
            backToBack: currentBtB,
            // ZONE の発動中: 予告の合計と時間切れまでに置ける見込みの手数（探索が ZONE の終わりを読む。cpu_zone.js・設計 §21）
            incoming: window.CpuZone ? CpuZone.incoming(this.game) : 0,
            zoneMovesLeft: window.CpuZone ? CpuZone.movesLeft(this.game, 5) : 0,
            // ZONE で消せる段数の上限（v2.6.2 B。lv6・lv7 との差。cpu_zone.js CONFIG.lineCap）
            zoneCap: window.CpuZone ? CpuZone.lineCap(5) : 0
        });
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