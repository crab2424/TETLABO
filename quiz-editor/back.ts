// ─────────────────────────────────────────────
// back.ts
// BACK（逆順作成）の計算: 盤面からミノ・ペアを「抜いて」手順を手前へ 1 手伸ばす。画面は back-mode.ts
//   1 手戻す ＝ 初期盤面から抜く ＋ NEXT の先頭に足す ＋ 手順の先頭に足す（後ろの手順はそのまま成り立つ）
// 盤面（board）は「置いた直後・消える前」の形: TET は消えた段を揃った段として、PUYO は消えたぷよを足してから抜く
// 設計: source_assets/memory/mode/quiz-editor/tetlabo-quiz-editor-reverse.md §3
// ─────────────────────────────────────────────
import { type Cond, type EditorDoc, type Pair, PUYO_COLS, PUYO_OJAMA, TET_COLS, TET_ROWS } from './model.ts';
import { type Piece, type Step, cellsOf, describeResult, gridFromField, isGrounded, simulate } from './tet-sim.ts';
import { type PuyoStep, describePuyoResult, findErasable, isDead, limitY, resolveChains, simulatePuyo } from './puyo-sim.ts';
import { boardFromField as tetBoard, tetPlacements } from './search-tet.ts';
import { boardFromField as puyoBoard, puyoPlacements } from './search-puyo.ts';

export interface Pull {
    cells: [number, number][];      // 抜くマス（[行 index, 列]）
    error: string | null;           // 抜けない理由
    floating: boolean;              // 下に支えが無い（TET）
    unreachable: boolean;           // ゲームの操作では届かない
    result: string;                 // この手の結果（「T-SPIN DOUBLE」「3連鎖 …点」）
    changed: number;                // 結果が変わる後ろの手（今の手順での番号・1始まり。無ければ 0）
    next: { field: number[][]; next: number[]; pairs: Pair[]; steps: (Step | PuyoStep)[] } | null;   // 抜いた後の問題
}

const blank = (cells: [number, number][], error: string | null): Pull =>
    ({ cells, error, floating: false, unreachable: false, result: '', changed: 0, next: null });

/** クリア条件を満たさない条件（途中でクリア扱いになって後ろの手がエラーになるのを避けて、置き方だけを比べる） */
const NEVER: Cond = { type: 'score', value: Infinity, countCondition: '', countValue: 1, description: '', descriptionAuto: false };

/** 置いた直後の盤面 → 消えた後の盤面。count = 消えた段数（PUYO は連鎖数） */
export function settle(rule: EditorDoc['rule'], board: number[][]): { field: number[][]; count: number } {
    if (rule === 'puyo') {
        const g = board.map(r => r.slice());
        return { count: resolveChains(g).links.length, field: g };
    }
    const rest = board.filter(r => r.some(v => v === 0)).map(r => r.slice());
    const count = board.length - rest.length;
    return { field: [...Array.from({ length: count }, () => new Array(TET_COLS).fill(0)), ...rest], count };
}

/** 後ろの手の結果が変わるか（変わる最初の手。1始まり） */
function changedStep(before: { error: string | null }[], after: { error: string | null }[], sig: (r: never) => unknown): number {
    for (let i = 0; i < before.length; i++) {
        if (before[i].error) return 0;   // 前から合っていない
        const a = after[i + 1];
        if (a.error || JSON.stringify(sig(a as never)) !== JSON.stringify(sig(before[i] as never))) return i + 1;
    }
    return 0;
}

export function pullTet(doc: EditorDoc, board: number[][], p: Piece): Pull {
    const cells = cellsOf(p).map(([x, y]) => [y, x] as [number, number]);
    if (cells.some(([r, c]) => r < 0 || r >= TET_ROWS || c < 0 || c >= TET_COLS)) return blank(cells, '盤面からはみ出しています');
    if (cells.some(([r, c]) => board[r][c] === 0)) return blank(cells, '4マスとも埋まっている所に合わせます');
    const field = board.map(r => r.slice());
    for (const [r, c] of cells) field[r][c] = 0;
    if (field.some(r => r.every(v => v !== 0))) return blank(cells, '揃った段が残ります（消える段すべてに通す）');

    const grid = gridFromField(field);
    const key = (q: Piece) => cellsOf(q).map(([x, y]) => y * 16 + x).sort((a, b) => a - b).join();
    const want = key(p);
    // 届く置き方。同じマスでも最後の操作で T-Spin かどうかが変わるので、T-Spin になる方を採る
    const rank = { tspin: 2, mini: 1, none: 0 };
    const hit = tetPlacements(tetBoard(field), p.type).filter(q => key(q) === want)
        .sort((a, b) => rank[b.spin ?? 'none'] - rank[a.spin ?? 'none'])[0];
    const step: Step = hit
        ? { piece: p.type, rot: hit.rot, x: hit.x, y: hit.y, hold: false, ...(hit.flag ? { lastRot: true } : {}), ...(hit.flag === 2 ? { kick5: true } : {}) }
        : { piece: p.type, rot: p.rot, x: p.x, y: p.y, hold: false, estimated: true, ...(p.type === 2 ? { lastRot: true } : {}) };
    const steps = doc.steps as Step[];
    const next = { field, next: [p.type, ...(steps.length ? doc.next : [])], pairs: doc.pairs, steps: [step, ...steps] };
    const before = simulate({ ...doc, cond: NEVER }, steps), after = simulate({ ...doc, ...next, cond: NEVER }, next.steps);
    if (after.results[0].error) return blank(cells, after.results[0].error);
    return {
        cells, error: null, floating: !isGrounded(grid, p), unreachable: !hit, result: describeResult(after.results[0]), next,
        changed: changedStep(before.results, after.results, (r: { lines: number; tspin: string | null; pc: boolean }) => [r.lines, r.tspin, r.pc]),
    };
}

const DC = [0, 1, 0, -1];
/** PUYO: 軸の列 x と向き rot（0=子が上 1=右 2=下 3=左）で、列の一番上にある 2 個を抜く。色は盤面のぷよで決まる */
export function pullPuyo(doc: EditorDoc, board: number[][], x: number, rot: number): Pull {
    const cc = x + DC[rot];
    if (cc < 0 || cc >= PUYO_COLS) return blank([], '盤面からはみ出しています');
    const top = (c: number) => { let r = 0; while (r < board.length && board[r][c] === 0) r++; return r; };
    // [軸, 子]。縦向きは同じ列の上から 2 個（rot=0 は軸が下・rot=2 は子が下）
    const cells: [number, number][] = [[top(x) + (rot === 0 ? 1 : 0), x], [top(cc) + (rot === 2 ? 1 : 0), cc]];
    const shown = cells.filter(([r]) => r < board.length);
    const colors = cells.map(([r, c]) => board[r]?.[c] ?? 0);
    if (colors.some(v => v === 0)) return blank(shown, '抜くぷよが足りません');
    if (colors.includes(PUYO_OJAMA)) return blank(shown, 'おじゃまは抜けません');
    const field = board.map(r => r.slice());
    for (const [r, c] of cells) field[r][c] = 0;
    if (findErasable(field).groups.length) return blank(shown, '抜いた後にも4個以上のつながりが残ります');
    if (isDead(field)) return blank(shown, '3列目の最上段が埋まっているため、手前の盤面で窒息します');

    const pair = colors as Pair;
    const same = (q: { board: ArrayLike<number> }) => board.every((row, r) => row.every((v, c) => q.board[r * PUYO_COLS + c] === v));
    const hits = puyoPlacements(puyoBoard(field), pair).filter(same);
    const hit = hits.find(q => q.step.x === x && q.step.rot === rot) ?? hits[0];
    const step: PuyoStep = hit ? { x: hit.step.x, y: hit.step.y, rot: hit.step.rot } : { x, y: limitY(field, x, -4, rot), rot, free: true };
    const steps = doc.steps as PuyoStep[];
    const next = { field, next: doc.next, pairs: [pair, ...(steps.length ? doc.pairs : [])], steps: [step, ...steps] };
    const before = simulatePuyo({ ...doc, cond: NEVER }, steps), after = simulatePuyo({ ...doc, ...next, cond: NEVER }, next.steps);
    if (after.results[0].error) return blank(shown, after.results[0].error);
    return {
        cells, error: null, floating: false, unreachable: !hit, result: describePuyoResult(after.results[0]), next,
        changed: changedStep(before.results, after.results, (r: { chain: number; allClear: boolean; dead: boolean }) => [r.chain, r.allClear, r.dead]),
    };
}
