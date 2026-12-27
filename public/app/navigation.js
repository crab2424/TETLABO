// ─────────────────────────────────────────────
// navigation.js — 画面遷移(switchPage)・全停止・mode check・シングル開始・ポーズ
// （router.js から分割。読み込みは modes→cpu_loader→versus→navigation の順）
// ─────────────────────────────────────────────
// ─── ゲーム進行の中断・破棄機能 ──────────────
// 進行中の全てのゲーム（tet/PUYO、プレイヤー/CPU）を強制停止し、状態を破棄する
function stopAllGames() {
    currentSessionId++; // セッションを更新し、進行中の非同期処理やカウントダウンを無効化
    window.Stats?.abort(); // 成績（STATS）: 遊んでいる途中なら「途中でやめた」で締める（止める前の値を読む）
    window.Assist?.detach(); // アシストの層・計算を止める
    // ★ BGMの停止/継続は switchPage が遷移先ページに応じて判断する（ここでは止めない）。
    //   これにより RETRY / NEXT LEVEL のようにゲームを再開する経路では BGM を途切れさせず継続できる。
    //   ただしポーズ中のダッキングは解除する（継続するBGMが小音量のまま再開されるのを防ぐ）。
    window.BgmManager?.unduck();

    const stopGameInstance = (gameInst) => {
        if (!gameInst) return;
        // ★ 修正: PuyoGame と Tet (Game) インスタンスを確実に区別して停止処理を行う
        if (gameInst === window._puyoGame || gameInst === window._puyoGamePlayer || gameInst === window._puyoGameCpu) {
            // Puyo の停止処理
            if (typeof gameInst.stop === 'function') {
                gameInst.stop();
            }
            // ★ puyo ゲームの盤面もリセット
            if (typeof gameInst._resetState === 'function') {
                gameInst._resetState();
            }
        } else {
            // tet の停止処理
            if (typeof gameInst.gameOver === 'function') {
                // ★ 修正: startRenderLoop() の rAF ループは終了条件を持たず、stopRenderLoop() でしか
                //   止まらない（設計 §7.C）。これを呼ばないとメニューに戻った後もループが回り続ける。
                if (typeof gameInst.stopRenderLoop === 'function') gameInst.stopRenderLoop();
                if (gameInst.timer) { clearInterval(gameInst.timer); gameInst.timer = null; }
                gameInst._cancelLockTimer();
                gameInst.isPaused = true;
                if (gameInst.isTimerRunning) {
                    gameInst.elapsedTime += gameInst.clock.now() - gameInst.startTime;
                    gameInst.isTimerRunning = false;
                    if (gameInst.timerReqId) cancelAnimationFrame(gameInst.timerReqId);
                }
                if (gameInst._keyDownHandler) document.removeEventListener('keydown', gameInst._keyDownHandler);
                if (gameInst._keyUpHandler)   document.removeEventListener('keyup',   gameInst._keyUpHandler);
                if (gameInst._keyLoop) { clearInterval(gameInst._keyLoop); gameInst._keyLoop = null; }
                // ゲームパッドの読み取り(rAF)も止める。残すとメニューでパッドの RESTART を押したとき
                // 裏で試合が始まる（次の setKeyEvent で作り直される）
                if (gameInst._gamepadLoop) { cancelAnimationFrame(gameInst._gamepadLoop); gameInst._gamepadLoop = null; }
                // 入力のポーリングと押しっぱなしの状態も捨てる。残すと次に CPU 操作で使う盤面
                // （setKeyEvent を呼ばない＝作り直されない）で、前の人の操作・再生の「左を押したまま」が
                // DAS で動き続け、CPU の moveToTargetX と綱引きになって止まる（CPU 同士の VERSUS の 1P）
                gameInst._pollInput = null;
                gameInst.keyState = {};
                if (gameInst._heldCodes) gameInst._heldCodes.clear();
                if (gameInst._inputQueue) gameInst._inputQueue.length = 0;
            }
        }
    };

    // 存在しうる全インスタンスを停止
    stopGameInstance(window._game);
    stopGameInstance(window._cpuGame);
    stopGameInstance(window._puyoGame);
    stopGameInstance(window._puyoGamePlayer);
    stopGameInstance(window._puyoGameCpu);
    stopGameInstance(window._tetGamePlayer);
    stopGameInstance(window._tetGameCpu);

    // 2P CPU（_cpuController）と、CPU同士の対戦（v2.2.3 J）の 1P CPU（_cpuControllerPlayer）
    for (const key of ['_cpuController', '_cpuControllerPlayer']) {
        const ctrl = window[key];
        if (ctrl && typeof ctrl.stop === 'function') ctrl.stop();
        window[key] = null;
    }
    window.CpuWeightsPanel?.detach();   // CPU TEST の重み調整パネル
    if (typeof stopVersusCpuWatchdog === 'function') stopVersusCpuWatchdog();
    // ★ ここで unloadCpuScript() は呼ばない。
    //   stopAllGames() は startVersusGame() / startGameFromModeCheck() の冒頭でも走るため、
    //   ここでアンロードすると loadCpuScript() の「同じクラスなら再利用する」短絡が
    //   構造的に必ず空振りし、リスタート・再戦のたびに CPU のクラスJSを取り直していた。
    //   コントローラの stop()（worker.terminate / RAF キャンセル / 着手予測オーバーレイ消去）は
    //   上で必ず行っているので、残留バグの対策としては従来どおり十分。
    //   スクリプト本体の破棄は switchPage() でメインメニュー / タイトルへ戻るときに行う。

    // カウントダウン・フィニッシュのオーバーレイを消去し、リセット
    document.querySelectorAll('.field-overlay').forEach(el => {
        el.classList.remove('active');
        el.style.opacity = '';
        el.classList.remove('fadeout');
    });
    
    // ZONE の表示（メーター・終了の表示・枠の上のキャンバス）を消す。tet の試合を始めると _zoneInit が出し直す
    const zoneArea = document.getElementById('zone-area');
    if (zoneArea) zoneArea.style.display = 'none';
    document.getElementById('zone-end-popup')?.classList.remove('show');
    document.getElementById('container')?.classList.remove('zone-on', 'zone-active', 'zone-hot', 'zone-last');
    const zoneTop = document.getElementById('zone-top-canvas');
    if (zoneTop) zoneTop.getContext('2d').clearRect(0, 0, zoneTop.width, zoneTop.height);
    // VERSUS の両盤面のぶん（次がぷよ戦でも残らないように）
    for (const pre of ['player', 'cpu']) {
      const a = document.getElementById(`${pre}-zone-area`);
      if (a) a.style.display = 'none';
      document.getElementById(`${pre}-zone-end-popup`)?.classList.remove('show');
      document.getElementById(`versus-${pre}-container`)?.classList.remove('zone-on', 'zone-active', 'zone-hot', 'zone-last');
      const top = document.getElementById(`${pre}-zone-top-canvas`);
      if (top) top.getContext('2d').clearRect(0, 0, top.width, top.height);
    }

    // pause overlay も消す
    document.getElementById('pause-overlay')?.classList.remove('active');
    document.getElementById('versus-pause-overlay')?.classList.remove('active');

    // ─── QUIZマネージャーの破棄（quiz.js）───
    if (typeof _stopQuizIfActive === 'function') _stopQuizIfActive();

    // ─── PRACTICEマネージャーの破棄（practice/practice.js）───
    if (typeof _stopPracticeIfActive === 'function') _stopPracticeIfActive();

    // オーバーレイ内のテキストも消去
    document.querySelectorAll('.countdown-text, .finish-text').forEach(el => {
        el.textContent = '';
        el.className = el.className.replace(/countdown-pop|finish-clear|finish-gameover/g, '').trim();
    });

    document.querySelectorAll('.garbage-gauge, .attack-gauge').forEach(el => {
        el.innerHTML = '';
        if (el.classList.contains('attack-gauge')) {
            el.style.display = 'none';
        }
    });

    // LINESゴール表示をリセット
    const linesGoalEl = document.getElementById('lines-goal');
    if (linesGoalEl) linesGoalEl.textContent = '';

    // ─── PRACTICEのリザルト「REWIND」ボタンをリセット（設計 Phase5 §1）───
    // PracticeManager._renderResult() が display='' にした後、隠す側の処理が
    // どこにも無かったため他モードのリザルトにも残ってしまっていた。
    const practiceRewindBtn = document.getElementById('result-practice-rewind-btn');
    if (practiceRewindBtn) practiceRewindBtn.style.display = 'none';
}
// ─── LINESゴール表示の更新 ──────────────────────
// marathon(150ライン目標時)は "/150"、sprintは "/40"、それ以外は非表示
function updateLinesGoalDisplay(modeId) {
  const el = document.getElementById('lines-goal');
  if (!el) return;
  if (modeId === 'sprint') {
    el.textContent = '/40';
  } else if (modeId === 'marathon' && marathonSelectedGoal !== 'endless') {
    el.textContent = '/' + marathonSelectedGoal;
  } else if (modeId === 'zone') {
    el.textContent = '/150';
  } else {
    el.textContent = '';
  }
}

let marathonSelectedGoal = 150;

function setMarathonGoal(goal) {
  marathonSelectedGoal = goal;
  const btn150     = document.getElementById('opt-goal-150');
  const btnEndless = document.getElementById('opt-goal-endless');
  const color = currentGameMode ? currentGameMode.color : 'var(--accent)';

  // まず両方のインラインスタイルをリセット
  [btn150, btnEndless].forEach(btn => {
    if (!btn) return;
    btn.style.color = '';
    btn.style.borderColor = '';
    btn.classList.remove('active');
  });

  // activeなボタンにだけ色を付ける
  const activeBtn = goal === 150 ? btn150 : btnEndless;
  if (activeBtn) {
    activeBtn.classList.add('active');
    activeBtn.style.color = color;
    activeBtn.style.borderColor = color;
  }

  // ゲーム中にゴールを切り替えた場合の即時反映
  const linesGoalEl = document.getElementById('lines-goal');
  if (linesGoalEl && currentGameMode && currentGameMode.id === 'marathon') {
    linesGoalEl.textContent = goal === 'endless' ? '' : '/' + goal;
  }

  renderModeCheckBest();
}

function updateMarathonLevelDisplay() {
  const val = document.getElementById('marathon-level-slider').value;
  document.getElementById('marathon-level-val').textContent = val;
}

// ─── ページ遷移時のスクロールリセット ──────────────────────────
// overflow:hidden で進行中の慣性スクロールを中断 → scrollTop=0 → 強制 reflow
// → overflow を戻す。これによりペイントとヒットテストのスクロール状態を一致させる。
let _resetScrollRafId = null;
function resetPageScroll() {
  const se = document.scrollingElement || document.documentElement;

  const pin = () => {
    se.scrollTop = 0;
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    window.scrollTo(0, 0);
  };

  // 慣性スクロールを打ち切る（overflow:hidden の間はスクロール自体ができない）
  document.documentElement.style.overflow = 'hidden';
  document.body.style.overflow = 'hidden';
  pin();
  // 強制 reflow でレイアウトを確定
  void document.body.offsetHeight;

  // ★ overflow:hidden を「最低1フレーム」保持するのが肝。
  //   同一フレーム内で overflow を戻すと、コンポジタが scroll=0 のヒットテスト
  //   状態をコミットする前に macOS の慣性スクロールが復活し、
  //   「見た目は上・当たり判定は元の位置」のズレが残る。
  //   2フレーム後に再度 0 へ固定してから overflow を復元することで、
  //   慣性が消えた状態でペイントとヒットテストを一致させる。
  if (_resetScrollRafId) cancelAnimationFrame(_resetScrollRafId);
  _resetScrollRafId = requestAnimationFrame(() => {
    pin();
    _resetScrollRafId = requestAnimationFrame(() => {
      pin();
      void document.body.offsetHeight;
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
      _resetScrollRafId = null;
    });
  });
}

// NAZO の画面の曲。専用の曲を足すときは core/base.js の registerBgm に登録し、その名前に替える
const NAZO_BGM = 'menu_bgm';

// ─────────────────────────────────────────────
// navigatePage  メニュー系の画面どうしの移動。今の画面を短く消してから switchPage する
//
// ★ switchPage 自体は即時のまま（ゲームの開始・リザルト・リプレイ・オンラインなど、呼んだ直後に
//   切り替わっている前提の所が多い）。ボタンと ESC で画面を移るときだけこちらを使う。
// ★ 新旧の画面は同時に出さない（縦に積まれて次の画面が下へ押し出される）。動かすのは透明度だけ
//   （.page を transform で動かすと、中の position:fixed の基準が変わって位置がずれる）。
// 見た目は css/base/animations.css の body.is-leaving-page。秒数は下の PAGE_LEAVE_MS が決める。
// 戻り値: 移り終えた（または取りやめた）ときに解決する Promise
// ─────────────────────────────────────────────
const PAGE_LEAVE_MS = 110;
const PAGE_LEAVE_TO = ['title', 'main-menu', 'mode-check', 'versus-check', 'vs-settings', 'quiz-check', 'settings',
  'credits', 'changelog', 'practice-help', 'ranking', 'replays', 'stats', 'nazo'];
const PAGE_LEAVE_FROM = PAGE_LEAVE_TO.concat(['result', 'versus-result', 'quiz-result']);
let _pageLeave = null; // 退場中 { timer, done }

function _endPageLeave() {
  if (!_pageLeave) return;
  const { timer, done } = _pageLeave;
  _pageLeave = null;
  clearTimeout(timer);
  document.body.classList.remove('is-leaving-page');
  done();
}

function navigatePage(pageId) {
  if (_pageLeave) return _pageLeave.promise; // 退場中の 2 回目の移動は受けない
  const from = document.querySelector('.page.active');
  const fromId = from ? from.id.replace(/-page$/, '') : '';
  const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (still || fromId === pageId || !PAGE_LEAVE_FROM.includes(fromId) || !PAGE_LEAVE_TO.includes(pageId)) {
    switchPage(pageId);
    return Promise.resolve();
  }
  let done;
  const promise = new Promise((resolve) => { done = resolve; });
  const timer = setTimeout(() => {
    // switchPage を通らずに画面が替わっていたら（オンライン）、後から上書きしない
    if (from.classList.contains('active')) switchPage(pageId); // 中で _endPageLeave が走る
    else _endPageLeave();
  }, PAGE_LEAVE_MS);
  _pageLeave = { timer, done, promise };
  document.body.style.setProperty('--page-leave', PAGE_LEAVE_MS + 'ms');
  document.body.classList.add('is-leaving-page');
  return promise;
}

// 退場中のキー（パッドの合成キーも）とクリックは捨てる。消えかけの画面のボタンや START を押させない
// （クリックは CSS の pointer-events: none だけでは止まらない。登場の途中の要素は menuEnter が auto にしている）
for (const type of ['keydown', 'click']) {
  window.addEventListener(type, (e) => {
    if (!_pageLeave || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
}

function switchPage(pageId) {
  _endPageLeave(); // 退場の途中で別の移動が割り込んだら、そちらを優先する

  // キーコンフィグの入力待ち状態を残したまま設定画面から離れると、
  // focus_nav.js のキーボードナビが「待機中バッジあり」判定のまま全ページで停止してしまう。
  // ページ遷移のたびに必ず解除しておく（待機していなければ何もしない）。
  if (typeof stopListeningBind === 'function') stopListeningBind();

  // 録画・再生: 見ている再生の後始末、リザルト画面の WATCH REPLAY の出し入れ（core/replay.js）
  window.ReplayManager?.onSwitchPage(pageId);

  const currentActive = document.querySelector('.page.active');
  if (currentActive && currentActive.id !== 'settings-page') {
    window._prevPage = currentActive.id.replace('-page', '');
  }

  // ★ BGM 切り替え処理
  // メインメニューやタイトルに戻る際はゲーム情報を完全に破棄
  if (pageId === 'main-menu' || pageId === 'title') {
    stopAllGames();
    // 成績（STATS）をアカウントへ送る機会。送っていない変化があるときだけ（config/cloud_sync.js・設計 §6.7）
    window.CloudSync?.flushStats?.();
    // ★ CPUスクリプトの破棄はここ（ゲーム文脈から完全に抜けるとき）だけで行う。
    //   stopAllGames() 側でやってしまうとリスタート・再戦のたびに再ダウンロードになるため。
    //   mode-check や vs-settings を経由して同じLVで再開する場合はロード済みのまま使い回し、
    //   別のLVのクラスも並べて保持する（v2.2.3: className ごとのレジストリ）。
    unloadCpuScript();
    // 使い回していた思考 worker もここで全て破棄する（v2.2.3 G: app/cpu_worker_pool.js）
    if (window.CpuWorkerPool) window.CpuWorkerPool.clear();
    _switchToPuyoLayout(false);
    // ★ リザルト等から戻る際、流れていたBGMをぶつ切りにせず menu_bgm へクロスフェード
    //   （menu_bgm が既に流れていれば crossfadeTo は冪等に継続）
    if (window.BgmManager) window.BgmManager.crossfadeTo('menu_bgm');
  }

  // CPU TEST から始めた CPU 同士は、対戦・結果以外の画面へ移ったら VERSUS の設定を元に戻す（versus.js）
  if (versusFromTest && pageId !== 'versus' && pageId !== 'versus-result') endTestCpuVsCpu();
  // 重み調整パネルはプレイ画面の間だけ出す（結果画面・準備画面では消す。RETRY で付け直す）
  if (pageId !== 'game' && pageId !== 'versus') window.CpuWeightsPanel?.detach();
  // CPU 同士の対局記録の欄（記録は残る）。結果画面でも出す（書き出し・自動再戦の切り替え）
  if (pageId !== 'versus' && pageId !== 'versus-result') window.CpuMatchLog?.hideDock();

  const _animPageId = pageId;

  // 準備画面（mode select 等）もメニューBGM。リザルトから戻った場合はクロスフェードで滑らかに切替。
  // REPLAYS（リプレイの一覧）も同じ。再生をやめて一覧へ戻ったら、リプレイの曲からメニュー曲へ戻す
  const menuPages = ['mode-check', 'versus-check', 'vs-settings', 'quiz-check', 'replays', 'nazo'];
  // CPU同士の対戦（隠しコマンド）は準備画面を開き直したら通常に戻す（v2.2.3 J）
  if (pageId === 'versus-check') {
    if (selectedCpuLevel === 8) selectedCpuLevel = 6; // CLYS は CPU TEST 専用
    if (selectedCpuLevel === 7 && versusCpuRule !== 'tet') selectedCpuLevel = 6; // LV7 は tet だけ
    versusPlayerIsCpu = false;
    selectedPlayerCpuLevel = null;
    window.__cpu6SoftDrop1P = false;
    // 2P の隠しレベル（tet LV7／puyo LV6・高速落下で設置）は selectedCpuLevel と同じく保持する
    // （CPU同士の 1P 側だけ、1P の LV 指定と合わせて開き直しで通常へ戻す）
  }
  if (menuPages.includes(pageId)) {
    // REPLAYS へはリプレイの曲を消し切ってからメニュー曲（REPLAY の出入りは重ねない。core/replay.js と同じ）
    if (window.BgmManager) window.BgmManager[pageId === 'replays' ? 'fadeTo' : 'crossfadeTo'](pageId === 'nazo' ? NAZO_BGM : 'menu_bgm');
  }

  // リザルト画面ではプレイ中のBGMをそのまま引き継ぐ（消さない）。
  // 停止は main-menu / mode select（mode-check・quiz-check・versus-check 等）へ戻った時のみ＝
  // それらのページが menu_bgm に切り替えることで実現する。
  // → quiz-result では quiz_bgm を継続させ、NEXT LEVEL / RETRY でも途切れさせない。

  // ゲーム画面に入るタイミングのBGM制御。
  // ・QUIZ：専用BGM(quiz_bgm)。既に流れていれば play() が冪等に継続（NEXT/RETRYで途切れない）。
  // ・それ以外：メニューBGM(menu_bgm)が流れていればカウントダウンの長さに合わせてフェードアウト。
  //   （versusは START! のタイミングで versus_bgm を鳴らす＝startVersusGame側。
  //    RESTARTでversus_bgm継続中の場合はそのまま流し続ける。）
  if (pageId === 'game' || pageId === 'versus') {
    // 起動時プリロードで取りこぼした（一時的な通信失敗等）SEがあれば、モード開始のたびに
    // 読み直しを試みる（無ければ即座に解決する。読み込み方式自体は変えない）。
    window.AudioLoader?.ensureSeAll?.();
    if (window.BgmManager) {
      if (pageId === 'game' && currentGameMode && currentGameMode.id === 'quiz') {
        window.BgmManager.play('quiz_bgm');
      } else if (window.BgmManager.isCurrent?.('menu_bgm')) {
        // runCountdown は 3→2→1→START! を 700ms間隔で進め、START!（=ゲーム開始）まで約2100ms。
        // シングル/CPU TEST/versus はカウントダウン中に menu_bgm をフェードアウトし、
        // START! のタイミングで各BGMを鳴らす（再生は game.js / p_game.js / startVersusGame 側）。
        window.BgmManager.stop(false, COUNTDOWN_TO_START_MS);
      }
    }
  }

  document.querySelectorAll('.page').forEach(p => {
    p.classList.remove('active');
    // 固定配置のゲームコンテナが前画面の inline 表示を持ち越さないようにする。
    p.style.display = '';
  });

  const target = document.getElementById(pageId + '-page');
  if (target) target.classList.add('active');

  // ★ 設定から game に戻る際、ポーズ画面を復元する。
  // 以前は requestAnimationFrame 1回で次フレームに遅延していたが、タブがバックグラウンド化
  // した瞬間に戻ってくるとrAFが発火せず、ポーズ画面が二度と再表示されない（ゲームは
  // isPaused=true のまま固まる）バグがあった。DOM更新（直上の active 付け替え）は
  // 既に同期的に終わっているので、rAFを待たずその場でクラスを付ける。
  if (pageId === 'game' && window._returnToPause) {
    window._returnToPause = false;
    const overlay = document.getElementById('pause-overlay');
    if (overlay) overlay.classList.add('active');
  }

  // APM/LPM/TIME（HUD拡張）は前局の値をDOMに残したままなので、ゲーム画面へ入る瞬間に
  // '--'へ戻す。ゲーム実体(window._game)の生成はこの後なので、reset しないと
  // 前局の数値がREADY表示中まで残って見える。refresh() は監視タイマー(500ms)を
  // 待たずにrAFループを起こすため（active付与後に呼ぶ必要がある）。
  if ((pageId === 'game' || pageId === 'versus') && window.HudExtras) {
    window.HudExtras.reset();
    window.HudExtras.refresh();
  }

  if (['title', 'main-menu', 'mode-check', 'versus-check', 'vs-settings', 'quiz-check', 'result', 'versus-result', 'quiz-result', 'settings', 'credits', 'changelog', 'practice-help', 'ranking', 'replays', 'stats', 'nazo'].includes(_animPageId)) {
      if (typeof initMenuAnimations === 'function') initMenuAnimations(_animPageId);
  } else {
      if (typeof stopMenuAnimations === 'function') stopMenuAnimations();
  }

  // ★ スクロール位置をリセット（ページ遷移時）
  //   遷移元が縦に長くスクロールされた状態だと、display トグルだけでは
  //   古い scrollY が残り、game/versus の中央固定レイアウトでキャンバスが
  //   上部に切れて固まることがある。
  //   さらに「慣性スクロール(momentum)の最中」に遷移すると、scrollTo だけでは
  //   ペイントは上に戻るのにヒットテスト用のスクロール状態が古いまま残り、
  //   「見た目は上・ボタンの当たり判定は元の位置」というズレが発生する。
  //   そこで overflow を一瞬 hidden にして進行中の慣性スクロールを打ち切り、
  //   scrollTop=0 + 強制 reflow でレイアウト・ヒットテストを確定させてから戻す。
  resetPageScroll();

  const header = document.getElementById('header-area');
  if (header) header.style.display = (pageId === 'settings') ? 'flex' : 'none';

  if (pageId === 'settings') {
    if (typeof renderSettingsTabs === 'function') renderSettingsTabs();
    if (typeof renderKeyConfig === 'function') renderKeyConfig();
    if (typeof renderTuning    === 'function') renderTuning();
    if (typeof renderVolume    === 'function') renderVolume();
    if (typeof renderDisplayOptions === 'function') renderDisplayOptions();
  } else if (pageId === 'versus-check') {
    renderVersusCheck();
    renderVsSettingsSummary();
  } else if (pageId === 'vs-settings') {
    _updateVsSettingsPage();
  } else if (pageId === 'mode-check') {
    renderModeCheck(); 
  } else if (pageId === 'quiz-check') {
    // QUIZモード選択画面のレンダリング（quiz.js）
    if (typeof renderQuizCheck === 'function') renderQuizCheck();
  } else if (pageId === 'practice-help') {
    // KEYS欄を実際のキー割り当てで埋める（設計 Phase6 §9.4）
    if (typeof renderPracticeHelpKeys === 'function') renderPracticeHelpKeys();
  } else if (pageId === 'ranking') {
    if (typeof renderRankingPage === 'function') renderRankingPage();
  } else if (pageId === 'stats') {
    if (typeof renderStatsPage === 'function') renderStatsPage();
    // ログイン中は他の端末の分を取り直す（変わっていれば tetlabo:cloudsync で描き直される。app/stats_page.js）
    window.CloudSync?.refreshStats?.();
  }

  window.Nazo?.onSwitchPage(pageId);
  if (pageId === 'nazo') window.NazoPage?.open();

  // PRACTICE の目標値スピナーが開いたままページを離れると FocusNav.suspended が
  // 残ってキー操作が全ページで止まるため、遷移のたびに必ず畳む。
  if (typeof _practiceResetSpinner === 'function') _practiceResetSpinner();

  // ★ キーボードフォーカスナビゲーション（focus_nav.js）
  if (window.FocusNav) {
    if (['main-menu','mode-check','versus-check','vs-settings','quiz-check',
         'result','versus-result','quiz-result','settings','credits','changelog','practice-help','ranking','replays','stats','nazo'].includes(pageId)) {
      window.FocusNav.activate(pageId);
    } else {
      window.FocusNav.deactivate();
    }
  }
}

function goToModeCheck(modeId) {
  currentGameMode = GAME_MODES[modeId] || GAME_MODES.marathon;
  
  if (modeId === 'quiz') {
    navigatePage('quiz-check');
  } else {
    navigatePage('mode-check');
  }
}


// モード確認画面に自己ベストを表示（記録対象外モードでは非表示）
// 記録やリプレイが無くても欄は残す（有無で下のボタンの位置がずれないように）
function renderModeCheckBest() {
  const row = document.getElementById('mode-check-best-row');
  const el = document.getElementById('mode-check-best');
  if (!row || !el) return;
  _modeCheckRankToken++; // 描画し直すたびに、読み込み中だった古い RANK 応答を無効化する
  const token = ++_modeCheckBestReplayToken;

  const mode = currentGameMode || GAME_MODES.marathon;
  let key = null;
  if (mode.id === 'marathon') key = (marathonSelectedGoal === 'endless') ? 'marathon:endless' : 'marathon:150';
  else if (mode.id === 'sprint') key = 'sprint:40';
  else if (mode.id === 'ultra') key = 'ultra';
  else if (mode.id === 'zone') key = 'zone:150';
  else if (mode.id === 'puyo') key = 'puyo';

  row.style.display = key && window.Records ? '' : 'none'; // 記録を取らないモードには出さない
  if (!key || !window.Records) return;
  const record = window.Records.get(key);

  // BEST と RANK は別 span にする。RANK は応答が来るまで「読み込み中」を入れて最初から枠を確保する
  // （左詰めなので、RANK の文字数が変わっても BEST の位置は動かない）
  const showRank = window.Records.isRanked(key) && !!(window.Account && window.Account.me);
  el.textContent = '';
  el.append(_modeCheckBestPart('mcb-best', 'BEST', record ? window.Records.format(key, record) : '-'));
  if (showRank) {
    const rankPart = _modeCheckBestPart('mcb-rank', 'RANK', record ? '読み込み中' : '-');
    if (record) rankPart.querySelector('strong').classList.add('is-loading');
    el.append(rankPart);
  }

  // 最高記録のリプレイ（app/replays.js に残っていれば見られる）
  const replayBtn = document.getElementById('mode-check-best-replay');
  if (replayBtn) {
    const rid = record && record.meta && record.meta.replayId;
    replayBtn.disabled = true;
    if (rid && window.ReplayStore) {
      window.ReplayStore.get(rid).then((it) => {
        if (it && token === _modeCheckBestReplayToken) replayBtn.disabled = false; // 読み込み中に描き直されたら古い返事は捨てる
      }).catch(() => {});
      replayBtn.onclick = () => window.ReplayManager.watchById(rid, 'mode-check');
    }
  }

  if (showRank && record) _fetchModeCheckRank(key);
}

function _modeCheckBestPart(cls, label, value) {
  const span = document.createElement('span');
  span.className = cls;
  const strong = document.createElement('strong');
  strong.textContent = value;
  span.append(`${label} `, strong);
  return span;
}

let _modeCheckRankToken = 0;
let _modeCheckBestReplayToken = 0;
async function _fetchModeCheckRank(key) {
  const token = ++_modeCheckRankToken;
  let text = '-'; // 記録なし・通信失敗時も欄は残す（位置を動かさない）
  try {
    const res = await fetch(`/api/ranking/me?mode=${encodeURIComponent(key)}`, { credentials: 'same-origin' });
    const data = res.ok ? await res.json() : null;
    if (data && data.hasRecord && typeof data.rank === 'number') text = `#${data.rank}`;
  } catch (e) { /* 失敗時は - */ }
  if (token !== _modeCheckRankToken) return; // 別モードへ切り替わっていたら古い結果は捨てる
  const valEl = document.querySelector('#mode-check-best .mcb-rank strong');
  if (!valEl) return;
  valEl.textContent = text;
  valEl.classList.remove('is-loading');
  // 値の差し替えだけ短くフェードインさせる（アニメをやり直すため一度外して reflow）
  valEl.classList.remove('mcb-rank-in');
  void valEl.offsetWidth;
  valEl.classList.add('mcb-rank-in');
}

function renderModeCheck() {
  const mode = currentGameMode || GAME_MODES.marathon;

  const labelEl = document.getElementById('mode-check-label');
  if (labelEl) {
    labelEl.textContent  = mode.label;
    labelEl.style.color  = mode.color;
  }

  const iconEl = document.getElementById('mode-check-icon');
  if (iconEl) {
    iconEl.textContent = mode.icon;
    iconEl.style.color = mode.color;
  }

  const descJaEl = document.getElementById('mode-check-desc-ja');
  if (descJaEl) descJaEl.textContent = mode.description;

  const descEnEl = document.getElementById('mode-check-desc-en');
  if (descEnEl) descEnEl.textContent = mode.descriptionEn;

  renderModeCheckBest();

  const optionsEl = document.getElementById('mode-check-options');
  if (optionsEl) {
    if (mode.id === 'marathon') {
      optionsEl.style.display = 'flex';
      const startLevel = (window._game && window._game.marathonStartLevel) ? window._game.marathonStartLevel : 1;

      optionsEl.innerHTML = `
        <div class="option-row">
          <span class="option-label">GOAL</span>
          <div class="option-toggle">
            <button class="opt-btn ${marathonSelectedGoal === 150 ? 'active' : ''}" id="opt-goal-150" onclick="setMarathonGoal(150)">150 LINES</button>
            <button class="opt-btn ${marathonSelectedGoal === 'endless' ? 'active' : ''}" id="opt-goal-endless" onclick="setMarathonGoal('endless')">ENDLESS</button>
          </div>
        </div>
        <div class="option-row">
          <span class="option-label">START LEVEL</span>
          <div class="option-toggle" id="marathon-level-toggle"></div>
          <div class="option-slider">
            <input type="range" id="marathon-level-slider" min="1" max="15" value="${startLevel}" oninput="updateMarathonLevelDisplay()">
            <span id="marathon-level-val" class="option-val">${startLevel}</span>
          </div>
        </div>
      `;
      const levelVal = document.getElementById('marathon-level-val');
      if (levelVal) levelVal.style.color = mode.color;
      optionsEl.querySelectorAll('.opt-btn').forEach(btn => {
          btn.style.color = '';
          btn.style.borderColor = '';
      });
      optionsEl.querySelectorAll('.opt-btn.active').forEach(btn => {
          btn.style.color = mode.color;
          btn.style.borderColor = mode.color;
      });
    } else if (mode.id === 'zone') {
      // ZONE: GOAL は 150 固定（ENDLESS は v1 では付けない）。START LEVEL は MARATHON と同じ値を使う
      optionsEl.style.display = 'flex';
      const startLevel = (window._game && window._game.marathonStartLevel) ? window._game.marathonStartLevel : 1;
      optionsEl.innerHTML = `
        <div class="option-row">
          <span class="option-label">START LEVEL</span>
          <div class="option-toggle" id="marathon-level-toggle"></div>
          <div class="option-slider">
            <input type="range" id="marathon-level-slider" min="1" max="15" value="${startLevel}" oninput="updateMarathonLevelDisplay()">
            <span id="marathon-level-val" class="option-val">${startLevel}</span>
          </div>
        </div>
        ${renderZoneOptionsHtml()}
      `;
      const levelVal = document.getElementById('marathon-level-val');
      if (levelVal) levelVal.style.color = mode.color;
      optionsEl.querySelectorAll('.opt-btn.active').forEach(btn => {
        btn.style.color = mode.color;
        btn.style.borderColor = mode.color;
      });
    } else if (mode.id === 'test') {
      optionsEl.style.display = 'flex';
      // OPPONENT を PUYO / TET にすると CPU 同士（異種可）。盤面・対戦は VERSUS のものを使う（versus.js startTestCpuVsCpu）
      const vsCpu = testOpponent !== 'none';
      optionsEl.innerHTML = `
        <div class="option-row">
          <span class="option-label">RULE</span>
          <div class="option-toggle" id="test-rule-toggle">
            <button class="opt-btn ${testRule === 'tet' ? 'active' : ''}" onclick="setTestRule('tet')">TET</button>
            <button class="opt-btn ${testRule === 'puyo' ? 'active' : ''}" onclick="setTestRule('puyo')">PUYO</button>
          </div>
        </div>
        <div class="option-row">
          <span class="option-label">OPPONENT</span>
          <div class="option-toggle" id="test-opponent-toggle">
            <button class="opt-btn ${testOpponent === 'none' ? 'active' : ''}" onclick="setTestOpponent('none')">NONE</button>
            <button class="opt-btn ${testOpponent === 'tet' ? 'active' : ''}" onclick="setTestOpponent('tet')">TET</button>
            <button class="opt-btn ${testOpponent === 'puyo' ? 'active' : ''}" onclick="setTestOpponent('puyo')">PUYO</button>
          </div>
        </div>
        ${vsCpu && testRule === 'tet' && testOpponent === 'tet' ? `
        <div class="option-row">
          <span class="option-label">BATTLE</span>
          <div class="option-toggle" id="test-battle-toggle">
            <button class="opt-btn ${testBattle !== 'zone' ? 'active' : ''}" onclick="setTestBattle('standard')">STANDARD</button>
            <button class="opt-btn ${testBattle === 'zone' ? 'active' : ''}" onclick="setTestBattle('zone')">ZONE</button>
          </div>
        </div>` : ''}
        ${vsCpu ? `
        <div class="option-row">
          <span class="option-label">1P LEVEL</span>
          <div class="option-toggle" id="test-player-cpu-level-toggle"></div>
        </div>` : `
        <div class="option-row">
          <span class="option-label">CPU CONTROL</span>
          <div class="option-toggle" id="test-cpu-control-toggle">
            <button class="opt-btn ${testCpuControl ? 'active' : ''}" onclick="setTestCpuControl(true)">ON</button>
            <button class="opt-btn ${!testCpuControl ? 'active' : ''}" onclick="setTestCpuControl(false)">OFF</button>
          </div>
        </div>`}
        <div class="option-row">
          <span class="option-label">${vsCpu ? '2P LEVEL' : 'CPU LEVEL'}</span>
          <div class="option-toggle" id="test-cpu-level-toggle"></div>
        </div>
      `;
      // LV1〜6 のボタン（puyo の LV6 は隠しキー 6 と同じ＝高速落下設置は解除。puyo の 7 / Shift+7 はキーで指定）
      // TET の LV7 も VERSUS と同じく「7」キーだけ（ボタンは出さない）。PUYO に変えたら LV6 に戻す
      // 参考AI「CLYS」（レベル 8。cpu/tet/clys）のボタンは、TET で開発用の環境（IS_DEV_HOST）のときだけ
      const fillLevels = (toggleId, get, set, rule) => {
        const toggle = document.getElementById(toggleId);
        if (!toggle) return;
        toggle.classList.add('compact');
        if (get() > 6 && rule !== 'tet') set(6);
        for (const lv of [1, 2, 3, 4, 5, 6].concat(rule === 'tet' && IS_DEV_HOST ? 8 : [])) {
          const btn = document.createElement('button');
          btn.dataset.lv = lv;
          btn.className = 'opt-btn' + (lv === get() ? ' active' : '');
          btn.textContent = lv === 8 ? CPU_LEVELS[8].label : String(lv);
          btn.onclick = () => {
            set(lv);
            toggle.querySelectorAll('.opt-btn').forEach(b => b.classList.toggle('active', b === btn));
            window.Nazo?.decorate();
          };
          toggle.appendChild(btn);
        }
      };
      // LV6 を新たに選んだときは puyo の隠しモード(7)を解除（既に LV6 のまま押し直したときは維持）
      fillLevels('test-cpu-level-toggle', () => selectedCpuLevel, (lv) => {
        if (lv === 6 && selectedCpuLevel !== 6) window.__cpu6SoftDrop = false;
        selectedCpuLevel = lv;
        saveCpuLevel();
      }, vsCpu ? testOpponent : testRule);
      if (vsCpu) fillLevels('test-player-cpu-level-toggle', () => testPlayerCpuLevel, (lv) => {
        if (lv === 6 && testPlayerCpuLevel !== 6) window.__cpu6SoftDropTest1P = false;
        testPlayerCpuLevel = lv;
      }, testRule);
    } else if (mode.id === 'practice') {
      optionsEl.style.display = 'flex';
      optionsEl.innerHTML = renderPracticeModeCheckOptions(mode);
    } else if (mode.id === 'puyo') {
      optionsEl.style.display = 'flex';
      optionsEl.innerHTML = renderPuyoSingleOptionsHtml();
    } else if (mode.id === 'quiz') {
      // 選択中のレベル情報を表示
      optionsEl.style.display = 'flex';
      const lv = typeof currentQuizLevel !== 'undefined' && currentQuizLevel;
      if (lv) {
        // 難易度★の生成（_renderDiffStars は quiz.js で定義）
        const diffStarsHtml = (typeof _renderDiffStars === 'function') ? _renderDiffStars(lv.diff) : '';
        const levelTitle = quizLevelLabel(lv); // quiz.js
        const goalText = quizGoalText(lv);

        // ★追加: NEXT情報の動的生成
        let nextInfoText = '';
        if (lv.rule === 'tet' && lv.nextPieces) {
            const tetMap = {0: 'I', 1: 'O', 2: 'T', 3: 'J', 4: 'L', 5: 'S', 6: 'Z'};
            const nextArray = lv.nextPieces.map(p => tetMap[p] || '?');
            nextInfoText = `NEXT: ${nextArray.join(', ')}`;
        } else if (lv.rule === 'puyo' && lv.nextPuyoPairs) {
            const puyoMap = {1: '赤', 2: '青', 3: '紫', 4: '緑', 5: '黄'};
            const nextArray = lv.nextPuyoPairs.map(pair => `[${puyoMap[pair[0]] || '?'}, ${puyoMap[pair[1]] || '?'}]`);
            nextInfoText = `NEXT: ${nextArray.join(', ')}`;
        }

        optionsEl.innerHTML = `
        <div class="option-row" style="flex-direction:column; gap:6px; align-items:flex-start;">
          <span class="option-label" style="color:#f58542;">${_escQuizText(levelTitle)}${diffStarsHtml ? `&nbsp;<span style="font-size:0.8em;">${diffStarsHtml}</span>` : ''}</span>
            <span style="font-size:11px; color:var(--text-dim); letter-spacing:1px;">${_escQuizText(lv.description)}</span>
            ${goalText ? `<span style="font-size:11px; color:#f58542; letter-spacing:1px;">${_escQuizText(goalText)}</span>` : ''}
            ${nextInfoText ? `<span style="font-size:11px; color:var(--text-dim); letter-spacing:1px; word-break: break-all;">${nextInfoText}</span>` : ''}
          </div>
        `;
      } else {
        optionsEl.innerHTML = '';
        optionsEl.style.display = 'none';
      }
    } else {
      optionsEl.style.display = 'none';
      optionsEl.innerHTML = '';
    }
  }

  // QUIZモードの場合、BACKボタンの遷移先をquiz-checkに変更
  const backBtn = document.querySelector('#mode-check-buttons .btn-secondary');
  if (backBtn) {
    if (mode.id === 'quiz') {
      backBtn.setAttribute('onclick', "navigatePage('quiz-check')");
    } else {
      backBtn.setAttribute('onclick', "navigatePage('main-menu')");
    }
  }

  const startBtn = document.getElementById('mode-check-start-btn');
  if (startBtn) {
      if (mode.id === 'quiz') {
      startBtn.classList.remove('btn-primary');
      startBtn.classList.add('btn-quiz-primary');
      startBtn.style.background = '';
    } else {
      startBtn.classList.remove('btn-quiz-primary');
      startBtn.classList.add('btn-primary');
      if (mode.id === 'sprint') {
        startBtn.style.background = 'linear-gradient(135deg, var(--accent3) 0%, var(--accent) 100%)';
      } else if (mode.id === 'ultra') {
        startBtn.style.background = 'linear-gradient(135deg, var(--accent2) 0%, var(--accent) 100%)';
      } else if (mode.id === 'zone') {
        startBtn.style.background = 'linear-gradient(135deg, var(--zone-color) 0%, var(--accent3) 100%)';
      } else {
        startBtn.style.background = 'linear-gradient(135deg, var(--accent) 0%, var(--accent2) 100%)';
      }
    }
  }

  window.Nazo?.decorate(); // 選んでいるルール・LEVEL に合わせて足すもの（nazo/nazo.js）
}

function _applyModePauseSelectStyle(btn) {
  if (!btn) btn = document.getElementById('pause-mode-select-btn');
  if (!btn) return;
  const mode = currentGameMode;
  if (!mode) return;
  btn.style.color = '#fff';
  btn.style.border = 'none';
  if (mode.id === 'sprint') {
    btn.style.background = 'linear-gradient(135deg, var(--accent3) 0%, var(--accent) 100%)';
  } else if (mode.id === 'ultra') {
    btn.style.background = 'linear-gradient(135deg, var(--accent2) 0%, var(--accent) 100%)';
  } else if (mode.id === 'zone') {
    btn.style.background = 'linear-gradient(135deg, var(--zone-color) 0%, var(--accent3) 100%)';
  } else {
    btn.style.background = 'linear-gradient(135deg, var(--accent) 0%, var(--accent2) 100%)';
  }
}

async function startGameFromModeCheck() {
  // リプレイの PLAY HERE から始めた PRACTICE のリザルトの RETRY は RETRY HERE（PLAY HERE の局面から。core/replay.js）
  if (window.ReplayManager?.backTo && window.ReplayManager.backTo.handoff
      && currentGameMode && currentGameMode.id === 'practice') {
    window.ReplayManager.retryHere();
    return;
  }
  // CPU TEST の CPU 同士（OPPONENT: PUYO / TET）は VERSUS の盤面で動かす（versus.js）
  if (currentGameMode && currentGameMode.id === 'test' && testOpponent !== 'none') {
    startTestCpuVsCpu();
    return;
  }
  stopAllGames(); // 開始前に完全に状態をリセット
  const sessionId = currentSessionId;

  //if (!window._game && !window._puyoGame) window._game = new Game();
  //GameManager.setInstance('p1', window._game); // これを追加！

  const modeId = currentGameMode ? currentGameMode.id : 'marathon';

  // ─── CPU TEST: ロード画面（v2.2.3 H）───────────────
  // 旧実装はカウントダウン開始と同時に CPU を非同期ロードしていたため、worker が間に合わないと
  // 自由落下→即置きで始まっていた。VERSUS と同じく CPU（クラス＋思考 worker）と素材が揃ってから
  // 開始する。揃っていればロード画面は出ない。
  let testCpuClass = null;
  if (modeId === 'test') {
    const isStale = () => currentSessionId !== sessionId;
    const prep = await window.BattleLocalLoading.prepare({
      rules: [testRule],
      bgmKey: 'test_bgm',
      cpus: [{ level: selectedCpuLevel, rule: testRule, label: 'CPU ' + CPU_LEVELS[selectedCpuLevel].label }],
      isStale,
    });
    if (prep.cancelled) {
      if (isStale()) return;
      if (prep.cpuFailed) alert('CPUスクリプトの読み込みに失敗しました。');
      switchPage('mode-check');
      return;
    }
    testCpuClass = prep.classes[0];
  }

  // ─── QUIZモード専用処理 ────────────────────────
  if (modeId === 'quiz') {
    // ★ cpu testモードで表示されたEVALエリアをquizモードでは非表示にする
    const evalArea = document.getElementById('eval-area');
    if (evalArea) evalArea.style.display = 'none';
    const garbageArea = document.getElementById('test-garbage-area');
    if (garbageArea) garbageArea.style.display = 'none';
    
    if (typeof startQuizLevel === 'function' && currentQuizLevel) {
      startQuizLevel(currentQuizLevel);
    }
    return;
  }

  // ─── PRACTICEモード専用処理 ───────────────────
  // tet/puyo どちらのエンジンも使うため、共通の下ごしらえ（EVAL/GARBAGEエリアを隠す・
  // レイアウト切替・インスタンス生成）をここで済ませ、進行は PracticeManager に委ねる。
  if (modeId === 'practice') {
    const evalArea = document.getElementById('eval-area');
    if (evalArea) evalArea.style.display = 'none';
    const garbageArea = document.getElementById('test-garbage-area');
    if (garbageArea) garbageArea.style.display = 'none';

    if (typeof startPracticeGame === 'function') startPracticeGame();
    return;
  }

  // ─── PUYO(シングル)モード専用処理
  if (modeId === 'puyo') {
    window._game = null; // ★ tetインスタンスへの参照を切る

    // ★ cpu testモードで表示されたEVALエリアをぷよモードでは非表示にする
    const evalArea = document.getElementById('eval-area');
    if (evalArea) evalArea.style.display = 'none';
    const garbageArea = document.getElementById('test-garbage-area');
    if (garbageArea) garbageArea.style.display = 'none';
    
    // ★ 修正: puyoゲーム用キャンバスをクリア（古い盤面を削除）
    const puyoMainCanvas = document.getElementById('puyo-main-canvas');
    const puyoNextCanvas = document.getElementById('puyo-next-canvas');
    if (puyoMainCanvas) {
        const ctx = puyoMainCanvas.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, puyoMainCanvas.width, puyoMainCanvas.height);
    }
    if (puyoNextCanvas) {
        const ctx = puyoNextCanvas.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, puyoNextCanvas.width, puyoNextCanvas.height);
    }
    
    _switchToPuyoLayout(true);

    // ★ 修正: 前のゲーム状態を完全にクリアするため、新規インスタンスを常に作成
    window._puyoGame = new PuyoGame();
    GameManager.setInstance('p1', window._puyoGame);

    if (window._puyoGame) {
        window._puyoGame.isCpuControlled = false;
        window._puyoGame.isVersusMode = false;
        window._puyoGame.currentMode = 'puyo';
        // 準備画面の設定を注入（エンジンは未定義なら従来値を使う）
        window._puyoGame.vsEraseCount = puyoSingleSettings.eraseCount;
        window._puyoGame.vsColorCount = puyoSingleSettings.colorCount;
        window._puyoGame.practiceFallMs = puyoSingleSettings.fallMs;
        window._puyoGame.recordEligible = isPuyoSingleRecordEligible();
    }

    switchPage('game');
    startPuyoGame();
    return;
  }

  // ─── TESTモード (PUYO) 処理
  if (modeId === 'test' && testRule === 'puyo') {
    _switchToPuyoLayout(true);
    
    // ★ 追加: ここでも PuyoGame インスタンスを登録
    GameManager.setInstance('p1', window._puyoGame);

    if (!window._puyoGame) window._puyoGame = new PuyoGame();
    window._puyoGame.currentMode = 'test';
    window._puyoGame.isVersusMode = false;
    window._puyoGame.isCpuControlled = testCpuControl;

    const evalArea = document.getElementById('eval-area');
    if (evalArea) {
      evalArea.style.display = 'block';
    }
    const garbageAreaPuyo = document.getElementById('test-garbage-area');
    if (garbageAreaPuyo) garbageAreaPuyo.style.display = 'none';

    switchPage('game');
    setupGlobalCpuPauseKey();
    await window.BattleLocalLoading.reveal();
    if (currentSessionId !== sessionId) return;

    window._puyoGame.start(); // ここでカウントダウン開始

    // ロード済みのクラスでアタッチ（_updateLoop は state==='playing' まで待機するので即時生成でOK）
    if (testCpuClass) {
      window._cpuController = new testCpuClass(window._puyoGame);
      window._cpuController.isAutoPlay = testCpuControl;
      window._cpuController.softDropOnly = !!window.__cpu6SoftDrop; // puyo LV6「高速落下で設置」
      window.CpuWeightsPanel?.attach(window._cpuController);          // puyo LV5/LV6 の重み調整パネル（保存した変更もここで載せる）
      if (typeof window._cpuController.start === 'function') {
        window._cpuController.start();
      }
    }
    return;
  }

  // レイアウトをテト側に戻す
  _switchToPuyoLayout(false);

  // 未定義の場合はインスタンスを作成
  if (!window._game || typeof window._game.initMainCanvas !== 'function') {
      window._game = new Game();
  }

  // ★ 追加: テトの場合はここで Game インスタンスを登録
  GameManager.setInstance('p1', window._game);

  window._game.currentMode = modeId;
  window._game.isVersusMode = false;
  window._game.canvasPrefix = null;
  window._game.statsPrefix = null;
  window._game._labelsInitialized = false;
  window._game.isCpuControlled = false;
  window._game.initMainCanvas();
  window._game.initNextCanvas();
  window._game.initHoldCanvas();

  if (modeId === 'marathon') {
    window._game.marathonGoal = (marathonSelectedGoal === 'endless') ? Infinity : 150;
    const levelSlider = document.getElementById('marathon-level-slider');
    window._game.marathonStartLevel = levelSlider ? parseInt(levelSlider.value, 10) : 1;
  } else if (modeId === 'zone') {
    // ZONE は MARATHON と同じ値で進む（ゴール 150 固定。設計 tetlabo-zone-design.md §3・§8）
    window._game.marathonGoal = 150;
    const levelSlider = document.getElementById('marathon-level-slider');
    window._game.marathonStartLevel = levelSlider ? parseInt(levelSlider.value, 10) : 1;
    // 準備画面の ZONE 設定（modes.js zoneSettings）。既定以外は記録しない
    window._game.zoneFixedLevel = zoneSettings.levelMode === 'fixed';
    window._game.zoneQuarterMsSetting = zoneSettings.quarterMs;
    window._game.zoneQuarterLinesSetting = zoneSettings.quarterLines;
    window._game.zoneRecordEligible = isZoneRecordEligible();
    // 表示の縮尺（見た目だけ。modes.js）
    if (typeof applyZoneViewScale === 'function') applyZoneViewScale();
  }

  const evalArea = document.getElementById('eval-area');
  if (evalArea) {
    evalArea.style.display = (modeId === 'test') ? 'block' : 'none';
  }
  const garbageAreaTet = document.getElementById('test-garbage-area');
  if (garbageAreaTet) {
    garbageAreaTet.style.display = (modeId === 'test') ? 'block' : 'none';
  }

  switchPage('game');
  updateLinesGoalDisplay(modeId);
  setupGlobalCpuPauseKey();
  if (modeId === 'test') {
    await window.BattleLocalLoading.reveal();
    if (currentSessionId !== sessionId) return;
  }

  if (modeId === 'test' && testRule === 'tet') {
    window._game.isCpuControlled = testCpuControl;
  }

  window._game.start();

  // ★ ロード済みのクラスでアタッチして操作開始（思考 worker はロード画面で ready 済み）
  if (modeId === 'test' && testRule === 'tet' && testCpuClass) {
    window._cpuController = new testCpuClass(window._game);
    window._cpuController.isAutoPlay = testCpuControl;
    window.CpuWeightsPanel?.attach(window._cpuController);   // tet LV5/LV6 の重み調整パネル
    if (typeof window._cpuController.start === 'function') {
        window._cpuController.start();
    }
  }
}

// ─── テストモード用: コンソールからおじゃまラインを送る ──────────────
// 使い方: testGarbage(5)  → 5ラインをキューに入れる（1500ms後にready）
window.testGarbage = function(lines) {
  lines = Math.max(1, Math.min(20, parseInt(lines) || 1));
  const game = window._game;
  if (!game || !Array.isArray(game.garbageQueue)) {
    console.warn('[testGarbage] アクティブなtetゲームが見つかりません');
    return;
  }
  const garbageObj = { amount: lines, holes: [], ready: false };
  game.garbageQueue.push(garbageObj);
  setTimeout(() => {
    if (game.garbageQueue.includes(garbageObj) && garbageObj.amount > 0) {
      garbageObj.ready = true;
    }
  }, 1500);
  console.log(`[testGarbage] ${lines}ライン投入（1500ms後に降下）`);
};

(function setupTitleScreen() {
  const titlePage = document.getElementById('title-page');
  if (!titlePage) return;

  titlePage.addEventListener('click', function () {
    navigatePage('main-menu');
  });

  document.addEventListener('keydown', function onTitleKey(e) {
    if (!document.getElementById('title-page').classList.contains('active')) return;
    if (['F1','F2','F3','F4','F5','F6','F7','F8','F9','F10','F11','F12',
        'Tab','CapsLock','ScrollLock','NumLock','PrintScreen','Pause'].includes(e.key)) return;
    // 同一keydownが focus_nav.js の Enter ハンドラに伝播して
    // メインメニュー先頭ボタン(MARATHON)を起動してしまうのを防ぐ
    e.preventDefault();
    e.stopImmediatePropagation();
    navigatePage('main-menu');
  }, true);

  // 初期ロード時（HTMLのactiveクラスで表示）もメニューと同じ登場演出を再生
  if (typeof initMenuAnimations === 'function') initMenuAnimations('title');
})();

function _switchToPuyoLayout(isPuyo) {
  const tetCanvases = ['main-canvas', 'next-canvas', 'hold-canvas'];
  const puyoCanvases   = ['puyo-main-canvas', 'puyo-next-canvas'];

  tetCanvases.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = isPuyo ? 'none' : '';
  });

  puyoCanvases.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = isPuyo ? '' : 'none';
  });

  const labelLevel = document.getElementById('label-level');
  const labelLines = document.getElementById('label-lines');
  const labelNext  = document.getElementById('label-next');
  const labelHold  = document.getElementById('label-hold');

  if (isPuyo) {
    if (labelLevel) labelLevel.textContent = 'MAX CHAIN';
    if (labelLines) labelLines.textContent = 'CHAIN';
    if (labelNext)  labelNext.style.display  = 'none'; 
    if (labelHold)  labelHold.style.display  = 'none'; 
  } else {
    if (labelLevel) labelLevel.textContent = 'LEVEL';
    if (labelLines) labelLines.textContent = 'LINES';
    if (labelNext)  labelNext.style.display  = '';
    if (labelHold)  labelHold.style.display  = '';
  }

  const resLevelLabel = document.getElementById('result-label-level');
  const resLinesLabel = document.getElementById('result-label-lines');
  if (isPuyo) {
    if (resLevelLabel) resLevelLabel.textContent = 'MAX CHAIN';
    if (resLinesLabel) resLinesLabel.textContent = 'CLEARED PUYOS';
  } else {
    if (resLevelLabel) resLevelLabel.textContent = 'LEVEL';
    if (resLinesLabel) resLinesLabel.textContent = 'LINES';
  }
}

// ─────────────────────────────────────────────
// ★ テストモード (CPU操作ON) 時にプレイヤーのポーズ操作を補完する機能
// ─────────────────────────────────────────────
function setupGlobalCpuPauseKey() {
  if (window._globalCpuPauseHandler) {
    document.removeEventListener('keydown', window._globalCpuPauseHandler);
  }
  const keys = (typeof loadKeys === 'function') ? loadKeys() : { pause: { codes: ['Escape'] } };
  const pauseCodes = (keys.pause && keys.pause.codes && keys.pause.codes.length) ? keys.pause.codes : ['Escape'];

  window._globalCpuPauseHandler = function(e) {
    const gamePage = document.getElementById('game-page');
    // シングルプレイ画面以外なら何もしない
    if (!gamePage || !gamePage.classList.contains('active')) return;

    // ★ ぷよ側は p_game.js 自身がポーズを処理するので、テト側のみここで補完する
    if (currentGameMode && currentGameMode.id === 'test' && testRule === 'tet' && window._game && window._game.isCpuControlled) {
        if (pauseCodes.includes(e.code)) {
            if (e.defaultPrevented) return;
            e.preventDefault();
            
            if (typeof togglePause === 'function') {
                togglePause();
            } else {
                const overlay = document.getElementById('pause-overlay');
                if (overlay) {
                    if (overlay.classList.contains('active')) {
                        overlay.classList.remove('active');
                        if (typeof window._game.resume === 'function') window._game.resume();
                    } else {
                        if (typeof window._game.pause === 'function') window._game.pause();
                        overlay.classList.add('active');
                    }
                }
            }
        }
    }
  };
  document.addEventListener('keydown', window._globalCpuPauseHandler);
}

// ─────────────────────────────────────────────
// ★ 追加: シングルプレイ全モード共通 ポーズ＆UI管理
// ─────────────────────────────────────────────
function toggleGamePause() {
  const overlay = document.getElementById('pause-overlay');
  if (!overlay) return;

  const gamePage = document.getElementById('game-page');
  if (!gamePage || !gamePage.classList.contains('active')) return;

  const isGameCounting = (inst) => {
      if (!inst) return false;
      if (inst.isCountingDown) return true;
      if (inst.state === 'starting') return true;
      return false;
  };

  // カウントダウン中ならポーズ無効
  if (isGameCounting(window._game) || isGameCounting(window._puyoGame)) {
      return;
  }

  const isPaused = overlay.classList.contains('active');
  if (isPaused) {
    window.SeManager?.play('resume');
    handlePauseAction('resume');
  } else {
    // プレイ中のみポーズ発動
    const canPauseGame = window._game && (window._game.state === 'playing' || window._game.state === 'active');
    const canPausePuyo = window._puyoGame && (window._puyoGame.state === 'playing' || window._puyoGame.state === 'active');

    // ぷよプレイ中（CPUテスト/QUIZぷよ）かどうかを判定（tetインスタンスへの操作を抑制するために使用）
    // ※ resume 側（handlePauseAction）の _suppressTet と対称にすること。
    const _isQuizPuyo2 = (currentGameMode && currentGameMode.id === 'quiz') &&
        typeof currentQuizLevel !== 'undefined' && currentQuizLevel &&
        currentQuizLevel.rule === 'puyo';
    const _isTestPuyo2 = (currentGameMode && currentGameMode.id === 'test') && testRule === 'puyo';
    const _suppressTet2 = _isQuizPuyo2 || _isTestPuyo2;

    if (canPauseGame || canPausePuyo) {
      window.SeManager?.play('pause');
      // ぷよプレイ中はtetインスタンスのpauseを呼ばない（resume時の暴発防止）
      if (window._game && typeof window._game.pause === 'function' && !_suppressTet2) window._game.pause();
      if (window._puyoGame && typeof window._puyoGame.pause === 'function') window._puyoGame.pause();

      const isQuiz = currentGameMode && currentGameMode.id === 'quiz';

      // QUIZモード時のみ LEVEL SELECT ボタンを表示
      const levelSelectBtn = document.getElementById('pause-quiz-level-select-btn');
      if (levelSelectBtn) levelSelectBtn.style.display = isQuiz ? '' : 'none';

      // QUIZモード時は MODE SELECT ボタンを非表示（LEVEL SELECT で代替）
      const modeSelectBtn = document.getElementById('pause-mode-select-btn');
      if (modeSelectBtn) {
        modeSelectBtn.style.display = isQuiz ? 'none' : '';
        if (!isQuiz) _applyModePauseSelectStyle(modeSelectBtn);
      }

      // QUIZモード時のみレベル情報ブロックを表示・更新
      const quizInfo = document.getElementById('pause-quiz-info');
      if (quizInfo) {
        if (isQuiz && typeof currentQuizLevel !== 'undefined' && currentQuizLevel) {
          const lv = currentQuizLevel;
          const ruleTitleEl = document.getElementById('pause-quiz-info-rule-title');
          const descEl      = document.getElementById('pause-quiz-info-desc');
          const goalEl      = document.getElementById('pause-quiz-info-goal');
          if (ruleTitleEl) ruleTitleEl.textContent = quizLevelLabel(lv);
          if (descEl)      descEl.textContent      = lv.description;
          if (goalEl)      goalEl.textContent      = quizGoalText(lv);
          quizInfo.style.display = '';
        } else {
          quizInfo.style.display = 'none';
        }
      }

      overlay.classList.add('active');
    }
  }
}

// ─── CPUテスト(ぷよ)のリスタート ───────────────────────────
//   盤面リセット（_puyoGame.start）に加えて CPUコントローラを完全に作り直す。
//   コントローラを stop しないと、旧 worker / soft-drop RAF / 着手予測オーバーレイ
//   （estimateContainer のゴーストぷよ）が残留して盤面が消えないため。
//   R キー（puyo/input.js）とポーズメニュー RESTART の両経路から呼ばれる。
function restartPuyoCpuTest() {
  if (!window._puyoGame || typeof window._puyoGame.start !== 'function') return;

  // クラスはロード済み（DEV_CPU はロード後 window に残る）なので再ロードせず再利用する。
  const CPUClass = (window._cpuController && window._cpuController.constructor) || window.PuyoCPU4;

  // 旧コントローラを停止：worker.terminate / RAF キャンセル / オーバーレイ innerHTML='' を行う
  if (window._cpuController && typeof window._cpuController.stop === 'function') {
    window._cpuController.stop();
  }
  window._cpuController = null;

  // 盤面リセット＆カウントダウン再開
  window._puyoGame.isCpuControlled = testCpuControl;
  window._puyoGame.start();

  // CPUコントローラを作り直してアタッチ（_updateLoop は state==='playing' まで待機するので即時生成でOK）
  if (typeof CPUClass === 'function') {
    window._cpuController = new CPUClass(window._puyoGame);
    window._cpuController.isAutoPlay = testCpuControl;
    window._cpuController.softDropOnly = !!window.__cpu6SoftDrop; // puyo LV6「高速落下で設置」を引き継ぐ
    window.CpuWeightsPanel?.attach(window._cpuController);   // 重み調整パネルを新しい CPU へ付け直す
    if (typeof window._cpuController.start === 'function') {
      window._cpuController.start();
    }
  }
}

function handlePauseAction(action) {
  const overlay = document.getElementById('pause-overlay');
  if (overlay) overlay.classList.remove('active');

  switch (action) {
    case 'resume': {
      // PUYOプレイ中（単体/CPUテスト/QUIZぷよ）は休眠中の tet インスタンスの resume を呼ばない。
      // ※ ぷよTESTモードでは window._game が base.js の未起動 tet のまま残るため、ここで
      //   resume してしまうと mino 不在のまま startGravity が回りエラーを吐き続ける。
      const _modeId = currentGameMode && currentGameMode.id;
      const _isQuizPuyo = _modeId === 'quiz' &&
          typeof currentQuizLevel !== 'undefined' && currentQuizLevel &&
          currentQuizLevel.rule === 'puyo';
      const _isTestPuyo = _modeId === 'test' && testRule === 'puyo';
      const _suppressTet = _modeId === 'puyo' || _isTestPuyo || _isQuizPuyo;
      if (window._game && typeof window._game.resume === 'function' && !_suppressTet) {
        window._game.resume();
      }
      if (window._puyoGame && typeof window._puyoGame.resume === 'function') window._puyoGame.resume();
      break;
    }
    case 'settings':
      // pause-overlay を閉じる前に「設定から戻ったらポーズ画面を再表示する」フラグを立てる
      window._returnToPause = true;
      overlay.classList.remove('active'); // ← これを追加
      switchPage('settings');
      break;
    case 'restart':
      // ─── QUIZモード専用リスタート（quiz.js の startQuizLevel を使用） ───
      if (currentGameMode && currentGameMode.id === 'quiz') {
          if (typeof startQuizLevel === 'function' && typeof currentQuizLevel !== 'undefined' && currentQuizLevel) {
              startQuizLevel(currentQuizLevel);
          }
      } else if (currentGameMode && currentGameMode.id === 'test' && testRule === 'puyo') {
          // ★ CPUテスト(ぷよ): 盤面リセットに加えてCPUコントローラも作り直す（pause/resume と対称）
          restartPuyoCpuTest();
      } else if (currentGameMode && currentGameMode.id === 'practice') {
          // PRACTICE: Rキーと同じくエンジンの start() だけを呼ぶ。PracticeManager は作り直さない
          // ＝巻き戻し履歴を残し、リスタート後も前のゲームの盤面へ戻れる（仕様）。
          const pm = window._practiceManager;
          if (pm && pm.gameInstance && typeof pm.gameInstance.start === 'function') pm.gameInstance.start();
          else if (typeof startPracticeGame === 'function') startPracticeGame();
      } else if (currentGameMode && currentGameMode.id === 'puyo') {
          if (window._puyoGame && typeof window._puyoGame.start === 'function') window._puyoGame.start();
      } else {
          if (window._game && typeof window._game.start === 'function') window._game.start();
      }
      break;
    case 'practice-finish':
      // PRACTICE: ポーズメニューからの任意終了（§4.5）。目標達成済みなら
      // 達成時点の成績を、未達成ならその時点の成績をリザルトへ出す。
      if (window._practiceManager) window._practiceManager.finish();
      break;
    case 'quiz-levelselect':
      // 一覧に並ばない問題は、始めた画面へ戻る
      if (currentQuizLevel && currentQuizLevel.hidden && !currentQuizLevel.tab) {
        currentQuizLevel.onBack();
        break;
      }
      stopAllGames();
      switchPage('quiz-check');
      break;
    case 'mode-select':
      stopAllGames();
      _switchToPuyoLayout(false);
      switchPage('mode-check');
      break;
    case 'mainmenu':
      stopAllGames();
      _switchToPuyoLayout(false);
      switchPage('main-menu');
      break;
  }
}

// ─── pause-overlay が active になった瞬間に QUIZ レベル情報を更新 ───
// game.js の togglePause() 経由など toggleGamePause() を通らない経路にも対応
(function setupPauseQuizInfoObserver() {
  const overlay = document.getElementById('pause-overlay');
  if (!overlay) return;

  const observer = new MutationObserver(() => {
    // PRACTICE の FINISH ボタンは、ポーズ画面が開くどの経路（キー/ボタン/ぷよ側の自前ポーズ）
    // でも出したいので、quizInfo の有無に関わらず先に出し分けを済ませる。
    const practiceFinishBtn = document.getElementById('pause-practice-finish-btn');
    if (practiceFinishBtn) {
      const isPractice = currentGameMode && currentGameMode.id === 'practice';
      practiceFinishBtn.style.display =
        (overlay.classList.contains('active') && isPractice) ? '' : 'none';
    }

    const isQuiz = currentGameMode && currentGameMode.id === 'quiz';
    const quizInfo = document.getElementById('pause-quiz-info');
    if (!quizInfo) return;

    if (overlay.classList.contains('active') && isQuiz &&
        typeof currentQuizLevel !== 'undefined' && currentQuizLevel) {
      const lv = currentQuizLevel;
      const ruleTitleEl = document.getElementById('pause-quiz-info-rule-title');
      const descEl      = document.getElementById('pause-quiz-info-desc');
      const goalEl      = document.getElementById('pause-quiz-info-goal');
      
      if (ruleTitleEl) ruleTitleEl.textContent = quizLevelLabel(lv);
      if (descEl)      descEl.textContent      = lv.description;
      if (goalEl)      goalEl.textContent      = quizGoalText(lv);
      quizInfo.style.display = '';

      // LEVEL SELECT ボタンも同じタイミングで確実に表示
      const levelSelectBtn = document.getElementById('pause-quiz-level-select-btn');
      if (levelSelectBtn) {
        levelSelectBtn.style.display = '';
        levelSelectBtn.textContent = '◀ ' + (lv.hidden && !lv.tab ? lv.backLabel : 'LEVEL SELECT');
      }

      // QUIZモード中は MODE SELECT を非表示
      const modeSelectBtn = document.getElementById('pause-mode-select-btn');
      if (modeSelectBtn) modeSelectBtn.style.display = 'none';
    } else if (!overlay.classList.contains('active') || !isQuiz) {
      quizInfo.style.display = 'none';
      const levelSelectBtn = document.getElementById('pause-quiz-level-select-btn');
      if (levelSelectBtn) levelSelectBtn.style.display = 'none';
      // 非Quizモードでは MODE SELECT を表示（ポーズ画面が開いているときのみ）
      const modeSelectBtn2 = document.getElementById('pause-mode-select-btn');
      if (modeSelectBtn2 && overlay.classList.contains('active')) {
        modeSelectBtn2.style.display = '';
        _applyModePauseSelectStyle(modeSelectBtn2);
      }
    }
  });

  observer.observe(overlay, { attributes: true, attributeFilter: ['class'] });
})();

// ─────────────────────────────────────────────
// ★ 隠し要素: CPU LV6（puyo）／LV7（tet）選択ショートカット
// versus-check または mode-check(testモード) の準備画面で「6」「7」キー（テンキーではない）を押すと
// その側の CPU のレベルを選択状態にする（ゲームは開始しない）。
//   tet ルール（2026-10-27〜）:
//   ・「7」 → LV7（clys 型の探索。cpu/tet/lv7）
//   ・「6」 → 何もしない（LV6 は通常のボタン。旧「6」の PC 探索あり版は廃止、旧「7」の PC 探索なしが今の LV6）
//   puyo ルール（2026-10-15〜）:
//   ・「6」 → lv5 の学習済み重み版（cpu/puyo/lv6/js/cpu6.js）
//   ・「7」 → 同・高速落下で設置（クイックドロップ禁止。softDropOnly）
//   versus-check では Shift+6 / Shift+7 が 1P 側 CPU（CPU同士）、CPU TEST の CPU 同士では Shift で 1P 側。
//   ※ 高速落下で設置は側ごと（versus: 7=2P / Shift+7=1P、test: グローバル）。
// ─────────────────────────────────────────────
(function setupHiddenLevelKey() {
  function showSelected(isVersus, playerSide, lv) {
    if (isVersus) {
      if (playerSide) {
        selectedPlayerCpuLevel = lv;
        const descEl = document.getElementById('versus-cpu-desc');
        if (descEl) descEl.textContent = `${CPU_LEVELS[selectedCpuLevel].desc}  ／  1P CPU: ${CPU_LEVELS[lv].label}`;
      } else {
        setCpuLevel(lv); // 通常のボタンに無いレベルなら全て非アクティブになる
      }
    } else {
      const id = playerSide ? 'test-player-cpu-level-toggle' : 'test-cpu-level-toggle';
      if (playerSide) testPlayerCpuLevel = lv; else { selectedCpuLevel = lv; saveCpuLevel(); }
      const t = document.getElementById(id);
      if (t) t.querySelectorAll('.opt-btn').forEach(b => b.classList.toggle('active', Number(b.dataset.lv) === lv));
      window.Nazo?.decorate();
    }
    window.SeManager?.play('menu_decide');
  }

  document.addEventListener('keydown', function(e) {
    // Digit6 / Digit7（テンキーではない「6」「7」）のみ対象
    if (e.code !== 'Digit6' && e.code !== 'Digit7') return;
    if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
    const seven = (e.code === 'Digit7');

    const versusCheckPage = document.getElementById('versus-check-page');
    const modeCheckPage   = document.getElementById('mode-check-page');

    const isVersusCheck = versusCheckPage && versusCheckPage.classList.contains('active');
    const isTestCheck   = modeCheckPage   && modeCheckPage.classList.contains('active')
                          && currentGameMode && currentGameMode.id === 'test';

    // どちらの準備画面でもない場合は何もしない
    if (!isVersusCheck && !isTestCheck) return;

    // どちらの側か：versus は Shift = 1P、CPU TEST は CPU 同士（OPPONENT: PUYO / TET）のときだけ Shift = 1P
    const playerSide = e.shiftKey && (isVersusCheck || testOpponent !== 'none');
    if (e.shiftKey && !playerSide) return;
    const rule = isVersusCheck ? (playerSide ? versusPlayerRule : versusCpuRule)
                               : (playerSide ? testRule : (testOpponent !== 'none' ? testOpponent : testRule));

    // versus の Shift+6 は 1P の高速落下で設置を戻すだけ（1P の LV6 指定は下の setupHiddenCpuVsCpuKey が行う）
    if (isVersusCheck && playerSide && !seven) { window.__cpu6SoftDrop1P = false; return; }
    // tet の「6」は何もしない（LV6 は通常のボタン）
    if (rule === 'tet' && !seven) return;
    e.preventDefault();

    // puyo の 7 = 高速落下で設置（フラグは puyo cpu6.js がゲーム開始時に読む）
    const soft = seven && rule === 'puyo';
    if (!isVersusCheck) { if (playerSide) window.__cpu6SoftDropTest1P = soft; else window.__cpu6SoftDrop = soft; }
    else if (playerSide) window.__cpu6SoftDrop1P = soft;
    else window.__cpu6SoftDrop2P = soft;
    showSelected(isVersusCheck, playerSide, rule === 'tet' ? 7 : 6);
  });
})();

// ─────────────────────────────────────────────
// ★ 隠し要素: CPU同士の対戦（v2.2.3 J）
// versus-check（準備画面）で
//   ・「Shift + 1〜6」→ 1P 側CPUのレベルを指定（既定は 2P と同じ。LV6 は tet / puyo とも可）
//   ・「Shift + C」   → 1P もCPUにして即開始（ルールは YOUR RULE / CPU RULE の選択どおり）
// 画面上に説明は出さない。レベル指定時だけ説明欄に小さく現在値を出す（押せたことの手応え）。
// 準備画面を開き直すと通常へ戻る（switchPage）。R リスタート／RETRY では維持される。
// ─────────────────────────────────────────────
(function setupHiddenCpuVsCpuKey() {
  function showPlayerCpuLevelHint() {
    const descEl = document.getElementById('versus-cpu-desc');
    if (!descEl) return;
    const lv = (selectedPlayerCpuLevel == null) ? selectedCpuLevel : selectedPlayerCpuLevel;
    descEl.textContent = `${CPU_LEVELS[selectedCpuLevel].desc}  ／  1P CPU: ${CPU_LEVELS[lv].label}`;
  }

  document.addEventListener('keydown', function(e) {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const page = document.getElementById('versus-check-page');
    if (!page || !page.classList.contains('active')) return;

    if (!e.shiftKey) return;

    const m = /^Digit([1-6])$/.exec(e.code);
    if (m) {
      e.preventDefault();
      selectedPlayerCpuLevel = parseInt(m[1], 10);
      showPlayerCpuLevelHint();
      window.SeManager?.play('menu_decide');
      return;
    }
    if (e.code === 'KeyC') {
      e.preventDefault();
      versusPlayerIsCpu = true;
      startVersusGame();
    }
  });
})();
