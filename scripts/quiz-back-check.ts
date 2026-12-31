// クイズエディタ BACK（逆順作成）・LIFT・INS の計算の確認。
//   node --experimental-strip-types --no-warnings scripts/quiz-back-check.ts
// 乱数の盤面から逆順に手を抜いていき、できた問題を最初から再生して、全部の手の盤面が抜いた時の盤面と同じかを見る
import { newDoc, insertCells, insertFullRow, liftField, slideField, type EditorDoc } from '../quiz-editor/model.ts';
import { pullPuyo, pullTet, settle } from '../quiz-editor/back.ts';
import { simulate, visibleField, type Step } from '../quiz-editor/tet-sim.ts';
import { simulatePuyo, type PuyoStep } from '../quiz-editor/puyo-sim.ts';

let seed = 20261231;
const rnd = (n: number) => {
    seed = (seed + 0x6D2B79F5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296 * n) | 0;
};
let failures = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { failures++; if (failures < 20) console.log('  ✗ ' + msg); } };
const occ = (f: number[][]) => f.map(r => r.map(v => (v ? 1 : 0)).join('')).join('/');
const str = (f: number[][]) => JSON.stringify(f);
const never = (d: EditorDoc) => { d.cond = { ...d.cond, type: 'score', value: Infinity }; return d; };
const count = (f: number[][]) => f.flat().filter(v => v).sort().join('');

// ─── TET ───
{
    let pulls = 0, lines = 0, spins = 0, reach = 0;
    for (let g = 0; g < 300; g++) {
        const d = never(newDoc('tet'));
        for (let r = 20 - rnd(4); r < 20; r++) { d.field[r].fill(8); d.field[r][rnd(10)] = 0; }
        const want = [occ(d.field)];
        for (let k = 0; k < 6; k++) {
            for (let t = 0; t < 500; t++) {
                let b = d.field;
                for (let i = rnd(4); i > 0; i--) b = insertFullRow(b, 14 + rnd(6))?.field ?? b;
                const p = pullTet(d, b, { type: rnd(7), rot: rnd(4), x: rnd(11) - 2, y: rnd(8) + 10 });
                if (p.error || p.floating) continue;
                check(occ(settle('tet', b).field) === want[0], 'TET 消えた後が次の盤面と違う');
                check(p.changed === 0, 'TET 後ろの手が変わった');
                Object.assign(d, p.next);
                want.unshift(occ(d.field));
                pulls++; if (p.result) lines++; if (p.result.includes('T-SPIN')) spins++; if (!p.unreachable) reach++;
                break;
            }
        }
        const s = simulate(d, d.steps as Step[]);
        check(!s.firstError && s.grids.every((x, i) => occ(visibleField(x)) === want[i]), 'TET 再生した盤面が違う');
        check(d.next.length === d.steps.length, 'TET NEXT の数');
    }
    console.log('TET', { pulls, lines, spins, reach });
}
// ─── PUYO（途中の手にも連鎖を差し込む） ───
{
    let pulls = 0, chains = 0, reach = 0;
    for (let g = 0; g < 400; g++) {
        const d = never(newDoc('puyo'));
        for (let c = 0; c < 6; c++) for (let i = rnd(5); i > 0; i--) { let r = 16; while (d.field[r][c]) r--; d.field[r][c] = 1 + rnd(5); }
        d.field = settle('puyo', d.field).field;
        const want = [str(d.field)];
        for (let k = 0; k < 5; k++) {
            for (let t = 0; t < 300; t++) {
                let b = d.field;
                if (t % 2 === 0) {
                    const r = 12 + rnd(5), c = rnd(3), col = 1 + rnd(5);
                    b = insertCells(b, new Set([0, 1, 2, 3].map(i => `${r},${c + i}`)), col, 3) ?? b;
                    if (str(settle('puyo', b).field) !== str(d.field)) continue;
                }
                const p = pullPuyo(d, b, rnd(6), rnd(4));
                if (p.error) continue;
                check(p.changed === 0, 'PUYO 後ろの手が変わった');
                Object.assign(d, p.next);
                want.unshift(str(d.field));
                pulls++; if (p.result) chains++; if (!p.unreachable) reach++;
                break;
            }
        }
        const s = simulatePuyo(d, d.steps as PuyoStep[]);
        check(!s.firstError && s.grids.every((x, i) => str(x) === want[i]), 'PUYO 再生した盤面が違う');
    }
    console.log('PUYO', { pulls, chains, reach });
}
// ─── LIFT ・ INS ───
for (let i = 0; i < 50000; i++) {
    const puyo = i % 2 === 1, R = puyo ? 17 : 20, C = puyo ? 6 : 10, top = puyo ? 3 : 0, h = rnd(R - top + 1);
    const f = Array.from({ length: R }, (_, r) => Array.from({ length: C }, () => (r >= R - h && rnd(4) ? 1 + rnd(5) : 0)));
    const unit = rnd(2) ? 'row' : 'col', r = top + rnd(R - top), c = rnd(C), n = rnd(9) - 4;
    const a = liftField(f, unit, r, c, n, top), b = slideField(f, unit, r, c, n);
    check(count(a.field) === count(f) && count(b.field) === count(f), 'LIFT でブロックの数が変わった');
    if (a.moved) check(str(liftField(a.field, unit, r - a.moved, c, -a.moved, top).field) === str(f), 'LIFT が戻らない');
    check(str(slideField(b.field, unit, r, unit === 'col' ? c + b.moved : c, -b.moved).field) === str(f), '横の移動が戻らない');
    const marks = new Set(Array.from({ length: 1 + rnd(4) }, () => `${top + rnd(R - top)},${c}`));
    const ins = insertCells(f, marks, 5, top);
    if (ins) check(ins.flat().filter(v => v).length === f.flat().filter(v => v).length + marks.size, 'INS の個数');
}
{   // 縦 4 個の差し込み → 同じ 4 マスを取り除くと元に戻る
    const f = newDoc('puyo').field;
    [1, 2, 3].forEach((v, i) => { f[16 - i][0] = v; });
    const m = new Set(['15,0', '14,0', '13,0', '12,0']);
    const g = insertCells(f, m, 4, 3)!;
    check([16, 15, 14, 13, 12, 11, 10].map(r => g[r][0]).join('') === '1444423', 'INS の並び');
    check(str(insertCells(g, m, 0, 3)!) === str(f), 'INS の取り除き');
}
console.log(failures ? `NG ${failures}` : 'OK');
process.exit(failures ? 1 : 0);
