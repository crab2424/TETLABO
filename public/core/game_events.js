// ─────────────────────────────────────────────
// game_events.js — 「始まった」「目標を達成した」「終わった」の通知の出口
//
// 受け取る側が GameEvents.on(種類, 関数) で登録する。誰も登録していなければ何もしない。
// 盤面の計算には関わらない（リプレイの再現に影響しない）。
//
//   'start' … 一人用の試合が始まった（START! の瞬間）{ mode, level, goal }
//   'goal'  … PRACTICE の目標を達成した            { mode, rule, type, value }
//   'end'   … 一人用の試合が終わった                { mode, clear, score, lines }
//
// 再生・VERSUS / ONLINE の盤面・CPU の操作・QUIZ では出さない。
// ─────────────────────────────────────────────
const GameEvents = (() => {
    const handlers = {};

    function on(type, fn) {
        (handlers[type] ||= []).push(fn);
    }

    function emit(type, detail) {
        for (const fn of handlers[type] || []) {
            try { fn(detail); } catch (e) { console.error(e); }
        }
    }

    // 人が遊んでいる一人用の試合か
    function _isSolo(game) {
        return !game._replay && !game.isVersusMode && !game.isCpuControlled && game.currentMode !== 'quiz';
    }

    function gameStart(game) {
        if (!_isSolo(game)) return;
        const mode = game.currentMode;
        const leveled = mode === 'marathon' || mode === 'zone';
        emit('start', {
            mode,
            level: leveled ? (game.startLevel || 1) : null,
            goal: Number.isFinite(game.goalLines) ? game.goalLines : null,
        });
    }

    function gameEnd(game, clear) {
        if (!_isSolo(game)) return;
        emit('end', { mode: game.currentMode, clear: !!clear, score: game.score || 0, lines: game.lines || 0 });
    }

    return { on, emit, gameStart, gameEnd };
})();

window.GameEvents = GameEvents;
