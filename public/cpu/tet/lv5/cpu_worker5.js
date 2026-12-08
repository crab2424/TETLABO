// ─────────────────────────────────────────────
// cpu_worker5.js
// CPU5(上級) 用のWeb Worker.Wasm(5)を呼び出します。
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
    INITIAL_MEMORY: 16 * 1024 * 1024, // 16MB
    locateFile: function(path) { return path + '?v=8'; }, // 再ビルドした .wasm のキャッシュバスト
    onRuntimeInitialized: function() {
        wasmReady = true;
        self.postMessage({ type: 'ready' }); 
    }
};

importScripts('cpu_wasm5.js?v=8');  // ★ 2026-12-08 天井をゲームに合わせる（setCeilingWasm）
//  // ★ 2026-11-23 ZONE の段数の上限 setZoneCap（v2.6.2 B）で再ビルド
// （前回）★ 2026-10-25 地形強化（T0 キック表・重み 47 要素）で再ビルド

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
            // ★ weightsArray は 47 要素（cpu5.cpp WEIGHTS_LEN）
            weightsPtr = Module._my_malloc(4 * 47); 
            resultPtr  = Module._my_malloc(4 * 43); 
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
    // ZONE で消せる段数の上限（v2.6.2 B。0＝なし。古い wasm は関数が無い）
    if (Module._setZoneCap) Module._setZoneCap(data.zoneCap || 0);

    if (boardPtr === null) {
        boardPtr   = Module._my_malloc(250); // ★修正: Y=-5〜19に対応するため 200 -> 250 に拡張
        // ★ weightsArray は 47 要素（cpu5.cpp WEIGHTS_LEN。2026-10-25 に 33→47）
        weightsPtr = Module._my_malloc(4 * 47); 
        resultPtr  = Module._my_malloc(4 * 43); 
    }

    HEAPU8.set(data.boardBuffer, boardPtr);
    applyCeiling(data.ceiling);
    HEAP32.set(data.weightsArray, weightsPtr / 4);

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
        data.canHold,
        weightsPtr, 
        resultPtr,
        data.ren,        
        data.backToBack,
        data.incoming || 0,      // 予告の合計（ZONE の終点が安全かの判定だけ）
        data.zoneMovesLeft || 0  // ZONE の発動中: 時間切れまでに置ける見込みの手数（cpu_zone.js movesLeft。設計 §21）
    );

    const endTime = performance.now();
    const timeTaken = (endTime - startTime).toFixed(2);

    //console.log(`⚡ Wasm CPU5 Calculated in: ${timeTaken} ms`);

    const resultArray = new Int32Array(HEAP32.buffer, resultPtr, 43); 

    self.postMessage({
        type: 'result',
        result: new Int32Array(resultArray)
    });
};