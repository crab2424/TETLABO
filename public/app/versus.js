// ─────────────────────────────────────────────
// versus.js — VERSUSモード（準備画面〜対戦〜結果・ポーズ）
// （router.js から分割。stopAllGames/switchPage は navigation.js を実行時参照）
// ─────────────────────────────────────────────
// VS SETTINGSページへ遷移
function goToVsSettings() {
  renderVsSettingsPage();
  navigatePage('vs-settings');
}

// VS SETTINGSページから戻る
function backFromVsSettings() {
  navigatePage('versus-check');
}
// ─────────────────────────────────────────────
// 対戦の種類を切り替える（'standard' = 通常 VERSUS / 'zone' = ZONE BATTLE）。
// VS 設定の保存（プロファイル）も一緒に切り替える（config/vs_settings.js）
// 対戦の BGM（ZONE BATTLE は専用の曲。core/base.js zone_battle_bgm）
function _versusBgmKey() {
  return versusBattle === 'zone' ? 'zone_battle_bgm' : 'versus_bgm';
}

// いまの試合が ZONE の対戦か（PAUSE・結果画面の色。PLAY HERE の続きも盤面の状態で決める）
function _isZoneBattleMatch() {
  const g = window._game;
  return !!(g && g.isVersusMode && g.zoneEnabled);
}

function setVersusBattle(battle) {
  versusBattle = battle === 'zone' ? 'zone' : 'standard';
  if (typeof switchVsSettingsProfile === 'function') switchVsSettingsProfile(versusBattle);
}

// ZONE BATTLE はテト同士に固定する。通常 VERSUS で選んでいたルールは退避して、戻ったときに元へ戻す
let _standardVersusRules = null;

function goToVersusCheck() {
  setVersusBattle('standard');
  if (_standardVersusRules) {
    setVersusPlayerRule(_standardVersusRules.player);
    setVersusCpuRule(_standardVersusRules.cpu);
    _standardVersusRules = null;
  }
  navigatePage('versus-check');
}

// ホームの ZONE BATTLE（設計 source_assets/memory/mode/tet_zone/tetlabo-zone-battle-design.md §2.2 案 A）
function goToZoneBattleCheck() {
  if (!_standardVersusRules) _standardVersusRules = { player: versusPlayerRule, cpu: versusCpuRule };
  setVersusBattle('zone');
  setVersusPlayerRule('tet');
  setVersusCpuRule('tet');
  navigatePage('versus-check');
}

// 確認画面の見出し・説明・ルール欄を対戦の種類に合わせる
const VERSUS_CHECK_TEXT = {
  standard: {
    icon: '⚔', label: 'VERSUS', color: 'var(--versus-color, #f5c542)',
    ja: 'CPUと対戦。どちらかがゲームオーバーになった時点で終了。',
    en: 'Battle against CPU. The match ends when either side tops out.',
  },
  zone: {
    icon: '◎', label: 'ZONE BATTLE', color: 'var(--zone-battle-color)',
    ja: 'ZONE ありの CPU 対戦（テト同士）。消したラインをためて ZONE を発動し、終了時にまとめて送りつける。',
    en: 'Battle against CPU with ZONE. TET vs TET only.',
  },
};

function _renderVersusCheckBattle() {
  const t = VERSUS_CHECK_TEXT[versusBattle] || VERSUS_CHECK_TEXT.standard;
  const icon = document.getElementById('versus-check-icon');
  const label = document.getElementById('versus-check-label');
  if (icon) { icon.textContent = t.icon; icon.style.color = t.color; }
  if (label) { label.textContent = t.label; label.style.color = t.color; }
  const ja = document.getElementById('versus-check-desc-ja');
  const en = document.getElementById('versus-check-desc-en');
  if (ja) ja.textContent = t.ja;
  if (en) en.textContent = t.en;
  const rules = document.getElementById('versus-rule-options');
  if (rules) rules.style.display = versusBattle === 'zone' ? 'none' : 'flex';
  // ボタン（START・VS SETTINGS）・サマリーの色を ZONE BATTLE の色へ（src/css/pages/zone.css の .is-zone-battle）
  const page = document.getElementById('versus-check-page');
  if (page) page.classList.toggle('is-zone-battle', versusBattle === 'zone');
}

function setVersusPlayerRule(rule) {
  versusPlayerRule = rule;
  if (rule === 'puyo' && selectedPlayerCpuLevel === 7) selectedPlayerCpuLevel = 6;   // LV7 は tet だけ
  const tetBtn = document.getElementById('opt-rule-player-tet');
  const puyoBtn = document.getElementById('opt-rule-player-puyo');
  if (tetBtn) tetBtn.classList.toggle('active', rule === 'tet');
  if (puyoBtn) puyoBtn.classList.toggle('active', rule === 'puyo');
  window.Assist?.renderVersusOptions();   // DEPTH の上限が rule で変わる（puyo は 3）
  window.Nazo?.decorate();
}

function setVersusCpuRule(rule) {
  versusCpuRule = rule;
  const tetBtn = document.getElementById('opt-rule-cpu-tet');
  const puyoBtn = document.getElementById('opt-rule-cpu-puyo');
  if (tetBtn) tetBtn.classList.toggle('active', rule === 'tet');
  if (puyoBtn) puyoBtn.classList.toggle('active', rule === 'puyo');
  if (rule === 'puyo' && selectedCpuLevel === 7) selectedCpuLevel = 6;   // LV7 は tet だけ
  renderVersusCheck();
}

function renderVersusCheck() {
  _renderVersusCheckBattle();
  const toggle = document.getElementById('cpu-level-toggle');
  if (toggle) {
    toggle.innerHTML = '';
    // tet・puyo とも LV6 まで通常のボタン（LV7 は tet のみ「7」キー）。数字だけにして一行に収める
    const maxLv = 6;
    for (let lv = 1; lv <= maxLv; lv++) {
      const btn = document.createElement('button');
      btn.className = 'opt-btn' + (lv === selectedCpuLevel ? ' active' : '');
      btn.style.minWidth = '40px';
      btn.textContent = String(lv);
      btn.onclick = (function(lvCopy) {
        return function() { setCpuLevel(lvCopy); };
      })(lv);
      toggle.appendChild(btn);
    }
  }
  const descEl = document.getElementById('versus-cpu-desc');
  if (descEl) descEl.textContent = CPU_LEVELS[selectedCpuLevel].desc;
  window.Nazo?.decorate();
}

function setCpuLevel(lv) {
  // LV6 を新たに選んだときは puyo の隠しモード（高速落下で設置）を解除する
  if (lv === 6 && selectedCpuLevel !== 6) window.__cpu6SoftDrop2P = false;
  selectedCpuLevel = lv;
  saveCpuLevel();
  const toggle = document.getElementById('cpu-level-toggle');
  if (toggle) {
    toggle.querySelectorAll('.opt-btn').forEach((btn, idx) => {
      btn.classList.toggle('active', idx + 1 === lv);
    });
  }
  const descEl = document.getElementById('versus-cpu-desc');
  if (descEl) descEl.textContent = CPU_LEVELS[lv].desc;
  window.Nazo?.decorate();
}

// レイアウト切替の実体は src/battle/layout.ts（CPU戦・オンライン戦共通の唯一の編集場所）
function _switchToVersusMixedLayout(playerRule, cpuRule) {
    window.BattleLayout.applyVersusLayout(playerRule, cpuRule);
    // ZONE BATTLE の PHASE の列はテトの盤面が _zoneInit で出し直す（ぷよの盤面に前の試合の表示を残さない）
    document.querySelectorAll('.versus-phase-block').forEach((el) => { el.style.display = 'none'; });
}

// ★ ゲームでは使っていない（2026-11 から試合の乱数は core/game_rng.js）。
//   training/puyo-lv5/tests/gen_js_cases.mjs がこの関数を抜き出して学習用シミュとの一致を
//   見ているため残している。
function createSeededRandom(seed) {
    let s = seed;
    return function() {
        s ^= s << 13;
        s ^= s >> 17;
        s ^= s << 5;
        return (s >>> 0) / 4294967296;
    }
}

// 終了演出中（versusGameOver〜リザルト表示）か。旧 window._versusFinishing の置き換えで、
// 状態の実体は BattleLifecycle(src/battle/lifecycle.ts) が一元管理する
function _versusFinishingNow() {
  const p = window.BattleVersusLifecycle.phase;
  return p === 'roundResolving' || p === 'roundResult';
}

// 1P 側を CPU にするとき（隠しコマンド: 準備画面の Shift+C）のレベル。
// selectedPlayerCpuLevel が null なら 2P と同じ。LV6 は tet / puyo とも隠しレベルとして存在する。
function _playerCpuLevel() {
  return (selectedPlayerCpuLevel == null) ? selectedCpuLevel : selectedPlayerCpuLevel;
}

function _cpuLabel(lv) {
  return 'CPU ' + (CPU_LEVELS[lv] ? CPU_LEVELS[lv].label : ('LV ' + lv));
}

// 対戦中のCPUコントローラ（2P=_cpuController / 1P=_cpuControllerPlayer）を全て止める
function _stopVersusCpuControllers() {
  for (const key of ['_cpuController', '_cpuControllerPlayer']) {
    const ctrl = window[key];
    if (ctrl && typeof ctrl.stop === 'function') ctrl.stop();
  }
}

// ─── CPU TEST の CPU 同士（2026-10-18。1P/2P のルールは別々＝異種対戦可 2026-10-21）──────────────
// CPU TEST の準備画面で OPPONENT を PUYO / TET にすると、ここから VERSUS の盤面・対戦処理で 1P・2P とも CPU を動かす。
// VERSUS 準備画面の設定（ルール）は退避しておき、CPU TEST 側の画面へ戻るときに元へ戻す（endTestCpuVsCpu）。
// 中断・結果の MODE SELECT は CPU TEST の準備画面へ戻る（_versusBackPage）。重み調整パネルを両方の CPU に付ける。
let _testVsSaved = null;

function startTestCpuVsCpu() {
  if (!versusFromTest) _testVsSaved = { versusPlayerRule, versusCpuRule, versusBattle };
  versusFromTest = true;
  versusPlayerRule = testRule;       // 1P = RULE
  versusCpuRule = testOpponent;      // 2P = OPPONENT（'puyo' | 'tet'。1P と違えば異種対戦）
  // BATTLE: ZONE はテト同士のときだけ。選んだほうの VS 設定で戦う
  setVersusBattle(testBattle === 'zone' && testRule === 'tet' && testOpponent === 'tet' ? 'zone' : 'standard');
  versusPlayerIsCpu = true;
  selectedPlayerCpuLevel = testPlayerCpuLevel;      // 2P は selectedCpuLevel（CPU TEST と共通）
  // 準備画面の 7 / Shift+7 は puyo LV6 の「高速落下で設置」（tet の 7 は LV7 の指定なのでフラグは立たない）
  window.__cpu6SoftDrop2P = !!window.__cpu6SoftDrop && versusCpuRule === 'puyo';
  window.__cpu6SoftDrop1P = !!window.__cpu6SoftDropTest1P && versusPlayerRule === 'puyo';
  startVersusGame();
}

function endTestCpuVsCpu() {
  if (!versusFromTest) return;
  versusFromTest = false;
  if (_testVsSaved) {
    versusPlayerRule = _testVsSaved.versusPlayerRule;
    versusCpuRule = _testVsSaved.versusCpuRule;
    setVersusBattle(_testVsSaved.versusBattle);
  }
  _testVsSaved = null;
  versusPlayerIsCpu = false;
  selectedPlayerCpuLevel = null;
  window.__cpu6SoftDrop1P = false;
  window.__cpu6SoftDrop2P = false;
}

// 中断・結果の MODE SELECT の戻り先
function _versusBackPage() {
  return versusFromTest ? 'mode-check' : 'versus-check';
}

function versusResultBack() {
  navigatePage(_versusBackPage());
}

// ─── MOD（隠し機能を使った対戦の印。ロードマップ G・設計 source_assets/memory/versions/v2.6.0~/tetlabo-v2.6.1-design.md §1）───
// 使ったら VS の下と対戦リザルトに MOD を出し、STATS に数えない（リプレイは残す・REPLAYS に MOD の印）。
// CPU TEST から始めた CPU 同士（versusFromTest）は対象外（もともと数えないテスト用のモード）。
//   lv7      … tet の CPU LV7（準備画面の 7 キー）
//   fastDrop … puyo LV6 の「高速落下で設置」（準備画面の 7 / Shift+7）
//   cpuVsCpu … 1P も CPU（準備画面の Shift+C / Shift+数字）
//   swap     … 盤面入れ替え（Shift+Alt+S / 9。app/board_swap.js）
//   branch   … リプレイの PLAY HERE から始めた対戦の続き（core/replay.js _continueVersus）
const VERSUS_MOD_LABELS = {
  lv7: 'CPU LV 7', fastDrop: 'PUYO LV 6 FAST DROP', cpuVsCpu: 'CPU VS CPU', swap: 'BOARD SWAP', branch: 'REPLAY CONTINUE',
};
let versusMods = [];

function setVersusMods(list) {
  versusMods = Array.isArray(list) ? list.filter((m, i) => VERSUS_MOD_LABELS[m] && list.indexOf(m) === i) : [];
  _renderVersusMods();
}

// 試合の途中で MOD になった（盤面入れ替えなど）。数えている STATS はやめる
function addVersusMod(flag) {
  if (!VERSUS_MOD_LABELS[flag] || versusMods.includes(flag)) return;
  versusMods = versusMods.concat([flag]);
  _renderVersusMods();
  window.Stats?.discardVersus();
}

function versusModTitle(list = versusMods) {
  return 'MOD: ' + list.map((m) => VERSUS_MOD_LABELS[m] || m).join(' / ');
}

function _renderVersusMods() {
  const on = versusMods.length > 0;
  for (const id of ['versus-mod-badge', 'versus-result-mod']) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.style.display = on ? '' : 'none';
    el.title = on ? versusModTitle() : '';
  }
}

// 準備画面の選択から、この対戦の MOD を決める
function _versusModsFor(isPlayerCpu, cpuLevel, playerCpuLevel) {
  if (versusFromTest) return [];
  const mods = [];
  if ((versusCpuRule === 'tet' && cpuLevel === 7) || (isPlayerCpu && versusPlayerRule === 'tet' && playerCpuLevel === 7)) mods.push('lv7');
  if ((versusCpuRule === 'puyo' && cpuLevel === 6 && window.__cpu6SoftDrop2P)
      || (isPlayerCpu && versusPlayerRule === 'puyo' && playerCpuLevel === 6 && window.__cpu6SoftDrop1P)) mods.push('fastDrop');
  if (isPlayerCpu) mods.push('cpuVsCpu');
  return mods;
}

async function startVersusGame() {
  // リプレイの PLAY HERE から始めた対戦の続きでは、RESTART・RETRY・R は「PLAY HERE を押した局面からもう一度」
  // （別の対戦へは移らない。MODE SELECT・MAIN MENU で抜ける。core/replay.js retryHere）
  if (window.ReplayManager?.backTo && window.ReplayManager.backTo.data.mode === 'versus') {
    window.ReplayManager.retryHere();
    return;
  }
  // リプレイの再生中（RETRY HERE で続きへ向かう途中も）は対戦を始めない（再生の盤面を壊す）
  const rm = window.ReplayManager;
  if (rm && ((rm.player && rm.player.watching) || rm._autoContinue || rm._goingLive)) return;
  // 開始/再スタートの状態遷移（リトライはどこからでも idle を経由して開始できる）
  const lc = window.BattleVersusLifecycle;
  lc.transition('idle', 'startVersusGame');
  lc.transition('preparing', 'startVersusGame');
  stopAllGames(); // 開始前に完全に状態をリセット
  const sessionId = currentSessionId; // 非同期処理の後でセッションが有効か確認するために保持
  const isStale = () => currentSessionId !== sessionId;

  const isPlayerCpu = !!versusPlayerIsCpu;
  const cpuLevel = selectedCpuLevel;
  const playerCpuLevel = isPlayerCpu ? _playerCpuLevel() : null;
  const cpuConfig = CPU_LEVELS[cpuLevel];
  const mods = _versusModsFor(isPlayerCpu, cpuLevel, playerCpuLevel);

  // ─── ロード（v2.2.3 H）───
  // 画像・SE・BGM・CPU（クラスJS＋思考 worker を ready まで）を揃えてから開始する。
  // 全部揃っていればロード画面は出ない（R リスタート等）。
  const cpuSpecs = [{ level: cpuLevel, rule: versusCpuRule, label: _cpuLabel(cpuLevel) + (isPlayerCpu ? ' (2P)' : '') }];
  if (isPlayerCpu) cpuSpecs.push({ level: playerCpuLevel, rule: versusPlayerRule, label: _cpuLabel(playerCpuLevel) + ' (1P)' });
  const prep = await window.BattleLocalLoading.prepare({
    rules: [versusPlayerRule, versusCpuRule],
    bgmKey: _versusBgmKey(),
    cpus: cpuSpecs,
    isStale,
  });
  if (prep.cancelled) {
    if (isStale()) return; // 別の開始処理に追い越された
    lc.transition('idle', 'startVersusGame cancelled');
    if (prep.cpuFailed) alert('CPUの読み込みに失敗しました。通信状態を確認してもう一度お試しください。');
    switchPage(_versusBackPage());
    return;
  }
  const CpuClass = prep.classes[0];
  const PlayerCpuClass = isPlayerCpu ? prep.classes[1] : null;

  lc.beginRound();
  lc.transition('countdown', 'startVersusGame');
  lc.transition('playing', 'startVersusGame'); // カウントダウンはエンジン内で行うため即 playing 扱い

  switchPage('versus');
  setVersusMods(mods);

  const cpuLevelDisp = document.getElementById('versus-cpu-level-display');
  if (cpuLevelDisp) cpuLevelDisp.textContent = 'CPU ' + cpuConfig.label;

  const cpuSideLabel = document.getElementById('versus-cpu-side-label');
  if (cpuSideLabel) cpuSideLabel.textContent = 'CPU ' + cpuConfig.label;
  const playerSideLabel = document.getElementById('versus-player-side-label');
  if (playerSideLabel) {
    if (playerSideLabel.dataset.defaultText === undefined) playerSideLabel.dataset.defaultText = playerSideLabel.textContent;
    playerSideLabel.textContent = isPlayerCpu ? _cpuLabel(playerCpuLevel) + ' (1P)' : playerSideLabel.dataset.defaultText;
  }

  // 試合のシードと時計を両盤面で共有する（設計: source_assets/memory/record/tetlabo-record-design.md §4.1）。
  // シードは各盤面の初期化（tet: _initGameState / puyo: initGame）で用途別の列になる。
  // ツモの列は両盤面で同じ、おじゃまの穴・列は rngSide で別の列。
  const matchSeed = GameRng.newSeed();
  const matchClock = new GameClock();
  // 1 試合 1 ループ（§4.1 D4）。毎フレーム「時計を進める → 1P → 2P → 描画」の順に回す（core/match_loop.js）
  const matchLoop = new MatchLoop();
  const useMatchLoop = (g) => {
    if (g.loop && g.loop !== matchLoop) g.loop.remove(g); // 前の試合のループに残っていれば抜ける
    g.loop = matchLoop;
    g.cpuReset(); // 前の試合の CPU の予約（前の時計の時刻）を捨てる（core/cpu_port.js）
  };

  const isPlayerPuyo = versusPlayerRule === 'puyo';
  const isCpuPuyo = versusCpuRule === 'puyo';

  // 混合レイアウトの適用
  _switchToVersusMixedLayout(versusPlayerRule, versusCpuRule);

  // ─── Player インスタンス生成 ───
  if (isPlayerPuyo) {
      if (!window._puyoGamePlayer) window._puyoGamePlayer = new PuyoGame('player');
      window._game = window._puyoGamePlayer;
  } else {
      if (!window._tetGamePlayer) window._tetGamePlayer = new Game('player');
      window._game = window._tetGamePlayer;
  }
  window._game.nextMatchSeed = matchSeed;
  window._game.rngSide = 0;
  window._game.clock = matchClock;
  useMatchLoop(window._game);
  window._game.tumoRng = null; // 外から差し込むツモ（tumoRng / rng）はオンライン専用。前の対戦の残りを消す
  window._game.rng = null;

  // ─── CPU インスタンス生成 ───
  if (isCpuPuyo) {
      if (!window._puyoGameCpu) window._puyoGameCpu = new PuyoGame('cpu');
      window._cpuGame = window._puyoGameCpu;
  } else {
      if (!window._tetGameCpu) window._tetGameCpu = new Game('cpu');
      window._cpuGame = window._tetGameCpu;
  }
  window._cpuGame.nextMatchSeed = matchSeed;
  window._cpuGame.rngSide = 1;
  window._cpuGame.clock = matchClock;
  useMatchLoop(window._cpuGame);
  window._cpuGame.tumoRng = null;
  window._cpuGame.rng = null;

  // ─── 共通設定 ───
  window._game.currentMode = 'versus';
  window._game.marathonGoal = Infinity;
  window._game.isVersusMode = true;
  window._game.canvasPrefix = 'player';
  window._game.statsPrefix = 'player';
  window._game._labelsInitialized = false;
  // ★ CPU同士（J）では 1P もCPU操作。入力ハンドラは isCpuControlled で自分を無視する。
  window._game.isCpuControlled = isPlayerCpu;
  if (isPlayerPuyo) window._game.suppressBlink = isPlayerCpu;

  window._cpuGame.currentMode = 'versus';
  window._cpuGame.marathonGoal = Infinity;
  window._cpuGame.isVersusMode = true;
  window._cpuGame.canvasPrefix = 'cpu';
  window._cpuGame.statsPrefix = 'cpu';
  window._cpuGame.isCpuControlled = true;
  window._cpuGame._labelsInitialized = false;
  if (isCpuPuyo) window._cpuGame.suppressBlink = true; // ★ 操作不可のCPU側盤面はPUYO点滅を止める

  // ─── VS設定をエンジンへ注入 ───
  if (typeof applyVsSettings === 'function') {
      applyVsSettings(window._game, window._cpuGame, versusPlayerRule, versusCpuRule);
  }

  // ─── Player 初期化 ───
  if (isPlayerPuyo) {
      await new Promise(resolve => window._game.initGame(resolve));
      if (isStale()) return;
  } else {
      window._game.initMainCanvas();
      window._game.initNextCanvas();
      window._game.initHoldCanvas();
      window._game._initGameState();
      if (!isPlayerCpu) window._game.setKeyEvent();
      window._game.level = 2;
      window._game.updateStatsDisplay();
  }

  // ─── CPU 初期化 ───
  if (isCpuPuyo) {
      await new Promise(resolve => window._cpuGame.initGame(resolve));
      if (isStale()) return;
  } else {
      window._cpuGame.initMainCanvas();
      window._cpuGame.initNextCanvas();
      window._cpuGame.initHoldCanvas();
      window._cpuGame._initGameState();
      window._cpuGame.level = 2;
      window._cpuGame.updateStatsDisplay();
  }

  // ─── カウントダウンとゲーム開始 ───

  // ★ 修正箇所：カウントダウン期間中はポーズを受け付けないよう、ぷよ側の状態を 'starting' に明示的に切り替える
  if (isPlayerPuyo && window._game) window._game.state = 'starting';
  if (isCpuPuyo && window._cpuGame) window._cpuGame.state = 'starting';
  // ★ 修正箇所 ここまで

  // 録画を始める（両盤面の初期化の後。core/replay.js）。CPU は後で作るので名前と種類だけ
  window.ReplayManager?.beginMatch({
    mode: 'versus',
    games: [window._game, window._cpuGame],
    players: [
      isPlayerCpu ? { name: _cpuLabel(playerCpuLevel) + ' (1P)', kind: 'cpu', level: playerCpuLevel } : { name: 'PLAYER', kind: 'human' },
      { name: _cpuLabel(cpuLevel), kind: 'cpu', level: cpuLevel },
    ],
    mods,
  });

  // カウントダウンは試合の時計の予約で進むので、ここから両盤面のフレームを回す
  // （ロード画面の間も。キーの取り込みと DAS の先行チャージもこのループで行う）
  for (const g of [window._game, window._cpuGame]) {
    if (g instanceof PuyoGame) g._startCountdownDas();
    else g.startRenderLoop();
  }

  // ★ CPUコントローラはロード済みクラスから生成する。思考 worker はロード画面で ready 済みの
  //   ものをプールから借りるので、生成直後から workerReady が立っている（v2.2.3 G/H）。
  if (CpuClass) window._cpuController = new CpuClass(window._cpuGame);
  if (PlayerCpuClass) window._cpuControllerPlayer = new PlayerCpuClass(window._game);
  // puyo LV6 の「高速落下で設置」も側ごと（準備画面の 7 = 2P / Shift+7 = 1P）
  if (window._cpuController) window._cpuController.softDropOnly = !!window.__cpu6SoftDrop2P;
  if (window._cpuControllerPlayer) window._cpuControllerPlayer.softDropOnly = !!window.__cpu6SoftDrop1P;
  // アシスト（盤面ガイド）：人が操作するローカル対戦の1P盤面だけ。ONLINE は別経路なので対象外
  if (!isPlayerCpu && window.Assist) window.Assist.attach(window._game, 'versus');
  // 成績（STATS）: 人が 1P を操作する対 CPU 戦だけ数える（CPU 同士・MOD の対戦は数えない。config/stats.js）
  if (!isPlayerCpu && mods.length === 0) {
    window.Stats?.beginVersus({
      game: window._game, myRule: versusPlayerRule, oppRule: versusCpuRule, level: cpuLevel,
      bias: [currentVsSettings.all.attackBias.player ?? 0, currentVsSettings.all.attackBias.cpu ?? 0],
      margin: currentVsSettings.all.marginEnabled ? currentVsSettings.all.marginTime : null,
      zone: versusBattle === 'zone' && versusPlayerRule === 'tet' && versusCpuRule === 'tet',
    });
  }
  // CPU TEST から始めた CPU 同士は1局ごとに記録する（勝敗・TSD・4-LINES・PC・負け方。app/cpu_match_log.js）
  if (versusFromTest && isPlayerCpu && window.CpuMatchLog) {
    window.CpuMatchLog.begin({
      '1P': { game: window._game, cpu: window._cpuControllerPlayer, rule: versusPlayerRule, label: _cpuLabel(playerCpuLevel) },
      '2P': { game: window._cpuGame, cpu: window._cpuController, rule: versusCpuRule, label: _cpuLabel(cpuLevel) },
    });
  } else {
    window.CpuMatchLog?.hideDock();
  }
  // CPU TEST から始めた CPU 同士は重み調整パネルを付ける（保存した変更もここで載せる）
  if (versusFromTest && window.CpuWeightsPanel) {
    window.CpuWeightsPanel.attach([
      { slot: '1P', cpu: window._cpuControllerPlayer },
      { slot: '2P', cpu: window._cpuController },
    ]);
  }

  await window.BattleLocalLoading.reveal();
  if (isStale()) return;

  // 録画: カウントダウンを始めたフレームを残す（ロード画面の長さは毎回違うため。core/replay.js）
  window.ReplayManager?.countdown(window._game);
  runCountdown('player-countdown-overlay', 'player-countdown-text', () => {
    if (isStale()) return; // セッションが変わっていたら開始しない
    if (window.BgmManager) window.BgmManager.play(_versusBgmKey()); // ★ START! のタイミングでBGM開始
    window._game._startGameplay();
    const pc = window._cpuControllerPlayer;
    if (pc && typeof pc.start === 'function') pc.start();
  }, null, undefined, false, matchClock);

  runCountdown('cpu-countdown-overlay', 'cpu-countdown-text', () => {
    if (isStale()) return; // セッションが変わっていたら開始しない
    window._cpuGame._startGameplay();
    const c = window._cpuController;
    if (c && typeof c.start === 'function') c.start();
  }, null, undefined, true, matchClock); // silent: player側と同時に鳴るSEの二重再生を防ぐ

  setupVersusPauseKey();
  if (typeof startVersusCpuWatchdog === 'function') startVersusCpuWatchdog(sessionId);
}

// ─── CPUコントローラの作り直し（v2.2.3）─────────────────────
// 同じクラスで stop() → new → start()。思考 worker は stop() でプールへ返り、新しい方が
// ready 済みのまま借りるので、作り直し直後の1手が即置きになることは無い（G）。
// stop() で isActive=false になるため、旧コントローラが予約していたアクション連鎖
// （setTimeout）は全て自滅する＝盤面入れ替え直後の二重実行（F）も起きない。
// key: '_cpuController'（2P, window._cpuGame）/ '_cpuControllerPlayer'（1P, window._game）
function recreateVersusCpuController(key) {
  const old = window[key];
  if (!old) return null;
  const game = (key === '_cpuControllerPlayer') ? window._game : window._cpuGame;
  const CPUClass = old.constructor;
  // CPU が止めていた重力は stop() が直に戻す（録画に残らない）。フレームの入力の所（_runCpu の中）なら
  // 先に cpuAction で戻して録画に残す（再生で同じフレームに戻り、盤面がずれない）
  if (game && game._cpuRunning && game.gravityDisabled && typeof game.cpuAction === 'function') game.cpuAction('gravity', false);
  if (typeof old.stop === 'function') old.stop();
  const ctrl = new CPUClass(game);
  // ぷよ LV5/LV6 の思考ログの手数・試合の集計を引き継ぐ（作り直しで数え直さない）
  if (old._stats) { ctrl._stats = old._stats; ctrl._turnNo = old._turnNo; }
  // puyo LV6 の隠しモード（高速落下で設置）は作り直しでも引き継ぐ（盤面入れ替え・ウォッチドッグ）
  if (old.softDropOnly !== undefined) ctrl.softDropOnly = old.softDropOnly;
  window.CpuWeightsPanel?.replace(old, ctrl);   // 重み調整パネルで変えた値を新しい CPU にも載せる
  window[key] = ctrl;
  if (typeof ctrl.start === 'function') ctrl.start();
  return ctrl;
}

// ─── CPU停止のウォッチドッグ（v2.2.3 G-3）─────────────────────
// 1つのミノ／ぷよに対して CPU が STALL_MS 以上手を出さない（重力だけで落ちている）状態を検出し、
// コントローラの状態をログに出してから作り直す。通常 CPU は 1 秒未満で置くので、
// 重力任せで落ちきるより十分短い閾値にしている。
// 時間はゲーム時計で測る（画面が隠れてフレームが止まっている間は盤面も CPU も止まっているので、
// 実時間で測ると止まったと見なして作り直してしまう）。作り直しはフレームの入力の所（cpuFrame）で行う
// （試合の途中で盤面の設定を変えるので、録画・再生で同じ所を通すため）
const CPU_STALL_MS = 6000;
let _cpuWatchdogTimer = null;

function stopVersusCpuWatchdog() {
  if (_cpuWatchdogTimer) { clearInterval(_cpuWatchdogTimer); _cpuWatchdogTimer = null; }
}

function startVersusCpuWatchdog(sessionId) {
  stopVersusCpuWatchdog();
  const tracks = {}; // key -> { token, since }
  _cpuWatchdogTimer = setInterval(() => {
    if (currentSessionId !== sessionId) { stopVersusCpuWatchdog(); return; }
    if (window.BattleVersusLifecycle.phase !== 'playing') return;
    const pauseOverlay = document.getElementById('versus-pause-overlay');
    const paused = pauseOverlay && pauseOverlay.classList.contains('active');

    for (const key of ['_cpuController', '_cpuControllerPlayer']) {
      const ctrl = window[key];
      if (!ctrl || !ctrl.isActive || !ctrl.isAutoPlay) { delete tracks[key]; continue; }
      const game = ctrl.game;
      const now = (game && game.clock) ? game.clock.now() : performance.now();
      // 監視対象外の時間帯（ポーズ・カウントダウン・終了演出・ぷよの連鎖中など）は計測し直す
      const idle = paused || !game || game.isPaused || game.isCountingDown || game.isFinishing
        || (game.state && game.state !== 'playing');
      let token = null;
      if (!idle) {
        // ぷよはツモの通し番号を目印にする（ツモが替われば目印も変わる。落下中以外は計測し直す）
        if (game instanceof PuyoGame) token = (game._gs === 'falling') ? ('p' + (game._spawnSeq || 0)) : null;
        else token = game.mino || null;
      }
      if (!token) { delete tracks[key]; continue; }
      const t = tracks[key];
      if (!t || t.token !== token) { tracks[key] = { token, since: now }; continue; }
      if (now - t.since < CPU_STALL_MS) continue;

      console.warn(`[cpu-watchdog] ${key} が ${CPU_STALL_MS}ms 無操作のため作り直します`, {
        className: ctrl.constructor && ctrl.constructor.name,
        workerReady: ctrl.workerReady,
        isCalculating: ctrl.isCalculating,
        isExecutingAction: ctrl.isExecutingAction,
        actionQueue: ctrl.actionQueue ? ctrl.actionQueue.length : undefined,
        hasBestMove: !!ctrl.bestMoveData,
        currentMinoMatches: ctrl.currentMino === game.mino,
        gs: game._gs,
      });
      delete tracks[key];
      if (typeof game.cpuFrame === 'function') {
        game.cpuFrame(() => {
          if (currentSessionId === sessionId && window[key] === ctrl) recreateVersusCpuController(key);
        });
      } else {
        recreateVersusCpuController(key);
      }
    }
  }, 1000);
}

function setupVersusPauseKey() {
  if (window._versusPauseHandler) {
    document.removeEventListener('keydown', window._versusPauseHandler);
  }
  const keys = (typeof loadKeys === 'function') ? loadKeys() : { pause: { codes: ['Escape'] }, restart: { codes: ['KeyR'] } };
  const restartCodes = (keys.restart && keys.restart.codes && keys.restart.codes.length) ? keys.restart.codes : ['KeyR'];
  const pauseCodes = (keys.pause && keys.pause.codes && keys.pause.codes.length) ? keys.pause.codes : ['Escape'];
  window._versusPauseHandler = function(e) {
    const versusPage = document.getElementById('versus-page');
    if (!versusPage || !versusPage.classList.contains('active')) return;
    // オンライン対戦も同じ #versus-page を使う。そのときは CPU 戦のリスタート/ポーズを動かさない
    // （R で CPU 戦が裏で始まる・Esc で CPU 戦のポーズ画面が出る不具合 2026-11-11 online #2）
    if (versusPage.classList.contains('online-battle-active')) return;

    // ★ リスタートキー（versusモードではここで処理する）
    if (restartCodes.includes(e.code)) {
      if (e.repeat) return;
      e.preventDefault();
      // finish演出中はリスタートを受け付けない
      if (_versusFinishingNow()) return;
      restartVersus();
      return;
    }

    if (pauseCodes.includes(e.code)) {
      e.preventDefault();
      toggleVersusPause();
    }
  };
  document.addEventListener('keydown', window._versusPauseHandler);
}

function toggleVersusPause() {
  const overlay = document.getElementById('versus-pause-overlay');
  if (!overlay) return;
  const isPaused = overlay.classList.contains('active');
  if (isPaused) {
    window.SeManager?.play('resume');
    resumeVersus();
  } else {
    // ★ finish演出中はポーズを受け付けない（startカウントダウン中と同じ扱い）
    if (_versusFinishingNow()) return;

    // カウントダウン中はポーズを受け付けない（シングルモードと同じ挙動）
    // Tet(Game)は isCountingDown、PuyoGame は state === 'starting' でカウントダウン中を判定する
    const isGameCounting = (inst) => {
      if (!inst) return false;
      if (inst.isCountingDown) return true;           // Game (Tet)
      if (inst.state === 'starting') return true;     // PuyoGame
      return false;
    };
    // ★ _game/_cpuGame に加えて、ぷよ専用インスタンスも明示的にチェックする
    // ぷよ同士の対戦では _puyoGamePlayer/_puyoGameCpu がカウントダウン中の場合も含める
    if (isGameCounting(window._game) || isGameCounting(window._cpuGame)
        || isGameCounting(window._puyoGamePlayer) || isGameCounting(window._puyoGameCpu)) {
      return;
    }
    window.SeManager?.play('pause');
    if (window._game && typeof window._game.pause === 'function') window._game.pause();
    if (window._cpuGame && typeof window._cpuGame.pause === 'function') window._cpuGame.pause();
    // ③ ポーズ中はBGMを止めず小音量で流し続ける（ぷよ専用インスタンス時もここで確実にダッキング）
    window.BgmManager?.duck();
    overlay.classList.toggle('is-zone-battle', _isZoneBattleMatch());
    overlay.classList.add('active');
  }
}

function resumeVersus() {
  const overlay = document.getElementById('versus-pause-overlay');
  if (overlay) overlay.classList.remove('active');
  if (window._game && typeof window._game.resume === 'function') window._game.resume();
  if (window._cpuGame && typeof window._cpuGame.resume === 'function') window._cpuGame.resume();
  // ③ ポーズ解除でBGM音量を元に戻す
  window.BgmManager?.unduck();
}

function restartVersus() {
  const overlay = document.getElementById('versus-pause-overlay');
  if (overlay) overlay.classList.remove('active');
  startVersusGame();
}

function versusGoToModeSelect() {
  const overlay = document.getElementById('versus-pause-overlay');
  if (overlay) overlay.classList.remove('active');
  window.BattleVersusLifecycle.transition('idle', 'mode select');
  stopAllGames();
  switchPage(_versusBackPage());
}

function restartVersusFromResult() {
  startVersusGame();
}

function versusGameOver(loser) {
  // ★ 二重呼び出し（同時KO等で2回呼ばれると登場アニメが飛ぶ）は遷移不成立で弾く。
  //   roundResolving 中はポーズ/リスタートキーも _versusFinishingNow() で無効になる。
  if (!window.BattleVersusLifecycle.transition('roundResolving', `versusGameOver(${loser})`)) return;
  window.BattleVersusLifecycle.recordWinner(loser === 'player' ? 'cpu' : 'player');
  window.CpuMatchLog?.end(loser);   // CPU TEST の CPU 同士の対局記録（記録中のときだけ残る）
  window.Stats?.endVersus(loser === 'player' ? 'l' : 'w'); // 成績（STATS）。数えている試合が無ければ何もしない

  // ★ 停止処理の実体は src/battle/freeze.ts（window.BattleFreeze）に一本化してある。
  //   オンライン戦も同じ関数を使う。ぷよは isPaused を停止条件に使わず、stop() の後に
  //   state='gameover' を代入しないと _loop() が回り続ける、という作法をここで二重管理しない。
  const stopGame = (gameInst) => {
      if (!gameInst) return;
      const isPuyo = gameInst === window._puyoGame
          || gameInst === window._puyoGamePlayer
          || gameInst === window._puyoGameCpu;
      // 演出中は勝者/敗者とも盤面・NEXTを残す（keepCanvas）
      window.BattleFreeze.freezeGameByRule(gameInst, isPuyo ? 'puyo' : 'tet', { keepCanvas: true });
  };

  // 勝者・敗者とも同じ手順で止める（旧実装は勝者だけ _versusFinishing を立てていたが、
  // 敗者側も _beginGameOver で既に立っているため実質同じ。keepCanvas に統一した）
  stopGame(window._game);
  stopGame(window._cpuGame);
  
  _stopVersusCpuControllers();

  const overlay = document.getElementById('versus-pause-overlay');
  if (overlay) overlay.classList.remove('active');

  // ★ 文言・クラス・表示時間は src/battle/finish_overlay.ts（window.BattleFinish）に一本化。
  //   オンライン戦も同じ関数を使うので、ここで文字列を書かない。
  window.BattleFinish.showFieldFinish('player-', loser === 'player' ? 'lose' : 'win');
  window.BattleFinish.showFieldFinish('cpu-', loser === 'cpu' ? 'lose' : 'win', () => {
    // ★ リザルトでも versus_bgm を引き継ぐ（停止は main-menu / versus-check へ戻った時のみ）
    const isCpuVsCpu = !!versusPlayerIsCpu;
    let winner = (loser === 'player') ? 'CPU' : 'YOU';
    if (isCpuVsCpu) {
      // ★ CPU同士の対戦（v2.2.3 J）: 勝った側を「1P/2P ＋ レベル」で表示
      winner = (loser === 'player')
        ? _cpuLabel(selectedCpuLevel) + ' (2P)'
        : _cpuLabel(_playerCpuLevel()) + ' (1P)';
    }
    const titleEl = document.getElementById('versus-result-title');
    const winnerEl = document.getElementById('versus-result-winner');
    if (titleEl && isCpuVsCpu) {
      titleEl.textContent = (loser === 'player') ? '2P WIN!' : '1P WIN!';
      titleEl.style.color = 'var(--success)';
      titleEl.style.webkitTextFillColor = 'var(--success)';
    } else if (titleEl) {
      if (loser === 'player') {
        titleEl.textContent = 'YOU LOSE';
        titleEl.style.color = 'var(--danger)';
        titleEl.style.webkitTextFillColor = 'var(--danger)';
      } else {
        titleEl.textContent = 'YOU WIN!';
        titleEl.style.color = 'var(--success)';
        titleEl.style.webkitTextFillColor = 'var(--success)';
      }
    }
    if (winnerEl) winnerEl.textContent = winner;

    const winnerRow = document.getElementById('versus-result-winner-row');
    if (winnerRow) winnerRow.style.display = isCpuVsCpu ? '' : 'none';

    // ★ スコア（LINES / MAX CHAINS は右の DETAIL に出すので左には置かない）
    document.getElementById('versus-result-player-score').textContent = window._game ? window._game.score : 0;
    document.getElementById('versus-result-cpu-score').textContent    = window._cpuGame ? window._cpuGame.score : 0;

    // 対戦時間（ポーズを除く。負けた側はトップアウトで止まるので長いほう）とハンデ（ATTACK BIAS。盤面の乗率から読む）
    const timeEl = document.getElementById('versus-result-time');
    if (timeEl) {
      const ms = Math.max(0, ...[window._game, window._cpuGame].map((g) => {
        try { return g && typeof g.getActiveMs === 'function' ? g.getActiveMs() : 0; } catch (e) { return 0; }
      }));
      const m = Math.floor(ms / 60000), s = Math.floor((ms % 60000) / 1000), cs = Math.floor((ms % 1000) / 10);
      timeEl.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
    }
    const hcEl = document.getElementById('versus-result-handicap');
    if (hcEl && typeof vsBiasFromMultiplier === 'function') {
      const [p, c] = [window._game, window._cpuGame].map((g) => vsBiasFromMultiplier(g ? g.vsAttackMultiplier : 1));
      const sign = (b) => (b > 0 ? '+' + b : b < 0 ? String(b) : '±0');
      const [pn, cn] = isCpuVsCpu ? ['1P', '2P'] : ['YOU', 'CPU'];
      hcEl.textContent = (p.bias === 0 && c.bias === 0)
        ? 'NONE'
        : `${pn} ${sign(p.bias)} (${p.pct}%) / ${cn} ${sign(c.bias)} (${c.pct}%)`;
    }

    // 右の列 DETAIL（1P / 2P の 2 列。core/result_detail.js）
    if (window.ResultDetail) {
      const names = isCpuVsCpu
        ? ['1P', '2P']
        : ['YOU', 'CPU'];
      window.ResultDetail.render('versus-result-detail', [window._game, window._cpuGame], { names, versus: true });
    }

    window.BattleVersusLifecycle.transition('roundResult', 'result shown');
    document.getElementById('versus-result-page')?.classList.toggle('is-zone-battle', _isZoneBattleMatch());
    switchPage('versus-result');
  });
}
