// ─────────────────────────────────────────────
// particles.js
// メインメニュー背景パーティクル演出
// base.js から切り出した独立ファイル
// ─────────────────────────────────────────────

// ==========================================
// メインメニュー演出
// ==========================================

// ─────────────────────────────────────────────
// MenuParticles  パーティクル降下
// main-menu-page の背景canvasに光の粒を降らせる
// ─────────────────────────────────────────────
// 粒子数とフレームレートの定数（軽量化チューニングはここ）
const MP_COUNT        = 120;          // 固定数：使い回しでGCを発生させない
const MP_TARGET_FPS   = 60;           // 高リフレッシュレート端末でも60fpsに制限
const MP_FRAME_MS     = 1000 / MP_TARGET_FPS;
// 色パレットは生成のたびに作らず使い回す
const MP_PALETTE = [
    'rgba(180, 220, 255, ',  // 薄青
    'rgba(255, 255, 255, ',  // 白
    'rgba(196, 113, 245, ',  // パープル
];

class MenuParticles {
    constructor(canvasId) {
        this.canvas = document.getElementById(canvasId);
        if (!this.canvas) return;
        this.ctx = this.canvas.getContext('2d');
        this.particles = [];
        this.animId = null;
        this._lastFrame = 0;
        this._resize = this._resize.bind(this);
        this._loop   = this._loop.bind(this);
        window.addEventListener('resize', this._resize);
        // 先にリサイズでcanvasサイズを確定してから初期パーティクルを生成する
        this._resize();
        this._spawn();
        // 立ち上げと同時にループを開始する（常時動作）
        this.start();
    }

    _resize() {
        this.canvas.width  = this.canvas.offsetWidth  || window.innerWidth;
        this.canvas.height = this.canvas.offsetHeight || window.innerHeight;
    }

    // 初期パーティクルを画面全体にばらまく（起動時の空白感をなくす）
    // 以後この配列の長さは変えず、画面外に出た粒子はオブジェクトを使い回して再初期化する
    _spawn() {
        const W = this.canvas.width;
        const H = this.canvas.height;
        for (let i = 0; i < MP_COUNT; i++) {
            const p = { x: 0, y: 0, size: 0, speed: 0, drift: 0, color: '', alpha: 0, twinkle: 0 };
            this._reset(p, W, H, true);
            this.particles.push(p);
        }
    }

    // 既存オブジェクトのプロパティを書き換える形で「新しい粒子」に作り変える
    _reset(p, W, H, randomY) {
        p.size    = Math.random() * 2.5 + 0.5;        // 0.5〜3px
        p.speed   = Math.random() * 0.6 + 0.2;        // ゆっくり落下
        p.drift   = (Math.random() - 0.5) * 0.3;      // わずかに横ブレ
        p.color   = MP_PALETTE[Math.floor(Math.random() * MP_PALETTE.length)];
        p.x       = Math.random() * W;
        p.y       = randomY ? Math.random() * H : -p.size;
        p.alpha   = Math.random() * 0.5 + 0.2;        // 0.2〜0.7
        p.twinkle = Math.random() * Math.PI * 2;      // ちらつき位相
    }

    _loop(now) {
        this.animId = requestAnimationFrame(this._loop);

        // 60fpsより速い端末では描画スキップ（負荷・電力削減）
        const last = this._lastFrame;
        if (last && (now - last) < MP_FRAME_MS) return;
        // 次フレーム基準を「理想時刻」に寄せてドリフトを抑える
        this._lastFrame = last ? last + MP_FRAME_MS : now;
        if (now - this._lastFrame > MP_FRAME_MS) this._lastFrame = now;

        const W = this.canvas.width;
        const H = this.canvas.height;
        const ctx = this.ctx;
        ctx.clearRect(0, 0, W, H);

        const particles = this.particles;
        for (let i = 0, len = particles.length; i < len; i++) {
            const p = particles[i];

            // ちらつき: sinで alpha をゆっくり変動
            p.twinkle += 0.02;
            const a = p.alpha * (0.7 + 0.3 * Math.sin(p.twinkle));

            ctx.beginPath();
            ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
            ctx.fillStyle = p.color + a + ')';
            ctx.fill();

            // 移動
            p.y += p.speed;
            p.x += p.drift;

            // 画面外に出たら同じオブジェクトを再初期化（new しない＝GC churn 防止）
            if (p.y > H + p.size) {
                this._reset(p, W, H, false);
            }
        }
    }

    start() {
        if (this.animId) return;
        this._lastFrame = 0;
        this.animId = requestAnimationFrame(this._loop);
    }

    stop() {
        if (this.animId) cancelAnimationFrame(this.animId);
        this.animId = null;
        if (this.ctx) this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }

    destroy() {
        this.stop();
        window.removeEventListener('resize', this._resize);
    }
}

// ─────────────────────────────────────────────
// initMenuAnimations  メインメニュー遷移時に呼ぶ初期化
// router.js の switchPage('main-menu') から呼び出してください
//   例: if (typeof initMenuAnimations === 'function') initMenuAnimations();
// ─────────────────────────────────────────────
function initMenuAnimations(pageId = 'main-menu') {
    // 全ページ共通の常時動作レイヤーなので、初回起動時のみインスタンス作成する
    if (!window._menuParticles) {
        window._menuParticles = new MenuParticles('menu-particle-canvas');
    }

    // ── ボタン登場アニメーション ─────────────
    const page = document.getElementById(pageId + '-page');
    if (!page) return;

    let targets = [];

    if (pageId === 'title') {
        // タイトル内の4要素をメインメニューと同じ menuEnter で順番に登場させる。
        // PRESS ANY KEY の点滅・v1.1 の減光は内側spanで維持される（animation衝突回避）。
        targets = [
            { sel: '.title-main-title',         cls: 'menu-enter',  delay: 0   },
            { sel: '.title-subtitle',           cls: 'menu-enter',  delay: 1   },
            { sel: '#title-press-any',          cls: 'menu-enter',  delay: 2   },
            { sel: '#title-version',            cls: 'menu-enter',  delay: 3   },
        ];
    } else if (pageId === 'main-menu') {
        targets = [
            { sel: '#main-menu-logo',           cls: 'menu-enter',  delay: 0   },
            { sel: '#account-chip',             cls: 'menu-enter',  delay: 1   },
            { sel: '.mode-btn-marathon',        cls: 'menu-enter',  delay: 1   },
            { sel: '.mode-btn-sprint',          cls: 'menu-enter',  delay: 2   },
            { sel: '.mode-btn-ultra',           cls: 'menu-enter',  delay: 3   },
            { sel: '.mode-btn-zone',            cls: 'menu-enter',  delay: 4   },
            { sel: '.mode-btn-versus',          cls: 'menu-enter',  delay: 2   },
            // ZONE BATTLE（.mode-btn-zone とはクラス名が別なので個別に登録する。以前は漏れていて静的に出ていた）
            { sel: '.mode-btn-zone-battle',     cls: 'menu-enter',  delay: 3   },
            { sel: '.mode-btn-test',            cls: 'menu-enter',  delay: 4   },
            { sel: '.mode-btn-online',          cls: 'menu-enter',  delay: 5   },
            { sel: '.mode-btn-puyo',            cls: 'menu-enter',  delay: 3   },
            { sel: '.mode-btn-quiz',            cls: 'menu-enter',  delay: 4   },
            { sel: '.mode-btn-practice',        cls: 'menu-enter',  delay: 5   },
            { sel: '#main-menu-nazo-btn',       cls: 'menu-enter',  delay: 6   },
            // フッターは各ボタンを個別 delay で登場させる（RANKING/SETTINGS/REPLAYSは横並びなので1つずつずらす）
            { sel: '#main-menu-ranking-btn',    cls: 'menu-enter',     delay: 4 }, // RANKING
            { sel: '#main-menu-stats-btn',      cls: 'menu-enter',     delay: 5 }, // STATS
            { sel: '#main-menu-settings-btn',   cls: 'menu-enter',     delay: 6 }, // SETTINGS
            { sel: '#main-menu-replays-btn',    cls: 'menu-enter',     delay: 7 }, // REPLAYS
            { sel: '.util-link-title',          cls: 'menu-enter-dim', delay: 8   }, // TITLE
            { sel: '.util-link-credits',        cls: 'menu-enter-dim', delay: 9   }, // CREDITS（左下）
            { sel: '.util-link-changelog',      cls: 'menu-enter-dim', delay: 10  }, // CHANGELOG（右下）
        ];
    } else if (pageId === 'ranking') {
        targets = [
            { sel: '.ranking-title',            cls: 'menu-enter',  delay: 0   },
            { sel: '#ranking-mode-toggle',      cls: 'menu-enter',  delay: 1   },
            { sel: '#ranking-list',             cls: 'menu-enter',  delay: 2   },
            { sel: '#ranking-login-hint',       cls: 'menu-enter',  delay: 3   },
            { sel: '#ranking-buttons',          cls: 'menu-enter',  delay: 3   },
        ];
        // リストの行自体はrenderRankingPage()が非同期で描画するため、ここでは
        // コンテナだけ登場させる。行の順次登場はranking.js側（_renderRows）が担当する。
    } else if (pageId === 'stats') {
        // RANKING と同じ形。カード・行の順次登場は stats_page.js が付ける
        targets = [
            { sel: '.ranking-title',            cls: 'menu-enter',  delay: 0   },
            { sel: '#stats-tab-toggle',         cls: 'menu-enter',  delay: 1   },
            { sel: '#stats-list',               cls: 'menu-enter',  delay: 2   },
            { sel: '#stats-hint',               cls: 'menu-enter',  delay: 3   },
            { sel: '#stats-buttons',            cls: 'menu-enter',  delay: 3   },
        ];
    } else if (pageId === 'nazo') {
        targets = [
            { sel: '#nazo-title',               cls: 'menu-enter',  delay: 0   },
            { sel: '#nazo-list',                cls: 'menu-enter',  delay: 1   },
            { sel: '#nazo-detail',              cls: 'menu-enter',  delay: 2   },
            { sel: '#nazo-buttons',             cls: 'menu-enter',  delay: 3   },
        ];
    } else if (pageId === 'replays') {
        // RANKING と同じ形。行は ReplaysPage.render() が非同期で描き、順次登場もそちらが付ける
        targets = [
            { sel: '.ranking-title',            cls: 'menu-enter',  delay: 0   },
            { sel: '#replays-filter',           cls: 'menu-enter',  delay: 1   },
            { sel: '#replays-list',             cls: 'menu-enter',  delay: 2   },
            { sel: '#replays-status',           cls: 'menu-enter',  delay: 2   },
            { sel: '.ranking-hint',             cls: 'menu-enter',  delay: 3   },
            { sel: '#replays-buttons',          cls: 'menu-enter',  delay: 3   },
        ];
    } else if (pageId === 'mode-check') {
        targets = [
            { sel: '#mode-check-header',        cls: 'menu-enter',  delay: 0   },
            { sel: '#mode-check-desc-block',    cls: 'menu-enter',  delay: 1   },
            // 自己ベスト表示。登録漏れがあり、他がカスケード登場する中でここだけ
            // 静的にポップインしていた。DOM順（desc-block と options の間）に合わせる。
            { sel: '#mode-check-best',          cls: 'menu-enter',  delay: 2   },
            // WATCH BEST（util-link＝ふだん減光なので TITLE 等と同じ menu-enter-dim）。
            // リプレイの有無を調べてから display を戻すため、出た時点からアニメが始まる。
            { sel: '#mode-check-best-replay',   cls: 'menu-enter-dim', delay: 2.5 },
            { sel: '#mode-check-options',       cls: 'menu-enter',  delay: 3   },
            { sel: '#mode-check-buttons',       cls: 'menu-enter',  delay: 4   },
        ];
    } else if (pageId === 'versus-check') {
        targets = [
            { sel: '#versus-check-header',      cls: 'menu-enter',  delay: 0   },
            { sel: '#versus-check-desc-block',  cls: 'menu-enter',  delay: 1   },
            { sel: '#versus-rule-options',      cls: 'menu-enter',  delay: 2   },
            { sel: '#versus-cpu-options',       cls: 'menu-enter',  delay: 3   },
            { sel: '#versus-assist-options',    cls: 'menu-enter',  delay: 4   },
            { sel: '#versus-check-buttons',     cls: 'menu-enter',  delay: 4   },
        ];
    } else if (pageId === 'vs-settings') {
        // ヘッダー（見出し＋RESET/SAVE/BACK）→ PRESET → タブ → 項目。以前はタブとボタン群（.settings-actions）が
        // 登録されておらず、見出しと項目だけが登場していた（存在しない #vs-settings-buttons を指していた）
        targets = [
            { sel: '#vs-settings-header',       cls: 'menu-enter',  delay: 0   },
            { sel: '#vs-settings-sticky .settings-actions', cls: 'menu-enter', delay: 1 },
            { sel: '#vs-settings-preset-row',   cls: 'menu-enter',  delay: 2   }, // PRESET（v2.6.2。VERSUS・ZONE BATTLE とも）
            { sel: '#vs-settings-tab-toggle',   cls: 'menu-enter',  delay: 3   },
            { sel: '#vs-settings-items',        cls: 'menu-enter',  delay: 4   },
        ];
    } else if (pageId === 'quiz-check') {
        targets = [
            { sel: '#quiz-check-header',        cls: 'menu-enter',  delay: 0   },
            { sel: '.mode-check-desc-ja',       cls: 'menu-enter',  delay: 1   },
            { sel: '#quiz-rule-select',         cls: 'menu-enter',  delay: 2   },
            { sel: '#quiz-level-list',          cls: 'menu-enter',  delay: 3   },
            { sel: '#quiz-check-container > div:last-child', cls: 'menu-enter', delay: 4 }, // BACK button container
        ];
    } else if (pageId === 'result' || pageId === 'versus-result' || pageId === 'quiz-result') {
        targets = [
            { sel: 'h2',                        cls: 'menu-enter',  delay: 0   },
            { sel: '#result-stats',             cls: 'menu-enter',  delay: 1   },
            { sel: '#result-buttons',           cls: 'menu-enter',  delay: 2   },
            { sel: '.result-detail',            cls: 'menu-enter',  delay: 3   }, // DETAIL（core/result_detail.js）
        ];
    } else if (pageId === 'settings') {
        // settings-page 直下は ヘッダー → タブ → タブパネル群(#settings-tab-panels) の3つ。
        // 子要素を順番にカスケード登場（delay は長くなりすぎないよう上限6でクランプ）。
        targets = Array.from(page.children).map((el, i) => (
            { el, cls: 'menu-enter', delay: Math.min(i, 6) }
        ));
    } else if (pageId === 'credits') {
        // 項目が多いのでコンテナを一括で fade（賑やかにしすぎない）
        targets = [{ sel: '#credits-container', cls: 'menu-enter', delay: 0 }];
    } else if (pageId === 'changelog') {
        targets = [{ sel: '#changelog-container', cls: 'menu-enter', delay: 0 }];
    } else if (pageId === 'practice-help') {
        // CREDITS/CHANGELOGはコンテナ一括fadeだが、HELPは
        // 「見出し → 本文 → BACK」の3ブロック構造がはっきりしているので
        // 軽いカスケードにする（設計 Phase10 §1）。
        targets = [
            { sel: '#practice-help-header',  cls: 'menu-enter', delay: 0 },
            { sel: '.practice-help-list',    cls: 'menu-enter', delay: 1 },
            { sel: '#practice-help-buttons', cls: 'menu-enter', delay: 2 },
        ];
    }

    const nodes = [];
    targets.forEach(({ sel, el, cls, delay }) => {
        const els = el ? [el] : page.querySelectorAll(sel);
        els.forEach(node => {
            nodes.push({ node, cls, delay });
        });
    });

    nodes.forEach(({ node }) => {
        node.classList.remove('menu-enter', 'menu-enter-dim');
        node.style.opacity = '0';
        node.style.animation = 'none';
        node.style.animationDelay = '';
    });

    void page.offsetWidth;

    nodes.forEach(({ node, cls, delay }) => {
        node.style.animation = 'none';
        node.style.animation = '';
        node.style.animationDelay = `${delay * 0.08}s`;
        node.style.opacity = '';
        node.classList.add(cls);
    });
}

// ─────────────────────────────────────────────
// replayMenuEnter  非同期で中身が入れ替わった要素だけ、登場アニメを最初からやり直す
//   （initMenuAnimations のリセット→reflow→付与と同じ手順を1要素に対して行う）
//   例: QUIZ のレベル一覧はJSONの初回ロード完了後に呼ぶ
// ─────────────────────────────────────────────
function replayMenuEnter(node, delay = 0, cls = 'menu-enter') {
    if (!node) return;
    node.classList.remove('menu-enter', 'menu-enter-dim');
    node.style.animation = 'none';
    void node.offsetWidth;
    node.style.animation = '';
    node.style.animationDelay = `${delay * 0.08}s`;
    node.classList.add(cls);
}

// ─────────────────────────────────────────────
// stopMenuAnimations  全ページ共通の常時動作なので何もしない
// 互換性のために関数名は残す
// ─────────────────────────────────────────────
function stopMenuAnimations() {
    // 常時動作なのでパーティクルは止めない
    // (BGMと同様に途切れなしに動かし続ける)
}

window.MenuParticles       = MenuParticles;
window.initMenuAnimations  = initMenuAnimations;
window.stopMenuAnimations  = stopMenuAnimations;
window.replayMenuEnter     = replayMenuEnter;
