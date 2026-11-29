// ─────────────────────────────────────────────
// tet/render.js  ―  Game.prototype mixin
// キャンバス初期化・グリッド/ゴースト/全体描画
// ※ core.js（class Game 定義）より後に読み込むこと
// ─────────────────────────────────────────────

// ゴーストを枠線で描くときのミノ色（I,O,T,J,L,S,Z）。アシストの枠線と同じ配色
const GHOST_OUTLINE_RGB = [
    [0, 240, 240], [240, 240, 0], [160, 0, 240], [0, 0, 240],
    [240, 160, 0], [0, 240, 0], [240, 0, 0],
]

Object.assign(Game.prototype, {

    initMainCanvas() {
        const id = this.canvasPrefix ? `${this.canvasPrefix}-main-canvas` : MAIN_CANVAS_ID;
        this.mainCanvas = document.getElementById(id);
        // desynchronized: true は Chrome の Canvas2D で compositor を経由しない
        // 低遅延パスを要求するヒント。キー入力→画面反映のレイテンシ短縮に効く。
        // 非対応ブラウザは無視して通常の 2d コンテキストを返すだけ。
        this.mainCtx = this.mainCanvas.getContext("2d", { desynchronized: true });
        this.mainCanvas.width = SCREEN_WIDTH;
        this.mainCanvas.height = SCREEN_HEIGHT;

        // グリッドは完全に静的なので、オフスクリーンキャンバスに一度だけ描いて
        // 以降は drawImage 1回で貼り付ける（毎フレームの stroke を排除）
        this._buildGridCache();

        // ページ読み込み時（ゲーム開始前）に一度だけグリッドを描画しておく
        this.mainCtx.drawImage(this._gridCache, 0, 0);
    },

    // グリッドを SCREEN 全体に焼き込んだオフスクリーンキャンバスを生成
    _buildGridCache() {
        const cache = document.createElement('canvas');
        cache.width = SCREEN_WIDTH;
        cache.height = SCREEN_HEIGHT;
        const cctx = cache.getContext('2d');
        // drawAll と同じ座標系（-1行目分の余白）に合わせて描画
        cctx.translate(0, BLOCK_SIZE * VISIBLE_EXTRA_ROW_RATIO);
        this.drawGrid(cctx);
        this._gridCache = cache;
    },

    initNextCanvas() {
        const id = this.canvasPrefix ? `${this.canvasPrefix}-next-canvas` : NEXT_CANVAS_ID;
        this.nextCanvas = document.getElementById(id);
        this.nextCtx = this.nextCanvas.getContext("2d");
        this.nextCanvas.width = BLOCK_SIZE * 4;
        this.nextCanvas.height = BLOCK_SIZE * 13.5;
    },

    // PRACTICE設定パネル：NEXT表示数（practiceNextCount）に応じたレイアウトを計算する。
    // 列は「流れる順」を保つため列優先（左列=直近5個を従来どおり縦に流し、
    // 6個目以降は右列に縦に流す）で割り当てる（drawAll参照）。列あたり最大5個
    // なので、縦の枠を常にPRACTICE_NEXT_MAX_HEIGHT（tetの既定NEXT高さ）で揃えても
    // 縮小せずに収まる。
    _computeNextLayout() {
        const count = Math.max(1, Math.min(10, this.practiceNextCount || 5));
        const cols = count > 5 ? 2 : 1;
        const rowsPerCol = 5;
        const scale = Math.min(0.8, (PRACTICE_NEXT_MAX_HEIGHT - BLOCK_SIZE * 0.8) / (rowsPerCol * 3 * BLOCK_SIZE));
        return { count, cols, scale };
    },

    // PRACTICE設定パネル：NEXT表示数の変更に合わせてキャンバスサイズを再計算する
    resizeNextCanvas() {
        const { cols } = this._computeNextLayout();
        this.nextCanvas.width = BLOCK_SIZE * 4 * cols;
        this.nextCanvas.height = PRACTICE_NEXT_MAX_HEIGHT;
    },

    initHoldCanvas() {
        const id = this.canvasPrefix ? `${this.canvasPrefix}-hold-canvas` : HOLD_CANVAS_ID;
        this.holdCanvas = document.getElementById(id);
        this.holdCtx = this.holdCanvas.getContext("2d");
        this.holdCanvas.width = BLOCK_SIZE * 4;
        this.holdCanvas.height = BLOCK_SIZE * 4;
    },

    // グリッド線を描画する
    drawGrid(ctx) {
        ctx.save();
        // グリッド線の色と太さ（暗い背景に馴染む薄い白）
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
        ctx.lineWidth = 1;

        // 縦線を引く
        for (let x = 0; x <= COLS_COUNT; x++) {
            ctx.beginPath();
            // -1行目の上端（見えている部分）から一番下まで
            ctx.moveTo(x * BLOCK_SIZE, -BLOCK_SIZE * VISIBLE_EXTRA_ROW_RATIO);
            ctx.lineTo(x * BLOCK_SIZE, ROWS_COUNT * BLOCK_SIZE);
            ctx.stroke();
        }

        // 横線を引く（-1行目の区切り線も含むように -1 からスタート）
        for (let y = -1; y <= ROWS_COUNT; y++) {
            ctx.beginPath();
            ctx.moveTo(0, y * BLOCK_SIZE);
            ctx.lineTo(COLS_COUNT * BLOCK_SIZE, y * BLOCK_SIZE);
            ctx.stroke();
        }
        ctx.restore();
    },

    // ゴーストを枠線で描く（設定 GHOST: LINE。アシストの塗りと入れ替え）。色はミノの色
    _drawGhostOutline(ctx, ghostY) {
        const [r, g, b] = GHOST_OUTLINE_RGB[this.mino.type] || [255, 255, 255]
        ctx.save()
        ctx.strokeStyle = `rgba(${r},${g},${b},0.9)`
        ctx.lineWidth = 2
        this.mino.blocks.forEach(block => {
            const bx = this.mino.x + block.x, by = ghostY + block.y
            if (bx < 0 || bx >= COLS_COUNT || by < -1 || by >= ROWS_COUNT) return
            ctx.strokeRect(bx * BLOCK_SIZE + 1, by * BLOCK_SIZE + 1, BLOCK_SIZE - 2, BLOCK_SIZE - 2)
        })
        ctx.restore()
    },

    getGhostY() {
        // Field の占有 Uint8Array を直接参照して O(1) ルックアップ。
        // 旧実装は毎フレ new Set() + 'x,y' 文字列を盤面ブロック数ぶん生成しており、
        // 120Hz モニタで顕著な GC churn の原因になっていた。
        this.field.syncOcc()
        const occ = this.field._occ
        const pad = Field.TOP_PAD

        const mx = this.mino.x
        const blocks = this.mino.blocks
        let ghostY = this.mino.y
        while (true) {
            let canMove = true
            for (let i = 0; i < blocks.length; i++) {
                const bx = blocks[i].x + mx
                const by = blocks[i].y + ghostY + 1
                if (bx < 0 || bx >= COLS_COUNT || by >= ROWS_COUNT) {
                    canMove = false
                    break
                }
                const yy = by + pad
                if (yy >= 0 && occ[yy * COLS_COUNT + bx] === 1) {
                    canMove = false
                    break
                }
            }
            if (canMove) {
                ghostY++
            } else {
                break
            }
        }
        return ghostY
    },

    // ─────────────────────────────────────────
    // rAF駆動の描画ループ＆入力ポーリング統合点
    // ・hot-path側は this.requestRedraw() でダーティフラグを立てるだけにし、
    //   実際の drawAll は 1フレーム最大1回に集約する。
    // ・入力ポーリング (_pollInput) も同じ rAF で回す。
    //   従来の setInterval(…, 4) を撤廃して、描画タイミングと同期させる。
    // ─────────────────────────────────────────
    requestRedraw() {
        this._needsRedraw = true;
    },

    // 1 フレームの順番（設計 §4.1 D1・D2・D4・D5）。ループは試合の親ループ（core/match_loop.js）で、
    //   時計を進める（固定猶予などの予約もここで実行）→ たまったキーの取り込みと DAS
    //   → CPU の手（core/cpu_port.js）→ 重力 → タイム（ULTRA の時間切れ）→ 描画
    // を回す。VERSUS は 1P → 2P の順に進めてから描く。
    // カウントダウン中から回す（start() と versus.js）。キーと予約（カウントダウン）はこのループでしか進まないため。
    // _renderLoopId はループに加わっている間だけ立つ（input.js が「フレームが回っているか」に使う）。
    startRenderLoop() {
        if (!this._frameUpdate) {
            this._frameUpdate = () => {
                // ZONE BATTLE のフェーズ（両者のスコアを見る。時計の予約・前のフレームの 2P の点もここで拾う。tet/zone.js）
                if (this.matchPhase || this.marginScoreOn) this._zoneBattleCheck();
                // 入力ポーリング（player側のみ this._pollInput が設定される）
                if (this._pollInput) this._pollInput();
                // CPU の手（待ち時間の予約・毎フレームの polling・思考結果）。人のキーと同じ所で盤面に入る
                this._runCpu();
                // 重力 tick：経過時間に応じた回数だけ落下を適用する
                this._applyGravityTick();
                // タイム表示と ULTRA の時間切れ（以前は別の rAF だった）
                if (this.isTimerRunning) this.updateTimeDisplay();
                // ZONE の発動中は残り時間のメーターが減っていくので毎フレーム描く（tet/zone.js）
                if (this.zoneActive) this.requestRedraw();
                // 消去エフェクトが動いている間は毎フレーム描く（core/clear_fx.js）
                if (this._fx && this._fx.active) this.requestRedraw();
            };
            this._frameDraw = () => {
                // ダーティ時のみ描画
                if (this._needsRedraw) {
                    this._needsRedraw = false;
                    this.drawAll();
                }
            };
        }
        this._renderLoopId = true;
        if (this._fx) this._fx._stopTail(); // ループで描くので試合の後の描き足しは止める
        this.loop.add(this, this._frameUpdate, this._frameDraw);
    },

    stopRenderLoop() {
        this._renderLoopId = null;
        if (this.loop) this.loop.remove(this);
    },

    drawAll() {
        this.mainCtx.clearRect(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT)
        this.nextCtx.clearRect(0, 0, this.nextCanvas.width, this.nextCanvas.height)
        this.holdCtx.clearRect(0, 0, this.holdCanvas.width, this.holdCanvas.height)

        // キャンバス背景を不透明に塗りつぶす（透明のままだと背後のパーティクルが透過して見えるため）
        // ZONE の発動中は少し暗く沈める（8 段以上でもう一段）
        this.mainCtx.fillStyle = this.zoneActive ? (this.zoneLines >= 8 ? '#05040c' : '#07070d') : '#0a0a0f';
        this.mainCtx.fillRect(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT);
        this.nextCtx.fillStyle = '#0a0a0f';
        this.nextCtx.fillRect(0, 0, this.nextCanvas.width, this.nextCanvas.height);
        this.holdCtx.fillStyle = '#0a0a0f';
        this.holdCtx.fillRect(0, 0, this.holdCanvas.width, this.holdCanvas.height);

        // ブロックを描画する前にグリッドを貼り付ける（キャッシュ済みオフスクリーンを1回 drawImage）
        // ※グリッドキャッシュには -1行目分の余白オフセットが焼き込み済みなので translate 前に描く
        this.mainCtx.drawImage(this._gridCache, 0, 0);

        // 上に少し余白を作る（-1行目の一部を表示）
        this.mainCtx.save();
        this.mainCtx.translate(0, BLOCK_SIZE * VISIBLE_EXTRA_ROW_RATIO);

        // 固定ブロックはオフスクリーンキャッシュを 1 枚 blit するだけ。
        // 中身が変わるのはロック・ライン消去・おじゃま着弾時のみで、その瞬間に
        // Field.markDirty() が呼ばれて自動再構築される。
        this.field.syncFixedCache();
        // キャッシュ内部はゲーム y=-1 ⇄ 画像 y=0 にオフセット済みなので、
        // 描画位置を 1 行ぶん上にずらして貼り付ける。
        this.mainCtx.drawImage(this.field._fixedCanvas, 0, -BLOCK_SIZE);

        // this.mino が存在するときだけゴーストを描画（PRACTICE設定パネルでOFFにできる）
        if (this.mino && this.showGhost !== false) {
            const ghostY = this.getGhostY()
            if (ghostY !== this.mino.y) {
                if (typeof isGhostOutline === 'function' && isGhostOutline()) {
                    this._drawGhostOutline(this.mainCtx, ghostY)
                } else {
                    this.mainCtx.globalAlpha = 0.25
                    this.mino.draw(this.mainCtx, ghostY)
                    this.mainCtx.globalAlpha = 1.0
                }
            }
        }

        const minoScale = 0.8;

        // Draw next queue vertically（表示は既定5個。PRACTICEでは practiceNextCount で可変。
        // 内部は11個保持。既定を超える分は右列に出す＝_computeNextLayout参照。
        // 直近5個は常に左列（従来どおり縦に流れる）、6個目以降は右列に縦に流す
        // （列優先＝index<5が左列、5以上が右列。行優先のジグザグにはしない）。
        // slice + forEach は毎フレ配列とクロージャを作るため素のループに置換。
        const spacing = 3;
        const nq = this.nextQueue;
        const { count: nextCount, scale: nqScale } = this._computeNextLayout();
        const nqLen = Math.min(nextCount, nq.length);
        const colWidthPx = BLOCK_SIZE * 4;
        for (let i = 0; i < nqLen; i++) {
            const col = i < 5 ? 0 : 1;
            const row = i < 5 ? i : i - 5;
            this.nextCtx.save();
            this.nextCtx.translate(col * colWidthPx, row * spacing * BLOCK_SIZE * nqScale);
            this.nextCtx.scale(nqScale, nqScale);
            nq[i].drawNext(this.nextCtx);
            this.nextCtx.restore();
        }

        // this.mino が存在するときだけ本体を描画
        if (this.mino) {
            this.mino.draw(this.mainCtx)
        }

        // ZONE: ZONE 段の段数・終了の光（tet/zone.js）
        if (this.zoneEnabled) this._zoneDrawField(this.mainCtx);

        // 消去エフェクト（盤面の座標のまま。core/clear_fx.js）
        if (this._fx && this._fx.active) this._fx.draw(this.mainCtx, SCREEN_WIDTH, ROWS_COUNT * BLOCK_SIZE, -BLOCK_SIZE * VISIBLE_EXTRA_ROW_RATIO); // 縁の光は枠と同じ 20.5 段

        this.mainCtx.restore();

        // ZONE: 枠の上に出たブロック（重ねたキャンバス）・メーター
        if (this.zoneEnabled || this._zoneTopUsed) {
            this._zoneTopUsed = !!this.zoneEnabled;
            this._zoneDrawAbove();
            this._zoneSyncHud(false);
        }

        if (this.holdMino) {
            this.holdCtx.save();
            // PRACTICE設定パネル：HOLD=OFFのときは常に薄暗く／FREEのときは薄暗くしない（何度でも使えるため）
            const dimHold = (this.practiceHoldMode === 'off') || (!this.canHold && this.practiceHoldMode !== 'free');
            if (dimHold) {
                this.holdCtx.globalAlpha = 0.4;
            }
            this.holdCtx.scale(minoScale, minoScale);
            this.holdMino.drawNext(this.holdCtx);
            this.holdCtx.restore();
        }
    },
});
