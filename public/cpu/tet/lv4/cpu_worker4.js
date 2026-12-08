// ─────────────────────────────────────────────
// cpu_worker4.js
// CPU4(中級) 用のWeb Worker.Wasm(4)を呼び出します。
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
    locateFile: function(path) { return path + '?v=6'; }, // 再ビルドした .wasm のキャッシュバスト
    onRuntimeInitialized: function() {
        wasmReady = true;
        self.postMessage({ type: 'ready' }); 
    }
};

importScripts('cpu_wasm4.js?v=6');  // ★ 2026-12-08 天井をゲームに合わせる（setCeilingWasm）
//  // ★ 2026-11-17 ZONE 終了の終点・ZONE 段を除いた評価・残り手数（設計 §21）で再ビルド
// （前回）★ v2.2.3 I: 25行化で再ビルド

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
    if (data.type !== 'calculate') return;

    // メモリ確保 (24要素の重み、43要素の戻り値に対応)
    if (boardPtr === null) {
        boardPtr   = Module._my_malloc(250); // ★ v2.2.3 I: 隠し5行込みの 25 行
        weightsPtr = Module._my_malloc(4 * 24); // 最大24要素まで確保
        resultPtr  = Module._my_malloc(4 * 43); // 6手対応で最大43要素まで確保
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
        data.incoming || 0,      // 予告の合計（ZONE の終点が安全かの判定だけ）
        data.zoneMovesLeft || 0  // ZONE の発動中: 時間切れまでに置ける見込みの手数（cpu_zone.js movesLeft。設計 §21）
    );

    const endTime = performance.now();
    const timeTaken = (endTime - startTime).toFixed(2);

    console.log(`⚡ Wasm CPU4 Calculated in: ${timeTaken} ms`);

    const resultArray = new Int32Array(HEAP32.buffer, resultPtr, 43); // 最大43要素まで読み取る

    self.postMessage({
        type: 'result',
        result: new Int32Array(resultArray)
    });
};