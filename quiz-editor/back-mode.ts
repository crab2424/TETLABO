// ─────────────────────────────────────────────
// back-mode.ts
// BACK モード（逆順作成）の操作。盤面からミノ・ペアを抜いて、手順を手前へ伸ばす。計算は back.ts
// 「手に持っている物」で操作が決まる: ミノ（PUYO は「抜く」）なら抜く、色なら塗る。塗る・持ち上げる処理は main.ts
// 設計: source_assets/memory/mode/quiz-editor/tetlabo-quiz-editor-reverse.md §3
// ─────────────────────────────────────────────
import { type AnyStep, type EditorDoc, MINO_LETTERS, PUYO_COLS, TET_COLS, TET_ROWS } from './model.ts';
import { type Piece, cellsOf, shapeOf, simulate, visibleField, type Step } from './tet-sim.ts';
import { simulatePuyo, type PuyoStep } from './puyo-sim.ts';
import { type Pull, pullPuyo, pullTet, settle } from './back.ts';
import { sameBoard } from './place.ts';
import { ask } from './ask.ts';

export interface BackCtx {
    doc(): EditorDoc;
    board(): number[][];                 // 作業中の盤面
    commit(mutate: () => void): void;    // 手順を切り詰めない変更
    setCursor(r: number, c: number): void;
    strict(): boolean;
    holdEmpty(): void;                   // 塗る色を 0（空）にする
    renderAll(): void;
    renderField(): void;
    status(msg: string): void;
    notice(msg: string): void;           // UNDO 付きのお知らせ
}

export class BackMode {
    held: 'pull' | 'paint' = 'pull';
    /** TET: 抜くミノ（盤面のどこへでも動かせる） */
    piece: Piece = { type: 2, rot: 0, x: 3, y: TET_ROWS - 3 };
    /** PUYO: 軸の列と向き */
    pair = { x: 2, rot: 0 };
    private rule = '';
    private cache: { key: string; pull: Pull } | null = null;
    private ctx: BackCtx;
    constructor(ctx: BackCtx) { this.ctx = ctx; }

    private get tet(): boolean { return this.ctx.doc().rule === 'tet'; }

    /** 今の位置で抜けるか（入力が変わった時だけ計算し直す） */
    pull(): Pull {
        const d = this.ctx.doc(), b = this.ctx.board();
        const key = JSON.stringify([d.rule, b, d.field, d.next, d.pairs, d.steps, d.allowHold, this.tet ? this.piece : this.pair]);
        if (this.cache?.key !== key) {
            this.cache = { key, pull: this.tet ? pullTet(d, b, this.piece) : pullPuyo(d, b, this.pair.x, this.pair.rot) };
        }
        return this.cache.pull;
    }

    /** STRICT で抜けない理由も含めた、抜けない理由（抜けるなら null） */
    private blocked(p: Pull): string | null {
        if (p.error) return p.error;
        if (!this.ctx.strict()) return null;
        return p.floating ? 'STRICT: 下に支えがありません' : p.unreachable ? 'STRICT: ゲームの操作では届かない位置です' : null;
    }

    /** モードに入った時: 積まれている一番上あたりにミノを出す */
    enter() {
        if (this.tet) this.held = 'pull';
        else if (this.rule !== 'puyo') { this.held = 'paint'; this.ctx.holdEmpty(); }   // ぷよの最初は 0（空）。次からは前に持っていた物のまま
        this.rule = this.ctx.doc().rule;
        const top = this.ctx.board().findIndex(r => r.some(v => v !== 0));
        if (this.tet) this.place({ ...this.piece, y: Math.min(TET_ROWS - 3, (top < 0 ? TET_ROWS : top) - 1) });
    }

    // ─── 操作 ───
    /** 盤面の中へ押し戻して置く */
    private place(p: Piece) {
        const cs = cellsOf(p), xs = cs.map(c => c[0]), ys = cs.map(c => c[1]);
        const x = p.x + Math.max(0, -Math.min(...xs)) - Math.max(0, Math.max(...xs) - (TET_COLS - 1));
        const y = p.y + Math.max(0, -Math.min(...ys)) - Math.max(0, Math.max(...ys) - (TET_ROWS - 1));
        this.piece = { ...p, x, y };
    }
    /** LIFT・LINE の対象になるカーソルを、抜くミノの一番下の段（PUYO は軸の列の一番上）へ合わせる */
    private syncCursor() {
        if (this.tet) {
            const cs = cellsOf(this.piece);
            const r = Math.max(...cs.map(c => c[1]));
            this.ctx.setCursor(r, cs.find(c => c[1] === r)![0]);
        } else {
            const b = this.ctx.board(), top = b.findIndex(r => r[this.pair.x] !== 0);
            this.ctx.setCursor(top < 0 ? b.length - 1 : top, this.pair.x);
        }
    }
    move(dx: number, dy: number) {
        if (this.tet) this.place({ ...this.piece, x: this.piece.x + dx, y: this.piece.y + dy });
        else this.setPair(this.pair.x + dx, this.pair.rot);
        this.syncCursor();
        this.ctx.renderField();
    }
    private setPair(x: number, rot: number) {
        this.pair = { rot, x: Math.max(rot === 3 ? 1 : 0, Math.min(rot === 1 ? PUYO_COLS - 2 : PUYO_COLS - 1, x)) };
    }
    rotate(dir: 1 | -1) {
        if (this.tet) this.place({ ...this.piece, rot: (this.piece.rot + dir + 4) % 4 });
        else this.setPair(this.pair.x, (this.pair.rot + dir + 4) % 4);
        this.ctx.renderField();
    }
    /** ミノを持つ（TET）。同じミノをもう一度なら右回転 */
    take(type?: number) {
        if (this.held === 'pull' && type !== undefined && type === this.piece.type) { this.rotate(1); return; }
        this.held = 'pull';
        if (type !== undefined) this.place({ ...this.piece, type, rot: 0 });
        this.ctx.renderAll();
    }
    hover(r: number, c: number) {
        if (this.tet) {
            const sh = shapeOf(this.piece.type, this.piece.rot);
            const mid = (i: 0 | 1) => Math.round(sh.reduce((a, b) => a + b[i], 0) / 4 - 0.01);
            this.place({ ...this.piece, x: c - mid(0), y: r - mid(1) });
        } else this.setPair(c, this.pair.rot);
        this.ctx.setCursor(r, c);
        this.ctx.renderField();
    }

    /** 抜いて 1 手戻す */
    async apply() {
        const d = this.ctx.doc(), p = this.pull();
        const why = this.blocked(p);
        if (why || !p.next) { this.ctx.status(why ?? '抜けません'); return; }
        if (p.changed && !await ask(`この手を足すと、今の ${p.changed} 手目の結果が変わります（足したブロックの影響）。続けますか？（UNDO で戻せます）`)) return;
        if (this.ctx.doc() !== d) return;
        const next = p.next;
        const oldNext = d.steps.length ? 0 : (this.tet ? d.next : d.pairs).length;
        this.ctx.commit(() => {
            d.field = next.field; d.next = next.next; d.pairs = next.pairs; d.steps = next.steps as AnyStep[];
            delete d.back;
        });
        if (oldNext) this.ctx.notice(`元の NEXT（${oldNext} 個）を消し、抜いた物で作り直します`);
    }

    /** 最後に抜いた手（1 手目）を盤面へ戻す。作業中の盤面があれば、それを取り消す */
    putBack() {
        const d = this.ctx.doc();
        if (d.back) { this.ctx.commit(() => { delete d.back; }); this.ctx.status('作業中の盤面を取り消しました'); return; }
        if (!d.steps.length) { this.ctx.status('戻す手がありません'); return; }
        if (this.tet && (d.steps[0] as Step).hold) { this.ctx.status('1手目が HOLD を使う手なので戻せません（SOLVE の → INITIAL を使ってください）'); return; }
        const one = d.steps.slice(0, 1);
        const s = this.tet ? simulate(d, one as Step[]) : simulatePuyo(d, one as PuyoStep[]);
        if (s.firstError) { this.ctx.status('1手目にエラーがあるので戻せません'); return; }
        const field = this.tet ? visibleField(s.grids[1]) : s.grids[1].map(r => r.slice());
        this.ctx.commit(() => {
            d.field = field;
            if (this.tet) d.next = d.next.slice(1); else d.pairs = d.pairs.slice(1);
            d.steps = d.steps.slice(1);
        });
    }

    // ─── 表示 ───
    /** 盤面に重ねる枠（抜けるなら明るく、抜けないなら赤く） */
    frame(): { cells: [number, number][]; state: 'ok' | 'warn' | 'bad' } | null {
        if (this.held !== 'pull') return null;
        const p = this.pull();
        return { cells: p.cells, state: this.blocked(p) ? 'bad' : p.floating || p.unreachable || p.changed ? 'warn' : 'ok' };
    }

    /** TOOLS の説明（1 行ずつ。kind は .goal の色） */
    info(): { kind: 'ok' | 'warn' | 'err' | ''; text: string }[] {
        const d = this.ctx.doc(), b = this.ctx.board();
        const out: { kind: 'ok' | 'warn' | 'err' | ''; text: string }[] = [];
        if (this.held === 'pull') {
            const p = this.pull(), why = this.blocked(p);
            const name = this.tet ? MINO_LETTERS[this.piece.type] : 'ペア';
            if (why) out.push({ kind: 'err', text: `${name}: ${why}` });
            else {
                const notes = [p.floating ? '浮いています' : p.unreachable ? 'ゲームの操作では届きません' : '', p.changed ? `今の ${p.changed} 手目の結果が変わります` : ''].filter(Boolean);
                out.push({ kind: notes.length ? 'warn' : 'ok', text: `${name}: 抜けます${p.result ? `（${p.result}）` : ''}${notes.length ? ` — ${notes.join('・')}` : ''}` });
            }
        }
        const s = settle(d.rule, b);
        const what = s.count ? (this.tet ? `この手で ${s.count} 段消えます` : `この手で ${s.count} 連鎖します`) : '';
        if (d.steps.length) {
            const occ = (f: number[][]) => (this.tet ? f.map(r => r.map(v => (v ? 1 : 0))) : f);   // TET は色を問わない
            const same = sameBoard(occ(s.field), occ(d.field));
            if (what || !same) out.push({ kind: same ? 'ok' : 'warn', text: `${what || '盤面を変えています'} → 次の手の前の盤面${same ? 'と同じ' : 'と違います'}` });
        } else out.push({ kind: '', text: what || (b.some(r => r.some(v => v)) ? 'この盤面をゴールとして、最後の手から抜きます' : this.tet ? 'LINE +（U）で、最後に消える段を入れます' : '色を選んで、最後に消えるぷよを入れます') });
        const at = this.tet ? simulate(d, d.steps as Step[]).clearedAt : simulatePuyo(d, d.steps as PuyoStep[]).clearedAt;
        if (at && at < d.steps.length) out.push({ kind: 'warn', text: `${at} 手目で先にクリアします（GOAL を見直してください）` });
        return out;
    }
}
