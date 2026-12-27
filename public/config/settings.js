// ─── Backend URL の移行 ─────────────────────────────
// 接続先は未設定（空欄）なら既定のサーバー（src/online/online.tsx の api.tetlabo.com）を使う。
// 以前は URL を手入力する必要があり、旧サーバー（DuckDNS）のホスト名が保存されたままの
// 端末があるので、読み込み時に消して既定のサーバーへ切り替える。
// main.ts（?tetlaboServerUrl= の取り込み）からも window.isLegacyBackendHost で使う。
const LEGACY_BACKEND_HOSTS = ['tetlabo-canary.duckdns.org'];
function isLegacyBackendHost(host) {
  const h = String(host || '').trim().toLowerCase().replace(/^(http|ws)s?:\/\//, '').replace(/\/.*$/, '');
  return LEGACY_BACKEND_HOSTS.includes(h);
}
window.isLegacyBackendHost = isLegacyBackendHost;
try {
  if (isLegacyBackendHost(localStorage.getItem('tetlaboServerUrl'))) {
    localStorage.removeItem('tetlaboServerUrl');
  }
} catch (_) { /* localStorage が使えない環境では何もしない */ }

// ─────────────────────────────────────────────
// settings.js
// キーコンフィグおよびチューニング設定画面の UI ロジック
// ─────────────────────────────────────────────

// ─── デフォルトキー/ボタン割り当て ───────────────────────
// 各アクションにつき最大3枠。枠ごとにキーボード(type:'key')／ゲームパッド(type:'button'|'axis')
// のどちらでも割り当てられる（枠の位置による制限はない）。空き枠は null。
/**
 * @typedef {{type:'key', code:string, label:string} | {type:'button'|'axis', index:number} | null} Bind
 * @type {Object.<string, [Bind, Bind, Bind]>}
 */
const DEFAULT_BINDS = {
  moveLeft: [{ type: 'key', code: 'ArrowLeft', label: '←' }, { type: 'button', index: 14 }, null],
  moveRight: [{ type: 'key', code: 'ArrowRight', label: '→' }, { type: 'button', index: 15 }, null],
  softDrop: [{ type: 'key', code: 'ArrowDown', label: '↓' }, { type: 'button', index: 13 }, null],
  hardDrop: [{ type: 'key', code: 'Space', label: 'SPACE' }, { type: 'button', index: 12 }, null],
  rotateCW: [{ type: 'key', code: 'ArrowUp', label: '↑' }, { type: 'button', index: 0 }, null],
  rotateCCW: [{ type: 'key', code: 'KeyZ', label: 'Z' }, { type: 'button', index: 1 }, null],
  hold: [{ type: 'key', code: 'ShiftLeft', label: 'SHIFT' }, { type: 'button', index: 4 }, { type: 'button', index: 5 }],
  pause: [{ type: 'key', code: 'Escape', label: 'ESC' }, { type: 'button', index: 9 }, null],
  restart: [{ type: 'key', code: 'KeyR', label: 'R' }, { type: 'button', index: 8 }, null],
  // ─── ZONE が使えるモード専用（RT は PRACTICE の advance と同じボタンだが、同時に使うモードは無い）───
  zone: [{ type: 'key', code: 'KeyA', label: 'A' }, { type: 'button', index: 7 }, null],
  // ─── PRACTICEモード専用（他モードでは使われない） ───
  rewind:  [{ type: 'key', code: 'KeyQ', label: 'Q' }, { type: 'button', index: 6 }, null],
  advance: [{ type: 'key', code: 'KeyE', label: 'E' }, { type: 'button', index: 7 }, null],
  practicePanel: [{ type: 'key', code: 'Tab', label: 'TAB' }, { type: 'button', index: 10 }, null],
  cycleTsumo:     [{ type: 'key', code: 'KeyD', label: 'D' }, { type: 'button', index: 3 }, null],
  cycleTsumoBack: [{ type: 'key', code: 'KeyS', label: 'S' }, { type: 'button', index: 2 }, null],
};

const ACTION_LABELS = {
  moveLeft: { name: '左移動', en: 'Move Left' },
  moveRight: { name: '右移動', en: 'Move Right' },
  rotateCCW: { name: '左回転', en: 'Rotate CCW' },
  rotateCW: { name: '右回転', en: 'Rotate CW' },
  softDrop: { name: 'ソフトドロップ', en: 'Soft Drop' },
  hardDrop: { name: 'ハードドロップ', en: 'Hard Drop' },
  hold: { name: 'ホールド', en: 'Hold' },
  pause: { name: 'ポーズ', en: 'Pause' },
  restart: { name: 'リスタート', en: 'Restart' },
  zone: { name: 'ZONE 発動 (ZONE)', en: 'Activate Zone' },
  // PRACTICEモード専用。各モードのCONTROLS一覧（updateMenuControlsDisplay）には出さず、
  // キーコンフィグ画面にだけ行を出す。
  rewind:  { name: '1手戻す (PRACTICE)', en: 'Rewind (Practice)' },
  advance: { name: '1手進める (PRACTICE)', en: 'Advance (Practice)' },
  practicePanel: { name: '設定パネル開閉 (PRACTICE)', en: 'Settings Panel (Practice)' },
  cycleTsumo:     { name: '即時ツモ変化・順 (PRACTICE)', en: 'Cycle Piece Fwd (Practice)' },
  cycleTsumoBack: { name: '即時ツモ変化・逆 (PRACTICE)', en: 'Cycle Piece Back (Practice)' },
};

/**
 * デフォルトチューニング設定
 * irs / ihs: 先行回転・先行ホールド（既定 OFF。設計 source_assets/memory/tet_zone/tetlabo-irs-ihs-design.md §4）
 * irsDcd: IRS/IHS の非表示 DCD（設計 §13）。ここには置かない＝未設定なら dcd を使う（古い設定・録画も同じ）
 * @type {{das: number, arr: number, dcd: number, irs: boolean, ihs: boolean, puyoDas: number, puyoArr: number}}
 */
const DEFAULT_TUNING = {
  das: 9.0,
  arr: 1.6,
  dcd: 3.0,
  irs: false,
  ihs: false,
  // ぷよの横移動（TUNING (PUYO)）。テトの das / arr とは別（エンジン版 24〜。23 以下の録画はテトの値で再生）
  puyoDas: 9.0,
  puyoArr: 1.6
};

// ─── デフォルト音量設定 ───────────────────────
const DEFAULT_VOLUME = {
  bgm: 0.8,
  se: 0.8,
};

// ─── デフォルト表示設定（上級者向けHUD要素のON/OFF） ─────────
const DEFAULT_DISPLAY = {
  apm: false,       // APM/LPM表示（シングル・対戦とも）
  versusTime: true, // 対戦画面のTIME表示
  ghostStyle: 'fill', // 'fill'=ゴーストが薄い塗り・アシストが枠線 / 'outline'=入れ替え（ゴーストが枠線・アシストが薄い塗り）
  replayAutoSave: true, // 最後まで遊んだ試合のリプレイを自動で保存する（OFF でも最高記録のものは残す。app/replays.js）
  clearEffect: 'low', // ミノのライン消去・ぷよの消去のエフェクト 'off' / 'low' / 'high'（見た目だけ。core/clear_fx.js）
  replayBranchMulti: true, // PLAY HERE の続き（枝）を 1 つの元につき何本も残す。OFF＝最新の 1 本だけ（★の枝は残す。容量節約。app/replays.js）
};

// ゴーストを枠線で描くか（true のときアシストが薄い塗りになる）
function isGhostOutline() {
  return !!window.currentDisplay && window.currentDisplay.ghostStyle === 'outline';
}

// 今は使わない表示設定のキー（古い保存値・他の端末から届いた値に残っていても捨てる）
//   playHereCountdown … v2.6.1 の PLAY HERE COUNTDOWN。PLAY HERE は常にカウントダウンから（core/replay.js）
const RETIRED_DISPLAY_KEYS = ['playHereCountdown'];
function stripRetiredDisplay(d) {
  RETIRED_DISPLAY_KEYS.forEach((k) => { delete d[k]; });
  return d;
}

function loadDisplay() {
  const saved = localStorage.getItem('game_display');
  if (saved) {
    try { return stripRetiredDisplay({ ...DEFAULT_DISPLAY, ...JSON.parse(saved) }); }
    catch (e) { localStorage.removeItem('game_display'); }
  }
  return { ...DEFAULT_DISPLAY };
}

let currentDisplay = loadDisplay();
// トップレベルlet/constはwindowに乗らないため、TS側(src/online/*)から参照できるよう
// 明示的にエイリアスする（以後はcurrentDisplayへのプロパティ変更がそのまま反映される）
window.currentDisplay = currentDisplay;

function saveDisplay() {
  localStorage.setItem('game_display', JSON.stringify(currentDisplay));
  capturePresetFromStorage(); // 使っているプリセットにも書く（DISPLAY はプリセットの中身）
  window.CloudSync?.touch?.(); // Discord ログイン中なら端末間共有へ送る（config/cloud_sync.js）
}

// APM/LPM・対戦TIMEの表示可否をbodyクラスへ反映する（CSS側はbodyクラスで一括制御）
function applyDisplayClasses() {
  document.body.classList.toggle('hud-apm-visible', !!currentDisplay.apm);
  document.body.classList.toggle('hud-versus-time-visible', !!currentDisplay.versusTime);
}
applyDisplayClasses();

function loadVolume() {
  const saved = localStorage.getItem('game_volume');
  if (saved) {
    try { return { ...DEFAULT_VOLUME, ...JSON.parse(saved) }; }
    catch (e) { localStorage.removeItem('game_volume'); }
  }
  return { ...DEFAULT_VOLUME };
}

let currentVolume = loadVolume();

/**
 * キー/ボタン割り当て (初期化時に読み込まれる。各アクション最大3枠)
 * @type {Object.<string, [Bind, Bind, Bind]>}
 */
let currentBinds = loadBinds();

/**
 * currentBinds から導出する後方互換ビュー。
 * currentKeys[action] = { code, label, codes[] } … codes は割り当て済みキーのcode一覧（0〜3個）
 * currentGamepadConfig[action] = [{type:'button'|'axis', index}, ...] … ボタン/軸の一覧（0〜3個）
 * ゲーム側(input.js等)やメニュー表示側は従来通りこの2つのグローバルを参照する。
 * @type {Object.<string, {code: string, label: string, codes: string[]}>}
 */
let currentKeys = {};
/** @type {Object.<string, Array<{type:string, index:number}>>} */
let currentGamepadConfig = {};
recomputeDerivedBinds();

/**
 * チューニング設定
 * @type {{das: number, arr: number, dcd: number}}
 */
let currentTuning = loadTuning();
// 入力待ち状態（キーボード/ゲームパッド共通の単一セッション。同時に片方だけが待機する）
let listeningBind = null; // { action: string, slot: number }
let _listenKeydownHandler = null;
let _listenGamepadInterval = null;
let _listenPrevButtons = null;
// ゲームパッド設定（デッドゾーン等、割り当てとは別の設定）
let currentGamepadOptions = loadGamepadOptions();

function normalizeBind(b) {
  if (!b || typeof b !== 'object') return null;
  if (b.type === 'key' && typeof b.code === 'string' && b.code) {
    return { type: 'key', code: b.code, label: (typeof b.label === 'string' && b.label) ? b.label : b.code };
  }
  if ((b.type === 'button' || b.type === 'axis') && Number.isFinite(b.index)) {
    return { type: b.type, index: b.index };
  }
  return null;
}

function normalizeBinds(raw) {
  const out = {};
  for (const action in DEFAULT_BINDS) {
    const arr = Array.isArray(raw && raw[action]) ? raw[action] : DEFAULT_BINDS[action];
    out[action] = [0, 1, 2].map(i => normalizeBind(arr[i]));
  }
  return out;
}

// 導出: currentBinds から currentKeys(キーボード用) / currentGamepadConfig(パッド用) を再構築する。
// currentBinds を書き換えた後は必ず呼ぶこと。
function recomputeDerivedBinds() {
  const keys = {};
  const gp = {};
  for (const action in currentBinds) {
    const slots = currentBinds[action];
    const keyBinds = slots.filter(b => b && b.type === 'key');
    const gpBinds = slots.filter(b => b && (b.type === 'button' || b.type === 'axis'));
    const first = keyBinds[0];
    keys[action] = {
      code: first ? first.code : '',
      label: first ? first.label : '',
      codes: keyBinds.map(b => b.code),
    };
    gp[action] = gpBinds.map(b => ({ type: b.type, index: b.index }));
  }
  currentKeys = keys;
  currentGamepadConfig = gp;
}

// 旧形式(game_keyconfig + game_gamepadconfig)からの一度きりの移行。
// game_binds が既にあれば何もしない。
function migrateLegacyBinds() {
  let keyCfg = null, gpCfg = null;
  try {
    const raw = localStorage.getItem('game_keyconfig');
    if (raw) keyCfg = JSON.parse(raw);
  } catch (e) { localStorage.removeItem('game_keyconfig'); }
  try {
    const raw = localStorage.getItem('game_gamepadconfig');
    if (raw) gpCfg = JSON.parse(raw);
  } catch (e) { localStorage.removeItem('game_gamepadconfig'); }
  if (!keyCfg && !gpCfg) return null;

  const out = {};
  for (const action in DEFAULT_BINDS) {
    const kb = keyCfg && keyCfg[action] && typeof keyCfg[action].code === 'string'
      ? { type: 'key', code: keyCfg[action].code, label: keyCfg[action].label || keyCfg[action].code }
      : DEFAULT_BINDS[action][0];
    let gpList = gpCfg ? gpCfg[action] : null;
    if (!Array.isArray(gpList)) gpList = gpList ? [gpList] : [];
    const gp0 = gpList[0] ? normalizeBind(gpList[0]) : null;
    const gp1 = gpList[1] ? normalizeBind(gpList[1]) : null;
    out[action] = [kb, gp0, gp1];
  }
  return out;
}

function loadBinds() {
  const saved = localStorage.getItem('game_binds');
  if (saved) {
    try {
      return normalizeBinds(JSON.parse(saved));
    } catch (e) {
      localStorage.removeItem('game_binds');
    }
  }
  const migrated = migrateLegacyBinds();
  if (migrated) return normalizeBinds(migrated);
  return normalizeBinds(DEFAULT_BINDS);
}

function saveBinds() {
  localStorage.setItem('game_binds', JSON.stringify(currentBinds));
}

// 後方互換: ゲームエンジン側(input.js等)はこの関数でキー設定を取得する。
// currentKeys と等価な内容を常に最新のlocalStorageから読み直して返す。
function loadKeys() {
  const binds = loadBinds();
  const keys = {};
  for (const action in binds) {
    const keyBinds = binds[action].filter(b => b && b.type === 'key');
    const first = keyBinds[0];
    keys[action] = {
      code: first ? first.code : '',
      label: first ? first.label : '',
      codes: keyBinds.map(b => b.code),
    };
  }
  return keys;
}

// 後方互換: ゲームエンジン側はこの関数でパッド割り当てを取得する。
function loadGamepadConfig() {
  const binds = loadBinds();
  const gp = {};
  for (const action in binds) {
    gp[action] = binds[action]
      .filter(b => b && (b.type === 'button' || b.type === 'axis'))
      .map(b => ({ type: b.type, index: b.index }));
  }
  return gp;
}

function loadTuning() {
  const saved = localStorage.getItem('game_tuning');
  if (saved) {
    try {
      return { ...DEFAULT_TUNING, ...JSON.parse(saved) };
    } catch (e) {
      localStorage.removeItem('game_tuning');
    }
  }
  return JSON.parse(JSON.stringify(DEFAULT_TUNING));
}

function loadGamepadOptions() {
  const DEFAULT_GAMEPAD_OPTIONS = {
    deadzone: 0.45,
  };
  const saved = localStorage.getItem('game_gamepad_options');
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      const deadzone = Number(parsed.deadzone);
      return {
        deadzone: Number.isFinite(deadzone) ? Math.min(0.95, Math.max(0.05, deadzone)) : DEFAULT_GAMEPAD_OPTIONS.deadzone,
      };
    } catch (e) {
      localStorage.removeItem('game_gamepad_options');
    }
  }
  return { ...DEFAULT_GAMEPAD_OPTIONS };
}

function saveGamepadOptions() {
  localStorage.setItem('game_gamepad_options', JSON.stringify(currentGamepadOptions));
}

function formatGamepadLabel(mapping) {
  if (!mapping) return '';
  // D-Pad indices to friendly names
  if (mapping.type === 'button') {
    if (mapping.index === 14) return 'DPad←';
    if (mapping.index === 15) return 'DPad→';
    if (mapping.index === 12) return 'DPad↑';
    if (mapping.index === 13) return 'DPad↓';

    // Try to show vendor-friendly alias (A/B/X/Y, Cross/Circle/□/△, etc.)
    const vendor = detectConnectedGamepadVendor();
    const alias = getGamepadAlias(mapping.index, vendor);
    if (alias) return `${alias} (Btn${mapping.index})`;
    return 'Btn' + mapping.index;
  }
  if (mapping.type === 'axis') return 'Axis' + mapping.index;
  return '';
}

function formatGamepadBindings(bindings) {
  if (!Array.isArray(bindings) || bindings.length === 0) return '-';
  return bindings.map(formatGamepadLabel).join(' / ');
}

function detectConnectedGamepadVendor() {
  if (typeof navigator === 'undefined' || !navigator.getGamepads) return null;
  const pads = navigator.getGamepads();
  for (let i = 0; i < pads.length; i++) {
    const p = pads[i];
    if (p && p.connected && p.id) {
      const id = p.id.toLowerCase();
      if (id.indexOf('playstation') !== -1 || id.indexOf('sony') !== -1) return 'playstation';
      if (id.indexOf('xbox') !== -1 || id.indexOf('x-input') !== -1) return 'xbox';
      if (id.indexOf('nintendo') !== -1 || id.indexOf('switch') !== -1) return 'nintendo';
      return 'generic';
    }
  }
  return null;
}

function getGamepadAlias(index, vendor) {
  const generic = ['A', 'B', 'X', 'Y']; // indices 0..3
  const xbox = ['A', 'B', 'X', 'Y'];
  const ps = ['Cross', 'Circle', 'Square', 'Triangle']; // PS style
  const nintendo = ['B', 'A', 'Y', 'X'];

  const map = (vendor === 'playstation') ? ps : (vendor === 'nintendo') ? nintendo : xbox;
  if (index >= 0 && index < map.length) return map[index];
  return null;
}

// ─── 画面切り替え（SPA仕様） ───────────────────────────
// ★ 注意：この関数は router.js の switchPage() に統合されました。
//　 router.js が settings.js より後に読み込まれるため、
// 　 router.js の定義がこちらを上書きします。
// 　 後方互換のためここにコメントとして残しておきます。
//
// function switchPage(pageId) {
//   const currentActive = document.querySelector('.page.active');
//   if (currentActive && currentActive.id !== 'settings-page') {
//     window._prevPage = currentActive.id.replace('-page', '');
//   }
//   document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
//   const target = document.getElementById(pageId + '-page');
//   if (target) target.classList.add('active');

// ─── 設定画面の描画 (キー) ────────────────────
function formatBindLabel(bind) {
  if (!bind) return '';
  if (bind.type === 'key') return bind.label || bind.code;
  return formatGamepadLabel(bind);
}

function renderKeyConfig() {
  const grid = document.getElementById('key-config-grid');
  grid.innerHTML = '';

  for (const action in ACTION_LABELS) {
    const info = ACTION_LABELS[action];
    const slots = currentBinds[action];

    const badges = [0, 1, 2].map(i => `
        <div class="key-badge bind-badge" id="bind-${action}-${i}" onclick="startListeningBind('${action}', ${i})">
          ${formatBindLabel(slots[i]) || '+'}
        </div>`).join('');

    const row = document.createElement('div');
    row.className = 'key-row';
    row.innerHTML = `
      <div class="key-action-name">
        ${info.name}
        <small>${info.en}</small>
      </div>
      <div class="bind-group">${badges}</div>
    `;
    grid.appendChild(row);
  }
  checkConflicts();
}

// ─── 設定画面の描画 (チューニング) ────────────
function renderTuning() {
  document.getElementById('slider-das').value = currentTuning.das;
  document.getElementById('slider-arr').value = currentTuning.arr;
  document.getElementById('slider-dcd').value = currentTuning.dcd;
  // 未設定（古い設定）は横の DCD と同じ値で始める
  document.getElementById('slider-irs-dcd').value = currentTuning.irsDcd ?? currentTuning.dcd;
  document.getElementById('slider-puyo-das').value = currentTuning.puyoDas ?? DEFAULT_TUNING.puyoDas;
  document.getElementById('slider-puyo-arr').value = currentTuning.puyoArr ?? DEFAULT_TUNING.puyoArr;
  updateTuningDisplay();
  renderTuningOptions();
}

// IRS・IHS の ON/OFF（DAS などと同じく SAVE で保存する）
function renderTuningOptions() {
  for (const key of ['irs', 'ihs']) {
    const toggle = document.getElementById(`tuning-${key}-toggle`);
    if (!toggle) continue;
    const on = currentTuning[key] === true;
    toggle.querySelectorAll('.opt-btn').forEach((btn) => {
      btn.classList.toggle('active', (btn.dataset.value === 'on') === on);
    });
  }
}

function setTuningOption(key, value) {
  currentTuning[key] = !!value;
  renderTuningOptions();
}

function renderVolume() {
  document.getElementById('slider-bgm-volume').value = Math.round(currentVolume.bgm * 100);
  document.getElementById('slider-se-volume').value = Math.round(currentVolume.se * 100);
  updateVolumeDisplay();
}

function updateVolumeDisplay() {
  const bgmVal = parseInt(document.getElementById('slider-bgm-volume').value);
  const seVal = parseInt(document.getElementById('slider-se-volume').value);

  document.getElementById('val-bgm-volume').textContent = bgmVal + '%';
  document.getElementById('val-se-volume').textContent = seVal + '%';

  // スライダー操作中にリアルタイムで反映
  currentVolume.bgm = bgmVal / 100;
  currentVolume.se = seVal / 100;
  if (window.BgmManager) window.BgmManager.setVolume(currentVolume.bgm);
  if (window.SeManager) window.SeManager.setVolume(currentVolume.se);
}

function updateTuningDisplay() {
  const frameMs = 1000 / 60;
  const dasF = parseFloat(document.getElementById('slider-das').value);
  const arrF = parseFloat(document.getElementById('slider-arr').value);
  const dcdF = parseFloat(document.getElementById('slider-dcd').value);
  const irsDcdF = parseFloat(document.getElementById('slider-irs-dcd').value);
  const puyoDasF = parseFloat(document.getElementById('slider-puyo-das').value);
  const puyoArrF = parseFloat(document.getElementById('slider-puyo-arr').value);

  document.getElementById('val-das').textContent = `${dasF.toFixed(1)}f (${Math.round(dasF * frameMs)}ms)`;
  document.getElementById('val-arr').textContent = `${arrF.toFixed(1)}f (${Math.round(arrF * frameMs)}ms)`;
  document.getElementById('val-dcd').textContent = `${dcdF.toFixed(1)}f (${Math.round(dcdF * frameMs)}ms)`;
  document.getElementById('val-irs-dcd').textContent = `${irsDcdF.toFixed(1)}f (${Math.round(irsDcdF * frameMs)}ms)`;
  document.getElementById('val-puyo-das').textContent = `${puyoDasF.toFixed(1)}f (${Math.round(puyoDasF * frameMs)}ms)`;
  document.getElementById('val-puyo-arr').textContent = `${puyoArrF.toFixed(1)}f (${Math.round(puyoArrF * frameMs)}ms)`;

  currentTuning.das = dasF;
  currentTuning.arr = arrF;
  currentTuning.dcd = dcdF;
  currentTuning.irsDcd = irsDcdF;
  currentTuning.puyoDas = puyoDasF;
  currentTuning.puyoArr = puyoArrF;
}

// ─── DISPLAY設定（APM/LPM・対戦TIME表示のON/OFF） ────────
function renderDisplayOptions() {
  const apmToggle = document.getElementById('display-apm-toggle');
  if (apmToggle) {
    apmToggle.querySelectorAll('.opt-btn').forEach((btn) => {
      btn.classList.toggle('active', (btn.dataset.value === 'on') === currentDisplay.apm);
    });
  }
  const ghostToggle = document.getElementById('display-ghost-style-toggle');
  if (ghostToggle) {
    ghostToggle.querySelectorAll('.opt-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.value === currentDisplay.ghostStyle);
    });
  }
  renderGhostStylePreview();
  const timeToggle = document.getElementById('display-versus-time-toggle');
  if (timeToggle) {
    timeToggle.querySelectorAll('.opt-btn').forEach((btn) => {
      btn.classList.toggle('active', (btn.dataset.value === 'on') === currentDisplay.versusTime);
    });
  }
  const autoSaveToggle = document.getElementById('display-replay-autosave-toggle');
  if (autoSaveToggle) {
    autoSaveToggle.querySelectorAll('.opt-btn').forEach((btn) => {
      btn.classList.toggle('active', (btn.dataset.value === 'on') === currentDisplay.replayAutoSave);
    });
  }
  const fxToggle = document.getElementById('display-clear-effect-toggle');
  if (fxToggle) {
    const lv = (window.ClearFx && ClearFx.level) ? ClearFx.level() : (currentDisplay.clearEffect || 'low');
    fxToggle.querySelectorAll('.opt-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.value === lv);
    });
  }
  const branchToggle = document.getElementById('display-replay-branch-toggle');
  if (branchToggle) {
    branchToggle.querySelectorAll('.opt-btn').forEach((btn) => {
      btn.classList.toggle('active', (btn.dataset.value === 'on') === (currentDisplay.replayBranchMulti !== false));
    });
  }
}

// GHOST/ASSIST の見た目の小プレビュー（tet・puyo）。実際の描画と同じ配色・段階で並べる。
//   fill 側＝薄い塗り、line 側＝枠線。現在の設定でどちらがゴースト/アシストかを入れ替える。
function renderGhostStylePreview() {
  const box = document.getElementById('ghost-style-preview');
  if (!box) return;
  const swapped = currentDisplay.ghostStyle === 'outline';
  const ghostCls = swapped ? 'gsp-line' : 'gsp-fill';
  const assistCls = swapped ? 'gsp-fill' : 'gsp-line';
  const cell = (cls, color, x, y, round) =>
    `<i class="gsp-cell ${cls}${round ? ' gsp-round' : ''}" style="--c:${color};left:${x * 14}px;top:${y * 14}px"></i>`;
  const solid = (color, x, y, round) => cell('gsp-solid', color, x, y, round);
  // tet: 6列x5行。床に積み、T のゴースト（落下先）と O のアシスト
  let tet = '';
  [[0,4],[1,4],[2,4],[3,4],[4,4],[5,4],[0,3]].forEach(([x, y]) => { tet += solid('#6b7280', x, y); });
  [[3,3],[4,3],[5,3]].forEach(([x, y]) => { tet += cell(ghostCls, '#a000f0', x, y); });
  tet += cell(ghostCls, '#a000f0', 4, 2);
  [[1,3],[2,3],[1,2],[2,2]].forEach(([x, y]) => { tet += cell(assistCls, '#f0f000', x, y); });
  // puyo: 4列x5行。積みぷよと、ゴースト・アシスト
  let puyo = '';
  [['#e74c3c',0,4],['#e74c3c',1,4],['#3498db',2,4],['#3498db',3,4],['#2ecc71',0,3]].forEach(([c, x, y]) => { puyo += solid(c, x, y, true); });
  puyo += cell(ghostCls, '#f1c40f', 3, 3, true) + cell(ghostCls, '#f1c40f', 3, 2, true);
  puyo += cell(assistCls, '#e74c3c', 1, 3, true) + cell(assistCls, '#2ecc71', 1, 2, true);
  const legend = `<span class="gsp-legend"><i class="gsp-key ${ghostCls}"></i>GHOST<i class="gsp-key ${assistCls}"></i>ASSIST</span>`;
  box.innerHTML =
    `<div class="gsp-board gsp-tet" style="width:${6 * 14}px;height:${5 * 14}px">${tet}</div>` +
    `<div class="gsp-board gsp-puyo" style="width:${4 * 14}px;height:${5 * 14}px">${puyo}</div>` + legend;
}

// クリックで即時反映・即時保存（TUNING/VOLUMEと異なりSAVEボタンを介さない）
function setDisplayOption(key, value) {
  currentDisplay[key] = value;
  saveDisplay();
  renderDisplayOptions();
  applyDisplayClasses();
}

async function resetRecords() {
  if (!window.Records) return;
  const r = await TetDialog.choose({
    title: 'RESET RECORDS',
    message: '保存されている最高記録をすべて消去します。よろしいですか？',
    buttons: [
      { label: 'CANCEL', value: 'cancel', kind: 'secondary', cancel: true },
      { label: 'RESET', value: 'reset', kind: 'danger' },
    ],
    initial: 'cancel',
  });
  if (r !== 'reset') return;
  window.Records.reset();
  showToast();
}

function renderGamepadOptions() {
  const slider = document.getElementById('slider-deadzone');
  const label = document.getElementById('val-deadzone');
  if (!slider || !label) return;

  slider.value = String(currentGamepadOptions.deadzone);
  const pct = Math.round(currentGamepadOptions.deadzone * 100);
  label.textContent = `${currentGamepadOptions.deadzone.toFixed(2)} (${pct}%)`;
}

function updateGamepadOptionsDisplay() {
  const slider = document.getElementById('slider-deadzone');
  const label = document.getElementById('val-deadzone');
  if (!slider || !label) return;

  const v = parseFloat(slider.value);
  currentGamepadOptions.deadzone = Number.isFinite(v) ? Math.min(0.95, Math.max(0.05, v)) : 0.45;
  const pct = Math.round(currentGamepadOptions.deadzone * 100);
  label.textContent = `${currentGamepadOptions.deadzone.toFixed(2)} (${pct}%)`;
}

function renderOnlineSettings() {
  const backendUrlInput = document.getElementById('settings-online-backend');
  if (backendUrlInput) backendUrlInput.value = localStorage.getItem('tetlaboServerUrl') || '';
}

document.getElementById('slider-das').addEventListener('input', updateTuningDisplay);
document.getElementById('slider-arr').addEventListener('input', updateTuningDisplay);
document.getElementById('slider-dcd').addEventListener('input', updateTuningDisplay);
document.getElementById('slider-irs-dcd').addEventListener('input', updateTuningDisplay);
document.getElementById('slider-puyo-das').addEventListener('input', updateTuningDisplay);
document.getElementById('slider-puyo-arr').addEventListener('input', updateTuningDisplay);
const _deadzoneSlider = document.getElementById('slider-deadzone');
if (_deadzoneSlider) _deadzoneSlider.addEventListener('input', updateGamepadOptionsDisplay);


// ─── 入力待ち（キーボード/ゲームパッド共通の単一セッション） ─────────────────
// 1枠につきキーボードのキー入力とゲームパッドのボタン押下を同時に待ち受け、
// 先に検出できた方をその枠に割り当てる。待機中に別の枠をクリックすると
// 今の待機は解除されてから新しい枠の待機が始まる（同じ枠を再クリックした場合はキャンセルのみ）。
// 待機中に Delete / BackSpace を押すとその枠の割り当てを解除する。
function startListeningBind(action, slot) {
  if (listeningBind && listeningBind.action === action && listeningBind.slot === slot) {
    stopListeningBind();
    return;
  }
  stopListeningBind();
  listeningBind = { action, slot };

  const badge = document.getElementById(`bind-${action}-${slot}`);
  if (badge) { badge.classList.add('listening'); badge.textContent = '入力待ち...'; }

  _listenKeydownHandler = function (e) {
    e.preventDefault();
    if (e.code === 'Delete' || e.code === 'Backspace') {
      setBind(action, slot, null);
      stopListeningBind();
      return;
    }
    setBind(action, slot, { type: 'key', code: e.code, label: getKeyLabel(e) });
    stopListeningBind();
  };
  document.addEventListener('keydown', _listenKeydownHandler);

  _listenPrevButtons = null;
  _listenGamepadInterval = setInterval(() => {
    const pads = (navigator.getGamepads) ? navigator.getGamepads() : [];
    let pad = null;
    for (let i = 0; i < pads.length; i++) { if (pads[i]) { pad = pads[i]; break } }
    if (!pad) return;
    // 初回に prev を初期化
    if (!_listenPrevButtons) { _listenPrevButtons = pad.buttons.map(b => !!(b && b.pressed)); return; }
    for (let i = 0; i < pad.buttons.length; i++) {
      const pressed = !!(pad.buttons[i] && pad.buttons[i].pressed);
      if (pressed && !_listenPrevButtons[i]) {
        setBind(action, slot, { type: 'button', index: i });
        stopListeningBind();
        return;
      }
    }
    _listenPrevButtons = pad.buttons.map(b => !!(b && b.pressed));
  }, 100);
}

function stopListeningBind() {
  if (_listenKeydownHandler) {
    document.removeEventListener('keydown', _listenKeydownHandler);
    _listenKeydownHandler = null;
  }
  if (_listenGamepadInterval) {
    clearInterval(_listenGamepadInterval);
    _listenGamepadInterval = null;
  }
  _listenPrevButtons = null;
  if (listeningBind) {
    const { action, slot } = listeningBind;
    const badge = document.getElementById(`bind-${action}-${slot}`);
    if (badge) {
      badge.classList.remove('listening');
      badge.textContent = formatBindLabel(currentBinds[action][slot]) || '+';
    }
    listeningBind = null;
  }
}

function setBind(action, slot, bind) {
  currentBinds[action][slot] = bind;
  recomputeDerivedBinds();
  renderKeyConfig();
  updateMenuControlsDisplay();
}

function getKeyLabel(e) {
  const specialMap = {
    'Space': 'SPACE',
    'ArrowLeft': '←',
    'ArrowRight': '→',
    'ArrowUp': '↑',
    'ArrowDown': '↓',
    'ShiftLeft': 'L-SHIFT',
    'ShiftRight': 'R-SHIFT',
    'ControlLeft': 'L-CTRL',
    'ControlRight': 'R-CTRL',
    'AltLeft': 'L-ALT',
    'AltRight': 'R-ALT',
    'Enter': 'ENTER',
    'Backspace': 'BS',
    'Tab': 'TAB',
    'Escape': 'ESC',
  };
  if (specialMap[e.code]) return specialMap[e.code];
  if (e.key.length === 1) return e.key.toUpperCase();
  return e.code.replace('Key', '').replace('Digit', '');
}

// キー同士・ボタン同士の重複を全枠横断でチェックする（枠の位置は問わない）
function checkConflicts() {
  const identity = (b) => b ? (b.type === 'key' ? ('key:' + b.code) : (b.type + ':' + b.index)) : null;

  // 同じ割り当てを持つ枠（アクション名の列。同じアクションの中の重複も数える）
  const users = {};
  for (const action in currentBinds) {
    currentBinds[action].forEach(b => {
      const id = identity(b);
      if (id) (users[id] = users[id] || []).push(action);
    });
  }
  // 同時に使うモードが無い組み合わせは重複に数えない（PRACTICE 専用の操作と ZONE 発動）
  const PRACTICE_ONLY = ['rewind', 'advance', 'practicePanel', 'cycleTsumo', 'cycleTsumoBack'];
  const exempt = (a, b) => (a === 'zone' && PRACTICE_ONLY.includes(b)) || (b === 'zone' && PRACTICE_ONLY.includes(a));
  const isDupOf = (id, action) => {
    const list = users[id] || [];
    let seenSelf = false;
    for (const other of list) {
      if (other === action && !seenSelf) { seenSelf = true; continue; }
      if (!exempt(action, other)) return true;
    }
    return false;
  };

  let hasDup = false;
  for (const action in currentBinds) {
    currentBinds[action].forEach((b, i) => {
      const badge = document.getElementById(`bind-${action}-${i}`);
      if (!badge) return;
      const id = identity(b);
      const isDup = !!id && isDupOf(id, action);
      if (isDup) hasDup = true;
      badge.style.borderColor = isDup ? 'var(--danger)' : '';
      badge.style.color = isDup ? 'var(--danger)' : '';
    });
  }

  const warnEl = document.getElementById('conflict-warning');
  if (warnEl) warnEl.classList.toggle('show', hasDup);
  const keysTab = document.querySelector('#settings-tab-toggle .opt-btn[data-tab="keys"]');
  if (keysTab) keysTab.classList.toggle('has-warning', hasDup);

  return hasDup;
}

// ─── タブ切替 ───────────────────────────────────────
// 表示を切り替えるだけで、各項目の値は全タブ共通（SAVE / RESET DEFAULT は全タブ分まとめて扱う）。
// 選んだタブはセッション中だけ覚えておき、次に設定画面を開いた時もそのタブから始める。
let currentSettingsTab = 'tuning';

function setSettingsTab(tab) {
  if (!document.querySelector(`.settings-tab-panel[data-tab="${tab}"]`)) return;
  currentSettingsTab = tab;
  document.querySelectorAll('#settings-tab-toggle .opt-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  document.querySelectorAll('.settings-tab-panel').forEach(panel => {
    panel.classList.toggle('active', panel.dataset.tab === tab);
  });
}

function renderSettingsTabs() {
  setSettingsTab(currentSettingsTab);
}

// タブごとの初期化。DISPLAY だけは他の項目と違い、操作の時点で保存される設定なので即保存する。
const SETTINGS_RESET_TABS = {
  tuning: {
    name: 'VOLUME & TUNING',
    hint: '音量・DAS/ARR/DCD・IRS/IHS',
    reset() {
      currentTuning = JSON.parse(JSON.stringify(DEFAULT_TUNING));
      currentVolume = JSON.parse(JSON.stringify(DEFAULT_VOLUME));
      renderTuning();
      renderVolume(); // 内部でBgmManager/SeManagerへも反映される（updateVolumeDisplay経由）
    },
  },
  keys: {
    name: 'KEY CONFIG',
    hint: 'キー割り当て・デッドゾーン',
    reset() {
      currentBinds = normalizeBinds(JSON.parse(JSON.stringify(DEFAULT_BINDS)));
      recomputeDerivedBinds();
      currentGamepadOptions = { deadzone: 0.45 };
      renderKeyConfig();
      renderGamepadOptions();
      updateMenuControlsDisplay();
    },
  },
  display: {
    name: 'DISPLAY',
    hint: '表示設定',
    immediate: true, // SAVE を待たず即保存される
    reset() {
      Object.keys(currentDisplay).forEach((k) => delete currentDisplay[k]);
      Object.assign(currentDisplay, DEFAULT_DISPLAY);
      saveDisplay();
      renderDisplayOptions();
      applyDisplayClasses();
    },
  },
  online: {
    name: 'ONLINE',
    hint: 'Backend URL',
    reset() {
      // Backend URL 入力欄には専用のメモリ変数が無く、DOM要素の値そのものが「現在値」
      // なので、ここで直接空にする（renderOnlineSettings()は呼ばない＝保存値で
      // 上書きされてしまうため）。
      const backendInput = document.getElementById('settings-online-backend');
      if (backendInput) backendInput.value = '';
    },
  },
};

async function resetToDefaults() {
  // ★ 2026-09-14: ここでlocalStorageを直接消していたのをやめた。SAVEを押すまでは
  //   確定させない（設定画面の他の項目と扱いを揃える）＝ SAVE で確定、DISCARD
  //   （保存せずに戻る）で元の保存値に戻せる。
  //   設計 source_assets/memory/tetlabo-v2.2.1-design.md §3.2 問題B。
  // 2026-10-29: 4タブ化に合わせ、確認ダイアログで「表示中のタブだけ」か「すべて」かを選ばせる。
  if (typeof stopListeningBind === 'function') stopListeningBind();
  const cur = SETTINGS_RESET_TABS[currentSettingsTab] || SETTINGS_RESET_TABS.tuning;
  const choice = await TetDialog.choose({
    title: 'RESET DEFAULT',
    message: `${cur.name}（${cur.hint}）を初期値に戻します。\n${cur.immediate ? 'この項目は即反映されます。' : 'SAVE を押すまで確定しません。'}`,
    buttons: [
      { label: 'THIS TAB', value: 'tab', kind: 'danger' },
      { label: 'ALL TABS', value: 'all', kind: 'danger' },
      { label: 'CANCEL', value: 'cancel', kind: 'secondary', cancel: true },
    ],
    initial: 'cancel',
  });
  if (choice === 'tab') cur.reset();
  else if (choice === 'all') Object.values(SETTINGS_RESET_TABS).forEach((t) => t.reset());
  else return;
  window.SeManager?.play('menu_decide');
}

function showToast() {
  const toast = document.getElementById('settings-toast');
  if (!toast) return;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 2000);
}

// メインメニューのコントロール表示を更新する関数
function updateMenuControlsDisplay() {
  // ─── 旧メインメニュー（後方互換） ───
  const grid = document.getElementById('menu-controls-grid');
  if (grid) {
    grid.innerHTML = `
      <span class="ctrl-key">${currentKeys.moveLeft.label}${currentKeys.moveRight.label} / ${formatGamepadBindings(currentGamepadConfig.moveLeft)} + ${formatGamepadBindings(currentGamepadConfig.moveRight)}</span><span class="ctrl-desc">移動</span>
      <span class="ctrl-key">${currentKeys.rotateCW.label} / ${formatGamepadBindings(currentGamepadConfig.rotateCW)}</span><span class="ctrl-desc">右回転</span>
      <span class="ctrl-key">${currentKeys.rotateCCW.label} / ${formatGamepadBindings(currentGamepadConfig.rotateCCW)}</span><span class="ctrl-desc">左回転</span>
      <span class="ctrl-key">${currentKeys.softDrop.label} / ${formatGamepadBindings(currentGamepadConfig.softDrop)}</span><span class="ctrl-desc">ソフトドロップ</span>
      <span class="ctrl-key">${currentKeys.hardDrop.label} / ${formatGamepadBindings(currentGamepadConfig.hardDrop)}</span><span class="ctrl-desc">ハードドロップ</span>
      <span class="ctrl-key">${currentKeys.hold.label} / ${formatGamepadBindings(currentGamepadConfig.hold)}</span><span class="ctrl-desc">ホールド</span>
      <span class="ctrl-key">${currentKeys.pause.label} / ${formatGamepadBindings(currentGamepadConfig.pause)}</span><span class="ctrl-desc">ポーズ</span>
      <span class="ctrl-key">${currentKeys.restart.label} / ${formatGamepadBindings(currentGamepadConfig.restart)}</span><span class="ctrl-desc">リスタート</span>
    `;
  }

  // 準備画面(mode-check)のCONTROLS表示は廃止した（SETTINGSのKEY CONFIGで確認できるため、
  // 画面を短くしてタイトルとSTARTが1画面に収まるようにした）。versus側は据え置き。
  // versus準備画面のCONTROLS表示も廃止した（mode-checkと同様、SETTINGSのKEY CONFIGで確認できる）。
}

// Backend URL 入力欄の生値を正規化する（scheme/末尾スラッシュの除去）。
// saveSettings() と isSettingsDirty() の両方で同じ正規化を通すことで、
// 「保存済み値と現在値を比較する」判定が正しく機能する。
function normalizeBackendUrl(raw) {
  let backendUrl = raw || '';
  if (backendUrl.includes('/')) {
    backendUrl = backendUrl.replace(/(http|ws)s*:\/\//, '');
    backendUrl = backendUrl.replace(/\/+$/, '');
  }
  // 旧サーバーのホスト名は空欄（＝既定のサーバー）として扱う
  if (isLegacyBackendHost(backendUrl)) backendUrl = '';
  return backendUrl;
}

// 既存の saveSettings 関数を書き換えて、保存時にメニュー表示も更新するようにします
// opts.silent: true でトーストを出さない（画面を離れるついでの保存等、見えない場所での保存用）
function saveSettings(opts = {}) {
  saveBinds();
  localStorage.setItem('game_tuning', JSON.stringify(currentTuning));
  localStorage.setItem('game_volume', JSON.stringify(currentVolume));
  saveGamepadOptions();
  if (window._game && typeof window._game.setKeyEvent === 'function'
    && currentGameMode && currentGameMode.id !== 'puyo') window._game.setKeyEvent();
  if (window._puyoGame && typeof window._puyoGame._setKeyHandlers === 'function') window._puyoGame._setKeyHandlers();

  const backendInput = document.getElementById('settings-online-backend');
  const backendUrl = normalizeBackendUrl(backendInput ? backendInput.value : '');
  if (backendInput) backendInput.value = backendUrl;
  localStorage.setItem('tetlaboServerUrl', backendUrl);

  capturePresetFromStorage(); // 使っているプリセットにも書く（音量・Backend URL はプリセットの外）
  updateMenuControlsDisplay(); // ★追加：保存時にメインメニューの表示を更新
  if (!opts.silent) showToast();
  window.CloudSync?.touch?.(); // Discord ログイン中なら端末間共有へ送る（音量と Backend URL は送らない）
}

// config/cloud_sync.js からのみ呼ばれる: アカウントから取り込んだ設定（localStorage へ書き込み済み）を
// メモリ上の値・SETTINGS 画面・進行中のゲームのキー設定へ反映する。
// 呼ぶ側が「SETTINGS に未保存の変更が無い」ことを確かめているので、編集中の値を消すことはない。
//   pulled: 取り込んだ区分の名前。presets なら使っているプリセットの中身を今の設定へ、
//           古い区分（tuning など。プリセット導入前のアカウント）なら今の設定を使っているプリセットへ写す
function applySyncedSettings(pulled) {
  if (typeof stopListeningBind === 'function') stopListeningBind();
  const fromPresets = Array.isArray(pulled) && pulled.includes('presets');
  if (fromPresets) applyActivePresetToStorage();
  _reloadSettingsFromStorage();
  if (!fromPresets) capturePresetFromStorage();
  renderPresetRow();
}

// 保存値（localStorage）を読み直して、メモリ上の値・SETTINGS 画面・進行中のゲームのキー設定へ反映する
function _reloadSettingsFromStorage() {
  Object.keys(currentDisplay).forEach((k) => delete currentDisplay[k]);
  Object.assign(currentDisplay, loadDisplay());
  renderDisplayOptions();
  applyDisplayClasses();
  revertSettings();
  if (window._game && typeof window._game.setKeyEvent === 'function'
    && currentGameMode && currentGameMode.id !== 'puyo') window._game.setKeyEvent();
  if (window._puyoGame && typeof window._puyoGame._setKeyHandlers === 'function') window._puyoGame._setKeyHandlers();
}

// ─── 設定のプリセット（ロードマップ I-3）──────────────────
// 操作系（TUNING・KEY CONFIG・デッドゾーン）と DISPLAY を 3 つまで持ち、SETTINGS の上で切り替える。
//   ・ゲームが読むのは今までどおり game_tuning / game_binds / game_gamepad_options / game_display。
//     これが「使っているプリセット」の中身で、保存（saveSettings・saveDisplay）のたびにプリセットへ写す。
//   ・プリセットの中身と名前は端末間で共有する（tetlabo_presets。config/cloud_sync.js の presets 区分）。
//   ・どのプリセットを使っているかは端末ごと（tetlabo_preset_active。共有しない）。
//   ・音量・Backend URL はプリセットの外（端末ごと・共有しない）。
const PRESET_COUNT = 3;
const PRESETS_KEY = 'tetlabo_presets';
const PRESET_ACTIVE_KEY = 'tetlabo_preset_active';
const PRESET_NAME_MAX = 16;

function presetDefaultName(i) {
  return `PRESET ${i + 1}`;
}

function sanitizePresetName(name, i) {
  const t = String(name == null ? '' : name).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, PRESET_NAME_MAX);
  return t || presetDefaultName(i);
}

// 今の保存値（ゲームが読む値）を 1 つのプリセットの形で
function _presetSnapshot(name) {
  return { name, tuning: loadTuning(), binds: loadBinds(), gamepad: loadGamepadOptions(), display: loadDisplay() };
}

function _readPresetsRaw() {
  try {
    const raw = JSON.parse(localStorage.getItem(PRESETS_KEY) || 'null');
    return raw && typeof raw === 'object' && Array.isArray(raw.list) ? raw : null;
  } catch (e) {
    return null;
  }
}

// 設定をまだ一度も保存していない端末か（プリセットを作らずにおく＝ログインしたらアカウントの分をそのまま取り込む）
function _hasSavedSettings() {
  return ['game_tuning', 'game_binds', 'game_gamepad_options', 'game_display', 'game_keyconfig']
    .some((k) => localStorage.getItem(k) !== null);
}

// 3 つ分そろえて返す。無い・壊れた枠は今の保存値で埋める（初めて作るときは 3 つとも今の設定の写し）
function loadPresets() {
  const raw = _readPresetsRaw();
  const list = [];
  for (let i = 0; i < PRESET_COUNT; i++) {
    const e = raw && raw.list[i] && typeof raw.list[i] === 'object' ? raw.list[i] : null;
    const snap = e ? null : _presetSnapshot(presetDefaultName(i));
    const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
    list.push({
      name: sanitizePresetName(e ? e.name : null, i),
      tuning: (e && obj(e.tuning)) || (snap || _presetSnapshot()).tuning,
      binds: (e && obj(e.binds)) || (snap || _presetSnapshot()).binds,
      gamepad: (e && obj(e.gamepad)) || (snap || _presetSnapshot()).gamepad,
      display: (e && obj(e.display)) || (snap || _presetSnapshot()).display,
    });
  }
  return { v: 1, list };
}

function savePresets(p) {
  try { localStorage.setItem(PRESETS_KEY, JSON.stringify({ v: 1, list: p.list })); } catch (e) { /* 次の保存でまた書く */ }
}

function getActivePresetIndex() {
  const n = parseInt(localStorage.getItem(PRESET_ACTIVE_KEY) || '0', 10);
  return Number.isInteger(n) && n >= 0 && n < PRESET_COUNT ? n : 0;
}

// 今の保存値を使っているプリセットへ写す。変わったら true（呼ぶ側が CloudSync.touch で送る）。
//   force: 設定を保存したことのない端末でもプリセットを作る（切り替え・名前の変更のとき）
function capturePresetFromStorage(force) {
  const raw = _readPresetsRaw();
  if (!raw && !force && !_hasSavedSettings()) return false;
  const p = loadPresets();
  const i = getActivePresetIndex();
  const next = _presetSnapshot(p.list[i].name);
  if (raw && JSON.stringify(p.list[i]) === JSON.stringify(next)) return false;
  p.list[i] = next;
  savePresets(p);
  return true;
}

// 使っているプリセットの中身を保存値へ書く（切り替え・アカウントから取り込んだとき）
function applyActivePresetToStorage() {
  if (!_readPresetsRaw()) return;
  const e = loadPresets().list[getActivePresetIndex()];
  localStorage.setItem('game_tuning', JSON.stringify(e.tuning));
  localStorage.setItem('game_binds', JSON.stringify(e.binds));
  localStorage.setItem('game_gamepad_options', JSON.stringify(e.gamepad));
  localStorage.setItem('game_display', JSON.stringify(e.display));
}

function renderPresetRow() {
  const toggle = document.getElementById('settings-preset-toggle');
  if (!toggle) return;
  const p = _readPresetsRaw() ? loadPresets() : null;
  const active = getActivePresetIndex();
  toggle.querySelectorAll('.opt-btn').forEach((btn) => {
    const i = parseInt(btn.dataset.preset, 10);
    btn.textContent = p ? p.list[i].name : presetDefaultName(i);
    btn.classList.toggle('active', i === active);
  });
}

// PRESET の切り替え。未保存の変更があれば、今のプリセットへ保存するか捨てるかを先に聞く
async function selectPreset(i) {
  if (typeof stopListeningBind === 'function') stopListeningBind();
  const cur = getActivePresetIndex();
  if (!(i >= 0 && i < PRESET_COUNT) || i === cur) { renderPresetRow(); return; }
  if (isSettingsDirty()) {
    const name = (_readPresetsRaw() ? loadPresets().list[cur].name : presetDefaultName(cur));
    const choice = await TetDialog.choose({
      title: 'UNSAVED CHANGES',
      message: `変更が保存されていません。${name} に保存してから切り替えますか？`,
      buttons: [
        { label: 'SAVE & SWITCH', value: 'save', kind: 'primary' },
        { label: 'DISCARD', value: 'discard', kind: 'danger' },
        { label: 'CANCEL', value: 'cancel', kind: 'secondary', cancel: true },
      ],
      initial: 'save',
    });
    if (choice === 'save') saveSettings({ silent: true });
    else if (choice !== 'discard') { renderPresetRow(); return; }
  }
  capturePresetFromStorage(true); // 初めてならここで 3 つ作る（今の設定の写し）
  try { localStorage.setItem(PRESET_ACTIVE_KEY, String(i)); } catch (e) { /* この起動の間だけ */ }
  applyActivePresetToStorage();
  _reloadSettingsFromStorage();
  renderPresetRow();
  window.CloudSync?.touch?.();
}

// 使っているプリセットの名前を変える（すぐ保存。空欄で既定の名前）
async function renamePreset() {
  if (typeof stopListeningBind === 'function') stopListeningBind();
  const i = getActivePresetIndex();
  const before = _readPresetsRaw() ? loadPresets().list[i].name : presetDefaultName(i);
  const r = await TetDialog.choose({
    title: 'RENAME PRESET',
    message: `名前を入力してください（${PRESET_NAME_MAX} 文字まで。空欄で ${presetDefaultName(i)}）`,
    input: { value: before, maxLength: PRESET_NAME_MAX, placeholder: presetDefaultName(i) },
    buttons: [
      { label: 'OK', value: 'ok', kind: 'primary' },
      { label: 'CANCEL', value: 'cancel', kind: 'secondary', cancel: true },
    ],
    initial: 'ok',
  });
  if (!r || r.value !== 'ok') return;
  capturePresetFromStorage(true);
  const p = loadPresets();
  p.list[i].name = sanitizePresetName(r.text, i);
  savePresets(p);
  renderPresetRow();
  window.CloudSync?.touch?.();
}

// ─── 未保存の変更の検知（設計 §3.3）────────────────────
// 「画面に入った時点の状態」を別途記録するのではなく、メモリ上の現在値と
// localStorageの保存値を毎回比較する。入口が複数（メインメニュー／ポーズ）
// あっても取りこぼしが起きない。
// irsDcd は保存値に無ければ dcd と同じ（renderTuning が画面を描くときに足す）。足しただけで「未保存」に見えないよう、比べる前にそろえる
function _tuningForCompare(t) {
  return { ...DEFAULT_TUNING, ...t, irsDcd: t.irsDcd ?? t.dcd };
}
function settingsSnapshot() {
  const backendInput = document.getElementById('settings-online-backend');
  return JSON.stringify({
    b: currentBinds,
    t: _tuningForCompare(currentTuning),
    v: currentVolume,
    g: currentGamepadOptions,
    u: normalizeBackendUrl(backendInput ? backendInput.value : ''),
  });
}
function savedSnapshot() {
  return JSON.stringify({
    b: loadBinds(),
    t: _tuningForCompare(loadTuning()),
    v: loadVolume(),
    g: loadGamepadOptions(),
    u: localStorage.getItem('tetlaboServerUrl') || '',
  });
}
function isSettingsDirty() {
  return settingsSnapshot() !== savedSnapshot();
}

// DISCARD（保存せずに戻る）: メモリ上の状態を保存済みの値へ戻す。
// 音量はBgmManager/SeManagerへも反映しないと、戻った後も変更後の音量のまま
// 鳴り続けてしまう（設計 §3.2 問題A）。
function revertSettings() {
  currentBinds = loadBinds();
  recomputeDerivedBinds();
  currentTuning = loadTuning();
  currentVolume = loadVolume();
  currentGamepadOptions = loadGamepadOptions();
  renderKeyConfig();
  renderTuning();
  renderVolume(); // 内部でBgmManager/SeManagerへも反映される（updateVolumeDisplay経由）
  renderGamepadOptions();
  renderOnlineSettings();
  updateMenuControlsDisplay();
}

// SETTINGS画面のBACK（Escapeもfocus_nav経由でここに来る）。未保存の変更が無ければ
// 即座に戻り、あれば自作ダイアログで確認する（設計 §3）。
async function requestLeaveSettings() {
  // キー入力待ち状態を残したまま離れないよう、判定より前に解除しておく
  // （待機中はcurrentBinds自体は変わっていないので判定への影響はないが、
  //   navigation.js側のswitchPage()も同じ理由で先頭で呼んでいるのに合わせる）
  if (typeof stopListeningBind === 'function') stopListeningBind();
  const dest = window._prevPage || 'main-menu';
  if (!isSettingsDirty()) { navigatePage(dest); return; }

  const choice = await TetDialog.choose({
    title: 'UNSAVED CHANGES',
    message: '変更が保存されていません。保存してから戻りますか？',
    buttons: [
      { label: 'SAVE & BACK', value: 'save', kind: 'primary' },
      { label: 'DISCARD', value: 'discard', kind: 'danger' },
      { label: 'CANCEL', value: 'cancel', kind: 'secondary', cancel: true },
    ],
    initial: 'save',
  });
  if (choice === 'save') { saveSettings({ silent: true }); navigatePage(dest); }
  else if (choice === 'discard') { revertSettings(); navigatePage(dest); }
  // cancel（またはダイアログが値なしで閉じた場合）: SETTINGS画面に留まる
}

document.addEventListener('DOMContentLoaded', () => {
  // ページ読み込み時の初期描画
  renderKeyConfig();
  renderTuning();
  renderVolume();
  renderDisplayOptions();
  renderGamepadOptions();
  renderOnlineSettings();
  updateMenuControlsDisplay(); // ★追加：初期表示でも実行
  // 保存値が使っているプリセットと食い違っていたら（旧 URL からの引き継ぎ・プリセット導入前の端末）保存値に合わせる
  capturePresetFromStorage();
  renderPresetRow();
});
