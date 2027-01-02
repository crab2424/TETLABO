// ─────────────────────────────────────────────
// modes.js — モード定義・CPU設定・共有state
// （router.js から分割。旧 router.js はバックアップとして残置・未読込）
// ─────────────────────────────────────────────
// 開始カウントダウン（3→2→1→START!）の長さ。START!（=ゲーム開始）に到達するまで約2100ms。
// runCountdown（base.js）が 700ms 間隔で進むのに合わせる。ゲーム開始時のメニューBGMフェードアウトに使用。
const COUNTDOWN_TO_START_MS = 2100;
// ─── モード定義 ───────────────────────────────
const GAME_MODES = {
  marathon: {
    id:          'marathon',
    label:       'MARATHON',
    icon:        '∞',
    description: 'レベルが上がるにつれてミノが加速する。',
    descriptionEn: 'Speed increases as your level rises.',
    color:       'var(--accent)',
  },
  sprint: {
    id:          'sprint',
    label:       'SPRINT',
    icon:        '⚡',
    description: '40ラインのタイムアタック。',
    descriptionEn: 'Clear 40 lines as fast as possible.',
    color:       'var(--accent3)',
  },
  ultra: {
    id:          'ultra',
    label:       'ULTRA',
    icon:        '★',
    description: '2分間のスコアアタック。',
    descriptionEn: 'Score as many points as possible in 2 minutes.',
    color:       'var(--accent2)',
  },
  // ─── ZONEモード（設計 source_assets/memory/tet_zone/tetlabo-zone-design.md）───
  // 中身は MARATHON（150 ライン）＋ ZONE。8 ラインで 1/4 チャージ
  zone: {
    id:          'zone',
    label:       'ZONE',
    icon:        '◎',
    description: 'ラインを消してゲージをため、発動中は消したラインが底にたまる。',
    descriptionEn: 'Charge the meter, then stop time and stack cleared lines at the bottom.',
    color:       'var(--zone-color)',
  },
  test: {
    id:          'test',
    label:       'CPU TEST',
    icon:        '🤖',
    description: 'CPUの動作確認用モードです。',
    descriptionEn: 'Test mode for CPU behavior. ',
    color:       'var(--success)',
  },
  puyo: {
    id:          'puyo',
    label:       'PUYO',
    icon:        '🫧',
    description: 'ぷよモードシングルプレイ。',
    descriptionEn: 'Chain combos to score as high as possible.',
    color:       'var(--accent2)',
  },
  // ─── QUIZモード ───────────────────────────────
  quiz: {
    id:          'quiz',
    label:       'QUIZ',
    icon:        '❓',
    description: '詰めTET・詰めPUYO。決められた手順で条件を満たすモード。',
    descriptionEn: 'Puzzle challenge mode for both Tet and Puyo.',
    color:       '#f58542',
  },
  // ─── PRACTICEモード ───────────────────────────
  // 1人用の練習モード。記録は残さない（tet は _submitRecordIfEligible が未知modeで
  // null を返すので自然に対象外、puyo は engine.js に practice ガードを追加している）。
  practice: {
    id:          'practice',
    label:       'PRACTICE',
    icon:        '🎯',
    description: '自由に練習できるモード。巻き戻し可能・記録なし。',
    descriptionEn: 'Free practice with rewind. No records.',
    // CPU TEST が --success（緑）を使っているため、外枠色が被らないよう
    // ホーム画面の他ボタンにない灰色系にする（他モードカラーとの兼ね合いで新規追加）。
    color:       'var(--practice-color)',
  },
};

// ─── PRACTICEモード用の共有state ────────────────
// 準備画面（renderModeCheck）で編集し、startGameFromModeCheck が PracticeManager へ渡す。
// Phase 1 では RULE / GOAL(NONE・LINES/PUYOS・SCORE) / VALUE のみ。
// 落下速度・NEXT表示数などのゲーム内設定パネルは Phase 2 でここに追加する。
let practiceRule = 'tet';           // 'tet' | 'puyo'
let practiceGoalType = 'none';      // 'none' | 'lines' | 'puyos' | 'score' | 'time'
// 目標値はGOAL種別ごとに別々に覚える（LINES↔SCOREを行き来しても値が壊れないように）
let practiceGoalValues = { lines: 40, puyos: 100, score: 10000, time: 180 };

// PRACTICE: 目標値のプリセット送り（1-2-5系）。←/→ で1段ずつ動かす。
const PRACTICE_GOAL_PRESETS = {
  lines: [10, 20, 40, 50, 100, 200, 500, 999],
  puyos: [10, 20, 50, 100, 200, 500, 999],
  score: [1000, 2000, 5000, 10000, 20000, 50000, 100000,
          200000, 500000, 1000000, 2000000, 5000000, 10000000],
  // 秒単位。GOAL=TIMEのときは残り時間をカウントダウン表示する（設計 §4.4）
  time: [10, 20, 30, 60, 120, 180, 300, 600, 900, 1800, 3600],
};
// 桁スピナー編集モード（§4.2）の桁数と有効範囲
const PRACTICE_GOAL_RANGE = {
  lines: { min: 10,   max: 999,      digits: 3 },
  puyos: { min: 10,   max: 999,      digits: 3 },
  score: { min: 1000, max: 10000000, digits: 8 },
  time:  { min: 10,   max: 3600,     digits: 4 },
};

// ルールで名前が入れ替わる「消した量」系の目標キー
function practiceCountGoalType(rule) {
  return (rule === 'puyo') ? 'puyos' : 'lines';
}

function practiceGoalValue() {
  const v = practiceGoalValues[practiceGoalType];
  return (typeof v === 'number') ? v : 0;
}

function setPracticeRule(rule) {
  if (practiceRule === rule) return;
  practiceRule = rule;
  // ルールを変えると LINES ⇄ PUYOS が入れ替わるので、選択中ならキーを差し替える
  if (practiceGoalType === 'lines' || practiceGoalType === 'puyos') {
    practiceGoalType = practiceCountGoalType(rule);
  }
  renderModeCheck();
}

function setPracticeGoalType(type) {
  if (practiceGoalType === type) return;
  practiceGoalType = type;
  renderModeCheck();
}

// ─── PRACTICE: ツモ順設定（SEQUENCE, Phase 3 §7）───────────────
// RULE を切り替えても消えないよう、tet/puyo で別々に持つ。
// bags[].items: tet は要素1つが「ミノ種別(0-6)または'?'(null)」の配列。
// puyo は要素1つが [上色,下色]（各 1-5 または '?'=null）のペアの配列。
// 実際の編集操作・ランタイム消費は practice_sequence.js が持つ。
// bagOrder: バッグ列の並びを周回ごとにシャッフルするか / slotOrder: バッグ内スロットの
// 並びを周回ごとにシャッフルするか（Phase 4 §5.2。旧 order は bagOrder に一本化した）。
let practiceSequence = {
  tet:  { enabled: false, bagOrder: 'loop', slotOrder: 'loop', bags: [{ items: new Array(7).fill(null) }] },
  puyo: { enabled: false, bagOrder: 'loop', slotOrder: 'loop', bags: [{ items: [[null, null]] }] },
};

// ─── PUYO(シングル)モード用の設定 ────────────────
// 準備画面（renderModeCheck の mode.id==='puyo'）で編集し、startGameFromModeCheck がエンジンへ注入する。
// eraseCount/colorCount が既定（4/4）以外のときはランキング・自己ベストに記録しない
// （落下速度だけの変更は記録対象）。設計: source_assets/memory/v2.2.5/
const PUYO_SINGLE_STORAGE_KEY = 'game_puyo_single_settings';
const PUYO_SINGLE_DEFAULT = { eraseCount: 4, colorCount: 4, fallMs: 250 };
const PUYO_SINGLE_ERASE_OPTIONS = [2, 3, 4, 5, 6];
const PUYO_SINGLE_COLOR_OPTIONS = [2, 3, 4, 5];
// PRACTICE の落下間隔テーブル（practice_panel.js PRACTICE_PUYO_FALL_TABLE）から「落下なし(0)」を除いたもの
const PUYO_SINGLE_FALL_OPTIONS = [250, 180, 120, 80, 50, 30];

function _loadPuyoSingleSettings() {
  const out = { ...PUYO_SINGLE_DEFAULT };
  try {
    const saved = JSON.parse(localStorage.getItem(PUYO_SINGLE_STORAGE_KEY) || 'null');
    if (saved) {
      if (PUYO_SINGLE_ERASE_OPTIONS.includes(saved.eraseCount)) out.eraseCount = saved.eraseCount;
      if (PUYO_SINGLE_COLOR_OPTIONS.includes(saved.colorCount)) out.colorCount = saved.colorCount;
      if (PUYO_SINGLE_FALL_OPTIONS.includes(saved.fallMs)) out.fallMs = saved.fallMs;
    }
  } catch (e) { /* 壊れた保存値は既定に戻す */ }
  return out;
}
let puyoSingleSettings = _loadPuyoSingleSettings();

function setPuyoSingleSetting(key, value) {
  if (!(key in PUYO_SINGLE_DEFAULT) || puyoSingleSettings[key] === value) return;
  puyoSingleSettings[key] = value;
  try { localStorage.setItem(PUYO_SINGLE_STORAGE_KEY, JSON.stringify(puyoSingleSettings)); } catch (e) { /* 保存失敗は無視 */ }
  renderModeCheck();
}

// 記録対象か（落下速度以外が既定のときだけ true）
function isPuyoSingleRecordEligible() {
  return puyoSingleSettings.eraseCount === PUYO_SINGLE_DEFAULT.eraseCount
      && puyoSingleSettings.colorCount === PUYO_SINGLE_DEFAULT.colorCount;
}

// FALL スライダー（値=PUYO_SINGLE_FALL_OPTIONS のインデックス）。再描画するとスライダーのフォーカスが
// 外れるため、保存とラベル更新だけを行う。
function setPuyoSingleFall(idx) {
  const v = PUYO_SINGLE_FALL_OPTIONS[parseInt(idx)];
  if (v === undefined) return;
  puyoSingleSettings.fallMs = v;
  try { localStorage.setItem(PUYO_SINGLE_STORAGE_KEY, JSON.stringify(puyoSingleSettings)); } catch (e) { /* 保存失敗は無視 */ }
  const el = document.getElementById('puyo-single-fall-val');
  if (el) el.textContent = v + 'ms';
}

// 準備画面の option-row HTML（FocusNav は .option-row 内の .option-toggle / スライダーを ←/→ で自動操作する）
function renderPuyoSingleOptionsHtml() {
  const btns = (key, values, pad) => values.map(v =>
    `<button class="opt-btn ${puyoSingleSettings[key] === v ? 'active' : ''}" onclick="setPuyoSingleSetting('${key}', ${v})">${v}</button>`).join('')
    // CONNECT(5個)と値の縦位置を揃えるための不可視ダミー（FocusNav は visibility:hidden を除外する）
    + (pad ? '<button class="opt-btn" style="visibility:hidden" tabindex="-1" aria-hidden="true">0</button>'.repeat(pad) : '');
  const row = (label, inner) => `
    <div class="option-row">
      <span class="option-label">${label}</span>
      ${inner}
    </div>`;
  const note = isPuyoSingleRecordEligible() ? '' :
    '<p class="practice-value-hint">CONNECT / COLORS を変更中は記録されません<br> 規定：4 / 4 </p>';
  const fallIdx = PUYO_SINGLE_FALL_OPTIONS.indexOf(puyoSingleSettings.fallMs);
  return row('CONNECT', `<div class="option-toggle">${btns('eraseCount', PUYO_SINGLE_ERASE_OPTIONS, 0)}</div>`)
       + row('COLORS', `<div class="option-toggle">${btns('colorCount', PUYO_SINGLE_COLOR_OPTIONS, 1)}</div>`)
       + row('FALL', `<div class="option-slider">
            <input type="range" min="0" max="${PUYO_SINGLE_FALL_OPTIONS.length - 1}" step="1" value="${fallIdx}" oninput="setPuyoSingleFall(this.value)">
            <span id="puyo-single-fall-val" class="option-val" style="width:52px">${puyoSingleSettings.fallMs}ms</span>
          </div>`)
       + note;
}

// ─── ZONE モードの設定（設計 tetlabo-zone-design.md Q4。既定は仮決めの値）───
// 準備画面（renderModeCheck の mode.id==='zone'）で編集し、startGameFromModeCheck がエンジンへ入れる。
// 既定以外のときは自己ベスト・ランキングに記録しない（PUYO の CONNECT / COLORS と同じ扱い）
const ZONE_SETTINGS_STORAGE_KEY = 'game_zone_settings';
// ZONE TIME / CHARGE の選択肢と既定値はエンジン（game/tet/zone.js。このファイルより先に読み込む）のものを使う
const ZONE_SETTINGS_DEFAULT = { levelMode: 'up', quarterMs: ZONE_MS_PER_QUARTER, quarterLines: ZONE_QUARTER_LINES_SINGLE };
const ZONE_LEVEL_OPTIONS = ['up', 'fixed'];
const ZONE_TIME_OPTIONS = ZONE_QUARTER_MS_OPTIONS;      // 1/4 ゲージあたりの長さ（ms）
const ZONE_CHARGE_OPTIONS = ZONE_QUARTER_LINES_OPTIONS; // 1/4 ゲージに必要なライン数

function _loadZoneSettings() {
  const out = { ...ZONE_SETTINGS_DEFAULT };
  try {
    const saved = JSON.parse(localStorage.getItem(ZONE_SETTINGS_STORAGE_KEY) || 'null');
    if (saved) {
      if (ZONE_LEVEL_OPTIONS.includes(saved.levelMode)) out.levelMode = saved.levelMode;
      if (ZONE_TIME_OPTIONS.includes(saved.quarterMs)) out.quarterMs = saved.quarterMs;
      if (ZONE_CHARGE_OPTIONS.includes(saved.quarterLines)) out.quarterLines = saved.quarterLines;
    }
  } catch (e) { /* 壊れた保存値は既定に戻す */ }
  return out;
}
let zoneSettings = _loadZoneSettings();

function isZoneRecordEligible() {
  return zoneSettings.levelMode === ZONE_SETTINGS_DEFAULT.levelMode
      && zoneSettings.quarterMs === ZONE_SETTINGS_DEFAULT.quarterMs
      && zoneSettings.quarterLines === ZONE_SETTINGS_DEFAULT.quarterLines;
}

// 再描画すると START LEVEL のスライダーが戻るので、ボタンの選択と説明だけ書き換える
function setZoneSetting(key, value) {
  if (!(key in ZONE_SETTINGS_DEFAULT) || zoneSettings[key] === value) return;
  zoneSettings[key] = value;
  try { localStorage.setItem(ZONE_SETTINGS_STORAGE_KEY, JSON.stringify(zoneSettings)); } catch (e) { /* 保存失敗は無視 */ }
  const color = (GAME_MODES.zone && GAME_MODES.zone.color) || '';
  document.querySelectorAll(`#mode-check-options .opt-btn[data-zone-key="${key}"]`).forEach((btn) => {
    const on = btn.dataset.zoneValue === String(value);
    btn.classList.toggle('active', on);
    btn.style.color = on ? color : '';
    btn.style.borderColor = on ? color : '';
  });
  const hint = document.getElementById('zone-settings-hint');
  if (hint) hint.innerHTML = zoneSettingsHintHtml();
}

// ─── ZONE の表示の縮尺（SCALE。ZONE 本編 §16）───
// 見た目だけ（エンジン・録画・記録には関わらない）。シングルの ZONE の盤面（#container.zone-on）にだけ効く。
// 縮めるときは盤面の底を固定して、空いたぶん枠の上（最大 20 段）が見えるようにする（src/css/pages/zone.css）。
// 記録に関わる zoneSettings とは別に保存する（isZoneRecordEligible・setZoneSetting に混ぜない）
const ZONE_VIEW_STORAGE_KEY = 'game_zone_view_scale';
const ZONE_VIEW_OPTIONS = [100, 90, 80, 70, 60, 50];   // %
const ZONE_VIEW_DEFAULT = 100;
let zoneViewScale = (() => {
  try {
    const v = Number(localStorage.getItem(ZONE_VIEW_STORAGE_KEY));
    if (ZONE_VIEW_OPTIONS.includes(v)) return v;
  } catch (e) { /* 読めなければ既定 */ }
  return ZONE_VIEW_DEFAULT;
})();

// #container に縮尺の変数を入れる。CSS は #container.zone-on のときだけ読むので、ほかのモードでは何も変わらない
function applyZoneViewScale() {
  const c = document.getElementById('container');
  if (c) c.style.setProperty('--zone-view', String(zoneViewScale / 100));
}

function setZoneViewScale(value) {
  if (!ZONE_VIEW_OPTIONS.includes(value) || zoneViewScale === value) return;
  zoneViewScale = value;
  try { localStorage.setItem(ZONE_VIEW_STORAGE_KEY, String(value)); } catch (e) { /* 保存失敗は無視 */ }
  const color = (GAME_MODES.zone && GAME_MODES.zone.color) || '';
  document.querySelectorAll('#mode-check-options .opt-btn[data-zone-view]').forEach((btn) => {
    const on = btn.dataset.zoneView === String(value);
    btn.classList.toggle('active', on);
    btn.style.color = on ? color : '';
    btn.style.borderColor = on ? color : '';
  });
  applyZoneViewScale();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', applyZoneViewScale);
else applyZoneViewScale();

function _zoneSecLabel(ms) {
  return (ms / 1000) + 's';
}

function zoneSettingsHintHtml() {
  const zoneKey = (typeof loadKeys === 'function') ? ((loadKeys().zone || {}).label || '') : '';
  const s = zoneSettings;
  let html = `150 ライン。${s.quarterLines} ラインでゲージ 1/4。1/4 以上たまったら ${zoneKey ? `<b>${zoneKey}</b> キー` : 'ZONE キー'}で発動（1/4 ごとに ${s.quarterMs / 1000} 秒）`;
  if (!isZoneRecordEligible()) html += '<br>LEVEL / ZONE TIME / CHARGE を変更中は記録されません <br> 規定：UP / 8s / 6';
  return html;
}

// 準備画面の option-row HTML（START LEVEL の行の後に並べる）
function renderZoneOptionsHtml() {
  const btns = (key, values, label) => values.map(v =>
    `<button class="opt-btn ${zoneSettings[key] === v ? 'active' : ''}" data-zone-key="${key}" data-zone-value="${v}" onclick="setZoneSetting('${key}', ${typeof v === 'string' ? `'${v}'` : v})">${label(v)}</button>`).join('');
  const row = (label, inner) => `
    <div class="option-row">
      <span class="option-label">${label}</span>
      <div class="option-toggle">${inner}</div>
    </div>`;
  return row('LEVEL', btns('levelMode', ZONE_LEVEL_OPTIONS, v => (v === 'up' ? 'UP' : 'FIXED')))
       + row('ZONE TIME', btns('quarterMs', ZONE_TIME_OPTIONS, _zoneSecLabel))
       + row('CHARGE', btns('quarterLines', ZONE_CHARGE_OPTIONS, v => String(v)))
       + row('SCALE %', ZONE_VIEW_OPTIONS.map(v =>
           `<button class="opt-btn ${zoneViewScale === v ? 'active' : ''}" data-zone-view="${v}" onclick="setZoneViewScale(${v})">${v}</button>`).join(''))
       + `<p class="practice-value-hint" id="zone-settings-hint">${zoneSettingsHintHtml()}</p>`;
}

let testCpuControl = true; 
let testRule = 'tet';

function setTestCpuControl(isOn) {
  testCpuControl = isOn;
  const toggle = document.getElementById('test-cpu-control-toggle');
  if (toggle) {
    toggle.querySelectorAll('.opt-btn').forEach(btn => {
      const isOn_ = btn.textContent === 'ON';
      btn.classList.toggle('active', isOn_ === isOn);
    });
  } else {
    renderModeCheck();
  }
}

function setTestRule(rule) {
  testRule = rule;
  renderModeCheck();   // OPPONENT の行・レベル行を描き直す
}

// ─── CPU TEST の CPU 同士（2026-10-18。異種対戦は 2026-10-21）──────────
// OPPONENT を PUYO / TET にすると 1P・2P とも CPU で対戦する（1P のルール＝RULE、2P のルール＝OPPONENT。
// 異種も可）。盤面・対戦の処理は VERSUS のものを使い（versus.js startTestCpuVsCpu）、
// 終わったら CPU TEST の準備画面へ戻る。2P のレベルは selectedCpuLevel。
let testOpponent = 'none';     // 'none' | 'puyo' | 'tet'（2P CPU のルール）
let testPlayerCpuLevel = 5;    // 1P のレベル（LV6 は 1P LEVEL のボタン／準備画面で Shift+6）
let versusFromTest = false;    // いまの VERSUS 盤面は CPU TEST から始めた CPU 同士か

function setTestOpponent(v) {
  testOpponent = (v === 'puyo' || v === 'tet') ? v : 'none';
  renderModeCheck();
}

// CPU TEST の CPU 同士の BATTLE（'standard' | 'zone'）。ZONE はテト同士のときだけ選べる（それ以外は STANDARD で戦う）。
// 戦うときは選んだほうの VS 設定（通常 VERSUS / ZONE BATTLE の保存）を使う（versus.js startTestCpuVsCpu）
let testBattle = 'standard';

function setTestBattle(v) {
  testBattle = v === 'zone' ? 'zone' : 'standard';
  renderModeCheck();
}

// 対戦の種類（設計 source_assets/memory/mode/tet_zone/tetlabo-zone-battle-design.md §2）。
// 'standard' = 通常 VERSUS（ZONE なし）/ 'zone' = ZONE BATTLE（ZONE あり・テト同士だけ）。
// VERSUS 確認画面・VS 設定の画面は共用で、VS 設定の保存はこれで分ける（versus.js setVersusBattle）
let versusBattle = 'standard';

let currentGameMode = null;
let versusRule = 'tet'; // 既存の互換性のため残す
let versusPlayerRule = 'tet'; // プレイヤー側のルール ('tet' or 'puyo')
let versusCpuRule = 'tet';    // CPU側のルール ('tet' or 'puyo')

// カウントダウン中の中断を防ぐためのセッション管理
let currentSessionId = 0;
// ─── VERSUSモード用グローバル変数 ──────────────
const CPU_LEVELS = {
  1: { label: 'LV 1', desc: '初心者向け', gravityLevel: 1  },
  2: { label: 'LV 2', desc: '初級者向け', gravityLevel: 2  },
  3: { label: 'LV 3', desc: '中級者向け', gravityLevel: 2  },
  4: { label: 'LV 4', desc: '上級者向け', gravityLevel: 2 },
  5: { label: 'LV 5', desc: '最上級者向け', gravityLevel: 2 },
  // tet は VERSUS の準備画面に通常のボタンで出す。puyo（lv5 の学習済み重み版）は準備画面で「6」キーを押すと出現
  6: { label: 'LV 6', desc: 'プロ向け', gravityLevel: 2 },
  // ★ 隠し要素（tet のみ）: 準備画面で「7」キーを押すと出現。clys 型の探索（cpu/tet/lv7）
  //   （設計 source_assets/memory/cpu/tet/lv6-phase1-search-design.md）
  7: { label: 'LV 7', desc: '最強', gravityLevel: 2 },
  // ★ CPU TEST 専用（tet のみ・開発用の環境だけ IS_DEV_HOST）: 参考AI clys（MIT）をそのまま動かす。比較用
  //   （設計 source_assets/memory/cpu/tet/clys-port-design.md）
  8: { label: 'CLYS', desc: '参考AI clys', gravityLevel: 2 },
};
const CPU_LEVEL_STORAGE_KEY = 'tetlabo.cpuLevel';
let selectedCpuLevel = (() => {
  try {
    const v = parseInt(localStorage.getItem(CPU_LEVEL_STORAGE_KEY), 10);
    return (v >= 1 && v <= 6) ? v : 1;   // 隠し(7/8)は保存しても復元しない
  } catch (e) { return 1; }
})();
function saveCpuLevel() {
  try { localStorage.setItem(CPU_LEVEL_STORAGE_KEY, String(selectedCpuLevel)); } catch (e) { /* 保存失敗は無視 */ }
}

// 開発用の環境か（localhost とプレビュー <branch>-citgame.pptlabo.workers.dev）。本番 tetlabo.com は false（旧URL citgame.pptlabo.workers.dev はゲーム画面を出さない）。
// CLYS（レベル 8）は開発用の環境でだけ CPU TEST に出す（quiz.js の _bootQuizEditorTest と同じ判定）
const IS_DEV_HOST = (() => {
  const host = location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost')
      || host.endsWith('-citgame.pptlabo.workers.dev');
})();

// ─── CPU同士の対戦（v2.2.3 J・隠しコマンド）──────────
// 準備画面(versus-check)で「Shift+C」→ 1P もCPUにして開始、「Shift+1〜6」→ 1P CPU のレベルを指定。
// 準備画面を開くたびに通常（1P=プレイヤー／レベル=2Pと同じ）へ戻す（navigation.js switchPage）。
// R リスタート／RETRY では維持する。
let versusPlayerIsCpu = false;
let selectedPlayerCpuLevel = null; // null = 2P と同じレベル

const CPU_CONFIGS = {
  tet: {
    1: { className: 'CPU',  src: 'cpu/tet/lv1/cpu.js?v=13' },
    2: { className: 'CPU2', src: 'cpu/tet/lv2/cpu2.js?v=14' },
    3: { className: 'CPU3', src: 'cpu/tet/lv3/cpu3.js?v=13' },
    4: { className: 'CPU4', src: 'cpu/tet/lv4/cpu4.js?v=18' },
    5: { className: 'CPU5', src: 'cpu/tet/lv5/cpu5.js?v=20' },
    6: { className: 'CPU6', src: 'cpu/tet/lv6/cpu6.js?v=49' },
    7: { className: 'CPU7', src: 'cpu/tet/lv7/cpu7.js?v=22' },
    // 操作系のメソッドを CPU7 から借りるので lv7 を先に読む（deps）
    8: { className: 'CPUClys', deps: [7], src: 'cpu/tet/clys/cpu_clys.js?v=7' }
  },
  puyo: {
    1: { className: 'PuyoCPU',  src: 'cpu/puyo/lv1/cpu1.js?v=5' },  
    2: { className: 'PuyoCPU2', src: 'cpu/puyo/lv2/cpu2.js?v=5' },
    3: { className: 'PuyoCPU3', src: 'cpu/puyo/lv3/cpu3.js?v=5' },
    // ★ lv4 はプロトタイプ拡張で複数ファイルに分割。class 定義(cpu4.js)を必ず先頭に置く。
    //   残りは順不同で PuyoCPU4.prototype を拡張する。cpu_loader.js が配列を順次ロードする。
    //   lv4 は実装に一旦区切りをつけた完成版（DEV_CPU_CLASSES から外しキャッシュ利用）。
    4: { className: 'PuyoCPU4', src: [
        'cpu/puyo/lv4/js/cpu4.js?v=5',
        'cpu/puyo/lv4/js/cpu4_weights.js',
        'cpu/puyo/lv4/js/cpu4_worker_io.js?v=1',
        'cpu/puyo/lv4/js/cpu4_estimate.js',
        'cpu/puyo/lv4/js/cpu4_action.js?v=1',
    ] },
    // ★ lv5 は開発中。lv4 同様プロトタイプ拡張で複数ファイルに分割し、class 定義(cpu5.js)を先頭に置く。
    //   （2026-10-20: DEV_CPU_CLASSES から外した。編集したら下の各ファイルの ?v を上げる）
    5: { className: 'PuyoCPU5', src: [
        'cpu/puyo/lv5/js/core/cpu5.js?v=6',
        'cpu/puyo/lv5/js/weights/cpu5_weights.js?v=9',
        'cpu/puyo/lv5/js/weights/cpu5_modes.js?v=2',
        'cpu/puyo/lv5/js/core/cpu5_worker_io.js?v=14',
        'cpu/puyo/lv5/js/core/cpu5_estimate.js?v=1',
        'cpu/puyo/lv5/js/core/cpu5_action.js?v=3',
    ] },
    // ★ 隠し要素: lv6 = lv5 + 学習済み重み（training/puyo-lv5）。lv5 のクラスを継承するため
    //   deps で lv5 を先に読み込む（cpu_loader.js loadCpuScript）。
    6: { className: 'PuyoCPU6', deps: [5], src: 'cpu/puyo/lv6/js/cpu6.js?v=18' }
  }
};
