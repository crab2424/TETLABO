// ─────────────────────────────────────────────
// quiz.js
// QUIZモード定義・クリア条件チェック・レベル管理
// ─────────────────────────────────────────────

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// QUIZ レベルデータ定義 (JSONからの読み込み)
// ※ データ自体は /assets/quizlevels/tdata.json と /assets/quizlevels/pdata.json に分離しています。
// ※ フォーマットの詳細（色ID・クリア条件の一覧）は /assets/quizlevels/template.txt を参照。
//    要点: テト盤面は 1=I..7=Z, 8=おじゃま（1始まり）／ nextPieces は 0=I..6=Z（0始まり）
//          盤面は上→下の行配列で、下詰めで配置される
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

// ─── 外部JSONからレベルデータを読み込む ─────────
let QUIZ_LEVELS = { tet: [], puyo: [] };
let _isQuizLevelsLoaded = false;

// ─── 番号の付かない問題（nazo/nazo.js がサーバーから受け取って渡す） ─────────
// QUIZ_LEVELS には混ぜない（番号がずれ、STATS の問題数にも入ってしまうため）。
//   hidden: true            成績に数えない・結果画面へ移らない（盤面を残して quiz-hold-bar を出す）
//   tab                     並べるタブ（'nazo' は 3 つ目のタブ。出す問題があるときだけ見える）
//   num / label             ボタンの字と見出し（番号の代わり）
//   noGravity: true         自然に落とさない・自動で固定しない（PRACTICE と同じ値を使う）
//   noSoftDrop: true        ソフトドロップを効かせない（テトのみ。キーもパッドも）。押している間は、使えないことを盤面に出す
//   startText               onStart が文を返したときだけ、その前の行に出す一言
//   onStart()               始まったときに呼ぶ。返した文（Promise でもよい）を、startText に続けて盤面の上に出す
//   solved                  解いた印を付ける
//   onQuit(result)          1 手以上置いてから、終わる前にやめた・やり直したときに呼ぶ（result は onEnd と同じ）
//   guide                   次に置く場所を薄く光らせる（テトのみ）。[1 手目の段, 2 手目の段, …] で、段は上から
//                           10 文字（#=ブロック、*=置く所）。盤面が * 以外と同じときだけ出す
//   dim                     onEnd の返事が ok のとき、暗くするブロックの字（盤面に残った形を読みやすくする）
//   onEnd(result)           終わったときに呼ぶ。result = { rule, count, next, rows, over, goal }（goal = 目標に届いたか。目標が無ければ undefined）
//                           返り値 { message, kind, extra }（extra は一言の下に出す要素）
let QUIZ_HIDDEN = [];

function setHiddenQuizLevels(levels) {
    QUIZ_HIDDEN = Array.isArray(levels) ? levels : [];
    // 開いているタブに出す問題が無くなったら TET へ戻す
    if (currentQuizRule === 'nazo' && !_hiddenQuizLevels('nazo').length) currentQuizRule = 'tet';
    if (document.getElementById('quiz-check-page')?.classList.contains('active')) renderQuizCheck();
}

function _hiddenQuizLevels(tab) {
    return QUIZ_HIDDEN.filter(l => l.tab === tab);
}

// 問題の見出し（「TET - 3」など）。一覧・準備画面・試合中・ポーズ・結果画面で共用
function quizLevelLabel(level, sep = ' - ') {
    if (level.hidden) return level.label;
    const idx = (QUIZ_LEVELS[level.rule] || []).findIndex(l => l.id === level.id);
    return `${level.rule === 'tet' ? 'TET' : 'PUYO'}${sep}${idx >= 0 ? idx + 1 : '?'}`;
}

// 目標の 1 行。番号の付かない問題には無いことがある
function quizGoalText(level) {
    const d = level.clearCondition && level.clearCondition.description;
    return d ? `GOAL: ${d}` : '';
}

function _quizRestartLabel() {
    return (typeof loadKeys === 'function' && loadKeys().restart?.label) || 'R';
}

function _escQuizText(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 盤面を文字の段にする（上から。上のほうの空の段は書かない）。
// テト 10 列: IOTJLSZ・おじゃま G ／ ぷよ 6 列: 赤R 青B 紫P 緑G 黄Y・おじゃま O ／ 空き .
const _QUIZ_TET_CHARS = 'IOTJLSZG';
const _QUIZ_NEXT_CHARS = 'IOTJLSZ';
const _QUIZ_PUYO_CHARS = '.RBPGYO';

function quizBoardRows(game, rule) {
    let rows;
    if (rule === 'puyo') {
        rows = game.field.map(r => Array.from(r, c => _QUIZ_PUYO_CHARS[c] || '.').join(''));
    } else {
        const grid = new Map();
        let top = ROWS_COUNT;
        for (const b of game.field.blocks) {
            grid.set(`${b.x},${b.y}`, _QUIZ_TET_CHARS[b.type] || 'G');
            top = Math.min(top, b.y);
        }
        rows = [];
        for (let y = top; y < ROWS_COUNT; y++) {
            let row = '';
            for (let x = 0; x < COLS_COUNT; x++) row += grid.get(`${x},${y}`) || '.';
            rows.push(row);
        }
    }
    while (rows.length && /^\.*$/.test(rows[0])) rows.shift();
    return rows;
}

async function loadQuizLevels() {
    if (_isQuizLevelsLoaded) return;
    try {
        const [tetRes, puyoRes] = await Promise.all([
            // ?v=ASSET_VERSION でキャッシュする（★JSONを更新したら base.js の ASSET_VERSION を +1）
            fetch(assetUrl('assets/quizlevels/tdata.json')),
            fetch(assetUrl('assets/quizlevels/pdata.json'))
        ]);
        if (!tetRes.ok || !puyoRes.ok) throw new Error(`HTTP ${tetRes.status}/${puyoRes.status}`);
        QUIZ_LEVELS.tet = await tetRes.json();
        QUIZ_LEVELS.puyo = await puyoRes.json();
        _isQuizLevelsLoaded = true;
    } catch (e) {
        console.error("QUIZレベルデータの読み込みに失敗しました:", e);
    }
}

// ─── QUIZ用 HOLD禁止斜線オーバーレイ管理 ─────────
function _setHoldOverlayVisible(visible) {
    let overlay = document.getElementById('quiz-hold-overlay');
    const holdCanvas = document.getElementById('hold-canvas');

    if (!holdCanvas) return;

    if (!overlay && visible) {
        const container = holdCanvas.parentElement;
        overlay = document.createElement('div');
        overlay.id = 'quiz-hold-overlay';
        container.appendChild(overlay);
    }

    if (overlay) {
        if (visible) {
            // CSSで設定された hold-canvas の位置・サイズ・角丸を自動で取得して同期
            const t = holdCanvas.offsetTop;
            const l = holdCanvas.offsetLeft;
            const w = holdCanvas.offsetWidth;
            const h = holdCanvas.offsetHeight;
            const br = window.getComputedStyle(holdCanvas).borderRadius;
            
            // キャンバスの枠線（var(--border)）と同じ色で、2px幅のシャープな斜線を引く
            overlay.style.cssText = `
                position: absolute;
                top: ${t}px; 
                left: ${l}px;
                width: ${w}px; 
                height: ${h}px;
                pointer-events: none;
                z-index: 10;
                background: linear-gradient(to top right, transparent calc(50% - 1px), var(--border) calc(50% - 1px), var(--border) calc(50% + 1px), transparent calc(50% + 1px));
                border-radius: ${br};
                display: block;
            `;
        } else {
            overlay.style.display = 'none';
        }
    }
}


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// QuizManager : クイズの進行・クリア判定を管理するクラス
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
class QuizManager {
    constructor() {
        this.currentLevel = null;  
        this.gameInstance = null;  
        this.isClear      = false;
        this.isFailed     = false;
        
        // リセット（元に戻す）用の関数保存用プロパティ
        this._originalPopMino         = null; 
        this._originalGetNextType     = null;
        this._originalHoldCurrentMino = null;
        this._originalDrawHold        = null; 
        this._originalDequeueNext     = null; 
        this._originalMakePair        = null;
        this._originalSecureMino      = null; // count / ren / tspin / lines 判定用フック
        this._originalRestart         = null; // ショートカット・ポーズ画面からのリスタート用フック
        
        this._remainingPieces = []; 
        this._remainingPairs  = []; 

        // ─── count 条件用：クリア条件を満たした回数カウンター ───
        // tet / puyo 両方の "count" タイプで使用する
        this.clearTimes = 0;

        // ─── tet 専用：secureMino フックから受け取る直前プレイ情報 ───
        // _lastSecureResult は secureMino 実行直後に更新され、_checkClear で参照する
        this._lastSecureResult = {
            tSpinType:    null,  // 'tspin' | 'mini' | null
            linesCleared: 0,     // 消去ライン数
            ren:          0,     // 固定時点の REN（連鎖）カウント（加算前）
        };

        // ★ 追加：secureMino フック中の popMino 呼び出しによる弾切れ判定を遅延させるフラグ
        this._isSecuring      = false;
        this._failedByDummy   = false;
        this._placed          = 0; // 置いた数（番号の付かない問題の onQuit 用）
    }

    // ─── ダミーミノの生成（テト用、完全に描画されない透明なミノ） ─────
    _createDummyMino() {
        const dummy = new Mino(0); // ベースは作るが描画させない
        dummy._quizDummy = true;
        const noop = function() {};
        dummy.draw = noop;
        dummy.drawNext = noop;
        dummy.drawHold = noop;
        dummy.drawAt = noop;
        dummy.drawGhost = noop;
        return dummy;
    }

    // ─── クイズ開始 ──────────────────────────────
    start(levelData, gameInstance) {
        this.currentLevel  = levelData;
        this.gameInstance  = gameInstance;
        this.isClear       = false;
        this.isFailed      = false;

        this._applyHiddenRules(levelData, gameInstance);

        // 成績（STATS）: この挑戦を数え始める（エディタの試遊・番号の付かない問題は stats.js 側で弾く）
        window.Stats?.beginQuiz({
            game: gameInstance, level: levelData,
            no: (QUIZ_LEVELS[levelData.rule] || []).findIndex(l => l.id === levelData.id) + 1,
        });

        if (levelData.rule === 'tet') {
            this._startTet(levelData, gameInstance);
        } else {
            this._startPuyo(levelData, gameInstance);
        }
    }

    // ─── 自然落下と自動固定・ソフトドロップを止める（noGravity・noSoftDrop の問題だけ） ─────────
    // 盤面の部品はほかのモードと使い回すので、destroy() で必ず外す
    _applyHiddenRules(levelData, game) {
        if (levelData.noSoftDrop) {
            game.softDropDisabled = true;
            const held = new Set(); // 押している機器（'key' | 'pad'）
            game.onSoftDropBlocked = (from, down) => {
                if (down) held.add(from);
                else held.delete(from);
                _showQuizBlocked(held.size > 0 && !this.isFailed && !this.isClear);
            };
        }
        if (!levelData.noGravity) return;
        game.practiceNoLock = true;
        if (levelData.rule === 'tet') game.gravityDisabled = true;
        else game.practiceFallMs = 0;
        this._noGravityApplied = true;
    }

    _clearHiddenRules(game) {
        delete game.softDropDisabled;
        delete game.onSoftDropBlocked;
        _showQuizBlocked(false);
        if (!this._noGravityApplied) return;
        delete game.practiceNoLock;
        delete game.practiceFallMs;
        if (game.gravityDisabled) game.gravityDisabled = false;
        this._noGravityApplied = false;
    }

    // ─── 次に置く場所の案内（level.guide） ─────────────
    // 手順どおりに進んでいるときだけ、今の盤面に合う 1 手ぶんを出す
    refreshGuide() {
        if (this.currentLevel?.rule !== 'tet') return;
        const same = (rows) => {
            const list = rows.map(r => r.replace(/[^.]/g, '#'));
            while (list.length && /^\.*$/.test(list[0])) list.shift();
            return list.join('/');
        };
        const now = same(quizBoardRows(this.gameInstance, 'tet'));
        const rows = this.isFailed ? null : (this.currentLevel.guide || []).find(g => same(g.map(r => r.replaceAll('*', '.'))) === now);
        _paintQuizCells('is-guide', rows ? _quizCellsOf(rows, '*', ROWS_COUNT) : []);
    }

    // ─── 番号の付かない問題の結果（onEnd・onQuit に渡す） ─────────
    _hiddenResult(over, goal) {
        const level = this.currentLevel;
        const game = this.gameInstance;
        const tet = level.rule === 'tet';
        return {
            rule: level.rule,
            count: tet ? game.lines : game.chainMax,
            next: tet
                ? level.nextPieces.map(t => _QUIZ_NEXT_CHARS[t]).join('')
                : level.nextPuyoPairs.map(p => p.map(c => _QUIZ_PUYO_CHARS[c]).join('')).join(','),
            rows: quizBoardRows(game, level.rule),
            over,
            goal: level.clearCondition.type === 'none' ? undefined : goal,
        };
    }

    // ─── テト用初期化 ─────────────────────────
    _startTet(levelData, game) {
        // 残りNEXTを複製
        this._remainingPieces = [...levelData.nextPieces];

        // フィールドにクイズ初期配置を反映
        this._applyTetField(levelData.initialField, game);

        // NEXTキューを固定ピースで上書き
        game.bag = [];
        game.nextQueue = [];
        for (let i = 0; i < Math.min(5, this._remainingPieces.length); i++) {
            game.nextQueue.push(new Mino(this._remainingPieces[i]));
        }
        // 5個以降は、描画されない完全なダミー（透明）で埋める
        while (game.nextQueue.length < 5) {
            game.nextQueue.push(this._createDummyMino());
        }

        const self = this;
        // モード終了時に復元できるよう保存
        this._originalPopMino = game.popMino;
        this._originalGetNextType = game.getNextType;
        this._originalHoldCurrentMino = game.holdCurrentMino;
        this._originalSecureMino = game.secureMino;
        this._originalRestart = game.restart;
        this._originalStart = game.start;
        this._originalGameOver = game.gameOver;

        // ─── gameOver フック ──────────────────────────────────────
        // ミノが詰まるなどでゲームオーバーになった場合も QUIZ の失敗処理に統一する
        game.gameOver = function() {
            if (self.currentLevel && !self.isClear && !self.isFailed) {
                self._onFailed(true);
            } else {
                if (self._originalGameOver) self._originalGameOver.call(this);
            }
        }.bind(game);

        // ─── restart フック ──────────────────────────────────────
        // プレイ中のショートカットやポーズ画面からのリトライをQUIZモード専用のリトライに統一する
        game.restart = function() {
            // CLEAR!/FAILED... の演出中（リザルトへ移るまで）はやり直しを受けない。
            // 通すと、やり直した後で前の試合のリザルトへ飛ぶ（キーボードの R・パッドの RESTART 共通）
            if (self.isClear || self.isFailed) return;
            if (self.currentLevel) {
                // ポーズ画面・ショートカットキー両経路から呼ばれた場合を考慮し、ポーズ画面を非表示にする
                const pauseOverlay = document.getElementById('pause-overlay');
                if (pauseOverlay) pauseOverlay.classList.remove('active');
                
                startQuizLevel(self.currentLevel);
            } else {
                if (self._originalRestart) self._originalRestart.call(this);
            }
        }.bind(game);

        // ─── start フック ──────────────────────────────────────
        // ショートカットキーが game.restart ではなく game.start を呼ぶ経路でも
        // QUIZモード専用のリトライ処理（盤面・NEXT復元）に統一する
        game.start = function() {
            // CLEAR!/FAILED... の演出中（リザルトへ移るまで）はやり直しを受けない。
            // 通すと、やり直した後で前の試合のリザルトへ飛ぶ（キーボードの R・パッドの RESTART 共通）
            if (self.isClear || self.isFailed) return;
            if (self.currentLevel) {
                const pauseOverlay = document.getElementById('pause-overlay');
                if (pauseOverlay) pauseOverlay.classList.remove('active');

                startQuizLevel(self.currentLevel);
            } else {
                if (self._originalStart) self._originalStart.call(this);
            }
        }.bind(game);

        // ─── secureMino フック ──────────────────────────────────────
        // tet 専用条件（ren / tspin / lines / count）の判定に必要な情報を
        // secureMino 実行後にキャプチャして _lastSecureResult へ保存する。
        // 元の secureMino をラップする形で差し込むことで、
        // 既存の固定・ライン消去・スコア処理には一切影響を与えない。
        game.secureMino = function(viaHardDrop = false) {
            // ── ラップ前：今回の固定で使うT-spin判定結果とRENを先取りする ──
            // ※ checkTSpin() は secureMino の内部でも呼ばれるが、
            //    同じ状態で呼ぶので結果は同一（副作用なし）
            const preRen         = this.ren;          // 加算される前の連鎖数
            const preTSpinType   = this.checkTSpin(); // 現在の配置でのT-spin種別

            // ★追加：secureMino の処理中であることを記録（popMinoでの即時FAILEDを防ぐため）
            self._isSecuring = true;

            // ── 元の secureMino を実行（固定・消去・スコア等すべて処理される） ──
            self._originalSecureMino.call(this, viaHardDrop);

            // ★追加：処理中フラグを解除
            self._isSecuring = false;
            self._placed++;

            // ── ラップ後：消去ライン数は field.checkLine() が内部で変えた game.lines から逆算 ──
            // secureMino 実行前の lines は self._preLines に保存しておく
            const linesCleared = this.lines - (self._preLines || 0);
            self._preLines = this.lines;

            // 今回の固定情報を記録（_checkClear の各ハンドラから参照される）
            self._lastSecureResult = {
                tSpinType:    preTSpinType,
                linesCleared: linesCleared,
                ren:          preRen,
            };

            // ─── secureMino 直後にクリア条件チェック ───────────────────
            // popMino 側でも直前にチェックするが、
            // count / ren / tspin / lines などは「固定の瞬間」に確定するため
            // ここでも判定を走らせる（2重チェックは _onClear の isClear ガードで防ぐ）
            self._checkClearOnSecure();

            // ★追加：もし _originalSecureMino 内部で popMino が同期的に呼ばれ、弾切れ（ダミー）を引いて
            // FAILED判定が保留されていた場合は、ここで（クリアしていなければ）発動させる。
            if (self._failedByDummy && !self.isClear && !self.isFailed) {
                self._onFailed();
            }

        }.bind(game);

        // ── secureMino フック用：実行前に現在 lines を記録しておく ──
        this._preLines = game.lines;
        
        let nextPieceIndex = 0;

        game.popMino = function() {
            // secureMino フック内の _checkClearOnSecure() でクリア確定済みの場合は
            // ダミー検出・_checkClear を走らせずそのまま抜ける
            if (self.isClear || self.isFailed) {
                this.mino = null;
                return;
            }
            // 次のミノが出現する直前（前の一手が確定した瞬間）にクリア判定を行う
            // （IHS の待ち明けの呼び直しでは、判定はもう済んでいる。tet/rotation.js _ihsRescueWait）
            if (!this._ihsRescueResume && self._checkClear()) {
                this.mino = null;
                return;
            }

            const currentMino = this.nextQueue[0];
            if (currentMino && currentMino._quizDummy) {
                this.mino = null;
                // ★修正：secureMino の内部から同期的に呼ばれた場合は、
                // クリア判定(_checkClearOnSecure)が完了するまでFAILEDを保留する
                if (self._isSecuring) {
                    self._failedByDummy = true;
                } else {
                    self._onFailed();
                }
                return;
            }

            // 本来のpopMino相当処理（出現位置での致命判定・先行回転・先行ホールドは _spawnMino の中）
            if (this._ihsRescueWait()) return;
            if (this._spawnHideStart()) return;
            if (!this._spawnMino(this.nextQueue.shift(), { allowIhs: true })) {
                this.gameOver();
                return;
            }
            this._refillNext();

            // HOLD可否の更新（先行ホールドで出たミノはもうホールドできない）
            this.canHold = (levelData.allowHold && !this._spawnIhsUsed) ? true : false;
            this._resetLockState(); // 接地・最下層・操作ロックの回数（tet/board.js）
            this.lastActionWasRotation = false;
            this.lastRotUsedPoint5 = false;

            this._cancelLockTimer();
            this.startGravity();
            this._lockSpawnCheck(); // 出現した瞬間に接地を見る（tet/board.js）
            self.refreshGuide();
        }.bind(game);

        // NEXT の補充（popMino と先行ホールドの両方から呼ばれる）
        game._refillNext = function() {
            // 次に補充するピースのインデックスを計算
            nextPieceIndex++;
            const absoluteNextIndex = nextPieceIndex + 4;

            if (absoluteNextIndex < levelData.nextPieces.length) {
                const nextMino = new Mino(levelData.nextPieces[absoluteNextIndex]);
                this.nextQueue.push(nextMino);
            } else {
                // NEXTが枯渇したら透明なダミーを補充
                this.nextQueue.push(self._createDummyMino());
            }
        }.bind(game);

        game.getNextType = function() {
            return 0;
        };

        // レベルごとのHOLD機能とUI(HTMLレイヤー)の制御
        if (!levelData.allowHold) {
            game.canHold = false;
            game.holdDisabled = true;             // 先行ホールドも効かせない（tet/rotation.js _holdAllowed）
            game.holdCurrentMino = function() {}; // HOLD処理を無効化
            _setHoldOverlayVisible(true);         // HTML要素でキャンバスに合わせて斜線を表示
        } else {
            game.canHold = true;
            game.holdDisabled = false;
            _setHoldOverlayVisible(false);        // 斜線を非表示
        }
    }

    // ─── テト用フィールド初期配置 ─────────────────
    _applyTetField(fieldRows, game) {
        game.field = new Field();
        if (!fieldRows || fieldRows.length === 0) return;

        const startRow = ROWS_COUNT - fieldRows.length;
        fieldRows.forEach((row, rowIdx) => {
            row.forEach((typeId, colIdx) => {
                if (typeId > 0) {
                    const block = new Block(colIdx, startRow + rowIdx, typeId - 1);
                    game.field.blocks.push(block);
                }
            });
        });
        if (game.field.markDirty) game.field.markDirty();
    }

    // ─── ぷよ用初期化 ────────────────────────────
    _startPuyo(levelData, puyoGame) {
        this._remainingPairs = [...levelData.nextPuyoPairs];

        // フィールド初期配置
        this._applyPuyoField(levelData.initialPuyoField, puyoGame);

        // ★ フェイルセーフ：ID 7 の描画時にエラーにならないよう、ゲームエンジンの色配列に透明色を定義しておく
        if (typeof PConfig !== 'undefined' && PConfig.colors && !PConfig.colors[7]) {
            PConfig.colors[7] = 'rgba(0,0,0,0)';
        }
        if (puyoGame.colors && !puyoGame.colors[7]) {
            puyoGame.colors[7] = 'rgba(0,0,0,0)';
        }

        // NEXTキューを固定ペアで上書き
        puyoGame.nextQueue = [];
        for (const pair of this._remainingPairs) {
            puyoGame.nextQueue.push([...pair]);
        }
        
        // ★ ダミーペアで最低20個を維持
        // 0(空マス), 1~5(通常ぷよ), 6(おじゃま) は使用済みのため、
        // NEXT表示が綺麗に空白になる「透明なダミーぷよ」として 新規ID 7 を生成して使用する
        while (puyoGame.nextQueue.length < 20) {
            puyoGame.nextQueue.push([7, 7]); 
        }

        const self = this;
        // モード終了時に復元できるよう保存
        this._originalDequeueNext   = puyoGame._dequeueNext;
        this._originalMakePair      = puyoGame._makePair;
        this._originalRestart       = puyoGame.restart;
        this._originalStart         = puyoGame.start;
        this._originalBeginGameOver = puyoGame._beginGameOver; // PuyoGame の本体は _beginGameOver

        // ─── _beginGameOver フック ──────────────────────────────────────
        // ぷよが積み上がってゲームオーバーになった場合も QUIZ の失敗処理に統一する
        // ※ PuyoGame のゲームオーバー処理の実体は _beginGameOver() であり gameOver() ではない
        puyoGame._beginGameOver = function() {
            if (self.currentLevel && !self.isClear && !self.isFailed) {
                self._onFailed(true);
            } else {
                if (self._originalBeginGameOver) self._originalBeginGameOver.call(this);
            }
        }.bind(puyoGame);

        let pairIndex = 0;

        // ─── restart フック ──────────────────────────────────────
        // プレイ中のショートカットやポーズ画面からのリトライをQUIZモード専用のリトライに統一する
        puyoGame.restart = function() {
            // CLEAR!/FAILED... の演出中（リザルトへ移るまで）はやり直しを受けない。
            // 通すと、やり直した後で前の試合のリザルトへ飛ぶ（キーボードの R・パッドの RESTART 共通）
            if (self.isClear || self.isFailed) return;
            if (self.currentLevel) {
                // ポーズ画面・ショートカットキー両経路から呼ばれた場合を考慮し、ポーズ画面を非表示にする
                const pauseOverlay = document.getElementById('pause-overlay');
                if (pauseOverlay) pauseOverlay.classList.remove('active');

                startQuizLevel(self.currentLevel);
            } else {
                if (self._originalRestart) self._originalRestart.call(this);
            }
        }.bind(puyoGame);

        // ─── start フック ──────────────────────────────────────
        // ショートカットキーが puyoGame.restart ではなく puyoGame.start を呼ぶ経路でも
        // QUIZモード専用のリトライ処理（盤面・NEXT復元）に統一する
        puyoGame.start = function() {
            // CLEAR!/FAILED... の演出中（リザルトへ移るまで）はやり直しを受けない。
            // 通すと、やり直した後で前の試合のリザルトへ飛ぶ（キーボードの R・パッドの RESTART 共通）
            if (self.isClear || self.isFailed) return;
            if (self.currentLevel) {
                const pauseOverlay = document.getElementById('pause-overlay');
                if (pauseOverlay) pauseOverlay.classList.remove('active');

                startQuizLevel(self.currentLevel);
            } else {
                if (self._originalStart) self._originalStart.call(this);
            }
        }.bind(puyoGame);

        puyoGame._dequeueNext = function() {
            // クリア／失敗確定済みなら何もしない
            if (self.isClear || self.isFailed) return [7, 7];

            // 次のぷよが出現する直前にクリア判定
            if (self._checkClear()) {
                return [7, 7]; // ダミー(ID 7)を返して空回りさせる
            }

            const pair = this.nextQueue.shift();

            // センチネル検出（枯渇） → 色IDが7の場合は失敗
            if (pair[0] === 7 || pair[1] === 7) {
                self._onFailed();
                return [7, 7];
            }

            pairIndex++;
            const absIdx = pairIndex + (this.nextQueue.length);
            if (absIdx < levelData.nextPuyoPairs.length) {
                this.nextQueue.push([...levelData.nextPuyoPairs[absIdx]]);
            } else {
                this.nextQueue.push([7, 7]); // ID 7 の透明なダミーを補充
            }

            return pair;
        }.bind(puyoGame);

        puyoGame._makePair = function() {
            return [7, 7]; // 呼ばれても影響がないようダミーぷよを生成
        };
    }

    // ─── ぷよ用フィールド初期配置 ─────────────────
    _applyPuyoField(fieldRows, puyoGame) {
        if (!fieldRows || fieldRows.length === 0) return;
        const totalRows = PConfig.rows + PConfig.hiddenRows; // 17
        for (let r = 0; r < totalRows; r++) {
            for (let c = 0; c < PConfig.cols; c++) {
                puyoGame.field[r][c] = 0;
            }
        }
        
        // ★修正：上揃え（displayStart基準）から下詰め（総行数基準）に変更
        // これにより行数が少ないデータ（レベル6など）でも宙に浮かず一番下に配置されます。
        const startRow = totalRows - fieldRows.length;
        
        fieldRows.forEach((row, rowIdx) => {
            const fr = startRow + rowIdx;
            row.forEach((colorId, colIdx) => {
                // fr >= 0 を追加し、データ行数が多すぎた場合の配列外アクセスも防止
                if (colorId > 0 && fr >= 0 && fr < totalRows && colIdx < PConfig.cols) {
                    puyoGame.field[fr][colIdx] = colorId;
                }
            });
        });
    }

    // ─── クリア条件チェック（イベント駆動） ─────────
    // popMino 直前に呼ばれる汎用チェック（clearLines / allClear / score / chain）
    _checkClear() {
        if (!this.currentLevel || !this.gameInstance) return false;
        const cond = this.currentLevel.clearCondition;
        const game = this.gameInstance;
        let cleared = false;

        if (this.currentLevel.rule === 'tet') {
            switch (cond.type) {
                case 'clearLines':
                    if (game.lines >= cond.value) cleared = true;
                    break;
                case 'allClear':
                    if (game.field && game.field.blocks.length === 0 && game.lines > 0) cleared = true;
                    break;
                case 'score':
                    if (game.score >= cond.value) cleared = true;
                    break;
                // ─── 以下の条件は secureMino フック側で判定するため、ここでは何もしない ───
                // count / ren / tspin / lines は _checkClearOnSecure() を参照
            }
        } else {
            // ぷよ
            switch (cond.type) {
                case 'chain':
                    if (game.chainMax >= cond.value) cleared = true;
                    break;
                case 'allClear':
                    if (game.isAllClear) cleared = true;
                    break;
                case 'score':
                    if (game.score >= cond.value) cleared = true;
                    break;
                // count はぷよの場合 _checkClearOnPuyoChain() で判定（engine.js が連鎖終了時に呼ぶ）
            }
        }

        if (cleared) {
            this._onClear();
            return true;
        }
        return false;
    }

    // ─── secureMino 直後のクリア条件チェック（tet 専用条件） ────
    // 対象: count / ren / tspin / lines
    // このメソッドは secureMino ラッパー内から呼ばれる。
    _checkClearOnSecure() {
        if (!this.currentLevel || !this.gameInstance) return;
        if (this.isClear || this.isFailed) return;

        const cond   = this.currentLevel.clearCondition;
        const game   = this.gameInstance;
        const result = this._lastSecureResult;

        // ── tet 専用条件のみ処理 ──
        if (this.currentLevel.rule !== 'tet') return;

        switch (cond.type) {
            // ─── lines: 合計消去ライン数が value 以上でクリア ───────────────
            case 'lines':
                if (game.lines >= cond.value) {
                    this._onClear();
                }
                break;

            // ─── ren: 今回の固定時に ren（連鎖）が value 以上でクリア ─────────
            // ren は「直前の固定でのREN数（加算前）」を使う。
            // ※ linesCleared > 0 の場合のみ REN が進むので、ライン消去ありの場合のみ判定。
            case 'ren':
                if (result.linesCleared > 0 && (result.ren) >= cond.value) {
                    this._onClear();
                }
                break;

            // ─── tspin: T-Spin消去（mini含む）でクリア ──────────────────────
            // value 1 = T-Spin Single（1ライン）
            // value 2 = T-Spin Double（2ライン）
            // value 3 = T-Spin Triple（3ライン）
            // 通常の 1/2/3 ライン消去は不可。mini は tspin として扱う。
            case 'tspin': {
                const isTSpin = (result.tSpinType === 'tspin' || result.tSpinType === 'mini');
                if (isTSpin && result.linesCleared >= cond.value) {
                    this._onClear();
                }
                break;
            }

            // ─── tspinSingle/Double/Triple: miniを除く厳密なT-Spin種別でクリア ─
            // 単体クリア条件として使用。count と組み合わせる場合は
            // clearCondition.type = "count", countCondition = "tspinDouble" を使う。
            case 'tspinSingle': {
                if (result.tSpinType === 'tspin' && result.linesCleared === 1) {
                    this._onClear();
                }
                break;
            }
            case 'tspinDouble': {
                if (result.tSpinType === 'tspin' && result.linesCleared === 2) {
                    this._onClear();
                }
                break;
            }
            case 'tspinTriple': {
                if (result.tSpinType === 'tspin' && result.linesCleared === 3) {
                    this._onClear();
                }
                break;
            }

            // ─── count: 条件を cond.countCondition で指定し、達成するたびに clearTimes++ ─
            // clearTimes が cond.value に達したらクリア。
            // count の場合、cond.countCondition に判定ロジックを記述する:
            //   { "type": "count", "value": 3, "countCondition": "clearLines", "countValue": 1 }
            //   → 1ライン以上消去を3回行うとクリア
            //   { "type": "count", "value": 2, "countCondition": "tspin", "countValue": 1 }
            //   → T-Spin 1ライン以上を2回行うとクリア
            case 'count': {
                let conditionMet = false;
                const cc  = cond.countCondition;  // 内部条件の種類
                const ccv = cond.countValue ?? 1; // 内部条件の閾値（デフォルト1）

                switch (cc) {
                    case 'clearLines':
                        // n ライン以上消去したとき
                        if (result.linesCleared >= ccv) conditionMet = true;
                        break;
                    case 'tspin': {
                        // T-Spin（mini含む）で n ライン以上消去したとき
                        const isTSpin2 = (result.tSpinType === 'tspin' || result.tSpinType === 'mini');
                        if (isTSpin2 && result.linesCleared >= ccv) conditionMet = true;
                        break;
                    }
                    case 'tspinSingle': {
                        // T-Spin Single（miniは除く）: ちょうど1ライン消去
                        if (result.tSpinType === 'tspin' && result.linesCleared === 1) conditionMet = true;
                        break;
                    }
                    case 'tspinDouble': {
                        // T-Spin Double（miniは除く）: ちょうど2ライン消去
                        if (result.tSpinType === 'tspin' && result.linesCleared === 2) conditionMet = true;
                        break;
                    }
                    case 'tspinTriple': {
                        // T-Spin Triple（miniは除く）: ちょうど3ライン消去
                        if (result.tSpinType === 'tspin' && result.linesCleared === 3) conditionMet = true;
                        break;
                    }
                    case 'ren':
                        // REN が n 以上の状態でライン消去したとき
                        if (result.linesCleared > 0 && (result.ren) >= ccv) conditionMet = true;
                        break;
                    case 'allClear':
                        // パーフェクトクリアしたとき（fieldが空 & ライン消去あり）
                        if (game.field && game.field.blocks.length === 0 && result.linesCleared > 0) conditionMet = true;
                        break;
                    case 'score':
                        // スコアが ccv 以上になったとき（累積でも単回でも条件を満たすたびに加算）
                        if (game.score >= ccv) conditionMet = true;
                        break;
                }

                if (conditionMet) {
                    this.clearTimes++;
                    // クリア回数表示を更新（HTMLに quiz-count-display 要素があれば反映）
                    const dispEl = document.getElementById('quiz-count-display');
                    if (dispEl) dispEl.textContent = `${this.clearTimes} / ${cond.value}`;

                    if (this.clearTimes >= cond.value) {
                        this._onClear();
                    }
                }
                break;
            }
        }
    }

    // ─── ぷよ用 count 条件チェック（連鎖が終わった時に呼ぶ） ─────────
    // game/puyo/engine.js の連鎖終了時の QUIZ ブロックから、連鎖があった手だけ
    // _quizManager._checkClearOnPuyoChain(chainCount) の形で呼ばれる（_checkClear より先）。
    _checkClearOnPuyoChain(chainCount) {
        if (!this.currentLevel || !this.gameInstance) return;
        if (this.isClear || this.isFailed) return;
        if (this.currentLevel.rule !== 'puyo') return;

        const cond = this.currentLevel.clearCondition;
        if (cond.type !== 'count') return;

        const cc  = cond.countCondition;
        const ccv = cond.countValue ?? 1;
        let conditionMet = false;

        switch (cc) {
            case 'chain':
                // 今回の連鎖数が ccv 以上のとき
                if (chainCount >= ccv) conditionMet = true;
                break;
            case 'allClear':
                if (this.gameInstance.isAllClear) conditionMet = true;
                break;
            case 'score':
                if (this.gameInstance.score >= ccv) conditionMet = true;
                break;
        }

        if (conditionMet) {
            this.clearTimes++;
            const dispEl = document.getElementById('quiz-count-display');
            if (dispEl) dispEl.textContent = `${this.clearTimes} / ${cond.value}`;

            if (this.clearTimes >= cond.value) {
                this._onClear();
            }
        }
    }

    // ─── クリア時処理 ─────────────────────────────
    _onClear() {
        if (this.isClear || this.isFailed) return;
        if (this.currentLevel?.hidden) { this._onHiddenEnd(false, true); return; }
        this.isClear = true;
        window.Stats?.endQuiz('ok'); // 成績（STATS）
        // 正解音はシングルのクリア音・PRACTICEのGOAL達成音と同一キー('clear')に統一。
        window.SeManager?.play('clear');
        this._stopGame();

        const level = this.currentLevel;
        this._resultTimer = setTimeout(() => {
            this._resultTimer = null;
            // やり直し・ページ移動で捨てられたマネージャからはリザルトを出さない
            if (window._quizManager !== this || !level) return;
            if (typeof showQuizResult === 'function') {
                showQuizResult(true, level);
            }
        }, 400);
    }

    // ─── 失敗時処理 ──────────────────────────────
    _onFailed(over = false) {
        if (this.isClear || this.isFailed) return;
        if (this.currentLevel?.hidden) { this._onHiddenEnd(over); return; }
        this.isFailed = true;
        window.Stats?.endQuiz('ng'); // 成績（STATS）
        // 不正解音はゲームオーバー音と統一。_onFailed は本来の gameOver() を
        // 置き換える形で呼ばれる（gameOver 内の playSe を通らない）ためここで鳴らす。
        window.SeManager?.play('gameover');
        this._stopGame();

        const level = this.currentLevel;
        this._resultTimer = setTimeout(() => {
            this._resultTimer = null;
            // やり直し・ページ移動で捨てられたマネージャからはリザルトを出さない
            if (window._quizManager !== this || !level) return;
            if (typeof showQuizResult === 'function') {
                showQuizResult(false, level);
            }
        }, 400);
    }

    // ─── 番号の付かない問題の終わり（盤面を残したまま帯を出す） ─────────
    // over: 積み上がって終わった（置き切っていない）
    // goal: 目標（clearCondition）に届いて終わった
    _onHiddenEnd(over = false, goal = false) {
        this.isFailed = true; // 二重に終わらせない・やり直しのフックを終わった扱いにする
        this._stopGame();
        this.refreshGuide();
        _showQuizHoldBar(this.currentLevel, this._hiddenResult(over, goal));
    }

    // ─── ゲームインスタンスの停止 ─────────────────
    _stopGame() {
        const game = this.gameInstance;
        if (!game) return;

        if (game instanceof PuyoGame) {
            // ぷよ停止
            game._stopLoop(); // 試合のループから抜ける
            game.state = 'gameover';
            game._stopTimer();
            this._playPuyoEnding(game);
        } else {
            // テト停止
            if (game.timer) { clearInterval(game.timer); game.timer = null; }
            game._cancelLockTimer();
            game.isPaused = true;
            if (game.isTimerRunning) {
                game.elapsedTime += game.clock.now() - game.startTime;
                game.isTimerRunning = false;
                if (game.timerReqId) cancelAnimationFrame(game.timerReqId);
            }
            if (game._keyDownHandler) document.removeEventListener('keydown', game._keyDownHandler);
            if (game._keyUpHandler)   document.removeEventListener('keyup',   game._keyUpHandler);
            if (game._keyLoop)        { clearInterval(game._keyLoop); game._keyLoop = null; }
            if (game._gamepadLoop)    { cancelAnimationFrame(game._gamepadLoop); game._gamepadLoop = null; }
        }
    }

    // ─── ぷよ: 止めた後の描き足し ───────────────────
    // _stopGame は盤面の更新の途中でループから抜けるので、そのままだと終わった瞬間の盤面（ALL CLEAR も）が
    // 描かれず、消去エフェクトも途中で固まって残る。盤面・点数は動かさず、消去エフェクトと設置の振動が
    // 終わるまで実時間で描く（リザルトへの予約とは別。destroy で止める）
    _playPuyoEnding(game) {
        this._stopPuyoEnding();
        let last = performance.now();
        const step = () => {
            this._endingRaf = 0;
            if (this.gameInstance !== game) return;
            const now = performance.now();
            const dt = Math.min(100, Math.max(0, now - last));
            last = now;
            game._animMs += dt;
            game._stepVibAnims(dt);
            game._render();
            if ((game._fx && game._fx.active) || game.activeAnims.length) {
                this._endingRaf = requestAnimationFrame(step);
            }
        };
        this._endingRaf = requestAnimationFrame(step);
    }

    _stopPuyoEnding() {
        if (this._endingRaf) { cancelAnimationFrame(this._endingRaf); this._endingRaf = 0; }
    }

    // ─── 後片付け ─────────────────────────────────
    destroy() {
        this._stopPuyoEnding();
        _hideQuizHoldBar();
        if (this.currentLevel?.onQuit && this._placed && !this.isFailed) this.currentLevel.onQuit(this._hiddenResult(false, false));
        document.querySelectorAll('.quiz-cells').forEach(e => e.remove());
        if (this.gameInstance) this._clearHiddenRules(this.gameInstance);

        // リザルトへの予約と終了演出（CLEAR!/FAILED...）を取り消す。残すと、やり直した後で
        // 前の試合のリザルト画面へ飛ぶ
        if (this._resultTimer) { clearTimeout(this._resultTimer); this._resultTimer = null; }
        if (this.isClear || this.isFailed) {
            const fo = document.getElementById('finish-overlay');
            if (fo) {
                if (fo.finishTimer1) { clearTimeout(fo.finishTimer1); fo.finishTimer1 = null; }
                if (fo.finishTimer2) { clearTimeout(fo.finishTimer2); fo.finishTimer2 = null; }
                fo.classList.remove('active', 'fadeout');
            }
        }

        // 破壊した関数と状態を元のゲームエンジンに復元する（他のモードへの影響を遮断）
        if (this.gameInstance) {
            if (this.currentLevel && this.currentLevel.rule === 'tet') {
                if (this._originalPopMino) this.gameInstance.popMino = this._originalPopMino;
                if (this._originalGetNextType) this.gameInstance.getNextType = this._originalGetNextType;
                delete this.gameInstance._refillNext;   // prototype の補充に戻す
                delete this.gameInstance.holdDisabled;
                if (this._originalHoldCurrentMino) this.gameInstance.holdCurrentMino = this._originalHoldCurrentMino;
                // secureMino フックも元に戻す
                if (this._originalSecureMino) this.gameInstance.secureMino = this._originalSecureMino;
                if (this._originalRestart) this.gameInstance.restart = this._originalRestart;
                if (this._originalStart) this.gameInstance.start = this._originalStart;
                if (this._originalGameOver) this.gameInstance.gameOver = this._originalGameOver;
                this.gameInstance.canHold = true;
                
                // HTML要素による斜線表示を非表示にする
                _setHoldOverlayVisible(false);
                
                // エラー回避: フィールドが存在する場合のみクリアと再描画を行う
                if (this.gameInstance.field) {
                    this.gameInstance.field.blocks = [];
                    if (this.gameInstance.field.markDirty) this.gameInstance.field.markDirty();
                    if (typeof this.gameInstance.drawAll === 'function') this.gameInstance.drawAll();
                }
                this.gameInstance.nextQueue = [];
                this.gameInstance.bag = [];
                if (typeof this.gameInstance.drawNext === 'function') this.gameInstance.drawNext();
                if (typeof this.gameInstance.drawHold === 'function') this.gameInstance.drawHold();
                
            } else if (this.currentLevel && this.currentLevel.rule === 'puyo') {
                if (this._originalDequeueNext) this.gameInstance._dequeueNext = this._originalDequeueNext;
                if (this._originalMakePair) this.gameInstance._makePair = this._originalMakePair;
                if (this._originalRestart) this.gameInstance.restart = this._originalRestart;
                if (this._originalStart) this.gameInstance.start = this._originalStart;
                if (this._originalBeginGameOver) this.gameInstance._beginGameOver = this._originalBeginGameOver;
                
                // エラー回避: フィールドが存在する場合のみクリアと再描画を行う
                if (this.gameInstance.field) {
                    for (let r = 0; r < this.gameInstance.field.length; r++) {
                        for (let c = 0; c < this.gameInstance.field[r].length; c++) {
                            this.gameInstance.field[r][c] = 0;
                        }
                    }
                    if (typeof this.gameInstance._render === 'function') this.gameInstance._render();
                }
                this.gameInstance.nextQueue = [];
            }
        }

        this.currentLevel  = null;
        this.gameInstance  = null;
        this.isClear       = false;
        this.isFailed      = false;
        
        // ─── 追加フィールドのリセット ───
        this.clearTimes        = 0;
        this._lastSecureResult = { tSpinType: null, linesCleared: 0, ren: 0 };
        this._preLines         = 0;
        this._isSecuring       = false;
        this._failedByDummy    = false;

        // ★追加: プレビュー待機中なら解除する
        _cancelStartWait();

        // 参照も破棄
        this._originalPopMino = null;
        this._originalGetNextType = null;
        this._originalHoldCurrentMino = null;
        this._originalSecureMino = null;
        this._originalDequeueNext = null;
        this._originalMakePair = null;
        this._originalRestart = null;
        this._originalStart = null;
        this._originalGameOver = null;
        this._originalBeginGameOver = null;
    }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// グローバルインスタンス
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
window._quizManager = null;

// ─── QUIZリザルト表示 ─────────────────────────────
function showQuizResult(isSuccess, levelData) {
    const text      = isSuccess ? 'CLEAR!' : 'FAILED...';
    const className = isSuccess ? 'finish-clear' : 'finish-gameover';

    showFinishOverlay('finish-overlay', 'finish-text', text, className, 1200, () => {
        if (typeof switchPage === 'function') {
            const rule   = levelData.rule;
            const levels = QUIZ_LEVELS[rule] || [];
            const currentIdx = levels.findIndex(l => l.id === levelData.id);
            _setQuizResultPage(isSuccess, levelData, currentIdx);
            switchPage('quiz-result');
        }
    });
}

function _setQuizResultPage(isSuccess, levelData, currentIdx) {
    const titleEl = document.getElementById('quiz-result-title');
    if (titleEl) {
        if (isSuccess) {
            titleEl.textContent = 'CLEAR!';
            titleEl.style.color = 'var(--success)';
            titleEl.style.background = 'none';
            titleEl.style.webkitTextFillColor = 'var(--success)';
        } else {
            titleEl.textContent = 'FAILED...';
            titleEl.style.color = '';
            titleEl.style.background = 'linear-gradient(90deg, var(--accent), var(--accent2))';
            titleEl.style.webkitBackgroundClip = 'text';
            titleEl.style.backgroundClip = 'text';
            titleEl.style.webkitTextFillColor = 'transparent';
        }
    }

    const levelEl = document.getElementById('quiz-result-level');
    if (levelEl && levelData) {
        const diffStars  = _renderDiffStars(levelData.diff);
        levelEl.innerHTML = `${quizLevelLabel(levelData)}${diffStars ? `&nbsp;<span style="font-size:0.75em;">${diffStars}</span>` : ""}`;
    }

    const condEl = document.getElementById('quiz-result-condition');
    if (condEl && levelData) condEl.textContent = levelData.clearCondition.description;

    const statusEl = document.getElementById('quiz-result-status');
    if (statusEl) statusEl.textContent = isSuccess ? 'SUCCESS' : 'FAILED';

    const nextBtn = document.getElementById('quiz-result-next-btn');
    if (nextBtn && levelData) {
        const rule   = levelData.rule;
        const levels = QUIZ_LEVELS[rule] || [];
        const hasNext = isSuccess && currentIdx >= 0 && currentIdx < levels.length - 1;

        nextBtn.style.display = hasNext ? 'flex' : 'none';

        if (hasNext) {
            nextBtn.onclick = () => {
                currentQuizLevel = levels[currentIdx + 1];
                if (typeof switchPage === 'function') {
                    startQuizLevel(currentQuizLevel);
                }
            };
        }
    }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// QUIZモード router 連携関数
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

let currentQuizRule = 'tet'; 
let currentQuizLevel = null;

function setQuizRule(rule) {
    currentQuizRule = rule;
    renderQuizCheck();
}

// ─── 難易度★用スタイルを動的注入 ───────────────
(function _injectDiffStarStyles() {
    if (document.getElementById('quiz-diff-star-styles')) return;
    const style = document.createElement('style');
    style.id = 'quiz-diff-star-styles';
    style.textContent = `
        .quiz-level-btn {
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
        }
        .quiz-level-diff {
            display: block;
            font-size: 9px;
            line-height: 1;
            margin-top: 2px;
            letter-spacing: 1px;
        }
        .diff-star { font-style: normal; }
        .diff-star-filled { color: #f5c542; }
        .diff-star-empty  { color: rgba(255,255,255,0.18); }
    `;
    document.head.appendChild(style);
})();

// ─── 難易度★レンダリングヘルパー ─────────────────
// diff: 数値（未指定時は null→非表示）
// 最大5★、filled/empty で色分けする HTML 文字列を返す
function _renderDiffStars(diff) {
    if (diff == null || diff === undefined) return '';
    const max = 5;
    const filled = Math.max(0, Math.min(max, Math.round(diff)));
    let html = '';
    for (let i = 1; i <= max; i++) {
        html += `<span class="diff-star ${i <= filled ? 'diff-star-filled' : 'diff-star-empty'}">${i <= filled ? '★' : '☆'}</span>`;
    }
    return html;
}

// ★ 非同期関数に変更し、データをfetchしてから描画するようにしました
let _quizRenderToken = 0; // 読み込み中にページ離脱/TET⇔PUYO切替した場合、最新の呼び出しだけが描画する

function _setQuizLevelListMessage(listEl, text) {
    listEl.textContent = '';
    const p = document.createElement('p');
    p.className = 'quiz-level-loading';
    p.textContent = text;
    listEl.appendChild(p);
}

async function renderQuizCheck() {
    const token = ++_quizRenderToken;

    ['tet', 'puyo', 'nazo'].forEach(r => {
        const btn = document.getElementById(`quiz-rule-${r}`);
        if (btn) btn.classList.toggle('active', r === currentQuizRule);
    });
    // 3 つ目のタブは、出す問題があるときだけ
    const nazoTab = document.getElementById('quiz-rule-nazo');
    if (nazoTab) nazoTab.style.display = _hiddenQuizLevels('nazo').length ? '' : 'none';

    const listEl = document.getElementById('quiz-level-list');
    if (!listEl) return;

    // 初回はJSON取得待ちになる。ページの登場アニメは空の一覧に走ってしまうので、
    // まず「読み込み中」を出し（一覧コンテナと一緒にアニメで登場する）、完了後に一覧だけアニメをやり直す。
    const needsLoad = !_isQuizLevelsLoaded;
    if (needsLoad) {
        _setQuizLevelListMessage(listEl, '読み込み中');
        await loadQuizLevels();
        if (token !== _quizRenderToken) return;
        if (!_isQuizLevelsLoaded) {
            _setQuizLevelListMessage(listEl, '読み込みに失敗しました。');
            return; // 次にこのページを開いたときに再試行される
        }
    }
    listEl.innerHTML = '';

    const levels = QUIZ_LEVELS[currentQuizRule] || [];
    const cleared = (window.Stats && window.Stats.getQuizCleared) ? window.Stats.getQuizCleared() : {};
    const addButton = (level, num, isCleared) => {
        const btn = document.createElement('button');
        btn.className = 'quiz-level-btn';
        // 番号の列に混ぜると後ろの問題が 1 つずつずれるので、列の外に置く（css/pages/quiz.css）
        if (level.hidden && level.tab !== 'nazo') btn.classList.add('quiz-level-apart');
        btn.dataset.levelId = level.id;
        if (isCleared) btn.classList.add('quiz-level-cleared'); // 解いたことのある問題（成績 STATS）
        const diffStars = _renderDiffStars(level.diff);
        btn.innerHTML = `<span class="quiz-level-num">${_escQuizText(num)}</span>${diffStars ? `<span class="quiz-level-diff">${diffStars}</span>` : ''}`;
        btn.onclick = () => {
            currentQuizLevel = level;
            // 【変更】ゲームを即座に開始せず、選択したレベルを保持して準備画面（mode-check）へ遷移する
            navigatePage('mode-check');
        };
        listEl.appendChild(btn);
    };
    _hiddenQuizLevels(currentQuizRule).forEach(level => addButton(level, level.num, level.solved));
    levels.forEach((level, idx) => addButton(level, idx + 1, cleared[level.id]));

    if (needsLoad && typeof replayMenuEnter === 'function') replayMenuEnter(listEl);
    if (window.FocusNav) window.FocusNav.refresh();
}

// ─── QUIZレベル開始 ──────────────────────────
async function startQuizLevel(levelData) {
    if (!levelData) return;

    currentQuizLevel = levelData;

    // 既存ゲームを全停止
    if (typeof stopAllGames === 'function') stopAllGames();
    if (window._quizManager) {
        window._quizManager.destroy();
    }

    // stopAllGames → _stopQuizIfActive により非表示にされた後で表示を復元する
    _showQuizFieldHeader(levelData);
    _renderQuizNextAll(levelData); // ← 追加
    
    // エラー回避：フィールド(盤面)がすでに存在している場合のみ、残像クリアと再描画を行う
    if (window._game) {
        if (window._game.field) {
            window._game.field.blocks = [];
            if (window._game.field.markDirty) window._game.field.markDirty();
            if (typeof window._game.drawAll === 'function') window._game.drawAll();
        }
        window._game.nextQueue = [];
        window._game.bag = [];
        if (typeof window._game.drawNext === 'function') window._game.drawNext();
        if (typeof window._game.drawHold === 'function') window._game.drawHold();
    }
    if (window._puyoGame) {
        if (window._puyoGame.field) {
            for (let r = 0; r < window._puyoGame.field.length; r++) {
                if (window._puyoGame.field[r]) window._puyoGame.field[r].fill(0);
            }
            if (typeof window._puyoGame._render === 'function') window._puyoGame._render();
        }
        window._puyoGame.nextQueue = [];
    }

    // マネージャーの再生成
    const manager = window._quizManager = new QuizManager();

    // ─── フィールドオーバーレイのヘッダーテキスト更新（pause-quiz-info と同じ構造） ───
    const ruleTitleEl = document.getElementById('quiz-field-info-rule-title');
    const descEl      = document.getElementById('quiz-field-info-desc');
    const goalEl      = document.getElementById('quiz-field-info-goal');
    if (ruleTitleEl || descEl || goalEl) {
        if (ruleTitleEl) ruleTitleEl.textContent = quizLevelLabel(levelData, ' — ');
        if (descEl)      descEl.textContent      = levelData.description;
        if (goalEl)      goalEl.textContent      = quizGoalText(levelData);
    }

    // ─── ルールに応じてゲームインスタンスを準備 ───
    if (levelData.rule === 'puyo') {
        _switchToPuyoLayout(true);

        // QUIZぷよ中はtetインスタンスのキーハンドラを明示的に無効化する
        // （残存ハンドラが pause キーに反応して resume() → startGravity() が暴発するのを防ぐ）
        if (window._game) {
            if (window._game._keyDownHandler) document.removeEventListener('keydown', window._game._keyDownHandler);
            if (window._game._keyUpHandler)   document.removeEventListener('keyup',   window._game._keyUpHandler);
            if (window._game._keyLoop)        { clearInterval(window._game._keyLoop); window._game._keyLoop = null; }
            window._game._keyDownHandler = null;
            window._game._keyUpHandler   = null;
            window._game.isPaused = false; // 残存 isPaused フラグもリセット
        }

        if (!window._puyoGame) window._puyoGame = new PuyoGame();
        const pg = window._puyoGame;
        pg.currentMode  = 'quiz';
        pg.isVersusMode = false;
        pg.isCpuControlled = false;
        // PUYO シングルの準備画面・VS 設定・PRACTICE が残した値を外して既定へ戻す（盤面の部品は使い回し）。
        // 残っていると、消える個数・色数・落下の速さが変わって問題が成り立たない
        delete pg.vsEraseCount;
        delete pg.vsColorCount;
        delete pg.practiceFallMs;
        delete pg.practiceNoLock;

        switchPage('game');

        // initGame してからカウントダウン経由でフィールド初期化
        await new Promise(resolve => pg.initGame(resolve));
        if (window._quizManager !== manager) return; // 準備の間に抜けた・やり直された

        // ★ initGame 完了で PuyoGame._sharedImages のロードが保証されたので、
        //    NEXT一覧を共有画像で再描画する（初回コールドスタート時の描画漏れ対策）。
        _renderQuizNextAll(levelData);

        // READY表示時に盤面とNEXTをロード
        window._quizManager.start(levelData, pg);
        // ロードした盤面を画面に即座に反映
        if (typeof pg._render === 'function') pg._render();

        // ★ 変更: カウントダウン開始前に入力待機（プレビューモード）を挟む
        _waitForStartInput(() => {
            // ★ PUYO シングルと同じく、カウントダウン中も DAS をチャージしておく（game/puyo/lifecycle.js start()）。
            //    キー長押しでスタートした場合、ぷよ出現直後から（出現前カットを効かせた状態で）横移動できる。
            //    カウントダウンは盤面の時計の予約にして、DAS のループと同じフレームで進める
            if (pg.state !== 'idle') return;
            pg.state = 'starting';
            pg._startCountdownDas();
            runCountdown('countdown-overlay', 'countdown-text', () => {
                if (pg.state !== 'starting' || window._quizManager !== manager) return; // カウントダウン中にやり直された
                _showQuizStartText(levelData);
                pg._startGameplay();
            }, null, undefined, false, pg.clock);
        });

    } else {
        // テト
        _switchToPuyoLayout(false);

        if (!window._game || typeof window._game.initMainCanvas !== 'function') {
            window._game = new Game();
        }
        const tg = window._game;
        tg.currentMode  = 'quiz';
        tg.isVersusMode = false;
        tg.canvasPrefix = null;
        tg.statsPrefix  = null;
        tg._labelsInitialized = false;
        tg.isCpuControlled    = false;
        tg.initMainCanvas();
        tg.initNextCanvas();
        tg.initHoldCanvas();

        const evalArea = document.getElementById('eval-area');
        if (evalArea) evalArea.style.display = 'none';

        switchPage('game');

        tg._initGameState();
        tg.setKeyEvent();

        // READY表示時に盤面とNEXTをロード
        window._quizManager.start(levelData, tg);
        // ロードした盤面とNEXTを画面に即座に反映
        if (typeof tg.drawAll === 'function') tg.drawAll();
        if (typeof tg.drawNext === 'function') tg.drawNext();
        if (typeof tg.drawHold === 'function') tg.drawHold();
        manager.refreshGuide();

        // ★ 変更: カウントダウン開始前に入力待機（プレビューモード）を挟む
        _waitForStartInput(() => {
            runCountdown('countdown-overlay', 'countdown-text', () => {
                if (window._quizManager !== manager) return; // カウントダウン中にやり直された
                _showQuizStartText(levelData);
                tg._startGameplay();
            }, null);
        });
    }
}

// ─── 盤面のマスに重ねる層（置く場所の案内・残った形の強調） ─────────
// 盤面の描き方には手を入れず、キャンバスの枠の内側に、盤面と同じ割合の枠を重ねる
function _quizCellsOf(rows, ch, totalRows) {
    return rows.flatMap((row, i) => [...row].flatMap((c, x) => (c === ch ? [[x, totalRows - rows.length + i]] : [])));
}

function _paintQuizCells(cls, cells) {
    document.querySelectorAll('.quiz-cells.' + cls).forEach(e => e.remove());
    const puyo = currentQuizLevel?.rule === 'puyo';
    const canvas = document.getElementById(puyo ? 'puyo-main-canvas' : 'main-canvas');
    if (!cells.length || !canvas) return;
    const cols = puyo ? PConfig.cols : COLS_COUNT;
    const rows = puyo ? PConfig.rows : ROWS_COUNT + VISIBLE_EXTRA_ROW_RATIO;
    const layer = document.createElement('div');
    layer.className = 'quiz-cells ' + cls;
    layer.style.cssText = `left:${canvas.offsetLeft + canvas.clientLeft}px;top:${canvas.offsetTop + canvas.clientTop}px;`
        + `width:${canvas.clientWidth}px;height:${canvas.clientHeight}px`;
    for (const [x, y] of cells) {
        const cell = document.createElement('i');
        cell.style.cssText = `left:${100 * x / cols}%;top:${100 * (y + (puyo ? 0 : VISIBLE_EXTRA_ROW_RATIO)) / rows}%;`
            + `width:${100 / cols}%;height:${100 / rows}%`;
        layer.append(cell);
    }
    canvas.after(layer);
}

// ソフトドロップが効かないことを、押している間だけ盤面に出す（noSoftDrop）
function _showQuizBlocked(on) {
    let layer = document.getElementById('quiz-blocked');
    if (!on) { layer?.remove(); return; }
    const canvas = document.getElementById('main-canvas');
    if (layer || !canvas) return;
    layer = document.createElement('div');
    layer.id = 'quiz-blocked';
    layer.style.cssText = `left:${canvas.offsetLeft}px;top:${canvas.offsetTop}px;width:${canvas.offsetWidth}px;height:${canvas.offsetHeight}px`;
    const text = document.createElement('span');
    text.textContent = 'SOFT DROP は使えない';
    layer.append(text);
    canvas.after(layer);
}

// ─── 番号の付かない問題の帯（盤面を残したまま、盤面の上のほうに一言とボタンを重ねる） ─────────
// 左の空きは技の名前（TETRIS など）を出す場所なので使わない。残った盤面は下に積もるので、上に重ねれば読める
// 開閉はフォーカス操作（app/focus_nav.js の setupOverlayWatcher）が class="active" を見て追う
let _quizStartToken = 0;
let _quizStartShown = null; // 一言を出した時刻（出さなければ 0）になる Promise。onStart の無い問題では null
const QUIZ_START_READ_MS = 2400; // 一言が出そろって（約 1.2 秒）から読み切るまで

function _showQuizStartText(level) {
    const token = ++_quizStartToken;
    _quizStartShown = null;
    const el = document.getElementById('quiz-hold-start');
    if (!el) return;
    el.textContent = '';
    if (typeof level?.onStart !== 'function') return;
    _quizStartShown = Promise.resolve(level.onStart()).then(text => {
        if (text && token === _quizStartToken) {
            // 1 行目が出てから 2 行目が出る。間の取り方は css/pages/quiz.css
            el.replaceChildren(...[level.startText, text].filter(Boolean).map((line, i, all) => {
                const row = document.createElement('div');
                row.className = i === all.length - 1 ? 'quiz-start-main' : 'quiz-start-lead';
                row.textContent = line;
                return row;
            }));
            return performance.now();
        }
        return 0;
    }).catch(e => { console.error(e); return 0; });
}

// すぐ置き終わっても、始めたときの一言を読み切れるまで待つ
async function _waitQuizStartRead() {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const shownAt = await Promise.race([_quizStartShown, sleep(QUIZ_HOLD_WAIT_MS).then(() => 0)]);
    if (shownAt) await sleep(Math.max(0, shownAt + QUIZ_START_READ_MS - performance.now()));
}

function _setQuizHoldMessage(text, kind) {
    const el = document.getElementById('quiz-hold-message');
    if (!el) return;
    el.textContent = text || '';
    el.dataset.kind = kind || '';
}

let _quizHoldToken = 0; // 返事を待っている間にやり直されたら、前の回の帯は出さない
const QUIZ_HOLD_WAIT_MS = 900;

function _hideQuizHoldBar() {
    _quizHoldToken++;
    document.getElementById('quiz-hold-bar')?.classList.remove('active');
    _showQuizStartText(null);
}

// 一言・ページ・ボタンがばらばらに出ないよう、返事（level.onEnd）を待ってからまとめて出す。
// 返事が遅いときは、ボタンだけ先に出して後から足す
async function _showQuizHoldBar(level, result) {
    const bar = document.getElementById('quiz-hold-bar');
    if (!bar) return;
    _showQuizBlocked(false);
    const token = ++_quizHoldToken;
    if (_quizStartShown) {
        await _waitQuizStartRead();
        if (token !== _quizHoldToken) return;
    }
    _showQuizStartText(null);
    if (result.goal) _setQuizHoldMessage('GOAL 達成', 'ok');
    else _setQuizHoldMessage(result.over ? '置ききれなかった' : result.goal === false ? 'GOAL に届かなかった' : '', '');
    const extra = document.getElementById('quiz-hold-extra');
    extra.textContent = '';
    document.getElementById('quiz-hold-retry').onclick = () => startQuizLevel(level);
    document.querySelector('#quiz-hold-retry span:last-child').textContent = `RETRY (${_quizRestartLabel()})`;
    const back = document.getElementById('quiz-hold-back');
    back.querySelector('span:last-child').textContent = level.backLabel || 'LEVEL SELECT';
    back.onclick = () => {
        if (typeof level.onBack === 'function') level.onBack();
        else handlePauseAction('quiz-levelselect');
    };
    if (result.goal) window.SeManager?.play('clear');
    const reply = Promise.resolve(level.onEnd?.(result)).catch(e => { console.error(e); return null; }).then(res => {
        if (!res || token !== _quizHoldToken) return;
        if (res.message) _setQuizHoldMessage(res.message, res.kind);
        if (res.extra) extra.append(res.extra);
        if (res.kind !== 'ok') return;
        if (level.dim) _paintQuizCells('is-dim', _quizCellsOf(result.rows, level.dim, level.rule === 'puyo' ? PConfig.rows : ROWS_COUNT));
        if (!result.goal) window.SeManager?.play('clear');
        if (bar.classList.contains('active')) window.FocusNav?.restoreFocus('quiz-hold-back');
    });
    await Promise.race([reply, new Promise(resolve => setTimeout(resolve, QUIZ_HOLD_WAIT_MS))]);
    // 帯を開くときの初めのボタンは、一言の種類で決まる（app/focus_nav.js）
    if (token !== _quizHoldToken) return;
    bar.classList.add('active');
    extra.scrollTop = 0;
}

// ─── QUIZプレビュー表示・待機機能（追加） ────────────────
function showQuizPreviewUI() {
    let overlay = document.getElementById('quiz-preview-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'quiz-preview-overlay';
        overlay.innerHTML = 'PRESS HARD/QUICK DROP KEY<br><span class="quiz-preview-sub">TO START</span>';
        
        // 描画先: countdown-overlayがある場所(ゲーム画面のコンテナ)があればそこ、無ければbody
        const container = document.getElementById('countdown-overlay')?.parentElement || document.body;
        container.appendChild(overlay);
    }
    overlay.style.display = 'block';
}

function hideQuizPreviewUI() {
    const overlay = document.getElementById('quiz-preview-overlay');
    if (overlay) overlay.style.display = 'none';
}

// 開始待ちをやめる（始まったとき・途中で抜けたとき・やり直したとき共通）
function _cancelStartWait() {
    if (_quizStartPadRaf !== null) cancelAnimationFrame(_quizStartPadRaf);
    _quizStartPadRaf = null;
    if (!window._quizPreviewHandler) return;
    document.removeEventListener('keydown', window._quizPreviewHandler, true);
    window._quizPreviewHandler = null;
    hideQuizPreviewUI();
}

let _quizStartPadRaf = null; // 開始待ちの間だけ回す、パッドの読み取り

// ハードドロップに割り当てたボタン・軸か、左スティックの上が、どれかのパッドで押されているか
// （読み方は game/tet/input.js・game/puyo/input.js の pollGamepad と同じ）
function _quizPadStartPressed() {
    let pads = [];
    try { pads = navigator.getGamepads ? navigator.getGamepads() : []; } catch (e) { /* 使えない環境 */ }
    const binds = currentGamepadConfig.hardDrop || [];
    return [...pads].some(pad => pad && pad.connected !== false && (
        pad.axes[1] <= -currentGamepadOptions.deadzone
        || binds.some(m => (m.type === 'button' ? pad.buttons[m.index]?.pressed : Math.abs(pad.axes[m.index] || 0) > 0.5))
    ));
}

function _waitForStartInput(onStart) {
    _cancelStartWait();
    showQuizPreviewUI();

    const begin = () => {
        _cancelStartWait();
        onStart();
    };

    window._quizPreviewHandler = (e) => {
        // 割り当てたハードドロップのキー + 割り当てられがちなキー (スペース, 上矢印, W) + 念のためEnter
        const startKeys = ['Space', 'ArrowUp', 'KeyW', 'Enter', ...(currentKeys.hardDrop?.codes || [])];
        const isStart = startKeys.includes(e.code) || startKeys.includes(e.key);

        // ブラウザのデフォルト操作（F12、リロードなど）は通す。Ctrl などを単独で割り当てているときは開始に使う
        if ((e.ctrlKey || e.metaKey) && !['Control', 'Meta'].includes(e.key)) return;
        if (!isStart && (/^F\d+$/.test(e.key) || e.ctrlKey || e.metaKey)) return;

        // イベントの伝播をキャプチャ段階で止めることで、ゲームのpauseや移動操作を完全に無効化する
        e.preventDefault();
        e.stopPropagation();

        if (isStart) begin();
    };

    // 第3引数に true を指定してキャプチャフェーズでフックし、ゲームの既存ハンドラより先に処理・ブロックする
    document.addEventListener('keydown', window._quizPreviewHandler, true);

    // メニューのパッド操作（app/focus_nav.js）はゲーム画面では止まっているので、ここで読む。
    // 押しっぱなしで入ってきたボタンでは始めず、離してからの押し始めだけを受ける
    let prev = _quizPadStartPressed();
    const poll = () => {
        _quizStartPadRaf = requestAnimationFrame(poll);
        const pressed = _quizPadStartPressed();
        const fresh = pressed && !prev;
        prev = pressed;
        if (fresh) begin();
    };
    _quizStartPadRaf = requestAnimationFrame(poll);
}


// ─── QUIZモードのstopAllGamesフック ──────────
function _stopQuizIfActive() {
    if (window._quizManager) {
        window._quizManager.destroy();
        window._quizManager = null;
    }
}

// ─── QUIZフィールドヘッダーの表示/非表示制御 ─────
function _showQuizFieldHeader(levelData) {
    const overlay = document.getElementById('quiz-field-overlay');
    if (!overlay) return;
    if (levelData) {
        overlay.style.display = 'block';
        const ruleTitleEl = document.getElementById('quiz-field-info-rule-title');
        const descEl      = document.getElementById('quiz-field-info-desc');
        const goalEl      = document.getElementById('quiz-field-info-goal');
        if (ruleTitleEl) ruleTitleEl.textContent = quizLevelLabel(levelData, ' — ');
        if (descEl)      descEl.textContent      = levelData.description;
        if (goalEl)      goalEl.textContent      = quizGoalText(levelData);
        // 番号の付かない問題は何度でも試すものなので、やり直しのキーをいつも見せておく
        const keysEl = document.getElementById('quiz-field-info-keys');
        if (keysEl)      keysEl.textContent      = levelData.hidden ? `${_quizRestartLabel()} でやり直し` : '';
    } else {
        overlay.style.display = 'none';
        // NEXTキャンバスもクリア
        const nc = document.getElementById('quiz-next-all-container');
        if (nc) nc.innerHTML = '';
    }
}

// ─── QUIZ NEXT一覧キャンバス描画 ─────────────────
// ゲーム画面のquiz-field-overlayに全NEXTをまとめて描画する。
// tet : Minoの形状定義に基づき BLOCK_SIZE*0.75 px のブロック画像で描画
// puyo: PConfigの画像パスから色ごとの画像を CELL_SIZE*0.75 px で描画
// 1行5個、左上揃え、行が埋まったら折り返す。
// ─────────────────────────────────────────────────

// ▼ 縮尺設定（独立して変更可能）
const QUIZ_NEXT_TET_SCALE  = 0.38;   // テトミノの縮尺
const QUIZ_NEXT_PUYO_SCALE = 0.75;   // ぷよの縮尺

// テトミノ形状定義（左上揃え・コンパクト座標）
// [colOffset, rowOffset] のペア、w=形状の幅(ブロック数)、h=高さ
const _TET_SHAPES = {
    0: { cols: [[0,1],[1,1],[2,1],[3,1]], w: 4, h: 3 }, // I
    1: { cols: [[0,0],[1,0],[0,1],[1,1]], w: 2, h: 2 }, // O
    2: { cols: [[1,0],[0,1],[1,1],[2,1]], w: 3, h: 2 }, // T
    3: { cols: [[0,0],[0,1],[1,1],[2,1]], w: 3, h: 2 }, // J
    4: { cols: [[2,0],[0,1],[1,1],[2,1]], w: 3, h: 2 }, // L
    5: { cols: [[1,0],[2,0],[0,1],[1,1]], w: 3, h: 2 }, // S
    6: { cols: [[0,0],[1,0],[1,1],[2,1]], w: 3, h: 2 }, // Z
};

// ぷよ色ID → 画像ファイル名
const _PUYO_IMG_FILES = {
    1: 'puyo-0.png',
    2: 'puyo-1.png',
    3: 'puyo-2.png',
    4: 'puyo-3.png',
    5: 'puyo-4.png',
    6: 'puyo-5.png',
};
const _puyoImgCache = {};

function _getPuyoImg(colorId) {
    const fileName = _PUYO_IMG_FILES[colorId] || 'puyo-5.png';

    // ★ ぷよゲーム本体が事前ロード済みの共有画像(PuyoGame._sharedImages)を最優先で再利用する。
    //    ファイル名 'puyo-N.png' と共有キー 'puyo-N' が対応するため、初回から complete=true の
    //    画像が得られ、drawOne が onload フォールバック（描画漏れの原因）に入らずに済む。
    if (typeof PuyoGame !== 'undefined' && PuyoGame._sharedImagesLoaded && PuyoGame._sharedImages) {
        const shared = PuyoGame._sharedImages[fileName.replace(/\.png$/, '')];
        if (shared) return shared;
    }

    // フォールバック：共有画像が未ロードのときのみ独自にロードする
    if (_puyoImgCache[colorId]) return _puyoImgCache[colorId];
    const img = new Image();
    img.src = assetUrl(PConfig.imagePath + fileName);
    _puyoImgCache[colorId] = img;
    return img;
}

function _renderQuizNextAll(levelData) {
    let container = document.getElementById('quiz-next-all-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'quiz-next-all-container';
        const overlay = document.getElementById('quiz-field-overlay');
        if (!overlay) return;
        overlay.appendChild(container);
    }
    container.innerHTML = '';
    if (!levelData) return;

    const TETCOLS_PER_ROW = 5; // tet:1行5個
    const PUYOCOLS_PER_ROW = 9; // puyo:1行9個

    if (levelData.rule === 'tet') {
        // ── テト用 ──────────────────────────────────────
        // BLOCK_SIZE(32px) × スケールで1ブロックの描画サイズを決定
        const BS  = Math.round(BLOCK_SIZE * QUIZ_NEXT_TET_SCALE); // 例: 32*0.75=24px
        const PAD = 2; // セル間マージン(px)

        // 1ミノセル：幅=4ブロック分、高さ=3ブロック分（I型の高さに合わせる）
        const CELL_W = 4 * BS + PAD;
        const CELL_H = 3 * BS + PAD;

        const pieces = levelData.nextPieces || [];
        const rows   = Math.ceil(pieces.length / TETCOLS_PER_ROW);

        const canvas = document.createElement('canvas');
        canvas.id     = 'quiz-next-all-canvas';
        canvas.width  = TETCOLS_PER_ROW * CELL_W;
        canvas.height = rows * CELL_H;
        container.appendChild(canvas);

        const ctx = canvas.getContext('2d');

        pieces.forEach((typeId, i) => {
            const shape = _TET_SHAPES[typeId];
            if (!shape) return;
            // ★ Asset.blockImages[typeId] でなく typeId そのものを使う
            //    （typeId は 0〜6 で blockImages のインデックスに直対応）
            const img = Asset.blockImages[typeId];
            if (!img) return;

            const col   = i % TETCOLS_PER_ROW;
            const row   = Math.floor(i / TETCOLS_PER_ROW);
            const baseX = col * CELL_W;
            const baseY = row * CELL_H;

            // セル内で形状を水平中央揃え、垂直中央揃え
            const offsetX = Math.floor((4 * BS - shape.w * BS) / 2);
            const offsetY = Math.floor((3 * BS - shape.h * BS) / 2);

            shape.cols.forEach(([c, r]) => {
                ctx.drawImage(
                    img,
                    baseX + offsetX + c * BS, // 描画先 X
                    baseY + offsetY + r * BS, // 描画先 Y
                    BS,                        // ★ 描画幅（縮尺適用）
                    BS                         // ★ 描画高さ（縮尺適用）
                );
            });
        });

    } else {
        // ── ぷよ用 ──────────────────────────────────────
        const CS  = Math.round(PConfig.cellSize * QUIZ_NEXT_PUYO_SCALE); // 例: 32*0.75=24px
        const PAD = 4;

        // 1ペアセル：幅=1ぷよ分、高さ=2ぷよ分（縦ペア）
        const CELL_W = CS + PAD;
        const CELL_H = CS * 2 + PAD;

        const pairs = levelData.nextPuyoPairs || [];
        const rows  = Math.ceil(pairs.length / PUYOCOLS_PER_ROW);

        const canvas = document.createElement('canvas');
        canvas.id     = 'quiz-next-all-canvas';
        canvas.width  = PUYOCOLS_PER_ROW * CELL_W;
        canvas.height = rows * CELL_H;
        container.appendChild(canvas);

        const ctx = canvas.getContext('2d');

        const drawOne = (img, x, y) => {
            if (img.complete && img.naturalWidth > 0) {
                ctx.drawImage(img, x, y, CS, CS); // ★ CS を第5・6引数で明示
            } else {
                img.onload = () => ctx.drawImage(img, x, y, CS, CS);
            }
        };

        pairs.forEach(([pivot, child], i) => {
            const col  = i % PUYOCOLS_PER_ROW;
            const row  = Math.floor(i / PUYOCOLS_PER_ROW);
            const x    = col * CELL_W;
            const y    = row * CELL_H;
            drawOne(_getPuyoImg(pivot), x, y + CS);
            drawOne(_getPuyoImg(child), x, y);
        });
    }
}

// ─── _stopQuizIfActive 内でヘッダーも非表示に ────
(function() {
    const _original = window._stopQuizIfActive;
    window._stopQuizIfActive = function() {
        if (typeof _original === 'function') _original();
        _showQuizFieldHeader(null);
    };
})();
// ─── クイズエディタからのテストプレイ（開発用・localhost とプレビュー限定） ─────────
// quiz-editor/ の TEST PLAY から `/?quizTest=1` で開かれた時だけ動く。
// エディタが localStorage に置いた1問を、メモリ上の QUIZ_LEVELS に差し込んで（同じ id なら置換・新規なら末尾）
// その問題を選んだ状態の準備画面を開く。JSON ファイルは変更しない。本番ホストでは何もしない。
// プレビュー（*-citgame.pptlabo.workers.dev）は Cloudflare Access で保護されている。
// 旧URL citgame.pptlabo.workers.dev は先頭に「-」が無いので一致しない（v2.6.1 からゲーム画面も出さない）。
(function _bootQuizEditorTest() {
    const host = location.hostname;
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost');
    const isPreview = host.endsWith('-citgame.pptlabo.workers.dev');
    if (!(isLocal || isPreview) || !new URLSearchParams(location.search).has('quizTest')) return;

    let level = null;
    try { level = JSON.parse(localStorage.getItem('tetlabo.quizEditor.test') || 'null'); } catch (e) { level = null; }
    if (!level || (level.rule !== 'tet' && level.rule !== 'puyo')) {
        console.warn('[quizTest] テストする問題が見つかりません（エディタの TEST PLAY から開いてください）');
        return;
    }

    window.addEventListener('load', async () => {
        await loadQuizLevels();
        level._editorTest = true; // 成績（STATS）に数えない印（config/stats.js beginQuiz）
        const list = QUIZ_LEVELS[level.rule];
        const idx = list.findIndex(l => l.id === level.id);
        if (idx >= 0) list[idx] = level; else list.push(level);

        // レベル一覧でボタンを押した時と同じ状態にする（renderQuizCheck の onclick 相当）
        currentGameMode = GAME_MODES.quiz;
        currentQuizRule = level.rule;
        currentQuizLevel = level;
        history.replaceState(null, '', location.pathname);   // 再読み込みで再度差し込まないよう外す
        switchPage('mode-check');
        console.log(`[quizTest] ${level.id} をテストプレイします（${idx >= 0 ? `${idx + 1}番を置換` : '末尾に追加'}・メモリ上のみ）`);
    });
})();
