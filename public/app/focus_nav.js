// focus_nav.js — UIのキーボード操作・フォーカス枠表示・入力モード切替・スクロール追従
//
// 主な機能:
//  - 入力モード追跡: body.input-mode-kbd / body.input-mode-pointer
//    キー操作開始で kbd、マウス/タッチ操作で pointer に切替
//    pointer 中は .is-focused を付与しない（=枠なし、hoverのみ）
//  - フォーカス item 抽象化: type='button' or type='row'
//    row はラベル要素にフォーカス枠 + ←/→ で値変更（onLeft/onRight）
//  - 既定の 2D 移動は視覚配置(getBoundingClientRect)から行列を作って遷移
//  - フォーカス対象のグループが見えていなければ最小限だけスクロール（自前のばねアニメ）
//  - 矢印キーで項目が変わったらカーソル移動SE（menu_cursor）

(function(){
  const FOCUS_CLASS = 'is-focused';
  const registry = {};
  const rememberedIndex = {};
  let active = null;
  let inputMode = 'pointer'; // 初期はpointer。最初のキー入力でkbdへ
  document.body.classList.add('input-mode-pointer');

  // ─────────────────────────────────────────────
  // 入力モード切替
  // ─────────────────────────────────────────────
  function setInputMode(mode){
    if (inputMode === mode) return;
    inputMode = mode;
    document.body.classList.toggle('input-mode-kbd', mode === 'kbd');
    document.body.classList.toggle('input-mode-pointer', mode === 'pointer');
    if (mode === 'pointer') {
      clearFocus();
      // マウス/ホイール操作と取り合わないよう、フォーカス追従スクロールは即中断
      stopFocusScroll();
    } else if (active) {
      // kbd 復帰: 直前indexを再フォーカス
      applyFocus(active.index || 0);
    }
  }

  const NAV_KEYS = new Set(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Enter','Escape','Tab',' ']);
  const NAV_CODES = new Set(['KeyW','KeyA','KeyS','KeyD','Space']);

  window.addEventListener('keydown', (e) => {
    // <input>/<textarea>/contenteditable にフォーカスがある間は
    // ボタン遷移用のkbdモード切替も抑止（WASD等の文字入力と衝突するため）
    if (isTypingTarget(document.activeElement)) return;
    if (NAV_KEYS.has(e.key) || NAV_CODES.has(e.code)) {
      setInputMode('kbd');
    }
  }, true);

  // mousemove は微小なノイズで誤切替しないよう閾値あり
  let _lastMouseX = null, _lastMouseY = null;
  window.addEventListener('mousemove', (e) => {
    if (_lastMouseX === null) { _lastMouseX = e.clientX; _lastMouseY = e.clientY; return; }
    const dx = e.clientX - _lastMouseX, dy = e.clientY - _lastMouseY;
    if (dx*dx + dy*dy < 9) return; // 3px未満は無視
    _lastMouseX = e.clientX; _lastMouseY = e.clientY;
    setInputMode('pointer');
  }, { passive: true });
  ['mousedown','pointerdown','touchstart','wheel'].forEach(t => {
    window.addEventListener(t, () => setInputMode('pointer'), { passive: true });
  });

  // ─────────────────────────────────────────────
  // item 取得・可視判定
  // ─────────────────────────────────────────────
  function isVisible(el){
    if (!el || el.disabled) return false;
    if (el.offsetParent === null) {
      const pos = getComputedStyle(el).position;
      if (pos !== 'fixed') return false;
    }
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden') return false;
    return true;
  }

  function normalizeItem(it){
    if (!it) return null;
    if (it instanceof Element) return { type: 'button', el: it };
    if (it.el instanceof Element) {
      return Object.assign({ type: 'button' }, it);
    }
    return null;
  }

  function currentItems(){
    if (!active) return [];
    let list = [];
    try {
      if (typeof active.getItems === 'function') list = active.getItems() || [];
      else if (typeof active.getButtons === 'function') list = active.getButtons() || [];
    } catch (e) { list = []; }
    return list.map(normalizeItem).filter(it => it && isVisible(it.el));
  }

  function clearFocus(){
    document.querySelectorAll('.' + FOCUS_CLASS).forEach(el => el.classList.remove(FOCUS_CLASS));
  }

  // ─────────────────────────────────────────────
  // フォーカス追従スクロール
  // 旧実装は scrollIntoView({block:'center', behavior:'smooth'}) だったが、
  //  ①見えているグループへ移っても中央へ寄せ直す
  //  ②長押し（キーリピート）中、グループが変わるたびにブラウザのアニメが速度0からやり直しになり
  //    「急停止→急加速」を繰り返す（実測 約3000px/s→55px/s）
  // という問題があったため、次の方式に置き換えた。
  //  - グループ(scrollAnchor)が余白込みで見えていれば動かさない。見えていなければ最小限だけ動かす。
  //    グループが表示領域より高い場合は、フォーカス項目自体を表示領域に入れる。
  //  - 移動は臨界減衰ばねの自前rAFで行う。途中で目標が変わっても速度を引き継ぐので途切れない。
  //  - prefers-reduced-motion 時は即座に移動する。
  // ─────────────────────────────────────────────
  const SCROLL_OMEGA = 14;       // ばねの固有角振動数（大きいほど速く収束。14で480px移動≒0.45秒）
  const SCROLL_VMAX_PER_VH = 4;  // 速度上限（表示領域の高さ×この値 px/s）
  const reducedMotionMql = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  let focusScroll = null; // { sc, pos, v, target, rafId, lastTs }

  function isRootScroller(el){
    return el === document.scrollingElement || el === document.documentElement || el === document.body;
  }

  function getScrollParent(node){
    let el = node.parentElement;
    while (el && el !== document.body && el !== document.documentElement) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1) return el;
      el = el.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  function scrollViewport(sc){
    if (isRootScroller(sc)) return { top: 0, bottom: window.innerHeight };
    const r = sc.getBoundingClientRect();
    const top = r.top + sc.clientTop;
    return { top, bottom: top + sc.clientHeight };
  }

  function stopFocusScroll(){
    if (focusScroll && focusScroll.rafId) cancelAnimationFrame(focusScroll.rafId);
    focusScroll = null;
  }

  function _focusScrollLoop(ts){
    const fs = focusScroll;
    if (!fs) return;
    const sc = fs.sc;
    if (!sc.isConnected) { stopFocusScroll(); return; }
    // 初回フレームは経過時間が不定（rAF登録から描画までの待ち）なので1フレーム分として扱う
    let dt = fs.lastTs === null ? 1 / 60 : Math.min(64, Math.max(0, ts - fs.lastTs)) / 1000;
    fs.lastTs = ts;
    const vMax = Math.max(1200, sc.clientHeight * SCROLL_VMAX_PER_VH);
    // 半陰的オイラーを細かく刻んで積分（高リフレッシュでも低リフレッシュでも同じ動きにする）
    while (dt > 0) {
      const h = Math.min(dt, 1 / 240);
      dt -= h;
      const a = SCROLL_OMEGA * SCROLL_OMEGA * (fs.target - fs.pos) - 2 * SCROLL_OMEGA * fs.v;
      fs.v = Math.max(-vMax, Math.min(vMax, fs.v + a * h));
      fs.pos += fs.v * h;
    }
    // 残り1px前後を何フレームもかけて這うと1pxずつのカクつきに見えるため、早めにスナップする
    const done = Math.abs(fs.target - fs.pos) < 1.5 && Math.abs(fs.v) < 60;
    if (done) fs.pos = fs.target;
    sc.scrollTop = fs.pos;
    if (done) { stopFocusScroll(); return; }
    fs.rafId = requestAnimationFrame(_focusScrollLoop);
  }

  function scrollToTarget(sc, target, edgeSnap){
    const maxTop = Math.max(0, sc.scrollHeight - sc.clientHeight);
    // 端まで余白ぶんも無いなら端に揃える（ページ先頭が数十pxだけ隠れた半端な位置で止めない）。
    // スクロールできる幅が余白より狭いページでは、上下の判定が重なって「常に最下部へ」に
    // なってしまうため、スナップ幅はスクロール範囲の半分までに抑え、上下どちらか一方だけ効かせる。
    const snap = Math.min(edgeSnap, maxTop / 2);
    if (target < snap) target = 0;
    else if (target > maxTop - snap) target = maxTop;
    target = Math.max(0, Math.min(maxTop, target));
    if (reducedMotionMql && reducedMotionMql.matches) {
      stopFocusScroll();
      sc.scrollTop = target;
      return;
    }
    if (focusScroll && focusScroll.sc === sc) {
      focusScroll.target = target; // 速度は引き継ぐ
      return;
    }
    stopFocusScroll();
    focusScroll = { sc, pos: sc.scrollTop, v: 0, target, rafId: null, lastTs: null };
    focusScroll.rafId = requestAnimationFrame(_focusScrollLoop);
  }

  // rect（現在の表示位置）を、スクロール位置が base の時の位置へ換算して必要な移動量を返す。
  // 余白込みで収まっていれば 0、表示領域より高ければ null。
  function neededDelta(rect, vp, margin, shift, topMargin){
    const top = rect.top - shift, bottom = rect.bottom - shift;
    const vTop = vp.top + (topMargin == null ? margin : topMargin), vBottom = vp.bottom - margin;
    if (bottom - top > vBottom - vTop) return null;
    if (top < vTop) return top - vTop;
    if (bottom > vBottom) return bottom - vBottom;
    return 0;
  }

  // 画面上部に貼り付く見出し（position:sticky）がある場合、その高さぶん上の余白を広げる。
  // 広げないと、フォーカス項目が見出しの裏に潜って見えなくなる。
  function stickyTopInset(){
    if (!active || typeof active.stickyTop !== 'function') return 0;
    let el = null;
    try { el = active.stickyTop(); } catch (e) { el = null; }
    if (!el || !isVisible(el)) return 0;
    return el.getBoundingClientRect().height;
  }

  function scrollGroupIntoView(anchor, itemEl){
    if (!anchor || typeof anchor.getBoundingClientRect !== 'function') return;
    const sc = getScrollParent(anchor);
    const vp = scrollViewport(sc);
    const vh = vp.bottom - vp.top;
    if (vh <= 0) return;
    const margin = Math.min(vh * 0.25, Math.max(48, vh * 0.12));
    // アニメ中は「向かっている先」を基準に判定する（途中の位置で判定すると、行き先では
    // 見えなくなる項目を見落としたり、戻る必要のない方向へ引き戻したりするため）
    const base = (focusScroll && focusScroll.sc === sc) ? focusScroll.target : sc.scrollTop;
    const shift = base - sc.scrollTop;
    const topMargin = margin + stickyTopInset();
    let d = neededDelta(anchor.getBoundingClientRect(), vp, margin, shift, topMargin);
    if (d === null && itemEl && itemEl !== anchor) {
      d = neededDelta(itemEl.getBoundingClientRect(), vp, margin, shift, topMargin);
    }
    if (d === null) {
      // 項目自体も表示領域より高い：項目の上端を合わせる
      const r = (itemEl || anchor).getBoundingClientRect();
      d = (r.top - shift) - (vp.top + topMargin);
    }
    if (Math.abs(d) < 1) return;
    scrollToTarget(sc, base + d, margin);
  }

  function getScrollAnchor(it){
    if (it.scrollAnchor) return it.scrollAnchor;
    return it.el;
  }

  function applyFocus(idx, opts){
    opts = opts || {};
    const items = currentItems();
    clearFocus();
    if (!items.length) { if (active) active.index = 0; return; }
    if (idx < 0) idx = items.length - 1;
    if (idx >= items.length) idx = 0;
    const prevIdx = active.index;
    active.index = idx;
    if (active.rememberIndex) rememberedIndex[active.pageId] = idx;
    if (inputMode !== 'kbd') return;
    const it = items[idx];
    it.el.classList.add(FOCUS_CLASS);
    // カーソル移動SE：矢印キーで実際に項目が変わった時だけ（初期フォーカス・再描画・復元では鳴らさない）
    if (opts.sound && idx !== prevIdx) playCursorSe();
    if (!opts.skipScroll) {
      // 見えていれば何もしないので、同じグループ内の移動でも毎回判定してよい
      // （マウスで他所へスクロールした後にキー操作を再開した時も、フォーカス位置へ戻れる）
      scrollGroupIntoView(getScrollAnchor(it), it.el);
    }
    active._firstFocus = false;
  }

  function playCursorSe(){
    const se = window.SeManager;
    if (!se) return;
    if (typeof se.playExclusive === 'function') se.playExclusive('menu_cursor');
    else se.play('menu_cursor');
  }

  function currentIndex(items){
    for (let i = 0; i < items.length; i++) {
      if (items[i].el.classList.contains(FOCUS_CLASS)) return i;
    }
    return (active.index >= 0 && active.index < items.length) ? active.index : 0;
  }

  // ─────────────────────────────────────────────
  // 視覚配置からの 2D 移動（既定）
  // ─────────────────────────────────────────────
  function _buildVisualGrid(items){
    const cells = items.map((it, i) => {
      const r = it.el.getBoundingClientRect();
      return { i, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    }).filter(c => c.cx || c.cy);

    const sorted = [...cells].sort((a, b) => a.cy - b.cy);
    const rows = [];
    const tol = 24;
    for (const c of sorted) {
      const row = rows.find(r => Math.abs(r.cy - c.cy) <= tol);
      if (row) {
        row.items.push(c);
        row.cy = row.items.reduce((s, x) => s + x.cy, 0) / row.items.length;
      } else {
        rows.push({ cy: c.cy, items: [c] });
      }
    }
    rows.forEach(r => r.items.sort((a, b) => a.cx - b.cx));
    return rows;
  }
  function _locate(idx, rows){
    for (let r = 0; r < rows.length; r++) {
      const c = rows[r].items.findIndex(it => it.i === idx);
      if (c >= 0) return { row: r, col: c };
    }
    return null;
  }
  function _nearestInRow(row, curX){
    let best = row.items[0], bestD = Math.abs(best.cx - curX);
    for (let k = 1; k < row.items.length; k++) {
      const d = Math.abs(row.items[k].cx - curX);
      if (d < bestD) { best = row.items[k]; bestD = d; }
    }
    return { best, bestD };
  }
  function defaultMove2D(dir, cur, items){
    const rows = _buildVisualGrid(items);
    if (!rows.length) return null;
    const pos = _locate(cur, rows);
    if (!pos) return null;
    const wrap = (v, n) => ((v % n) + n) % n;

    if (dir === 'left' || dir === 'right') {
      const row = rows[pos.row];
      const delta = dir === 'right' ? +1 : -1;
      return row.items[wrap(pos.col + delta, row.items.length)].i;
    }
    if (dir === 'up' || dir === 'down') {
      const delta = dir === 'down' ? +1 : -1;
      const curX = rows[pos.row].items[pos.col].cx;
      const X_TOL = 120;
      const nrows = rows.length;
      // 隣接行の nearest を常に採用（行をスキップしない）
      // 隣接行が無ければ逆端へ wrap
      const adjRi = pos.row + delta;
      if (adjRi >= 0 && adjRi < nrows) {
        return _nearestInRow(rows[adjRi], curX).best.i;
      }
      // 端で wrap: 逆端の行の nearest
      const wrapRow = rows[delta > 0 ? 0 : nrows - 1];
      return _nearestInRow(wrapRow, curX).best.i;
    }
    return null;
  }

  // ─────────────────────────────────────────────
  // scrollPane（CREDITS/CHANGELOG等）の慣性スクロール
  // OSのキーリピート間隔には依存せず、押下継続時間から自前で二次関数加速する
  // （DASなし＝押した瞬間から加速が始まる）。離すとease-out的に減衰して止まる。
  // ─────────────────────────────────────────────
  let paneScroll = null; // { pane, dir, held, v, rafId, startTs, lastTs }

  function stopPaneScroll(){
    if (paneScroll && paneScroll.rafId) cancelAnimationFrame(paneScroll.rafId);
    paneScroll = null;
  }

  function _paneScrollLoop(ts){
    const ps = paneScroll;
    if (!ps) return;
    const pane = ps.pane;
    if (!pane.isConnected || pane.offsetParent === null) { stopPaneScroll(); return; }

    const dt = Math.min(64, ts - ps.lastTs) / 1000; // 秒。タブ復帰直後の暴走を防ぐため上限
    ps.lastTs = ts;

    const vMax = Math.max(400, pane.clientHeight * 2.2); // px/s
    if (ps.held) {
      // 初速をvMaxの半分から始める（0からだと押した直後の反応が鈍く感じるため）。
      // そこから二次関数で加速し、約0.35秒でvMaxに到達する。
      const vInit = vMax * 0.5;
      const heldSec = (ts - ps.startTs) / 1000;
      const kAccel = (vMax - vInit) / (0.35 * 0.35);
      ps.v = Math.min(vMax, vInit + kAccel * heldSec * heldSec);
    } else {
      // 離した後は指数減衰でease-out的に止める（1フレーム≈16.7ms換算）
      ps.v *= Math.pow(0.86, (dt * 1000) / 16.7);
      if (ps.v < 20) { stopPaneScroll(); return; }
    }

    const sign = ps.dir === 'down' ? 1 : -1;
    const before = pane.scrollTop;
    pane.scrollTop += sign * ps.v * dt;
    if (pane.scrollTop === before) ps.v = 0; // 端に到達＝次の押下から加速やり直し

    ps.rafId = requestAnimationFrame(_paneScrollLoop);
  }

  function startPaneScroll(pane, dir){
    if (paneScroll && paneScroll.pane === pane) {
      if (paneScroll.dir !== dir) {
        // 方向反転：前の速度を引き継がず、この方向で加速をやり直す
        paneScroll.dir = dir;
        paneScroll.v = 0;
        paneScroll.startTs = performance.now();
      }
      paneScroll.held = true;
      return;
    }
    stopPaneScroll();
    const now = performance.now();
    paneScroll = { pane, dir, held: true, v: 0, rafId: null, startTs: now, lastTs: now };
    paneScroll.rafId = requestAnimationFrame(_paneScrollLoop);
  }

  function releasePaneScroll(pane, dir){
    if (paneScroll && paneScroll.pane === pane && paneScroll.dir === dir) {
      paneScroll.held = false;
    }
  }

  function move2D(dir){
    const items = currentItems();
    if (!items.length) return;
    const cur = currentIndex(items);
    const it = items[cur];

    // row 型は ←/→ で値変更。ただしページ側が「この端では値を変えず別の項目へ移る」と
    // 決めたとき（onRowMove が番号を返す。準備画面の右→左カラムなど）はそちらを優先する
    if ((dir === 'left' || dir === 'right') && it && it.type === 'row' && typeof active.onRowMove === 'function') {
      const n = active.onRowMove(dir, cur, items);
      if (typeof n === 'number' && n >= 0 && n < items.length) { applyFocus(n, { sound: true }); return; }
    }
    // row 型は ←/→ で値変更
    if ((dir === 'left' || dir === 'right') && it && it.type === 'row') {
      const handler = dir === 'left' ? it.onLeft : it.onRight;
      if (typeof handler === 'function') {
        // 値が実際に変わった時だけ選択音（スライダー端・ステップ端では鳴らさない）。
        // トグルは .opt-btn 等の click 経由でも選択音が鳴るが、playExclusive の間引きで1回にまとまる。
        const before = rowValueSignature(it.el);
        handler(it);
        if (rowValueSignature(it.el) !== before) playCursorSe();
        // 値変更後に表示が更新される可能性があるため、フォーカスを再適用
        // 左右で値を変えるだけの操作ではページを縦スクロールさせない
        // active.index は mouseover で汚染されうるので .is-focused 由来の cur を使う
        applyFocus(cur, { skipScroll: true });
      }
      return;
    }

    // scrollPane 指定ページ（CREDITS/CHANGELOG等）の上下キーは onKey() 側で
    // startPaneScroll()/releasePaneScroll() に直接ルーティングされるため、ここには来ない。

    if (typeof active.onMove2D === 'function') {
      const next = active.onMove2D(dir, cur, items);
      if (typeof next === 'number' && next >= 0 && next < items.length) {
        applyFocus(next, { sound: true });
        return;
      }
    }
    const next = defaultMove2D(dir, cur, items);
    if (next !== null) applyFocus(next, { sound: true });
  }

  // row 行の「現在値」を表す文字列（表示テキスト＋中のinput値＋activeなボタン）
  function rowValueSignature(el){
    let sig = el.textContent || '';
    el.querySelectorAll('input').forEach(i => { sig += '|' + i.value; });
    el.querySelectorAll('.active').forEach(b => { sig += '|' + (b.textContent || '') + '#' + Array.prototype.indexOf.call(b.parentNode.children, b); });
    return sig;
  }

  function activateButton(it){
    if (!it) return;
    if (typeof it.onActivate === 'function') { it.onActivate(it); return; }
    if (typeof active?.onActivate === 'function') active.onActivate(it.el);
    else it.el.click();
  }

  function findByText(re){
    return currentItems().find(it => re.test((it.el.textContent || '').trim()));
  }

  function isTypingTarget(el){
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (el.isContentEditable) return true;
    return false;
  }

  function rootIsActive(){
    if (!active || !active.root) return false;
    if (typeof active.isActive === 'function') return !!active.isActive();
    const cls = active.rootActiveClass || 'active';
    return active.root.classList.contains(cls);
  }

  // typing対象（input/select/textarea）にフォーカスが移っている間、onKeyは早期returnして
  // ネイティブ操作（文字入力・range矢印キー・select開閉）に譲る。Escapeだけはここで拾い、
  // 対象を blur してナビゲーション（フォーカス枠）を再開する。
  document.addEventListener('keydown', (e) => {
    if (!active) return;
    if (e.key !== 'Escape') return;
    const el = document.activeElement;
    if (!isTypingTarget(el)) return;
    const items = currentItems();
    if (!items.some(it => it.el === el)) return;
    e.preventDefault();
    // blur直後にbubbleフェーズのonKey（同じEscape押下）まで走ると、既にblur済みで
    // isTypingTarget判定を通過してしまい、同じ一回の押下でescapeAction（キャンセル等の
    // クリック）まで発火してしまう。ここで伝播を止めて「今回はblurだけ」を保証する。
    e.stopPropagation();
    el.blur();
    applyFocus(active.index, { skipScroll: true });
  }, true);

  function onKey(e){
    if (!active) return;
    if (!rootIsActive()) { deactivate(); return; }
    // 数値の桁スピナー編集モード（PRACTICEの目標値・ツモ順エディタ）が開いている間は、
    // 行移動・2D移動・Enter/Escape をすべて編集側へ譲る。isTypingTarget と同じ役割を
    // 「ネイティブのinputを使わないUI」に対して果たすフラグ。
    if (window.FocusNav && window.FocusNav.suspended) return;
    if (isTypingTarget(document.activeElement)) return;
    if (document.querySelector('.key-badge.listening')) return;

    const code = e.code;
    const key = e.key;

    if (typeof active.onRestart === 'function') {
      const keys = (typeof loadKeys === 'function') ? loadKeys() : null;
      const restartCodes = (keys && keys.restart && keys.restart.codes && keys.restart.codes.length) ? keys.restart.codes : ['KeyR'];
      if (restartCodes.includes(code)) {
        if (e.repeat) return;
        e.preventDefault();
        // この後の keydown の受け手へは渡さない。onRestart で画面が切り替わる（VERSUS の続きの RETRY HERE は
        // リプレイの再生画面へ）と、同じ R を VERSUS のリスタートキー（app/versus.js setupVersusPauseKey）が拾い、
        // PLAY HERE の戻り先が消えた後の startVersusGame で裏に新しい対戦を始めてしまう（操作が効かなくなる）
        e.stopImmediatePropagation();
        active.onRestart();
        return;
      }
    }

    // scrollPane 指定ページ（CREDITS/CHANGELOG等）は上下キーを内部スクロールに割り当てる。
    // OSのキーリピートには乗らず（e.repeatは無視）、押下継続はkeyupまでの経過時間で
    // startPaneScroll()側が自前のrAFループで加速する。preventDefaultによりブラウザの
    // ネイティブスクロールとは二重発火しない。
    {
      const isUp = key === 'ArrowUp' || code === 'KeyW';
      const isDown = key === 'ArrowDown' || code === 'KeyS';
      if ((isUp || isDown) && typeof active.scrollPane === 'function') {
        // scrollPane(現在のフォーカス項目, 方向) が null を返したら通常のフォーカス移動に回す
        // （RANKINGは一覧にフォーカスがある時だけ、かつ端に達していない方向だけスクロール）
        const dir = isDown ? 'down' : 'up';
        const items = currentItems();
        const pane = active.scrollPane(items[currentIndex(items)], dir);
        if (pane) {
          e.preventDefault();
          if (!e.repeat) startPaneScroll(pane, dir);
          return;
        }
        // 長押しで端まで流れ着いた直後のキーリピートで、そのまま隣の項目へ飛ばない
        if (e.repeat && paneScroll) { e.preventDefault(); return; }
      }
    }

    if (key === 'ArrowUp'    || code === 'KeyW') { e.preventDefault(); move2D('up');    return; }
    if (key === 'ArrowDown'  || code === 'KeyS') { e.preventDefault(); move2D('down');  return; }
    if (key === 'ArrowLeft'  || code === 'KeyA') { e.preventDefault(); move2D('left');  return; }
    if (key === 'ArrowRight' || code === 'KeyD') { e.preventDefault(); move2D('right'); return; }
    if (key === 'Enter' || code === 'Space') {
      // 押しっぱなしのキーリピートでは決定しない（online のリザルトで RETRY の申請と
      // 取消を繰り返していた）。activateGuardMs 指定ページは、開いた直後の決定も捨てる
      // （ハードドロップの連打が、出たばかりのリザルトの RETRY に効いていた）。
      if (e.repeat) { e.preventDefault(); return; }
      if (active.activateGuardMs && performance.now() - active.activatedAt < active.activateGuardMs) {
        e.preventDefault();
        return;
      }
      const items = currentItems();
      const idx = (active.index >= 0 && active.index < items.length) ? active.index : 0;
      if (items[idx]) {
        e.preventDefault();
        e.stopImmediatePropagation();
        activateButton(items[idx]);
      }
      return;
    }
    if (key === 'Escape') {
      // escapeAction を明示指定したページはそれだけに従う（未指定=既定のBACK/RESUME等探索、
      // 指定してnull/undefinedが返れば「今は安全な対象が無い」= 何もしない）。
      if ('escapeAction' in active) {
        const target = typeof active.escapeAction === 'function' ? active.escapeAction(currentItems()) : null;
        if (target) { e.preventDefault(); e.stopImmediatePropagation(); activateButton(normalizeItem(target)); }
        return;
      }
      const back = findByText(/^(▶|◀|⌂)?\s*(BACK|MAIN\s*MENU|MODE\s*SELECT|LEVEL\s*SELECT|DONE|RESUME)/i);
      if (back) { e.preventDefault(); e.stopImmediatePropagation(); activateButton(back); }
      return;
    }
  }

  function deactivate(){
    clearFocus();
    active = null;
    padResetState();
    stopPaneScroll();
    stopFocusScroll();
  }

  // online系は activate() 呼び出し時点でまだページに 'active' が付いていない（描画→表示が
  // 非同期に分かれている）ケースがあり、items が一時的に空(=不可視)なことがある。単発の rAF で
  // 諦めると「表示された後にキーを押しても最初の数回は無反応」になるため、ページが実際に
  // アクティブになって items が見つかるまで数フレーム分だけ再試行する。
  const ACTIVATE_RETRY_FRAMES = 60; // 約1秒（60Hz想定）で諦める
  function activate(pageId){
    const cfg = registry[pageId];
    deactivate();
    if (!cfg) return;
    const root = cfg.root || document.getElementById(pageId + '-page') || document.getElementById(pageId);
    if (!root) return;
    active = Object.assign({ pageId, root, index: 0, _firstFocus: true, activatedAt: performance.now() }, cfg);
    padStart();

    let framesLeft = ACTIVATE_RETRY_FRAMES;
    const tryInit = () => {
      if (!active || active.pageId !== pageId) return;
      const items = currentItems();
      if (!items.length) {
        if (--framesLeft > 0) requestAnimationFrame(tryInit);
        return;
      }
      let init = 0;
      if (cfg.rememberIndex && typeof rememberedIndex[pageId] === 'number') init = rememberedIndex[pageId];
      else if (typeof cfg.initialIndex === 'function') init = cfg.initialIndex(items.map(it => it.el)) || 0;
      else if (typeof cfg.initialIndex === 'number') init = cfg.initialIndex;
      if (init < 0 || init >= items.length) init = 0;
      applyFocus(init, { skipScroll: cfg.skipInitialScroll === true });
    };
    requestAnimationFrame(tryInit);
  }

  function register(pageId, cfg){
    registry[pageId] = cfg;
  }

  function getActivePageId(){
    return active ? active.pageId : null;
  }

  // DOM再生成（一覧の自動更新など）で要素参照が失われた後、同じ`key`を持つ項目へ
  // フォーカスを復元する。見つからなければ現在のindexをクランプするだけに留める
  // （スクロールは動かさない＝背景更新でビューが動く体験を避ける）。
  // opts.scroll: 見つかった項目が見えていなければスクロールで見せる（REPLAYS で見終わって戻ったとき）
  function restoreFocus(key, opts){
    if (!active) return;
    const items = currentItems();
    if (key != null) {
      const idx = items.findIndex(it => it.key === key);
      if (idx >= 0) { applyFocus(idx, { skipScroll: !(opts && opts.scroll) }); return; }
    }
    const clamped = Math.max(0, Math.min(active.index || 0, items.length - 1));
    applyFocus(items.length ? clamped : 0, { skipScroll: true });
  }

  function currentFocusKey(){
    if (!active) return null;
    const items = currentItems();
    const it = items[currentIndex(items)];
    return (it && it.key != null) ? it.key : null;
  }

  // マウスhoverでindex追従（キー操作再開時の起点を合わせる）
  // kbdモード中は無視: スムーズスクロール中に mouseover が発火して active.index を汚染し、
  // 直後の横キーで applyFocus(active.index) がフォーカス枠を別行へ飛ばす不具合があったため
  document.addEventListener('mouseover', (e) => {
    if (!active) return;
    if (inputMode !== 'pointer') return;
    const target = e.target && e.target.closest && e.target.closest('button, .slider-row, .option-row');
    if (!target) return;
    const items = currentItems();
    const idx = items.findIndex(it => it.el === target);
    if (idx >= 0) active.index = idx;
  });

  document.addEventListener('keydown', onKey);

  // scrollPaneの慣性スクロールを止める側（離した瞬間にease-out減衰へ移行）。
  // onKeyより先/後どちらで発火しても構わない（held=falseを立てるだけ）。
  document.addEventListener('keyup', (e) => {
    if (!paneScroll) return;
    const isUp = e.key === 'ArrowUp' || e.code === 'KeyW';
    const isDown = e.key === 'ArrowDown' || e.code === 'KeyS';
    if ((isUp && paneScroll.dir === 'up') || (isDown && paneScroll.dir === 'down')) {
      releasePaneScroll(paneScroll.pane, paneScroll.dir);
    }
  });

  // alt+tab等でウィンドウがフォーカスを失うとkeyupが発火しないことがあり、
  // held状態のままvMaxで回り続けてしまう。blur時は問答無用で減衰フェーズに移す。
  window.addEventListener('blur', () => {
    if (paneScroll) paneScroll.held = false;
  });

  // ─────────────────────────────────────────────
  // ゲームパッド（メニュー操作）
  // ─────────────────────────────────────────────
  // FocusNav がページを持っている間だけ Gamepad API を読み、キーボードと同じキーイベント
  // （矢印・Enter・Escape）を作って流す。キーボードと同じ経路を通るので、activateGuardMs・
  // escapeAction・BACK 探索・scrollPane・PRACTICE のスピナー・replay.js の ← → などがそのまま効く。
  //   十字キー(12〜15) / 左スティック … 上下左右（初回 PAD_DAS_MS 待ってから PAD_ARR_MS 間隔で繰り返し）
  //   A(0) … 決定（Enter。押しっぱなしで繰り返さない）
  //   B(1) … 戻る（Escape）
  //   KEY CONFIG の RESTART（既定 8）… リザルト等の onRestart（キーボードの R と同じ）
  //   LB(4) / RB(5) … ページ設定の onShoulder(-1/+1)（持つページだけ。ONLINE のタブ切替）
  // 対戦中は FocusNav がページを持たないので読まない（エンジンの _gamepadLoop と取り合わない）。
  // ポーズ画面ではエンジンもパッドを読むが、ポーズ中は試合の操作を捨てるので重ならない。
  // ページが切り替わった直後は、押されたままのボタン・方向をいったん離すまで無視する
  // （試合最後のハードドロップや回転の押しっぱなしが、出たばかりのリザルトに効かないように）。
  const PAD_DAS_MS = 260;
  const PAD_ARR_MS = 90;
  const PAD_DIR_NAMES = ['up', 'down', 'left', 'right'];
  const PAD_DIR_BUTTONS = { up: 12, down: 13, left: 14, right: 15 };
  const PAD_KEYS = {
    up:     { key: 'ArrowUp',    code: 'ArrowUp',    keyCode: 38 },
    down:   { key: 'ArrowDown',  code: 'ArrowDown',  keyCode: 40 },
    left:   { key: 'ArrowLeft',  code: 'ArrowLeft',  keyCode: 37 },
    right:  { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
    enter:  { key: 'Enter',      code: 'Enter',      keyCode: 13 },
    escape: { key: 'Escape',     code: 'Escape',     keyCode: 27 },
  };
  let padRaf = null;
  let padPrev = null;      // 前フレームの押下状態。null = 次のフレームは状態を覚えるだけ（押しっぱなしを捨てる）
  let padHeldDir = null;   // 繰り返し中の方向
  let padNextRepeat = 0;

  function padHasAny(){
    if (!navigator.getGamepads) return false;
    try {
      const pads = navigator.getGamepads();
      for (let i = 0; i < pads.length; i++) if (pads[i]) return true;
    } catch (e) {}
    return false;
  }

  function padDeadzone(){
    try {
      if (typeof currentGamepadOptions !== 'undefined' && currentGamepadOptions && Number.isFinite(currentGamepadOptions.deadzone)) {
        return currentGamepadOptions.deadzone;
      }
    } catch (e) {}
    return 0.45;
  }

  function padRestartBinds(){
    try {
      if (typeof currentGamepadConfig !== 'undefined' && currentGamepadConfig && Array.isArray(currentGamepadConfig.restart)) {
        return currentGamepadConfig.restart;
      }
    } catch (e) {}
    return [{ type: 'button', index: 8 }];
  }

  // つながっている全パッドの OR。1台も無ければ null
  function padRead(){
    if (!navigator.getGamepads) return null;
    let pads;
    try { pads = navigator.getGamepads(); } catch (e) { return null; }
    const dz = padDeadzone();
    const restartBinds = padRestartBinds();
    const st = { up: false, down: false, left: false, right: false, a: false, b: false, restart: false, btns: [] };
    let any = false;
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (!pad || pad.connected === false) continue;
      any = true;
      const btn = (n) => !!(pad.buttons && pad.buttons[n] && pad.buttons[n].pressed);
      for (const d of PAD_DIR_NAMES) if (btn(PAD_DIR_BUTTONS[d])) st[d] = true;
      const ax = (pad.axes && pad.axes[0]) || 0;
      const ay = (pad.axes && pad.axes[1]) || 0;
      // 斜めは大きい方の軸だけ（2D 移動が斜めに暴れないように）
      if (Math.max(Math.abs(ax), Math.abs(ay)) >= dz) {
        if (Math.abs(ax) > Math.abs(ay)) st[ax < 0 ? 'left' : 'right'] = true;
        else st[ay < 0 ? 'up' : 'down'] = true;
      }
      if (pad.buttons) for (let n = 0; n < pad.buttons.length; n++) if (btn(n)) st.btns[n] = true;
      if (btn(0)) st.a = true;
      if (btn(1)) st.b = true;
      for (const m of restartBinds) {
        if (!m) continue;
        if (m.type === 'button' && btn(m.index)) st.restart = true;
        else if (m.type === 'axis' && pad.axes && Math.abs(pad.axes[m.index] || 0) > 0.5) st.restart = true;
      }
    }
    return any ? st : null;
  }

  function padSendKey(type, name, repeat){
    const k = PAD_KEYS[name];
    // パッドから来た入力の印（ロードマップ D §4.2）。本物のキー・マウスで戻す（下の markInputSource）
    if (window.FocusNav) window.FocusNav.lastInputSource = 'pad';
    const ae = document.activeElement;
    const target = (ae && ae !== document.body && ae !== document.documentElement) ? ae : document;
    target.dispatchEvent(new KeyboardEvent(type, {
      key: k.key, code: k.code, keyCode: k.keyCode, which: k.keyCode,
      repeat: !!repeat, bubbles: true, cancelable: true,
    }));
  }

  function padReleaseDir(){
    if (padHeldDir) {
      const d = padHeldDir;
      padHeldDir = null;
      padSendKey('keyup', d, false); // scrollPane の慣性スクロールを止める
    }
  }

  // ページが変わったら押しっぱなしを捨て直す（keyup は送らない＝対戦へ抜けるときにエンジンへ届かない）
  function padResetState(){
    padPrev = null;
    padHeldDir = null;
  }

  // タイトル（PRESS ANY KEY）は FocusNav のページではないが、パッドのどのボタンでも抜けられるようにする
  // （navigation.js の onTitleKey がキャプチャで Enter を受けてメインメニューへ）
  function padTitleShown(){
    const t = document.getElementById('title-page');
    return !!(t && t.classList.contains('active'));
  }

  function padStart(){
    padResetState();
    if (padRaf === null && padHasAny()) padRaf = requestAnimationFrame(padTick);
  }

  function padTick(now){
    padRaf = null;
    const onTitle = !active && padTitleShown();
    if (!active && !onTitle) { padResetState(); return; }
    const st = padRead();
    if (!st) { padResetState(); return; } // パッドが抜けた。次は gamepadconnected から
    padRaf = requestAnimationFrame(padTick);

    // KEY CONFIG の入力待ち中は何も流さない（作ったキーが割り当てに拾われる）。状態だけ追う
    if (!padPrev || document.hidden || document.querySelector('.key-badge.listening')) {
      if (padPrev) padReleaseDir();
      padPrev = st;
      return;
    }
    const prev = padPrev;
    padPrev = st;

    if (onTitle) {
      const fresh = PAD_DIR_NAMES.some(d => st[d] && !prev[d]) || st.btns.some((p, n) => p && !prev.btns[n]);
      if (fresh) { padSendKey('keydown', 'enter', false); padSendKey('keyup', 'enter', false); }
      return;
    }

    // 方向: 押している方向が続く限りそれを繰り返す。離したら新しく押された方向へ
    let dir = (padHeldDir && st[padHeldDir]) ? padHeldDir : null;
    if (!dir) dir = PAD_DIR_NAMES.find(d => st[d] && !prev[d]) || null;
    if (dir !== padHeldDir) {
      padReleaseDir();
      if (dir) {
        padHeldDir = dir;
        padNextRepeat = now + PAD_DAS_MS;
        padSendKey('keydown', dir, false);
      }
    } else if (dir && now >= padNextRepeat) {
      padNextRepeat = now + PAD_ARR_MS;
      padSendKey('keydown', dir, true);
    }
    if (!active) return; // 方向キーでページが閉じた

    // RESTART（キーボードの R と同じ。onRestart を持つページだけ）
    if (st.restart && !prev.restart && typeof active.onRestart === 'function'
        && rootIsActive() && !window.FocusNav.suspended && !isTypingTarget(document.activeElement)) {
      window.FocusNav.lastInputSource = 'pad';
      setInputMode('kbd');
      active.onRestart();
      return;
    }
    // LB(4) / RB(5) … ページ設定の onShoulder(-1/+1)（タブの切替。ロードマップ D §4.6）。押し始めだけ・繰り返さない
    const shoulder = (st.btns[4] && !prev.btns[4]) ? -1 : (st.btns[5] && !prev.btns[5]) ? 1 : 0;
    if (shoulder && typeof active.onShoulder === 'function'
        && rootIsActive() && !window.FocusNav.suspended && !isTypingTarget(document.activeElement)) {
      window.FocusNav.lastInputSource = 'pad';
      setInputMode('kbd');
      active.onShoulder(shoulder);
      return;
    }
    if (st.a && !prev.a) { padSendKey('keydown', 'enter', false); padSendKey('keyup', 'enter', false); return; }
    if (st.b && !prev.b) { padSendKey('keydown', 'escape', false); padSendKey('keyup', 'escape', false); return; }
  }

  // Chrome はボタンを押すまでパッドを見せない。つながった時点でページを持っていれば読み始める
  // （押したボタンはそのフレームで覚えるだけ＝つないだ瞬間の 1 押しでは決定しない）
  window.addEventListener('gamepadconnected', () => {
    if ((active || padTitleShown()) && padRaf === null) padRaf = requestAnimationFrame(padTick);
  });

  // 最後の入力がどこから来たか（ロードマップ D §4.2）。'pad' は padSendKey が合成の直前に立てる。
  // 本物のキー（isTrusted）で 'kbd'、マウス・タッチで 'pointer' に戻す。パッドの合成キーでは
  // ブラウザ標準の動き（文字入力・数値欄）が起きないため、入力欄に入るかどうかの判断に使う。
  window.addEventListener('keydown', (e) => {
    if (e.isTrusted && window.FocusNav) window.FocusNav.lastInputSource = 'kbd';
  }, true);
  ['mousedown', 'pointerdown', 'touchstart'].forEach(t => {
    window.addEventListener(t, (e) => {
      if (e.isTrusted && window.FocusNav) window.FocusNav.lastInputSource = 'pointer';
    }, { capture: true, passive: true });
  });

  window.FocusNav = {
    // suspended: 独自の数値編集UIがキー入力を占有している間 true（PRACTICEの桁スピナー等）。
    // rowHandlers: data-nav-row="<name>" の行に紐づく操作ハンドラの登録先。
    suspended: false,
    // lastInputSource: 'pad' | 'kbd' | 'pointer'（上の説明）。isPadInput() は 'pad' のとき true
    lastInputSource: 'kbd',
    isPadInput: () => window.FocusNav.lastInputSource === 'pad',
    rowHandlers: {},
    register,
    activate,
    deactivate,
    refresh: () => { if (active) applyFocus(active.index || 0); },
    getInputMode: () => inputMode,
    getActivePageId,
    restoreFocus,
    currentFocusKey,
  };

  // ─────────────────────────────────────────────
  // ヘルパ
  // ─────────────────────────────────────────────
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  // .option-toggle 内の .active を ±1 移動して click
  function stepOptionToggle(toggleEl, delta){
    if (!toggleEl) return;
    const btns = $$('.opt-btn', toggleEl).filter(isVisible);
    if (!btns.length) return;
    let cur = btns.findIndex(b => b.classList.contains('active'));
    if (cur < 0) cur = 0;
    const next = ((cur + delta) % btns.length + btns.length) % btns.length;
    btns[next].click();
  }

  // <input type="range"> を step だけ ±1
  function stepSlider(slider, delta){
    if (!slider) return;
    const step = parseFloat(slider.step) || 1;
    const min = parseFloat(slider.min); const max = parseFloat(slider.max);
    let v = parseFloat(slider.value) + delta * step;
    if (!isNaN(min)) v = Math.max(min, v);
    if (!isNaN(max)) v = Math.min(max, v);
    // step精度を保持
    v = Math.round(v / step) * step;
    slider.value = v;
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // row item ヘルパ
  function rowToggle(el, toggleEl){
    return {
      type: 'row', el,
      onLeft:  () => stepOptionToggle(toggleEl || el.querySelector('.option-toggle'), -1),
      onRight: () => stepOptionToggle(toggleEl || el.querySelector('.option-toggle'), +1),
    };
  }
  function rowSlider(el, slider){
    return {
      type: 'row', el,
      onLeft:  () => stepSlider(slider, -1),
      onRight: () => stepSlider(slider, +1),
    };
  }
  function withAnchor(items, anchor) {
    return items.map(it => {
      if (it instanceof Element) return { el: it, scrollAnchor: anchor };
      if (it.el) return Object.assign({}, it, { scrollAnchor: anchor });
      return it;
    });
  }

  // .option-row 内の slider があれば優先、無ければ option-toggle を ±
  function rowAuto(el){
    // data-nav-row="<name>" が付いた行は、FocusNav.rowHandlers[name] に登録された
    // ハンドラ（onLeft/onRight/onActivate）で操作する。スライダーもトグルも持たない
    // 独自UI（PRACTICEの目標値スピナー等）を items に載せるための口。
    const custom = el.dataset && el.dataset.navRow;
    if (custom && window.FocusNav && window.FocusNav.rowHandlers[custom]) {
      const h = window.FocusNav.rowHandlers[custom];
      return {
        type: 'row', el,
        onLeft:     typeof h.onLeft     === 'function' ? () => h.onLeft(el)     : undefined,
        onRight:    typeof h.onRight    === 'function' ? () => h.onRight(el)    : undefined,
        onActivate: typeof h.onActivate === 'function' ? () => h.onActivate(el) : undefined,
      };
    }
    const slider = el.querySelector('input[type="range"]');
    if (slider) return rowSlider(el, slider);
    const toggle = el.querySelector('.option-toggle');
    if (toggle) return rowToggle(el, toggle);
    return null;
  }

  // ─────────────────────────────────────────────
  // ページ登録
  // ─────────────────────────────────────────────

  register('main-menu', {
    rememberIndex: true,
    skipInitialScroll: true,
    // 初回訪問時（rememberedIndexが無い時）はMARATHONを初期フォーカスにする
    // （チップを先頭に加えたことで既定の0番目がチップになってしまうため）。
    initialIndex: (els) => els.findIndex(el => el && el.classList.contains('mode-btn-marathon')),
    getItems: () => [
      ...withAnchor($$('#account-chip'), document.getElementById('main-menu-logo')),
      ...withAnchor($$('#main-menu-modes-grid button'), document.getElementById('main-menu-modes-grid')),
      ...withAnchor($$('#main-menu-footer button'), document.getElementById('main-menu-footer')),
    ],
    onMove2D: (dir, cur, items) => {
      const curEl = items[cur] && items[cur].el;
      if (!curEl) return null;
      // アカウントチップ ⇔ PUYO を上下キーで直結する（チップは絶対配置で右上に浮いており、
      // 座標ベースの自動移動だと近い位置のボタンに飛んでしまうため明示的に固定する）
      if (dir === 'down' && curEl.id === 'account-chip') {
        const idx = items.findIndex(it => it.el.classList.contains('mode-btn-puyo'));
        if (idx >= 0) return idx;
      }
      if (dir === 'up' && curEl.classList.contains('mode-btn-puyo')) {
        const idx = items.findIndex(it => it.el.id === 'account-chip');
        if (idx >= 0) return idx;
      }
      // CPU TEST → ONLINE を上下キーで直結する
      if (dir === 'down' && curEl.classList.contains('mode-btn-test')) {
        const idx = items.findIndex(it => it.el.classList.contains('mode-btn-online'));
        if (idx >= 0) return idx;
      }
      // モードの 3 列の最下段 ⇔ フッターの 3 ボタン（RANKING / SETTINGS / REPLAYS）を列ごとに直結する。
      // フッターは中央寄せで列と横位置が揃っていないため、座標任せだと隣の列へずれる
      const nazoShown = items.some(it => it.el.id === 'main-menu-nazo-btn'); // 3 列目の最下段は出ていないことがある
      const FOOTER_COLS = [
        ['mode-btn-zone',     'main-menu-ranking-btn'],
        ['mode-btn-online',   'main-menu-settings-btn'],
        [nazoShown ? 'mode-btn-nazo' : 'mode-btn-practice', 'main-menu-replays-btn'],
      ];
      for (const [modeCls, footerId] of FOOTER_COLS) {
        if (dir === 'down' && curEl.classList.contains(modeCls)) {
          const idx = items.findIndex(it => it.el.id === footerId);
          if (idx >= 0) return idx;
        }
        if (dir === 'up' && curEl.id === footerId) {
          const idx = items.findIndex(it => it.el.classList.contains(modeCls));
          if (idx >= 0) return idx;
        }
      }
      if (dir === 'up' && curEl.classList.contains('mode-btn-online')) {
        const idx = items.findIndex(it => it.el.classList.contains('mode-btn-test'));
        if (idx >= 0) return idx;
      }
      return null;
    },
  });

  // ─────────────────────────────────────────────
  // 準備画面（mode-check / versus-check）の左右カラム移動
  // 左カラム（START/BACK）で →キー を押したら、右カラム（オプション）の
  // 縦位置が最も近い項目へ移る。逆向き（右カラムで ←）は入れない＝右カラムの行は
  // ←/→ が値の変更に割り当たっているため、衝突させない。
  // ─────────────────────────────────────────────
  function checkPageMove2D(dir, cur, items){
    if (dir !== 'right') return null;
    const curEl = items[cur] && items[cur].el;
    if (!curEl || !curEl.closest('.check-col-info')) return null;
    const r = curEl.getBoundingClientRect();
    const cy = (r.top + r.bottom) / 2;
    let best = null, bestD = Infinity;
    items.forEach((it, i) => {
      if (!it.el.closest('.check-col-actions')) return;
      const rr = it.el.getBoundingClientRect();
      const d = Math.abs((rr.top + rr.bottom) / 2 - cy);
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }

  // 左右のカラムごとに上下へ移動する（視覚配置の行で混ぜない）。
  //   各カラムの端から更に上下へ進むと、もう一方のカラムへ移る（左 → 右 → 左…と一周する）。
  //   左カラムで → は右カラムの同じ高さへ。右カラムは ←/→ が値変更なので横移動は入れない。
  function checkColumnMove2D(dir, cur, items){
    const colOf = (it) => it.el.closest('.check-col-info') ? 'left' : 'right';
    const col = colOf(items[cur]);
    const idxs = items.map((it, i) => i).filter(i => colOf(items[i]) === col);
    if (dir === 'up' || dir === 'down') {
      const p = idxs.indexOf(cur);
      const q = p + (dir === 'down' ? 1 : -1);
      if (q >= 0 && q < idxs.length) return idxs[q];
      const other = items.map((it, i) => i).filter(i => colOf(items[i]) !== col);
      if (!other.length) return idxs[(q + idxs.length) % idxs.length];
      return dir === 'down' ? other[0] : other[other.length - 1];
    }
    if (dir === 'right' && col === 'left') return checkPageMove2D(dir, cur, items);
    return cur;
  }

  register('mode-check', {
    getItems: () => {
      const optAnchor = document.getElementById('mode-check-options');
      const btnAnchor = document.getElementById('mode-check-buttons');
      const items = [];
      $$('#mode-check-options .option-row').forEach(row => {
        const it = rowAuto(row);
        if (it) { it.scrollAnchor = optAnchor; items.push(it); }
      });
      $$('#mode-check-options > button').forEach(b => items.push({ el: b, scrollAnchor: optAnchor }));
      $$('#mode-check-page .nazo-decor button:not(:disabled)').forEach(el => items.push({ el, key: 'nazo-tap', scrollAnchor: optAnchor }));
      items.push(...withAnchor($$('#mode-check-buttons button'), btnAnchor));
      return items;
    },
    initialIndex: (els) => els.findIndex(b => b && b.id === 'mode-check-start-btn'),
    // 右カラムにボタンの枠が足されているときは、列ごとに動く（START と行き来させない）
    onMove2D: (dir, cur, items) => (items.some(it => it.key === 'nazo-tap') ? checkColumnMove2D : checkPageMove2D)(dir, cur, items),
  });

  register('versus-check', {
    getItems: () => {
      const ruleAnchor  = document.getElementById('versus-rule-options');
      const cpuAnchor   = document.getElementById('versus-cpu-options');
      const btnAnchor   = document.getElementById('versus-check-buttons');
      const items = [];
      const playerRow = document.querySelector('#versus-rule-options .option-row:nth-child(1)');
      const cpuRow    = document.querySelector('#versus-rule-options .option-row:nth-child(2)');
      const cpuLvRow  = document.querySelector('#versus-cpu-options .option-row');
      if (playerRow) { const it = rowToggle(playerRow, document.getElementById('versus-player-rule-toggle')); it.scrollAnchor = ruleAnchor; items.push(it); }
      if (cpuRow)    { const it = rowToggle(cpuRow,    document.getElementById('versus-cpu-rule-toggle'));    it.scrollAnchor = ruleAnchor; items.push(it); }
      if (cpuLvRow)  { const it = rowToggle(cpuLvRow,  document.getElementById('cpu-level-toggle'));         it.scrollAnchor = cpuAnchor;  items.push(it); }
      $$('#versus-cpu-options .nazo-decor button:not(:disabled)').forEach(el => items.push({ el, key: 'nazo-tap', scrollAnchor: cpuAnchor }));
      const assistAnchor = document.getElementById('versus-assist-options');
      $$('#versus-assist-options .option-row').forEach(row => {
        const it = rowToggle(row, row.querySelector('.option-toggle')); it.scrollAnchor = assistAnchor; items.push(it);
      });
      items.push(...withAnchor($$('#versus-check-buttons button'), btnAnchor));
      return items;
    },
    initialIndex: (els) => els.findIndex(b => b && b.id === 'versus-check-start-btn'),
    onMove2D: checkColumnMove2D,
  });

  register('vs-settings', {
    getItems: () => {
      const itemsContainer = document.getElementById('vs-settings-items');
      const headAnchor     = document.getElementById('vs-settings-sticky');
      const items = [];
      $$('#vs-settings-sticky .settings-actions button').forEach(b => items.push({ el: b, scrollAnchor: headAnchor }));
      // プリセット（PRESET 1〜3 は ← → で切替）と RENAME（v2.6.2。SETTINGS と同じ）
      const vsPreset = document.getElementById('vs-settings-preset-toggle');
      if (vsPreset) { const it = rowToggle(vsPreset, vsPreset); it.scrollAnchor = headAnchor; items.push(it); }
      const vsPresetRename = document.getElementById('vs-settings-preset-rename');
      if (vsPresetRename) items.push({ el: vsPresetRename, scrollAnchor: headAnchor });
      const vsTabs = document.getElementById('vs-settings-tab-toggle');
      if (vsTabs) { const it = rowToggle(vsTabs, vsTabs); it.scrollAnchor = headAnchor; items.push(it); }
      if (itemsContainer) {
        $$('.vs-setting-section', itemsContainer).forEach(section => {
          $$('.vs-setting-row', section).forEach(row => {
            const slider = row.querySelector('input[type="range"]');
            if (slider) {
              const it = rowSlider(row, slider); it.scrollAnchor = section; items.push(it);
            } else {
              const btnGroup = row.querySelector('.vs-setting-btn-group');
              if (btnGroup) {
                const btns = $$('.vs-setting-step-btn', btnGroup);
                items.push({
                  type: 'row', el: row, scrollAnchor: section,
                  onLeft:  () => { const cur = btns.findIndex(b => b.classList.contains('active')); if (cur > 0) btns[cur - 1].click(); },
                  onRight: () => { const cur = btns.findIndex(b => b.classList.contains('active')); if (cur < btns.length - 1) btns[cur + 1].click(); },
                });
              }
            }
          });
        });
      }
      return items;
    },
    stickyTop: () => document.getElementById('vs-settings-sticky'),
    // タブ行からの ↑ はプリセット行へ、プリセット行からの ↑ はヘッダーの SAVE へ
    onMove2D: (dir, cur, items) => {
      if (dir === 'up' && items[cur] && items[cur].el.id === 'vs-settings-tab-toggle') {
        const p = items.findIndex(it => it.el.id === 'vs-settings-preset-toggle');
        if (p >= 0) return p;
      }
      if (dir === 'up' && items[cur] && ['vs-settings-tab-toggle', 'vs-settings-preset-toggle', 'vs-settings-preset-rename'].includes(items[cur].el.id)) {
        const i = items.findIndex(it => it.el.classList && it.el.classList.contains('btn-save'));
        if (i >= 0) return i;
      }
      return null;
    },
    // 開いた直後はタブ行（RESET DEFAULT に誤って決定しないよう先頭のボタンにはしない）
    initialIndex: (els) => Math.max(0, els.findIndex(el => el && el.id === 'vs-settings-tab-toggle')),
  });

  register('quiz-check', {
    getItems: () => [
      ...withAnchor($$('#quiz-rule-select button'), document.getElementById('quiz-rule-select')),
      ...withAnchor($$('#quiz-level-list button'), document.getElementById('quiz-level-list')),
      ...withAnchor($$('#quiz-check-page .menu-btn'), document.querySelector('#quiz-check-page > div:last-child') || document.getElementById('quiz-check-page')),
    ],
    initialIndex: (els) => {
      const i = els.findIndex(b => b.classList.contains('quiz-level-btn') && !b.classList.contains('quiz-level-apart'));
      return i >= 0 ? i : 0;
    },
  });

  register('result', {
    getItems: () => $$('#result-page #result-buttons button'),
    initialIndex: 0,
    onRestart: () => {
      const btn = document.getElementById('result-retry-btn');
      if (btn && isVisible(btn)) btn.click();
    },
  });

  register('versus-result', {
    getItems: () => $$('#versus-result-page #result-buttons button'),
    initialIndex: 0,
    onRestart: () => {
      const btn = $$('#versus-result-page #result-buttons button')
        .find(b => /RETRY/i.test(b.textContent || ''));
      if (btn) btn.click();
    },
  });

  register('quiz-result', {
    getItems: () => $$('#quiz-result-page #result-buttons button'),
    initialIndex: (els) => {
      const next = els.findIndex(b => b.id === 'quiz-result-next-btn');
      if (next >= 0) return next;
      const retry = els.findIndex(b => b.id === 'quiz-result-retry-btn');
      return retry >= 0 ? retry : 0;
    },
    onRestart: () => {
      const btn = document.getElementById('quiz-result-retry-btn');
      if (btn && isVisible(btn)) btn.click();
    },
  });

  // 読むだけのページ: 上下キーは中身のスクロール。
  // 中身に選べるボタン（nazo/nazo.js の .nazo-pick）があるときだけ、見えているボタンへは上下で移り、
  // 次のボタンが見えるまではスクロールする
  function registerReading(pageId, buttons, paneSel){
    const pane = () => document.querySelector(`#${pageId}-page ${paneSel}`);
    const picks = () => $$('.nazo-pick', pane());
    const inView = (el) => {
      const box = pane().getBoundingClientRect(), r = el.getBoundingClientRect();
      return r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
    };
    // 今の項目から dir の方向にある、見えているボタン。上のボタン列（BACK など）は一番上とみなす
    const nextPick = (el, dir) => {
      const list = picks(), cur = list.indexOf(el);
      if (dir === 'down') return list.find((b, i) => i > cur && inView(b));
      return cur < 0 ? undefined : list.slice(0, cur).reverse().find(inView);
    };
    register(pageId, {
      getItems: () => {
        const items = [...$$(buttons)];
        if (!pane()) return items;
        return items.concat(picks().map(el => ({
          el,
          // 送った後で隠れているボタンは押さず、見えているボタンへ移る
          onActivate: () => {
            if (inView(el)) { el.click(); return; }
            const i = currentItems().findIndex(it => it.el === picks().find(inView));
            if (i >= 0) applyFocus(i, { sound: true });
          },
        })));
      },
      initialIndex: 0,
      scrollPane: (it, dir) => (it && nextPick(it.el, dir) ? null
        : it && it.el.matches('.nazo-pick') && dir === 'up' && pane().scrollTop <= 0 ? null : pane()),
      onMove2D: (dir, cur, items) => {
        if (!picks().length || dir === 'left' || dir === 'right') return null;
        const to = nextPick(items[cur].el, dir);
        return to ? items.findIndex(it => it.el === to) : 0;
      },
    });
  }
  registerReading('credits', '#credits-buttons button', '.credits-list');
  registerReading('changelog', '#changelog-page .btn-back', '.changelog-list');
  registerReading('practice-help', '#practice-help-buttons button', '.practice-help-list');

  register('ranking', {
    getItems: () => {
      const tabToggle = document.getElementById('ranking-mode-toggle');
      const btnAnchor = document.getElementById('ranking-buttons');
      const items = [];
      if (tabToggle) items.push(rowToggle(tabToggle, tabToggle));
      // 一覧はスクロールが必要な時だけ1項目として挟む（タブ ↓ 一覧 ↓ BACK）
      const list = document.getElementById('ranking-list');
      if (list && list.scrollHeight > list.clientHeight) items.push({ el: list });
      $$('#ranking-buttons button').forEach(b => items.push({ el: b, scrollAnchor: btnAnchor }));
      return items;
    },
    initialIndex: 0,
    scrollPane: (it, dir) => {
      const pane = document.getElementById('ranking-list');
      if (!pane || !it || it.el !== pane) return null;
      const atTop = pane.scrollTop <= 0;
      const atBottom = pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1;
      if ((dir === 'up' && atTop) || (dir === 'down' && atBottom)) return null;
      return pane;
    },
  });

  // STATS（public/app/stats_page.js）: タブ → 一覧（スクロールが要るときだけ）→ BACK。RANKING と同じ形
  register('stats', {
    getItems: () => {
      const tabToggle = document.getElementById('stats-tab-toggle');
      const btnAnchor = document.getElementById('stats-buttons');
      const items = [];
      if (tabToggle) items.push(rowToggle(tabToggle, tabToggle));
      const list = document.getElementById('stats-list');
      if (list && list.scrollHeight > list.clientHeight) items.push({ el: list });
      $$('#stats-buttons button').forEach(b => items.push({ el: b, scrollAnchor: btnAnchor }));
      return items;
    },
    initialIndex: 0,
    scrollPane: (it, dir) => {
      const pane = document.getElementById('stats-list');
      if (!pane || !it || it.el !== pane) return null;
      const atTop = pane.scrollTop <= 0;
      const atBottom = pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1;
      if ((dir === 'up' && atTop) || (dir === 'down' && atBottom)) return null;
      return pane;
    },
  });

  // NAZO（public/nazo/nazo_page.js）: 左の一覧・右の入力欄やヒント・下のボタン。描き直しても data-nav-key で同じ項目へ戻る。
  // 一覧にいる間は、上下で問題、左右で PUZZLE / RECORD が別々に変わる（どちらもフォーカスは一覧に残る）。
  // 決定で右側の中へ入り、← か、一番上からの ↑ で一覧へ戻る。タブのボタンはマウス専用
  const nazoPane = () => document.getElementById('nazo-detail');
  const nazoShownIn = (pane) => {
    const box = pane.getBoundingClientRect();
    return $$('button, input', pane).filter(el => {
      const r = el.getBoundingClientRect();
      return r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
    });
  };
  function nazoSelect(el){
    if (el.classList.contains('is-selected')) return;
    window.NazoPage.select(el.dataset.navKey.slice(5), el.dataset.navKey); // 'item:<k>'
    playCursorSe(); // 描き直しでフォーカスが先に移るので、applyFocus では鳴らない
  }
  function nazoEnter(el){
    nazoSelect(el);
    const pane = nazoPane();
    const to = nazoShownIn(pane)[0] || pane; // 押す物が見えていなければ、枠ごと選んで中身を送る
    const i = currentItems().findIndex(it => it.el === to);
    if (i >= 0) applyFocus(i, { sound: true });
  }
  register('nazo', {
    getItems: () => {
      const items = $$('#nazo-container button, #nazo-answer-input').filter(el => !el.closest('#nazo-tabs')).map(el => {
        if (el.tagName === 'INPUT') return { el, key: 'input', scrollAnchor: el, onActivate: () => el.focus() };
        const it = { el, key: el.dataset.navKey || el.id, scrollAnchor: el };
        if (el.closest('#nazo-list')) it.onActivate = () => nazoEnter(el);
        return it;
      });
      const pane = nazoPane();
      if (pane && pane.scrollHeight > pane.clientHeight + 1) items.push({ el: pane, key: 'pane', scrollAnchor: pane });
      return items;
    },
    initialIndex: (els) => {
      const picked = els.findIndex(el => el && el.classList.contains('is-selected'));
      return Math.max(0, picked >= 0 ? picked : els.findIndex(el => el && el.id === 'nazo-answer-input'));
    },
    onMove2D: (dir, cur, items) => {
      const el = items[cur]?.el;
      const pane = nazoPane();
      if (!el || !pane) return cur;
      const all = items.map((_, i) => i);
      const inList = all.filter(i => items[i].el.closest('#nazo-list'));
      const inPane = all.filter(i => items[i].el !== pane && pane.contains(items[i].el));
      const at = sel => all.find(i => items[i].el.matches(sel));
      const back = at('#nazo-back');
      const reset = at('#nazo-reset') ?? back;
      const picked = inList.find(i => items[i].el.classList.contains('is-selected'));
      const rect = i => items[i].el.getBoundingClientRect();
      const visible = nazoShownIn(pane);
      const shown = inPane.filter(i => visible.includes(items[i].el));
      const vertical = dir === 'up' || dir === 'down';
      // 一覧の項目へ移る = その問題を開く（一覧は先頭にあるので、描き直しても番号は変わらない）
      const open = (i) => { nazoSelect(items[i].el); return i; };

      if (inList.includes(cur)) {
        if (vertical) {
          const to = inList[inList.indexOf(cur) + (dir === 'up' ? -1 : 1)];
          return to === undefined ? back : open(to);
        }
        open(cur);
        const to = document.querySelector(`#nazo-tabs [data-nav-key="tab:${dir === 'left' ? 'puzzle' : 'record'}"]`);
        if (to && !to.classList.contains('active')) {
          window.NazoPage.showTab(to.dataset.navKey.slice(4), items[cur].key);
          playCursorSe();
        }
        return cur;
      }
      if (el === pane) {
        if (dir === 'down') return shown[0] ?? cur;
        return dir === 'right' ? cur : picked ?? cur;
      }
      if (inPane.includes(cur)) {
        const r = rect(cur);
        // すぐ上（下）の段のうち、横の位置が一番近いもの
        const nearest = (list, edge) => list.sort((a, b) => edge(a) - edge(b)
          || Math.abs(rect(a).left + rect(a).right - r.left - r.right) - Math.abs(rect(b).left + rect(b).right - r.left - r.right))[0];
        if (dir === 'up') return nearest(inPane.filter(i => rect(i).bottom <= r.top + 1), i => -Math.round(rect(i).bottom)) ?? picked ?? back;
        // 一番下では止まる（BACK へは一覧から）。一覧がまだ無いときだけ BACK へ
        if (dir === 'down') return nearest(inPane.filter(i => rect(i).top >= r.bottom - 1), i => Math.round(rect(i).top)) ?? (inList.length ? cur : back);
        const side = inPane.filter(i => i !== cur && rect(i).top < r.bottom && rect(i).bottom > r.top
          && (dir === 'right' ? rect(i).left >= r.right - 1 : rect(i).right <= r.left + 1));
        // 縦に積んだ段の横のボタンへは、どの段からでも → で移る
        if (dir === 'right' && !side.length && el.closest('.nazo-pile')) {
          return inPane.find(i => items[i].el.closest('.nazo-stack-side')) ?? cur;
        }
        return (dir === 'right' ? side[0] : side[side.length - 1]) ?? (dir === 'left' ? picked ?? cur : cur);
      }
      // 下のボタン
      if (!vertical) return dir === 'left' ? back : reset;
      if (inList.length) return open(dir === 'up' ? inList[inList.length - 1] : inList[0]);
      return (dir === 'up' ? shown[shown.length - 1] : shown[0]) ?? cur;
    },
    // 右側の中での上下キー: 次の項目が見えていればそこへ移り、まだ下（上）に隠れているうちは中身を送る
    scrollPane: (it, dir) => {
      const pane = nazoPane();
      if (!pane || !it || !pane.contains(it.el) || pane.scrollHeight <= pane.clientHeight + 1) return null;
      if (dir === 'up' ? pane.scrollTop <= 0 : pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1) return null;
      if (it.el === pane) return dir === 'down' && nazoShownIn(pane).length ? null : pane;
      const cur = it.el.getBoundingClientRect();
      const next = nazoShownIn(pane).some(el => {
        const r = el.getBoundingClientRect();
        return el !== it.el && (dir === 'up' ? r.bottom <= cur.top + 1 : r.top >= cur.bottom - 1);
      });
      return next ? null : pane;
    },
    escapeAction: () => document.getElementById('nazo-back'),
  });

  // REPLAYS（public/app/replays.js）: 絞り込み → 各行（本体 → ★ → ⤓ → ✕ を横に）→ IMPORT / BACK
  //   各行のボタンは data-nav-key="<id>:<main|star|export|delete>"。上下は同じ種類のボタンのまま隣の行へ。
  //   リプレイを見て戻ったとき・★/削除で描き直したときは ReplaysPage.focusKey の項目へ戻す。
  register('replays', {
    getItems: () => {
      const items = [];
      const tg = document.getElementById('replays-filter');
      if (tg) { const it = rowToggle(tg, tg); it.zone = 'filter'; items.push(it); }
      $$('#replays-list .replays-row').forEach((row, r) => {
        $$('button[data-nav-key]', row).forEach((b, c) => {
          items.push({ el: b, key: b.dataset.navKey, zone: 'list', row: r, col: c, scrollAnchor: row });
        });
      });
      const anchor = document.getElementById('replays-buttons');
      $$('#replays-buttons button').forEach(b => items.push({ el: b, scrollAnchor: anchor, zone: 'buttons' }));
      return items;
    },
    initialIndex: (els) => {
      const key = window.ReplaysPage && window.ReplaysPage.focusKey;
      if (!key) return 0;
      const idx = els.findIndex(el => el.dataset && el.dataset.navKey === key);
      return idx >= 0 ? idx : 0;
    },
    onMove2D: (dir, cur, items) => {
      const it = items[cur];
      if (!it || (dir !== 'up' && dir !== 'down')) return null;
      const list = items.filter(x => x.zone === 'list');
      const at = (row, col) => {
        const cands = list.filter(x => x.row === row);
        if (!cands.length) return -1;
        const hit = cands.find(x => x.col === col) || cands[0];
        return items.indexOf(hit);
      };
      const lastRow = list.length ? list[list.length - 1].row : -1;
      const firstOf = (zone) => items.findIndex(x => x.zone === zone);
      // 端の回り込みも明示する（一覧の見えていない行は座標上ボタンより下にあり、既定の移動だとそこへ飛ぶ）
      if (it.zone === 'filter') {
        if (dir === 'down') return lastRow >= 0 ? at(0, 0) : firstOf('buttons');
        return firstOf('buttons');
      }
      if (it.zone === 'list') {
        const r = it.row + (dir === 'down' ? 1 : -1);
        if (r < 0) return firstOf('filter');
        if (r > lastRow) return firstOf('buttons');
        return at(r, it.col);
      }
      if (it.zone === 'buttons') {
        if (dir === 'down') return firstOf('filter');
        return lastRow >= 0 ? at(lastRow, 0) : firstOf('filter');
      }
      return null;
    },
  });

  register('settings', {
    // 並び: ヘッダー（RESET DEFAULT / SAVE / BACK）→ タブ → 表示中タブの項目。
    // 非表示タブの項目は currentItems() の isVisible で落ちるので、全タブ分を並べておけばよい。
    getItems: () => {
      const headerAnchor = document.querySelector('.settings-header');
      const tabToggle    = document.getElementById('settings-tab-toggle');
      const keyAnchor    = document.getElementById('key-config-grid');
      const items = [];
      $$('.settings-header .settings-actions button').forEach(b => items.push({ el: b, scrollAnchor: headerAnchor }));
      // プリセット（PRESET 1〜3 は ← → で切替）と RENAME
      const presetToggle = document.getElementById('settings-preset-toggle');
      if (presetToggle) { const it = rowToggle(presetToggle, presetToggle); it.scrollAnchor = headerAnchor; items.push(it); }
      const presetRename = document.getElementById('settings-preset-rename');
      if (presetRename) items.push({ el: presetRename, scrollAnchor: headerAnchor });
      if (tabToggle) { const it = rowToggle(tabToggle, tabToggle); it.scrollAnchor = headerAnchor; items.push(it); }
      const bgmSlider = document.getElementById('slider-bgm-volume');
      const seSlider  = document.getElementById('slider-se-volume');
      const bgmRow = bgmSlider && bgmSlider.closest('.slider-row');
      const seRow  = seSlider  && seSlider.closest('.slider-row');
      const volAnchor = bgmRow && bgmRow.closest('.tuning-container');
      if (bgmRow) { const it = rowSlider(bgmRow, bgmSlider); it.scrollAnchor = volAnchor; items.push(it); }
      if (seRow)  { const it = rowSlider(seRow,  seSlider);   it.scrollAnchor = volAnchor; items.push(it); }
      const tuningContainer = document.getElementById('tuning-tet-section');
      ['slider-das', 'slider-arr', 'slider-dcd', 'slider-irs-dcd'].forEach(id => {
        const s = document.getElementById(id);
        const row = s && s.closest('.slider-row');
        if (row) { const it = rowSlider(row, s); it.scrollAnchor = tuningContainer || row; items.push(it); }
      });
      // IRS / IHS の ON/OFF（tet/rotation.js。DAS などと同じく SAVE で保存）
      ['tuning-irs-toggle', 'tuning-ihs-toggle'].forEach(id => {
        const t = document.getElementById(id);
        const row = t && t.closest('.option-row');
        const it = row && rowAuto(row);
        if (it) { it.scrollAnchor = tuningContainer || row; items.push(it); }
      });
      // TUNING (PUYO)（puyo/input.js _puyoShiftMs）
      const puyoTuning = document.getElementById('tuning-puyo-section');
      ['slider-puyo-das', 'slider-puyo-arr'].forEach(id => {
        const s = document.getElementById(id);
        const row = s && s.closest('.slider-row');
        if (row) { const it = rowSlider(row, s); it.scrollAnchor = puyoTuning || row; items.push(it); }
      });
      $$('#key-config-grid .key-row').forEach(row => {
        $$('.key-badge', row).forEach(b => items.push({ el: b, scrollAnchor: keyAnchor }));
      });
      const displaySection = document.getElementById('display-section');
      $$('#display-section .option-row').forEach(row => {
        const it = rowAuto(row);
        if (it) { it.scrollAnchor = displaySection; items.push(it); }
        else {
          // RESET RECORDS 行はトグルではなくボタン単体
          const btn = row.querySelector('button');
          if (btn) items.push({ el: btn, scrollAnchor: displaySection });
        }
      });
      // ONLINE タブ: Backend URL の入力欄。決定で入力開始（Esc で枠移動に戻る）
      const backend = document.getElementById('settings-online-backend');
      if (backend) items.push({ el: backend, scrollAnchor: backend.closest('.online-container') || backend, onActivate: () => backend.focus() });
      return items;
    },
    // プリセット行からの ↑ は、ヘッダーの SAVE へ（視覚配置の最寄りだと BACK 等になるため）。タブ行からの ↑ はプリセット行へ
    onMove2D: (dir, cur, items) => {
      if (dir === 'up' && items[cur] && items[cur].el.id === 'settings-tab-toggle') {
        const i = items.findIndex(it => it.el.id === 'settings-preset-toggle');
        if (i >= 0) return i;
      }
      if (dir === 'up' && items[cur] && (items[cur].el.id === 'settings-preset-toggle' || items[cur].el.id === 'settings-preset-rename')) {
        const i = items.findIndex(it => it.el.classList && it.el.classList.contains('btn-save'));
        if (i >= 0) return i;
      }
      // 最下段からの ↓（一周して戻る）は、先頭の RESET DEFAULT ではなくタブ行へ
      if (dir === 'down' && items[cur] && !items[cur].el.closest('#settings-sticky')) {
        const b = items[cur].el.getBoundingClientRect().bottom;
        const below = items.some(it => it.el.getClientRects().length && it.el.getBoundingClientRect().top >= b - 1);
        if (!below) return items.findIndex(it => it.el.id === 'settings-tab-toggle');
      }
      return null;
    },
    stickyTop: () => document.getElementById('settings-sticky'),
    // 開いた直後はタブ行（RESET DEFAULT に誤って決定しないよう先頭のボタンにはしない）
    initialIndex: (els) => Math.max(0, els.findIndex(el => el && el.id === 'settings-tab-toggle')),
  });

  // ─────────────────────────────────────────────
  // ポーズオーバーレイ
  // ─────────────────────────────────────────────
  // watchAttr: 'class'なら overlay.active クラス、'style'なら display!=='none' を可視判定に使う
  // （online系の一部オーバーレイは class ではなく style.display で開閉するため）。
  //
  // ★ 複数オーバーレイの重ね表示に対応する（online対戦のリザルト画面(ol-winner-overlay)の
  //   上にロード画面(ol-loading-overlay)が被って開く等）。各オーバーレイのMutationObserverは
  //   「自分自身のstyle/class変化」でしか発火しないため、上に被さっていた方だけが閉じても
  //   下のオーバーレイ側では何もイベントが起きない。そのままdeactivate()するとFocusNavが
  //   非activeのまま固定され、下のオーバーレイがまだ開いているのに矢印キーが一切効かなく
  //   なる不具合があった（RETRY→ロード画面キャンセル後にリザルト画面のRETRY/ROOM/LEAVEへ
  //   フォーカスが戻らない）。閉じた側が今のactiveだった場合、他に開いたままのオーバーレイが
  //   無いか探し、あればそちらへactivateし直す。
  const overlayWatchers = [];
  function setupOverlayWatcher(overlayId, getButtons, initialSelector, extra){
    const overlay = document.getElementById(overlayId);
    if (!overlay) return;
    extra = extra || {};
    const watchAttr = extra.watchAttr || 'class';
    const isOpen = watchAttr === 'style'
      ? () => overlay.style.display !== 'none'
      : () => overlay.classList.contains('active');

    overlayWatchers.push({ overlayId, isOpen });

    register(overlayId, Object.assign({
      root: overlay,
      getItems: getButtons,
      initialIndex: (els) => {
        if (!initialSelector) return 0;
        const idx = els.findIndex(b => b.matches && b.matches(initialSelector));
        return idx >= 0 ? idx : 0;
      },
      isActive: isOpen,
    }, extra.pageCfg || {}));

    // 開く直前にアクティブだった通常ページ（オーバーレイ以外）。閉じたとき、他に開いた
    // オーバーレイが無く、そのページがまだ表示中ならそこへ戻す（online のロード画面を
    // キャンセルで閉じた後、下のロビー/ルームでキーが効かなくなる不具合の対策）。
    // 対戦開始でロード画面が閉じる経路では下のページが既に非表示なので、従来どおり deactivate。
    let returnPageId = null;
    const isOverlayPage = (id) => overlayWatchers.some(w => w.overlayId === id);
    const pageStillShown = (id) => {
      const cfg = id && registry[id];
      if (!cfg) return false;
      const root = cfg.root || document.getElementById(id + '-page') || document.getElementById(id);
      if (!root) return false;
      if (typeof cfg.isActive === 'function') return !!cfg.isActive();
      return root.classList.contains(cfg.rootActiveClass || 'active');
    };

    const obs = new MutationObserver(() => {
      if (isOpen()) {
        if (!active || active.pageId !== overlayId) {
          returnPageId = (active && !isOverlayPage(active.pageId)) ? active.pageId : null;
        }
        activate(overlayId);
      } else if (active && active.pageId === overlayId) {
        // 退場の間は表示が残るので、押したボタンにブラウザのフォーカスも残る。次の Space / Enter で押されないよう外す
        if (overlay.contains(document.activeElement)) document.activeElement.blur();
        const stillOpen = overlayWatchers.find(w => w.overlayId !== overlayId && w.isOpen());
        const back = returnPageId;
        returnPageId = null;
        if (stillOpen) activate(stillOpen.overlayId);
        else if (pageStillShown(back)) activate(back);
        else deactivate();
      }
    });
    obs.observe(overlay, { attributes: true, attributeFilter: [watchAttr] });
  }

  function setupOverlays(){
    setupOverlayWatcher(
      'pause-overlay',
      () => $$('#pause-overlay #pause-buttons button'),
      '.btn-resume'
    );
    setupOverlayWatcher(
      'versus-pause-overlay',
      () => $$('#versus-pause-overlay #versus-pause-buttons button'),
      '.btn-resume'
    );
    // QUIZ の、盤面を残したまま終わる問題の帯（quiz/quiz.js の _showQuizHoldBar）。R でやり直し。
    // 最後のハードドロップの連打で押してしまわないよう、出た直後の決定は捨てる
    setupOverlayWatcher(
      'quiz-hold-bar',
      () => $$('#quiz-hold-buttons button').map(b => ({ el: b, key: b.id })),
      null,
      {
        pageCfg: {
          activateGuardMs: 600,
          // 正解の返事がこの初期化より先に届いていれば、初めから戻るボタンに合わせる
          initialIndex: (els) => document.getElementById('quiz-hold-message')?.dataset.kind === 'ok'
            ? els.findIndex(el => el.id === 'quiz-hold-back') : 0,
          onRestart: () => document.getElementById('quiz-hold-retry')?.click(),
          // ページが枠より長いときは、上下キーでページを送る（ボタンは左右で移る）
          scrollPane: () => {
            const page = document.getElementById('quiz-hold-extra');
            return page && page.scrollHeight > page.clientHeight + 1 ? page : null;
          },
          escapeAction: () => document.getElementById('quiz-hold-back'),
        },
      }
    );
    // 録画の再生専用の PAUSE（core/replay.js）。ポーズキー・← → などは replay.js が先に受けるので、
    // ここへ来るのは上下・決定だけ。印の画面から戻ったときは MARKS に合わせる（ReplayManager._pauseFocusId）。
    // 印の画面（#replay-marks-overlay）は札の選びを replay.js が全部受けるので登録しない
    setupOverlayWatcher(
      'replay-pause-overlay',
      () => $$('#replay-pause-overlay #replay-pause-buttons button'),
      '.btn-resume',
      {
        pageCfg: {
          initialIndex: (els) => {
            const want = window.ReplayManager && window.ReplayManager._pauseFocusId;
            let idx = want ? els.findIndex(b => b.id === want) : -1;
            if (idx < 0) idx = els.findIndex(b => b.matches('.btn-resume'));
            return idx >= 0 ? idx : 0;
          },
        },
      }
    );
    // 録画を最後まで見たとき（END）のリザルト画面（core/replay.js の _openResult）。PAUSE と同じく
    // ポーズキーなどは replay.js が先に受ける。← → は EXIT / MAIN MENU の横並びの移動に通す
    setupOverlayWatcher(
      'replay-result-overlay',
      () => $$('#replay-result-overlay #replay-result-buttons button'),
      '.btn-primary',
      {
        pageCfg: {
          initialIndex: (els) => {
            const want = window.ReplayManager && window.ReplayManager._pauseFocusId;
            let idx = want ? els.findIndex(b => b.id === want) : -1;
            if (idx < 0) idx = els.findIndex(b => b.matches('.btn-primary'));
            return idx >= 0 ? idx : 0;
          },
        },
      }
    );

    // ── online対戦オーバーレイ（class ではなく style.display で開閉するため watchAttr:'style'）──
    setupOverlayWatcher(
      'ol-winner-overlay',
      () => $$('#ol-winner-overlay #ol-post-match-buttons button:not(:disabled)'),
      '#ol-btn-rematch',
      {
        watchAttr: 'style',
        // RETRY/ROOMは遷移を伴い、LEAVEは破壊的操作＝安全なEscape対象が無いため明示的に無効化。
        // ボタンが浮かび上がる 0.5 秒の間は Enter/Space で押せない（対戦中の連打の持ち越し防止）。
        pageCfg: { escapeAction: () => null, activateGuardMs: 600 },
      }
    );
    setupOverlayWatcher(
      'ol-pause-overlay',
      () => $$('#ol-pause-overlay button:not(:disabled)'),
      null,
      { watchAttr: 'style' }
    );
    setupOverlayWatcher(
      'ol-loading-overlay',
      () => $$('#ol-loading-overlay button:not(:disabled)'),
      '#ol-loading-cancel',
      {
        watchAttr: 'style',
        pageCfg: {
          escapeAction: () => {
            const btn = document.getElementById('ol-loading-cancel');
            return (btn && btn.style.display !== 'none' && !btn.disabled) ? btn : null;
          },
        },
      }
    );
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupOverlays);
  } else {
    setupOverlays();
  }
})();
