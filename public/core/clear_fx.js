// ─────────────────────────────────────────────
// clear_fx.js
// ミノのライン消去・ぷよの消去のエフェクト（設定 DISPLAY › CLEAR EFFECT: OFF / LOW / HIGH）
//
//   ・見た目だけ。盤面・時計・乱数には一切さわらない（リプレイ・オンラインの同期に影響しない）。
//     時間は実時間（performance.now）で進める。
//   ・粒・帯は最初に作った固定数の入れ物を使い回す（毎フレームのゴミを出さない。versus のカクつき対策と同じ考え）。
//   ・リプレイのシーク・1 手送り・照らし合わせ（描かない再生）・速い倍速では出さない（ClearFx.allowed）。
//   ・座標は呼ぶ側の盤面の座標（テト: ブロック px、ぷよ: 論理 px）。描く側は盤面の ctx 変換の中で draw() を呼ぶ。
//   ・テトは粒を使わない（段が光って細い線に縮み、線が左右へ走る）。粒はぷよだけ。
//   ・試合が終わって盤面のループが止まっても、出ているエフェクトは tail() で最後まで描く。次の試合の頭で clear() する。
// ─────────────────────────────────────────────

const CLEAR_FX_MAX_SPARKS = 320;
const CLEAR_FX_MAX_BANDS = 8;
const CLEAR_FX_MAX_RINGS = 48;
const CLEAR_FX_MAX_LINES = 8;
const CLEAR_FX_MAX_CELLS = 48;
const CLEAR_FX_MAX_SWEEPS = 16;

// ぷよの色（1〜5。draw.js の GHOST_OUTLINE_PUYO と同じ並び）・6=おじゃま
const CLEAR_FX_PUYO_COLORS = ['#e74c3c', '#3498db', '#9b59b6', '#2ecc71', '#f1c40f', '#c8c8d0'];

class ClearFx {
    constructor() {
        this.sparks = [];
        for (let i = 0; i < CLEAR_FX_MAX_SPARKS; i++) {
            this.sparks.push({ on: false, x: 0, y: 0, vx: 0, vy: 0, g: 0, t: 0, life: 1, size: 3, color: '#fff' });
        }
        this.bands = [];
        for (let i = 0; i < CLEAR_FX_MAX_BANDS; i++) {
            this.bands.push({ on: false, kind: 0, y: 0, h: 0, t: 0, life: 1, alpha: 1, color: '#fff' });
        }
        this.rings = [];
        for (let i = 0; i < CLEAR_FX_MAX_RINGS; i++) {
            this.rings.push({ on: false, x: 0, y: 0, r0: 0, r1: 0, t: 0, life: 1, color: '#fff', width: 3 });
        }
        this.lines = [];
        for (let i = 0; i < CLEAR_FX_MAX_LINES; i++) {
            this.lines.push({ on: false, y: 0, t: 0, life: 1, color: '#fff', width: 2, delay: 0 });
        }
        this.cells = [];     // 案 3: マスごとに弾ける四角
        for (let i = 0; i < CLEAR_FX_MAX_CELLS; i++) {
            this.cells.push({ on: false, x: 0, y: 0, size: 1, t: 0, life: 1, delay: 0, color: '#fff' });
        }
        this.sweeps = [];    // 案 1: 線（kind 0=段の細い光の線 1=走る明るい頭）
        for (let i = 0; i < CLEAR_FX_MAX_SWEEPS; i++) {
            this.sweeps.push({ on: false, kind: 0, y: 0, t: 0, life: 1, delay: 0, dir: 1, thick: 2, color: '#fff' });
        }
        this.splits = [];    // 案 4: 左右に割れて消える段
        for (let i = 0; i < CLEAR_FX_MAX_BANDS; i++) {
            this.splits.push({ on: false, y: 0, h: 0, t: 0, life: 1, alpha: 1, color: '#fff' });
        }
        this.frame = { on: false, t: 0, life: 1, color: '#fff', alpha: 0.85, wide: 1 }; // 盤面の縁の光
        this._tailRaf = 0;   // 試合の後の描き足し（tail）
        this._next = 0;      // 次に使う粒（いっぱいなら古いものから上書き）
        this._last = 0;      // 前に描いた実時刻
        this.active = false; // 動いているものがあるか（テトの描き直しの判断に使う）
    }

    // 設定の強さ: 'off' | 'low' | 'high'（未設定は low）
    static level() {
        const v = window.currentDisplay && window.currentDisplay.clearEffect;
        return (v === 'off' || v === 'high') ? v : 'low';
    }

    // テトの案の番号（開発用の隠し設定 currentDisplay.clearEffectStyle。0=今の版 1=LINE 2=FILL 3=BLOCKS 4=SPLIT。未設定は 0）
    static style() {
        const v = window.currentDisplay && window.currentDisplay.clearEffectStyle;
        return (v === 1 || v === 2 || v === 3 || v === 4) ? v : 0;
    }

    // この盤面でいま出してよいか。リプレイは等倍〜2 倍の再生中だけ（シーク・止めての 1 手送り・照らし合わせでは出さない）
    static allowed(g) {
        if (ClearFx.level() === 'off') return false;
        const r = g && g._replay;
        if (r && !(r.state === 'play' && (r.speed || 1) <= 2)) return false;
        return true;
    }

    clear() {
        for (const s of this.sparks) s.on = false;
        for (const b of this.bands) b.on = false;
        for (const r of this.rings) r.on = false;
        for (const l of this.lines) l.on = false;
        for (const b of this.cells) b.on = false;
        for (const b of this.sweeps) b.on = false;
        for (const b of this.splits) b.on = false;
        this.frame.on = false;
        this.active = false;
        this._stopTail();
    }

    // 盤面のループが止まった後（試合の終わり）も、出ているエフェクトが消えるまで redraw() で描き足す
    tail(redraw) {
        this._stopTail();
        if (!this.active) return;
        const step = () => {
            this._tailRaf = 0;
            if (!this.active) return;
            try { redraw(); } catch (e) { this.clear(); return; }
            if (this.active) this._tailRaf = requestAnimationFrame(step);
        };
        this._tailRaf = requestAnimationFrame(step);
    }

    _stopTail() {
        if (this._tailRaf) { cancelAnimationFrame(this._tailRaf); this._tailRaf = 0; }
    }

    // 粒を n 個、(x, y) の w×h の範囲から飛ばす
    spark(x, y, w, h, color, n, speed, life, size, gravity) {
        for (let i = 0; i < n; i++) {
            const s = this.sparks[this._next];
            this._next = (this._next + 1) % CLEAR_FX_MAX_SPARKS;
            const a = Math.random() * Math.PI * 2;
            const v = speed * (0.35 + Math.random() * 0.65);
            s.on = true;
            s.x = x + Math.random() * w;
            s.y = y + Math.random() * h;
            s.vx = Math.cos(a) * v;
            s.vy = Math.sin(a) * v - speed * 0.35;
            s.g = gravity;
            s.t = 0;
            s.life = life * (0.6 + Math.random() * 0.4);
            s.size = size * (0.6 + Math.random() * 0.6);
            s.color = color;
        }
        this._wake();
    }

    // 横長の光の帯（テトの消えた段）
    band(y, h, color, alpha, life, kind) {
        let b = this.bands.find((x) => !x.on);
        if (!b) b = this.bands[0];
        b.kind = kind || 0;
        b.on = true; b.y = y; b.h = h; b.color = color; b.alpha = alpha; b.t = 0; b.life = life;
        this._wake();
    }

    // 段の中心から左右へ走る光の線（テト）。delay ms 後に走り出す
    line(y, color, life, width, delay) {
        let l = this.lines.find((x) => !x.on);
        if (!l) l = this.lines[0];
        l.on = true; l.y = y; l.color = color; l.t = 0; l.life = life; l.width = width; l.delay = delay || 0;
        this._wake();
    }

    // 盤面の縁が光って消える（PERFECT CLEAR）
    edge(color, life, alpha, wide) {
        const f = this.frame;
        f.on = true; f.color = color; f.t = 0; f.life = life; f.alpha = alpha || 0.85; f.wide = wide || 1;
        this._wake();
    }

    // 広がる輪（ぷよが弾ける）
    ring(x, y, r0, r1, color, life, width) {
        let o = this.rings.find((q) => !q.on);
        if (!o) o = this.rings[0];
        o.on = true; o.x = x; o.y = y; o.r0 = r0; o.r1 = r1; o.color = color; o.t = 0; o.life = life; o.width = width;
        this._wake();
    }

    _put(arr, o) { // 空きの入れ物を取る（いっぱいなら先頭を上書き）
        for (let i = 0; i < arr.length; i++) if (!arr[i].on) return arr[i];
        return arr[0];
    }

    _wake() {
        if (!this.active) this._last = performance.now();
        this.active = true;
    }

    // 進めて描く。w・h は盤面の大きさ（縁の光用）
    draw(ctx, w, h) {
        if (!this.active) return;
        const now = performance.now();
        const dt = Math.min(50, Math.max(0, now - this._last));
        this._last = now;
        let alive = false;

        ctx.save();
        for (const b of this.bands) {
            if (!b.on) continue;
            b.t += dt;
            if (b.t >= b.life) { b.on = false; continue; }
            alive = true;
            const k = b.t / b.life;
            ctx.fillStyle = b.color;
            if (b.kind === 1) {
                // 案 2 FILL: 段いっぱいを塗ったまま少し保ち、上下へにじみながら消える
                const hold = k < 0.3 ? 1 : 1 - (k - 0.3) / 0.7;
                const pad = b.h * 0.5 * k;
                ctx.globalAlpha = b.alpha * 0.35 * hold;
                ctx.fillRect(0, b.y - pad, w, b.h + pad * 2);
                ctx.globalAlpha = b.alpha * hold;
                ctx.fillRect(0, b.y, w, b.h);
                ctx.globalAlpha = Math.min(1, b.alpha * 1.1) * hold * (k < 0.3 ? 1 : 0.8);
                ctx.fillRect(0, b.y, w, 2);               // 段の上下の縁は明るく
                ctx.fillRect(0, b.y + b.h - 2, w, 2);
                continue;
            }
            // 段いっぱいに光ってから、中心の細い線へ縮みながら消える
            const hh = b.h * Math.max(0.08, (1 - k) * (1 - k));
            ctx.globalAlpha = b.alpha * (1 - k * k);
            ctx.fillRect(0, b.y + (b.h - hh) / 2, w, hh);
        }
        if (this.frame.on) {
            const fr = this.frame;
            fr.t += dt;
            if (fr.t >= fr.life) fr.on = false;
            else {
                alive = true;
                const k = fr.t / fr.life;
                ctx.globalAlpha = fr.alpha * (1 - k);
                ctx.strokeStyle = fr.color;
                const lw = (2 + 10 * (1 - k)) * fr.wide;
                ctx.lineWidth = lw;
                ctx.strokeRect(lw / 2, lw / 2, w - lw, h - lw);
            }
        }
        // 案 4 SPLIT: 段が中央で左右に割れて、両側へすべり出ながら細くなって消える
        for (const sp of this.splits) {
            if (!sp.on) continue;
            sp.t += dt;
            if (sp.t >= sp.life) { sp.on = false; continue; }
            alive = true;
            const k = sp.t / sp.life;
            const e = k * k;                              // 最初はゆっくり割れて、あとで加速して出ていく
            const hh = sp.h * (1 - 0.85 * k);
            const off = (w / 2) * e;
            ctx.globalAlpha = sp.alpha * (1 - k * 0.6);
            ctx.fillStyle = sp.color;
            ctx.fillRect(-off, sp.y + (sp.h - hh) / 2, w / 2, hh);
            ctx.fillRect(w / 2 + off, sp.y + (sp.h - hh) / 2, w / 2, hh);
        }
        // 案 3 BLOCKS: マスごとの四角が、中心から外へ順に膨らんで弾けて消える
        for (const c of this.cells) {
            if (!c.on) continue;
            c.t += dt;
            if (c.t >= c.delay + c.life) { c.on = false; continue; }
            alive = true;
            const cx = c.x + c.size / 2, cy = c.y + c.size / 2;
            ctx.fillStyle = c.color;
            if (c.t < c.delay) { // 順番を待つあいだは、そろった段として薄く光らせておく
                ctx.globalAlpha = 0.55;
                ctx.fillRect(c.x + 1, c.y + 1, c.size - 2, c.size - 2);
                continue;
            }
            const k = (c.t - c.delay) / c.life;
            const sc = k < 0.2 ? 1 + 0.35 * (k / 0.2) : 1.35 * (1 - (k - 0.2) / 0.8); // 一度ふくらんで縮む
            const sz = Math.max(0, (c.size - 2) * sc);
            ctx.globalAlpha = 0.9 * (1 - k * k);
            ctx.fillRect(cx - sz / 2, cy - sz / 2, sz, sz);
            ctx.globalAlpha = 1 - k;
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 2;
            ctx.strokeRect(cx - sz / 2 - 1, cy - sz / 2 - 1, sz + 2, sz + 2);
        }
        ctx.globalCompositeOperation = 'lighter';
        for (const l of this.lines) {
            if (!l.on) continue;
            l.t += dt;
            if (l.t >= l.delay + l.life) { l.on = false; continue; }
            alive = true;
            if (l.t < l.delay) continue;
            const k = (l.t - l.delay) / l.life;
            const e = 1 - (1 - k) * (1 - k) * (1 - k); // 速く走り出して止まる
            const half = (w / 2) * e;
            const a = 1 - k;
            ctx.fillStyle = l.color;
            ctx.globalAlpha = 0.35 * a;
            ctx.fillRect(w / 2 - half, l.y - l.width * 2, half * 2, l.width * 4);
            ctx.globalAlpha = a;
            ctx.fillRect(w / 2 - half, l.y - l.width / 2, half * 2, l.width);
        }
        // 案 1 LINE: 段の光の線と、その上を走る明るい頭
        for (const sw of this.sweeps) {
            if (!sw.on) continue;
            sw.t += dt;
            if (sw.t >= sw.delay + sw.life) { sw.on = false; continue; }
            alive = true;
            if (sw.t < sw.delay) continue;
            const k = (sw.t - sw.delay) / sw.life;
            ctx.fillStyle = sw.color;
            if (sw.kind === 0) {
                const a = 1 - k * k;
                const tk = sw.thick * (1 + 0.6 * k);   // 線は消えながら少し太る
                ctx.globalAlpha = 0.3 * a; ctx.fillRect(0, sw.y - tk * 2.5, w, tk * 5);
                ctx.globalAlpha = a;       ctx.fillRect(0, sw.y - tk / 2, w, tk);
            } else {
                const e = 1 - (1 - k) * (1 - k);
                const len = w * 0.28;
                const x = sw.dir > 0 ? -len + (w + len) * e : w - (w + len) * e;
                ctx.globalAlpha = 0.9 * (1 - k * 0.6);
                ctx.fillRect(x, sw.y - sw.thick * 1.2, len, sw.thick * 2.4);
                ctx.globalAlpha = 0.35 * (1 - k * 0.6);
                ctx.fillRect(x - len * 0.2, sw.y - sw.thick * 3.5, len * 1.4, sw.thick * 7);
            }
        }
        for (const o of this.rings) {
            if (!o.on) continue;
            o.t += dt;
            if (o.t >= o.life) { o.on = false; continue; }
            alive = true;
            const k = o.t / o.life;
            ctx.globalAlpha = 0.9 * (1 - k);
            ctx.strokeStyle = o.color;
            ctx.lineWidth = o.width * (1 - k * 0.6);
            ctx.beginPath();
            ctx.arc(o.x, o.y, o.r0 + (o.r1 - o.r0) * (1 - (1 - k) * (1 - k)), 0, Math.PI * 2);
            ctx.stroke();
        }
        const sec = dt / 1000;
        for (const s of this.sparks) {
            if (!s.on) continue;
            s.t += dt;
            if (s.t >= s.life) { s.on = false; continue; }
            alive = true;
            s.vy += s.g * sec;
            s.x += s.vx * sec;
            s.y += s.vy * sec;
            const k = s.t / s.life;
            const sz = s.size * (1 - k * 0.5);
            ctx.globalAlpha = 1 - k;
            ctx.fillStyle = s.color;
            ctx.fillRect(s.x - sz / 2, s.y - sz / 2, sz, sz);
        }
        ctx.restore();
        this.active = alive;
    }

    // ─── テト: そろった段（rows: [{ y, types: [種類×10] }]）。lines・tSpin・pc で強さと色を変える（粒は使わない）───
    //   LOW : 段が光って細い線に縮む
    //   HIGH: ＋段の中心から左右へ光の線が走る。PERFECT CLEAR は縁が光る（盤面全体を光らせる演出はしない）
    tetClear(rows, lines, tSpin, pc, bs, w) {
        const style = ClearFx.style();
        if (style !== 0) { this._tetClearAlt(style, rows, lines, tSpin, pc, bs, w); return; }
        const high = ClearFx.level() === 'high';
        const tspin = tSpin === 'tspin';
        const mini = tSpin === 'mini';
        // 色: T-Spin は紫・4 段は水色がかった白・ほかは白
        const color = tspin ? '#d79bff' : (mini ? '#c9a4ff' : (lines >= 4 ? '#bff4ff' : '#ffffff'));
        const bandAlpha = Math.min(0.95, 0.45 + 0.12 * lines + (tspin ? 0.15 : 0));
        const life = 220 + 40 * lines + (tspin ? 60 : 0);
        for (const r of rows) {
            this.band(r.y * bs, bs, color, bandAlpha, life);
            if (high) {
                this.line(r.y * bs + bs / 2, color, 300 + 40 * lines, Math.max(2, bs * (lines >= 4 || tspin ? 0.16 : 0.1)), life * 0.35);
            }
        }
        // PERFECT CLEAR: 盤面の縁が金色に光る（盤面全体は光らせない＝見にくくなるため）
        if (pc) this.edge('#ffd76a', high ? 900 : 600, high ? 0.85 : 0.6, 1);
    }


    // ─── テトの別案（開発用。currentDisplay.clearEffectStyle = 1〜4。どれも消えた段そのものに出す・粒と盤面全体の光は使わない）───
    //   1 LINE  : 線だけ。段の中心に光の線が残り、明るい頭が左右に走る（塗らない）
    //   2 FILL  : 段全体を塗る。塗ったまま少し保ち、上下ににじみながら消える
    //   3 BLOCKS: マスごとの四角。中心から外へ順に、ふくらんで弾けて消える
    //   4 SPLIT : 段が中央で左右に割れ、両側へすべり出て消える
    //   LOW より HIGH は長く・強く（走る頭が増える・にじみが大きい・弾ける四角が大きい・継ぎ目の光）。段数・T-Spin でさらに強く
    _tetClearAlt(style, rows, lines, tSpin, pc, bs, w) {
        const high = ClearFx.level() === 'high';
        const tspin = tSpin === 'tspin', mini = tSpin === 'mini';
        const big = lines >= 4 || tspin;
        const color = tspin ? '#d79bff' : (mini ? '#c9a4ff' : (lines >= 4 ? '#bff4ff' : '#ffffff'));
        const alpha = Math.min(0.95, 0.45 + 0.12 * lines + (tspin ? 0.15 : 0));
        const life = 220 + 40 * lines + (tspin ? 60 : 0);
        const cols = Math.round(w / bs);
        for (const r of rows) {
            const y = r.y * bs;
            if (style === 1) {
                const sw = this._put(this.sweeps);
                sw.on = true; sw.kind = 0; sw.y = y + bs / 2; sw.t = 0; sw.delay = 0; sw.life = life + 150; sw.color = color;
                sw.thick = Math.max(3, bs * (big ? 0.2 : 0.14));
                for (let d = -1; d <= 1; d += 2) {
                    if (!high && d > 0) break; // LOW は片側から 1 本・HIGH は両側から
                    const h = this._put(this.sweeps);
                    h.on = true; h.kind = 1; h.y = y + bs / 2; h.t = 0; h.delay = 0; h.life = 260 + 30 * lines; h.dir = d; h.color = color;
                    h.thick = Math.max(2, bs * (big ? 0.12 : 0.08));
                }
            } else if (style === 2) {
                this.band(y, bs, color, Math.min(0.95, alpha + 0.05), life + (high ? 180 : 80), 1);
                if (high) this.line(y + bs / 2, color, 300 + 40 * lines, Math.max(2, bs * (big ? 0.16 : 0.1)), life * 0.35);
            } else if (style === 3) {
                const mid = (cols - 1) / 2;
                for (let c = 0; c < cols; c++) {
                    const q = this._put(this.cells);
                    q.on = true; q.x = c * bs; q.y = y; q.size = bs; q.color = color; q.t = 0;
                    q.delay = Math.abs(c - mid) * (high ? 26 : 18);          // 中心から外へ
                    q.life = (high ? 300 : 220) + 25 * lines + (tspin ? 40 : 0);
                }
            } else {
                const sp = this._put(this.splits);
                sp.on = true; sp.y = y; sp.h = bs; sp.color = color; sp.t = 0; sp.alpha = alpha;
                sp.life = life + (high ? 120 : 20);
                if (high) { // 継ぎ目に走る光の線（案 0 の HIGH と同じ線）
                    this.line(y + bs / 2, color, 260 + 40 * lines, Math.max(2, bs * (big ? 0.16 : 0.1)), 0);
                }
            }
        }
        // PERFECT CLEAR: 盤面の縁が金色に光る（案 0 と同じ。盤面全体は光らせない）
        if (pc) this.edge('#ffd76a', high ? 900 : 600, high ? 0.85 : 0.6, 1);
        this._wake();
    }

    // ─── ぷよ: 消えたぷよ（cells: [{ x, y, color }] を px で）。chain で強さを変える ───
    puyoErase(cells, chain, cs, w, h) {
        const high = ClearFx.level() === 'high';
        const boost = Math.min(10, Math.max(0, chain - 1));
        for (const p of cells) {
            const ojama = p.color === 6;
            const c = CLEAR_FX_PUYO_COLORS[p.color - 1] || '#fff';
            const cx = p.x + cs / 2, cy = p.y + cs / 2;
            const n = ojama ? (high ? 2 : 1) : (high ? 6 + Math.ceil(boost * 0.8) : 3 + Math.floor(boost / 3));
            this.spark(p.x + cs * 0.2, p.y + cs * 0.2, cs * 0.6, cs * 0.6, c, n,
                cs * (high ? 6 + boost * 0.4 : 4.5), high ? 520 : 400, cs * (ojama ? 0.14 : 0.2), cs * 12);
            if (!ojama) this.ring(cx, cy, cs * 0.2, cs * (high ? 0.85 + boost * 0.03 : 0.65), c, high ? 360 : 260, high ? 4 : 3);
        }
    }
}
