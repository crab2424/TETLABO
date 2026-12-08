// ─────────────────────────────────────────────
// cpu/tet/cpu_zone.js — テト CPU の ZONE（VERSUS）: 発動の判断・探索へ渡す盤面の印
// 設計: source_assets/memory/mode/tet_zone/tetlabo-zone-versus-cpu-design.md §5・§6・§11・§17
// （発動中の手の速さは通常と同じ。§11.2 で待ちをやめた）
//
// ・各レベルの CPU（lv1〜lv7）は updateLoop の頭で CpuZone.tick(this, レベル) を呼ぶ。
//   発動の判断は探索の評価に混ぜず、ここ（手を選ぶ前の決まり）に書く。ZONE が無い試合では何もしない。
// ・探索（wasm）へ渡す盤面は実盤面のまま（ZONE 段はそろった段として底に入っている）。
//   発動中だけ先頭のバイトに印（100 + ZONE 段の数）を付け、探索側が「ZONE 段は消えない・
//   発動中の消去は下が上がる」と読む（C1。各 cpuN.cpp / lv7 engine）。
// ・火力の見込みは全部 attackOf（＝エンジンの zoneEndAttackChunks。火力表・マージンの倍率表・ATTACK BIAS）で出す。
//   ここには火力の数字を持たない。game/tet/zone.js の表を変えれば、発動の判断もそのまま付いてくる（§17）。
// ・盤面に触るのは game.cpuAction('zone') だけ（録画に残る。core/cpu_port.js）。
// ─────────────────────────────────────────────
const CpuZone = (() => {

    // 調整用の値（仮。設計 §6・§11.2）
    const CONFIG = {
        // 発動中の 1 手にかかる見込み（ms。見込み段数の計算用。レベルごと）。発動中も通常と同じ速さで打つので、
        // ふだんの 1 手の時間を入れる。lv7 は CPU 同士の記録の実測（約 2.8 手/秒）。ほかのレベルは目分量の仮の値
        moveMs: { 1: 2000, 2: 1500, 3: 700, 4: 550, 5: 450, 6: 380, 7: 360 },
        // ZONE で消せる段数の上限（v2.6.2 B。lv7 が一番強い並びを保つ。lv5 は 23 段以上を出さない＝22 まで）。
        // 探索が上限を超えて消す手を大きく減点する（cpu5.cpp g_zoneCap）。書いていないレベルは上限なし
        lineCap: { 5: 22 },
        // 発動中の通常火力の見込み（1 段あたり。REN・4 ラインをねらわない打ち方なので控えめ。仮）
        normalPerLine: 0.5,
        // 「攻め」で発動する見込み段数（満タンで撃つときの値。低いほど早く撃つ＝弱い。満タン前はメーターの割合ぶん）
        attackTarget: { 3: 6, 4: 6, 5: 10, 6: 10, 7: 10 },
        attackMaxHeight: 10,     // 「攻め」: これより高い盤面では撃たない
        attackMaxHoles: 1,       // 「攻め」: 穴がこれより多い盤面では撃たない
        attackMaxIncoming: 3,    // 「攻め」: 予告がこれより大きいときは撃たない
        finishMaxHeight: 12,     // 「とどめ」: 自分の高さの上限
        finishOppHeight: 15,     // 「とどめ」: 相手がこの高さ以上のとき
        lethalHeight: 19,        // 「守り」: 高さ＋予告がこれ以上なら着弾で死ぬとみなす
        counterDanger: 16,       // 「返し」: 高さ＋予告＋相手の見込み火力がこれ以上なら危ない
        counterLeadMs: 3000,     // 「返し」: 相手の終了より後にこれだけ自分の時間を残す（後出し）
        simpleDelayMs: 1500,     // lv1・lv2: 満タンになってから発動するまでの遅れ
        // ── 火力の表から決める判断（§17）──
        // 「攻め」は満タンのときだけ（false）。true にすると、メーター 1/4 あたりの見込み火力が満タンで撃つときの
        // attackMinEfficiency 倍以上なら満タン前でも撃つ。既定で切っている理由: 見込み段数は天井（19 段）で
        // 頭打ちになるので、ZONE TIME が長い設定では「小さく 4 回撃つほうが得」と出てしまい、1/4 で即撃ちになった
        // （実機で弱くなった。§18）。ためて撃つのがこのモードの本筋なので、既定は満タンまで待つ
        attackEarly: false,
        attackMinEfficiency: 1.2,
        // 「攻め」: マージンの次の段階がこの時間以内に来るなら、待つ得（倍率が上がるぶんの火力）と
        // 待つ損（待つ間に消してあふれるメーターぶんの火力）を比べる。0 にすると待たない
        marginWaitMaxMs: 32000,
        // 「とどめ」: 相手が ZONE で相殺してくる見込み（相手の見込み火力のこの割合。人は毎回は返せないので割り引く）
        oppCancelRate: 0.6,
        oppCancelPlain: 3,       // 「とどめ」: 相手が ZONE を使えないときの相殺の見込み（4 ライン 1 回ぶん程度）
        oppMoveMs: 700,          // 相手の発動中の 1 手の見込み（ms。相手の段数の見込み用）
        // ── ZONE BATTLE のフェーズ（設計 tetlabo-zone-battle-design.md §3.3・§13）──
        // フェーズが進むと 1/4 の長さが縮む（5 → 4 → 2.5 秒。メーターは割合のまま）。発動中に進んでも前の長さで
        // 数えるので、「もうすぐ進む」なら今の長さで撃つほうが段数が出る。
        phaseNearScore: 3000,    // SCORE: 両者の最大スコアがしきい値までこの点以内なら「もうすぐ」
        phaseNearMs: 8000,       // TIME: 次のフェーズの予約までこの時間以内なら「もうすぐ」
        phaseMinQ: 2,            // これより少ないメーターでは撃たない
        // 進んだ後に満タンまでためて撃つ見込みにかける割り引き（ためる間の時間・次のフェーズが近づくぶん）
        phaseFullDiscount: 0.75,
    };

    // レベルごとの決まり（設計 §5.3 の表）
    const RULES = {
        1: { simple: true },
        2: { simple: true },
        3: { attack: true, defend: true },
        4: { attack: true, defend: true },
        5: { attack: true, finish: true, defend: true, phase: true },
        6: { attack: true, finish: true, defend: true, phase: true },
        7: { attack: true, finish: true, defend: true, counter: true, phase: true },
    };

    // 発動中なら ZONE 段の数、していなければ -1
    function floor(game) {
        return (game && game.zoneActive) ? game.zoneLines : -1;
    }

    // 探索へ渡す 250 バイトの盤面（(y+5)*10+x）に発動中の印を付ける。
    // 先頭（x=0, y=-5）はふだん必ず空なので、ここを 100 + ZONE 段の数にする。発動していなければ何もしない
    function stampBoard(buf, game) {
        const z = floor(game);
        if (z >= 0) buf[0] = 100 + Math.min(25, z);
        return buf;
    }

    // 探索へ渡す天井（2026-12-08。lv4〜lv6 の setCeilingWasm）: [0]=ゲームの topLimit（ふつう -5・ZONE の試合は -20）、
    //   [1..15]=ゲームの y=-20〜-6 の各段のブロック（ビット x）。探索の盤面は 25 段で、枠の上 6 段目より上は最上段に
    //   たたんでいるので、そこを動けるかどうかはこの表で見る。天井がずれると、上へ逃げるキックの有無が変わって
    //   入らない場所へ入れると読む（録画 20261208-1456 の lv6 の L）
    function ceilingData(game) {
        const out = new Int32Array(16);
        out[0] = (game && typeof game.topLimit === 'number') ? game.topLimit : -5;
        const blocks = (game && game.field && game.field.blocks) || [];
        for (const b of blocks) {
            if (b.y >= -20 && b.y <= -6 && b.x >= 0 && b.x < 10) out[b.y + 21] |= 1 << b.x;
        }
        return out;
    }

    // 天井がふつう（y=-5）か。lv7・CLYS（40 段・25 段の列ビットボード）は高さだけを印で渡す
    function shortCeiling(game) {
        return !game || typeof game.topLimit !== 'number' || game.topLimit > -20;
    }

    // 発動中、時間切れまでに置ける見込みの手数（1 以上）。発動していなければ 0。
    // 探索へ渡して「この手数を使い切ったら ZONE が終わる」と読ませる（設計 §20）
    // §22: 切り捨て。1 手ぶんに足りない残りでは置き切れない（切り上げだと最後の 1 手を当てにして、
    //   消す手を後回しにしたまま時間切れになっていた）
    // ZONE で消せる段数の上限（0＝なし）
    function lineCap(level) {
        return CONFIG.lineCap[level] || 0;
    }

    function movesLeft(game, level) {
        if (!game || !game.zoneActive || !game.isVersusMode) return 0;
        return Math.max(1, Math.floor(game.zoneRemainingMs() / (CONFIG.moveMs[level] || 700)));
    }

    // 発動中の終了時の火力表（段数 0〜ZONE_TABLE_LEN-1 ごとの表のかたまりの合計。マージン倍率・ATTACK BIAS 込み）。
    // 探索（lv6 など）が「段を増やす価値」をこれで読む（設計 §22）。発動していなければ null。
    // 発動中にためた通常火力（pool）は入れない（探索が手ごとの火力として数えている）
    const ZONE_TABLE_LEN = 32;
    function zoneTable(game) {
        if (!game || !game.zoneActive || !game.isVersusMode || typeof zoneEndAttackChunks !== 'function') return null;
        const out = [];
        for (let L = 0; L < ZONE_TABLE_LEN; L++) {
            let sum = 0;
            for (const c of zoneEndAttackChunks(game.zoneCharge, L, 0, game._tetMarginStep, game.vsAttackMultiplier ?? 1.0)) sum += c;
            out.push(sum);
        }
        return out;
    }

    // 発動中にためた通常火力に終了時に掛かる倍率（ATTACK BIAS）の 100 倍。探索が通常火力を表と同じ物差しで数える用（設計 §23）
    function attackBias100(game) {
        return Math.round(((game && game.vsAttackMultiplier) ?? 1.0) * 100);
    }

    // 相手の盤面を探索へ渡すとき用: ZONE 段を除いて、その段数ぶん下げた「ふつうの盤面」のブロック（{x, y}）
    function plainBlocks(game) {
        const bs = (game && game.field && game.field.blocks) || [];
        if (!game || !game.zoneActive || !(game.zoneLines > 0)) return bs;
        const out = [];
        for (let i = 0; i < bs.length; i++) {
            if (!bs[i].zone) out.push({ x: bs[i].x, y: bs[i].y + game.zoneLines });
        }
        return out;
    }

    // 対戦の相手（テトの盤面だけ。garbage.js sendGarbage と同じ決め方）
    function opponent(game) {
        const opp = game.canvasPrefix === 'cpu' ? window._game : window._cpuGame;
        return (opp && opp !== game && typeof opp.zoneQuarters === 'function') ? opp : null;
    }

    // 盤面の高さ・穴・ブロック数・すぐ消せそうな段（8 マス以上埋まっている段）の数
    function boardStats(game) {
        const top = new Array(10).fill(20);
        const rowCount = {};
        const bs = game.field.blocks;
        let blocks = 0;
        for (let i = 0; i < bs.length; i++) {
            const b = bs[i];
            if (b.zone || b.x < 0 || b.x >= 10) continue;
            blocks++;
            if (b.y < top[b.x]) top[b.x] = b.y;
            rowCount[b.y] = (rowCount[b.y] || 0) + 1;
        }
        const floorY = 20 - (game.zoneActive ? game.zoneLines : 0);
        let height = 0, filled = 0, nearFull = 0;
        for (let x = 0; x < 10; x++) {
            const h = Math.max(0, floorY - top[x]);
            if (h > height) height = h;
            filled += h;
        }
        for (const y in rowCount) if (rowCount[y] >= 8) nearFull++;
        return { height, holes: Math.max(0, filled - blocks), blocks, nearFull };
    }

    function incoming(game) {
        let n = 0;
        for (const g of (game.garbageQueue || [])) if (!g.internal) n += g.amount;
        return n;
    }

    // 発動中に作れる見込みの段数: 置ける手数 ÷ 2.5（1 手 4 マス・1 段 10 マス）＋今ある分。天井で頭打ち
    function expectedLines(ms, level, st, moveMs) {
        const moves = ms / (moveMs || CONFIG.moveMs[level] || 700);
        const cap = 20 - 1 - Math.min(6, st.holes);
        return Math.max(0, Math.min(cap, Math.floor(moves / 2.5 + st.blocks / 10)));
    }

    // game が ZONE を lines 段で終えたときの見込み火力（エンジンの終了時と同じ式。設計 §11）。
    // 通常火力は「いままでにためた分（発動中だけ）＋これから増える段 × normalPerLine」で見込む
    // marginStep を渡すと、そのマージンの段階で終えたとして見込む（省略＝いまの段階）
    function attackOf(game, charge, lines, marginStep) {
        const have = game.zoneActive ? (game.zoneAtkPool || 0) : 0;
        const more = Math.max(0, lines - (game.zoneActive ? game.zoneLines : 0));
        const pool = have + Math.floor(more * CONFIG.normalPerLine);
        const step = (marginStep === undefined) ? game._tetMarginStep : marginStep;
        let n = 0;
        for (const c of zoneEndAttackChunks(charge, lines, pool, step, game.vsAttackMultiplier ?? 1.0)) n += c;
        return n;
    }

    // いまメーター q/4 で発動したときの見込み火力（marginStep 省略＝いまの段階）
    function attackIfFired(game, level, q, st, marginStep) {
        return attackOf(game, q, expectedLines(q * game.zoneQuarterMs, level, st), marginStep);
    }

    // 「攻め」を満タン前に撃ってよいか: 1/4 あたりの見込み火力が、満タンで撃つときの attackMinEfficiency 倍以上。
    // 火力表とマージンの倍率表から出すので、表が「ためるほど得」なら満タンまで待ち、そうでなければ早く撃つ
    function worthFiringAt(game, level, q, st) {
        if (q >= 4) return true;
        if (!CONFIG.attackEarly) return false;
        const now = attackIfFired(game, level, q, st) / q;
        const full = attackIfFired(game, level, 4, st) / 4;
        return now > 0 && now >= full * CONFIG.attackMinEfficiency;
    }

    // マージンの次の段階までの時間（ms）。もう上がらない・マージンなしは Infinity
    function nextMarginStepIn(game) {
        if (!game._vsMarginTimer || !(game._vsMarginTimerDuration > 0)) return Infinity;
        return Math.max(0, game._vsMarginTimerStart + game._vsMarginTimerDuration - game.clock.now());
    }

    // 「攻め」で、マージンの次の段階まで待つほうが得か。
    //   得 = 次の段階で撃ったときの見込み火力 − いま撃ったときの見込み火力
    //   損 = 待つ間に消す段のうちメーターに入らないぶん（満タン＋持ち越しの枠を超えるぶん）× メーター 1 段あたりの火力
    // 待つ間もふつうの攻撃は続くので、損はあふれるメーターだけで見る
    function shouldWaitForMargin(game, level, q, st, atkNow) {
        const wait = nextMarginStepIn(game);
        if (!(wait <= CONFIG.marginWaitMaxMs)) return false;
        const cur = game._tetMarginStep;
        const next = (cur === null || cur === undefined) ? 0 : cur + 1;
        const gain = attackIfFired(game, level, q, st, next) - atkNow;
        if (!(gain > 0)) return false;
        const perMeterLine = atkNow / (4 * game.zoneQuarterLines);
        const linesWhileWaiting = wait / (CONFIG.moveMs[level] || 700) / 2.5;
        const room = (4 - q) * game.zoneQuarterLines
            + Math.max(0, game.zoneQuarterLines - (game.zoneCarry || 0));
        return gain > Math.max(0, linesWhileWaiting - room) * perMeterLine;
    }

    // ZONE BATTLE: 次のフェーズがもうすぐ来るなら、その行（試合のフェーズの表 game.zonePhaseTable の次の行。
    // VS 設定の PHASE 01〜03 の値。tet/zone.js _zoneInit）。来ない・フェーズなしは null。
    //   SCORE: 両者のスコアの最大値がしきい値まで phaseNearScore 以内／TIME: 次の予約まで phaseNearMs 以内
    function phaseSoon(game) {
        const p = game.matchPhase;
        const table = game.zonePhaseTable;
        if (!p || !table || p >= table.length) return null;
        if (game.matchPhaseTrigger === 'time') {
            const h = game._zonePhaseTimers && game._zonePhaseTimers[p - 1];
            if (!h || typeof h.due !== 'number') return null;
            return (h.due - game.clock.now() <= CONFIG.phaseNearMs) ? table[p] : null;
        }
        const opp = opponent(game);
        const top = Math.max(game.score || 0, opp ? (opp.score || 0) : 0);
        return (table[p].score - top <= CONFIG.phaseNearScore) ? table[p] : null;
    }

    // 「フェーズ前」: いま撃つ見込み火力が、進んだ後の見込み（同じメーターで撃つ／満タンまでためて撃つ×割り引き）
    // 以上なら撃つ。マージンの次の段階が近いときは、進んだ後にマージンも上がった見込みとも比べる（どちらか得なら待つ）
    function shouldFireBeforePhase(game, level, q, st, atkNow) {
        const row = phaseSoon(game);
        if (!row || !(atkNow > 0)) return false;
        const linesAfter = (k) => expectedLines(k * row.quarterMs, level, st);
        let alt = Math.max(attackOf(game, q, linesAfter(q)),
            Math.floor(attackOf(game, 4, linesAfter(4)) * CONFIG.phaseFullDiscount));
        if (nextMarginStepIn(game) <= CONFIG.marginWaitMaxMs) {
            const cur = game._tetMarginStep;
            const next = (cur === null || cur === undefined) ? 0 : cur + 1;
            alt = Math.max(alt, attackOf(game, q, linesAfter(q), next));
        }
        return atkNow >= alt;
    }

    // 「とどめ」で、相手が相殺に使える見込み。相手が ZONE を使える（発動中も）なら、相手の見込み火力を
    // oppCancelRate で割り引いたもの。使えないなら oppCancelPlain
    function oppCancelOf(opp, os) {
        let zoneAtk = 0;
        if (opp.zoneActive) {
            const lines = opp.zoneLines + Math.floor(opp.zoneRemainingMs() / CONFIG.oppMoveMs / 2.5);
            zoneAtk = attackOf(opp, opp.zoneCharge, lines);
        } else {
            const oq = Math.min(4, opp.zoneQuarters());
            if (oq >= 1) zoneAtk = attackOf(opp, oq, expectedLines(oq * opp.zoneQuarterMs, 0, os, CONFIG.oppMoveMs));
        }
        return Math.max(CONFIG.oppCancelPlain, Math.floor(zoneAtk * CONFIG.oppCancelRate));
    }

    // 発動するか（設計 §5.3）。理由の名前を返す（しないなら null）
    function decide(cpu, level) {
        const g = cpu.game;
        const rule = RULES[level] || RULES[3];
        const q = Math.min(4, g.zoneQuarters());
        if (q < 1) { cpu._zoneFullAt = null; return null; }
        const now = g.clock.now();

        if (rule.simple) {
            // 満タンになったら、少し遅れて発動（判断なし）
            if (q < 4) { cpu._zoneFullAt = null; return null; }
            if (cpu._zoneFullAt == null) { cpu._zoneFullAt = now; return null; }
            return (now - cpu._zoneFullAt >= CONFIG.simpleDelayMs) ? 'full' : null;
        }

        const st = boardStats(g);
        const inc = incoming(g);
        const opp = opponent(g);
        const lethal = inc > 0 && st.height + inc >= CONFIG.lethalHeight;

        // 返し: 相手が発動中で、終了時の火力を受けたら危ない → 相手の残り時間が短くなってから発動する
        if (rule.counter && opp && opp.zoneActive) {
            const oppRem = opp.zoneRemainingMs();
            const oppLines = opp.zoneLines + Math.floor(oppRem / (CONFIG.moveMs[level] || 700) / 2.5);
            const threat = attackOf(opp, opp.zoneCharge, oppLines);
            if (st.height + inc + threat >= CONFIG.counterDanger && st.nearFull >= 1) {
                const mine = q * g.zoneQuarterMs;
                if (oppRem <= Math.max(1000, mine - CONFIG.counterLeadMs)) return 'counter';
                if (!lethal) return null; // まだ待つ（後出し）
            }
        }

        // 守り: 予告が着弾したら死ぬ。すぐ消せる段が無くても発動する（発動しなければ次の設置で着弾して負ける。
        // 発動中は着弾が止まるので、その間に 1 段でも消せば盤面が下がって生き延びる。設計 §13.2）
        if (rule.defend && lethal) return 'defend';

        // フェーズ前（ZONE BATTLE）: 攻めと同じく盤面がきれいなときだけ。満タン前でも、進んだ後より得なら撃つ
        if (rule.phase && q >= CONFIG.phaseMinQ && st.holes <= CONFIG.attackMaxHoles
            && st.height <= CONFIG.attackMaxHeight && inc <= CONFIG.attackMaxIncoming
            && shouldFireBeforePhase(g, level, q, st, attackIfFired(g, level, q, st))) return 'phase';

        // 攻め: 穴がない・低い・予告が小さい・見込み段数が目標以上。
        // 満タン前は「ためても得をしない」ときだけ（worthFiringAt）。マージンの次の段階が近くて得なら待つ
        if (rule.attack && st.holes <= CONFIG.attackMaxHoles && st.height <= CONFIG.attackMaxHeight
            && inc <= CONFIG.attackMaxIncoming
            && expectedLines(q * g.zoneQuarterMs, level, st) >= Math.ceil((CONFIG.attackTarget[level] || 10) * q / 4)
            && worthFiringAt(g, level, q, st)) {
            const atkNow = attackIfFired(g, level, q, st);
            if (atkNow > 0 && !shouldWaitForMargin(g, level, q, st, atkNow)) return 'attack';
        }

        // とどめ: 相手が高い。見込み段数の火力が、相手の天井までの余裕＋相手が相殺に使える量以上
        if (rule.finish && q >= 2 && opp && !lethal && st.holes <= CONFIG.attackMaxHoles
            && st.height <= CONFIG.finishMaxHeight) {
            const os = boardStats(opp);
            if (os.height >= CONFIG.finishOppHeight) {
                const atk = attackIfFired(g, level, q, st);
                if (atk >= (20 - os.height) + oppCancelOf(opp, os)) return 'finish';
            }
        }
        return null;
    }

    // 探索が「置ける手がない」を返したとき、その場で落とすまでの待ち（ms）。各レベルの handleWorkerResult から。
    // ふだんは今までどおり待つ。ZONE の発動中は待たない: 発動中は自由落下も固定もしないので、待つと ZONE の
    // 時間だけ減る。落として枠の上で固定（または次のミノが出せない）になれば ZONE が終わり、発動中に消した
    // 段数ぶん盤面が下がって続けられる（game/tet/zone.js _zoneRespawnAfterTopOut。設計 §13.2）
    function noMoveDelay(cpu, ms) {
        const g = cpu && cpu.game;
        return (g && g.zoneActive && g.isVersusMode) ? 0 : ms;
    }

    // 探索の結果が手を持たない（初手で出現できないと読んだ死に枝）とき用。ZONE の発動中だけ、その場で落とす。
    // 発動中は自由落下で固定されないので、何もしないと CPU が止まったままになる（設計 §14）
    function dropIfNoMove(cpu) {
        const g = cpu && cpu.game;
        if (!g || !g.zoneActive || !g.isVersusMode || cpu.isAutoPlay === false) return;
        const mino = cpu.currentMino;
        g.cpuSchedule(0, () => {
            if (cpu.isActive && g.mino === mino && !g.isPaused) g.cpuAction('hardDrop');
        });
    }

    // ── ZONE の終了で盤面が動いたときの考え直し（2026-11-26）──
    // VERSUS の時間切れは操作の途中でも ZONE を終える。ZONE 段が消えて残りが段数ぶん下がるが、操作中のミノは
    // その場に残る（game/tet/zone.js _endZone）。発動中の盤面で決めた手（置き場所・操作列）をそのまま続けると、
    // 下がった盤面の違う所へ落としてしまう（録画 20261126-0049: lv6 が T-Spin の穴へ T を運ぶ途中で 15 段下がり、
    // 消さずに置いて予告が着弾して負けた）。
    // 各レベルは探索を頼む（手を決める）ときに planMark で盤面の世代を覚え、結果を受けたとき・操作を 1 つ入れる前に
    // planStale で調べる。動いていたら決めた手を捨てて planDrop（次のフレームでいまのミノから考え直す）
    // 置いた回数（game._lockSerial。tet/board.js secureMino）も世代に入れる: 固定猶予・15 回の固定（tet/board.js _lockOp）で
    // 操作の途中に置かれたら、残りの手を次のミノに当てずに考え直す（自分のハードドロップは手の最後なので影響しない）
    function boardEpoch(game) {
        if (!game) return '';
        return (game.zoneActive ? 'z' + game.zoneStartAt : '') + '#' + (game._lockSerial || 0);
    }

    function planMark(cpu) {
        if (cpu) cpu._zonePlanEpoch = boardEpoch(cpu.game);
    }

    // 決めた手が、いまの盤面ではもう使えない（決めた後に ZONE が終わって盤面が下がった）
    function planStale(cpu) {
        const e = cpu && cpu._zonePlanEpoch;
        return e !== undefined && e !== null && e !== boardEpoch(cpu.game);
    }

    // 手の列を動かしている間のミノ（lv3〜lv7・CLYS の processActionQueue）。固定猶予・15 回の固定（tet/board.js _lockOp）で
    // 操作の途中に置かれると、次のミノの探索が planMark を書き換えるので planStale では気づけない。動かしているミノを
    // 覚えておき（execMark: 手の列の始めと操作を 1 つ入れるたび。ホールドで替わった分も）、知らない間に替わっていたら捨てる
    function execMark(cpu) {
        if (cpu && cpu.game) cpu._execMino = cpu.game.mino || null;
    }
    function execLost(cpu) {
        const m = cpu && cpu._execMino;
        if (!m || !cpu.game || cpu.game.mino === m) return false;
        cpu._execMino = null;
        return true;
    }

    // 決めた手を捨てる。各レベルの updateLoop が次のフレームで、いまのミノ（向き・位置はそのまま）について探索を頼み直す。
    // 操作列・重力など各レベルの持ち物は呼び出し側で戻す
    function planDrop(cpu) {
        cpu._zonePlanEpoch = null;
        cpu.currentMino = null;
    }

    // ゲームの動き（移動・ソフトドロップ・回転はキック込み）で、いまのミノを探索の置き場所（id・rot・x・y の 4 マス）へ
    // 運ぶ操作列を幅優先で探す（lv4〜lv6 の操作列の最後の手段）。T-Spin の手は最後の操作が回転のものだけを答えにする。
    // 見つからなければ null。ミノと関係するフラグは元に戻す。
    // 探索は出現位置から読んだ path を返すので、ミノが出現位置にいないとき（上の考え直しで、回したり動かしたりした後の
    // ミノから置き直す）は path をなぞっても着かない。ここで実際の位置から運び方を探す（lv6 は §23 の天井近くのキックにも使う）
    function gamePath(cpu, best) {
        const g = cpu.game, m = g && g.mino;
        if (!m || best.id === undefined || best.id === null || m.type !== best.id) return null;
        const t = new Mino(best.id);
        for (let i = 0; i < best.rot; i++) t.rotate();
        const want = t.blocks.map(b => (b.x + best.x) + ',' + (b.y + best.y)).sort().join(' ');
        const needSpin = best.tSpinType > 0 || best.isTSpin === true; // lv4 は isTSpin
        const shapes = [];
        for (let r = 0; r < 4; r++) {
            const u = new Mino(best.id);
            for (let i = 0; i < r; i++) u.rotate();
            shapes.push(u.blocks);
        }
        const saved = {
            x: m.x, y: m.y, rotation: m.rotation, blocks: m.blocks.map(b => new Block(b.x, b.y, b.type)),
            score: g.score, lowestY: g.lowestY,
            lastActionWasRotation: g.lastActionWasRotation, lastRotUsedPoint5: g.lastRotUsedPoint5,
        };
        const put = (st) => { m.x = st.x; m.y = st.y; m.rotation = st.r; m.blocks = shapes[st.r].map(b => new Block(b.x, b.y, b.type)); };
        const start = { x: m.x, y: m.y, r: m.rotation & 3, spin: 0, prev: null, op: null };
        const keyOf = (st) => st.x + ',' + st.y + ',' + st.r + ',' + st.spin;
        const seen = new Set([keyOf(start)]);
        const q = [start];
        let goal = null;
        try {
            // 回さずに真下へ落とすだけで着く（いまの位置がもう置き場所の真上）
            put(start);
            {
                let y = m.y;
                while (g.valid(0, y - m.y + 1)) y++;
                const oy = m.y; m.y = y;
                const here = m.blocks.map(b => (b.x + m.x) + ',' + (b.y + m.y)).sort().join(' ');
                m.y = oy;
                if (here === want && !needSpin) goal = start;
            }
            for (let qi = 0; qi < q.length && qi < 6000 && !goal; qi++) {
                const cur = q[qi];
                for (const op of ['moveLeft', 'moveRight', 'softDrop', 'rotateCW', 'rotateCCW']) {
                    put(cur);
                    let nx = cur.x, ny = cur.y, nr = cur.r;
                    if (op === 'moveLeft') { if (!g.valid(-1, 0)) continue; nx--; }
                    else if (op === 'moveRight') { if (!g.valid(1, 0)) continue; nx++; }
                    else if (op === 'softDrop') { if (!g.valid(0, 1)) continue; ny++; }
                    else {
                        g.tryRotate(op === 'rotateCW' ? 1 : -1, true);
                        if ((m.rotation & 3) === cur.r) continue; // 回れなかった
                        nx = m.x; ny = m.y; nr = m.rotation & 3;
                    }
                    const nxt = { x: nx, y: ny, r: nr, spin: (op === 'rotateCW' || op === 'rotateCCW') ? 1 : 0, prev: cur, op };
                    const k = keyOf(nxt);
                    if (seen.has(k)) continue;
                    seen.add(k);
                    put(nxt);
                    if (!g.valid(0, 1) && (!needSpin || nxt.spin)
                        && m.blocks.map(b => (b.x + m.x) + ',' + (b.y + m.y)).sort().join(' ') === want) { goal = nxt; break; }
                    q.push(nxt);
                }
            }
        } finally {
            m.x = saved.x; m.y = saved.y; m.rotation = saved.rotation; m.blocks = saved.blocks;
            g.score = saved.score; g.lowestY = saved.lowestY;
            g.lastActionWasRotation = saved.lastActionWasRotation; g.lastRotUsedPoint5 = saved.lastRotUsedPoint5;
        }
        if (!goal) return null;
        const ops = [];
        for (let st = goal; st.prev; st = st.prev) ops.unshift(st);
        const out = [];
        for (const st of ops) {
            // 続くソフトドロップは 1 つにまとめる（processActionQueue の multiSoftDrop）
            const last = out[out.length - 1];
            if (st.op === 'softDrop' && last && last.type === 'multiSoftDrop') { last.targetY = st.y; continue; }
            if (st.op === 'softDrop') { out.push({ type: 'multiSoftDrop', targetY: st.y, delay: cpu.actionDelay }); continue; }
            out.push({ type: st.op, delay: cpu.actionDelay });
        }
        out.push({ type: 'harddrop', delay: cpu.harddropDelay });
        return out;
    }

    // 各 CPU の updateLoop の頭で毎フレーム呼ぶ。true を返したら、そのフレームは新しいミノに取りかからない
    // （いまは常に false。発動中も通常と同じ速さで打つ。設計 §11.2）
    function tick(cpu, level) {
        const g = cpu && cpu.game;
        if (!g || !g.zoneEnabled || !g.isVersusMode || !g.mino) return false;
        if (g.isPaused || g.isCountingDown || g.isFinishing) return false;
        if (g.mino === cpu.currentMino) return false; // もう取りかかっている
        if (g.zoneActive) return false;
        if (cpu.isAutoPlay === false) return false;
        // 発動の判断は、ミノが出て取りかかる前に 1 回
        const why = decide(cpu, level);
        if (why) {
            const prevWhy = cpu.zoneWhy;
            cpu.zoneWhy = why; // 記録・デバッグ用（発動の中で CPU 同士の記録 app/cpu_match_log.js が読むので先に入れる）
            if (g.cpuAction('zone')) cpu._zoneFullAt = null;
            else cpu.zoneWhy = prevWhy;
        }
        return false;
    }

    return { CONFIG, RULES, floor, stampBoard, ceilingData, shortCeiling, lineCap, movesLeft, incoming, zoneTable, attackBias100, plainBlocks, tick, decide, boardStats, expectedLines, attackOf, attackIfFired, worthFiringAt, nextMarginStepIn, shouldWaitForMargin, oppCancelOf, phaseSoon, shouldFireBeforePhase, noMoveDelay, dropIfNoMove,
        boardEpoch, planMark, planStale, planDrop, execMark, execLost, gamePath };
})();
window.CpuZone = CpuZone;
