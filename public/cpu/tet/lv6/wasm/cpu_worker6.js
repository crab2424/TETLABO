// ─────────────────────────────────────────────
// cpu_worker6.js
// CPU6 用のWeb Worker.Wasm(6)を呼び出します。
// ★完全版：メモリサイズの拡張と保護を行いました（6手対応）
// ─────────────────────────────────────────────

// ★ CpuWorkerPool（app/cpu_worker_pool.js）用: 返信へ要求元のリースID(__lease)をエコーする。
//   プールは worker を使い回すので、前の持ち主が投げた計算の結果を次の持ち主へ届けないために使う。
//   計算は onmessage 内で同期的に終わって返信されるので「直近に受けた要求のID」を付ければ対応が取れる。
//   （addEventListener は下の self.onmessage より先に登録されるので、ハンドラ実行前にIDが入る）
let __leaseId;
self.addEventListener('message', (e) => { __leaseId = e.data ? e.data.__lease : undefined; });
const __postMessage = self.postMessage.bind(self);
self.postMessage = (msg, transfer) => {
    if (msg && typeof msg === 'object' && msg.type !== 'ready') msg.__lease = __leaseId;
    return transfer ? __postMessage(msg, transfer) : __postMessage(msg);
};

let wasmReady = false;

self.Module = {
    // ★ WasmのHEAPサイズを明示的に設定（デフォルト256KBでは SearchState の大量確保で枯渇するため）
    // SearchState(~616bytes) × 320 + Placement(~92bytes) × 80 × 各ステップ = ~200KB 超のため
    // 16MB(= 256 * 64KB pages)を確保して余裕を持たせる
    INITIAL_MEMORY: 32 * 1024 * 1024, // ★深さ8/幅12対応で 16MB→32MB（コンパイル時設定と一致）
    // ★再ビルドした .wasm のキャッシュバスト（cpu_wasm6.wasm?v=10 を取得させる）
    //   ★v=8: C++をファイル分割＋-fltoで再ビルド。importセットが変わったのでグルーjsとwasmを揃えて更新。
    //   ★v=15: getAllPlacements()のBFS初期化をmemset方式→世代スタンプ方式に変更して再ビルド（挙動不変・呼び出しあたりO(2660)×3の初期化コスト削減）
    //   ★v=20: lv6 を main（v2.3）の版に戻した（2026-10-27。強化版 v=17〜19 のキャッシュを使わせない）
    //   ★v=21: 死んだ枝を 1 つだけ覚える形にして再ビルド（ZONE の発動中の Aborted(OOM) 対策。結果は同じ）
    //   ★v=23: ZONE の発動中は ZONE 段を除いた盤面で評価・出現できない枝は ZONE 終了の終点（設計 §20）
    //   ★v=24: 先行回転・先行ホールド・ZONE の火力表と終え方（設計 §22）
    //   ★v=25: §22 の直し（出現位置をふさいで終えるのは時間切れより 2 手以上早いときだけ・終了時の火力の相殺込みで安全を見る）
    //   ★v=28: DAMAGE ON CLEAR が OFF の試合で、着弾の選び直しが消す手を安全と読む（garbageFlags。2026-11-26）
    //   ★v=31: 天井をゲームの topLimit に合わせる（setCeilingWasm・BFS の表を上へ広げた。2026-12-08）
    //   ★v=32: ZONE の前半（10 段未満）は段の価値を足さない（設計 §25。2026-12-30）
    //   ★v=33: ZONE の決まり（前半の段数・終盤の条件・段の加点）を JS から渡せる（設計 §26。2026-12-31）
    locateFile: function(path) { return path + '?v=33'; },
    onRuntimeInitialized: function() {
        wasmReady = true;
        self.postMessage({ type: 'ready' });
    }
};

importScripts('cpu_wasm6.js?v=33');  // ★ 2026-12-30 ZONE の前半は段の価値を足さない／ 2026-12-08 天井をゲームに合わせる（setCeilingWasm）
//  // ★ 2026-11-29 重み [39] holeWellMask 追加（ZONE 表は [40..]）／2026-11-26 searchBestMoveWasm の最後に garbageFlags（DAMAGE ON CLEAR）
// （前回 v=27）  // ★ 2026-11-23 VS 設定の HOLD なし（canHold=0・holdType=-1）で先行ホールドも読まない（v2.6.2 A）
// （前回）★再ビルドのキャッシュバスト（getAllPlacements世代スタンプ化, v=15）

// §22: 重みの後ろに ZONE の火力表が続く（7777・段数の数・表）・結果は [43..47] まで。
//   evaluate_single と calculate は同じ領域を使うので、どちらが先でもこの大きさで取る
const WEIGHTS_CAP = 96, OUT_LEN = 48;
let boardPtr = null;
let resultPtr = null;
let weightsPtr = null;

// 天井（2026-12-08。cpu_zone.js ceilingData）: 探索・単発評価の前に毎回渡す。来なければ従来どおり（null を渡す）
let ceilPtr = null;
function applyCeiling(c) {
    if (typeof Module._setCeilingWasm !== 'function') return;
    if (!c) { Module._setCeilingWasm(0); return; }
    if (ceilPtr === null) ceilPtr = Module._my_malloc(4 * 16);
    HEAP32.set(c.subarray(0, 16), ceilPtr / 4);
    Module._setCeilingWasm(ceilPtr);
}

self.onmessage = function(e) {
    if (!wasmReady) return;

    const data = e.data;

    if (data.type === 'evaluate_single') {
        if (boardPtr === null) {
            boardPtr   = Module._my_malloc(250); // ★修正: Y=-5〜19に対応するため 200 -> 250 に拡張
            // ★修正: 重み要素数 39（[37]tSlotReadyFin/[38]tSlotReadyTst 追加）に対応（§22 で表のぶん広げた）
            weightsPtr = Module._my_malloc(4 * WEIGHTS_CAP);
            resultPtr  = Module._my_malloc(4 * OUT_LEN);
        }

        HEAPU8.set(data.boardBuffer, boardPtr);
    applyCeiling(data.ceiling);
        HEAP32.set(data.weightsArray, weightsPtr / 4);

        Module._evaluateSinglePlacementWasm(
            boardPtr,
            data.minoType,
            data.rot,
            data.x,
            data.y, // JS側で y+5 された座標が渡される
            weightsPtr,
            resultPtr,
            data.ren,
            data.backToBack,
            data.tSpinType
        );

        const resultArray = new Int32Array(HEAP32.buffer, resultPtr, 2);
        self.postMessage({
            type: 'evaluate_single_result',
            score: resultArray[0],
            diff: resultArray[1]
        });
        return;
    }

    if (data.type !== 'calculate') return;

    if (boardPtr === null) {
        boardPtr   = Module._my_malloc(250); // ★修正: Y=-5〜19に対応するため 200 -> 250 に拡張
        // ★修正: 重み要素数 39（[37]tSlotReadyFin/[38]tSlotReadyTst 追加）に対応
        // §22: ZONE の発動中は [40..] に終了時の火力表が続く（7777・段数の数・表。[39] は holeWellMask）。余裕を持って 96 個
        weightsPtr = Module._my_malloc(4 * WEIGHTS_CAP);
        resultPtr  = Module._my_malloc(4 * OUT_LEN);
    }

    HEAPU8.set(data.boardBuffer, boardPtr);
    applyCeiling(data.ceiling);
    // 前の呼び出しの火力表が残らないよう、毎回 0 で埋めてから書く
    HEAP32.fill(0, weightsPtr / 4, weightsPtr / 4 + WEIGHTS_CAP);
    HEAP32.set(data.weightsArray.subarray(0, WEIGHTS_CAP), weightsPtr / 4);

    const startTime = performance.now();

    Module._searchBestMoveWasm(
        boardPtr,
        data.currentType,
        data.holdType,
        data.next1,
        data.next2,
        data.next3,
        data.next4,
        data.next5,
        data.next6, // ★深さ8対応
        data.next7, // ★深さ8対応
        data.next8, // ★深さ8対応
        data.canHold,
        weightsPtr,
        resultPtr,
        data.ren,
        data.backToBack,
        data.incoming || 0, // ★着弾おじゃまライン数（生存判定 pick_move 用）
        data.zoneMovesLeft || 0, // ZONE の発動中: 時間切れまでに置ける見込みの手数（cpu_zone.js movesLeft）
        data.startRot || 0, data.startX || 0, data.startY || 0, // §22: 先行回転で出ているミノの向き・位置（内部座標）
        data.garbageFlags || 0 // ビット 1 = DAMAGE ON CLEAR が OFF（消す手は着弾しない。2026-11-26）
    );

    const endTime = performance.now();
    const timeTaken = (endTime - startTime).toFixed(2);

    console.log(`⚡ Wasm CPU6 Calculated in: ${timeTaken} ms`);

    const resultArray = new Int32Array(HEAP32.buffer, resultPtr, OUT_LEN); // [43..47] は §22 の出し方・ZONE の終点

    self.postMessage({
        type: 'result',
        result: new Int32Array(resultArray)
    });
};