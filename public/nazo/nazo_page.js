// ─────────────────────────────────────────────
// nazo_page.js — NAZO の画面（nazo-page）
//
// サーバーから届いた「部品の並び」を上から描く。HTML は受け取らず、文字は必ず文字として入れる。
//   text  … { v } または { runs: [[文字, 濃さ 0〜1], …] }、big / center
//   cells … { rows, rule: 'tet'|'puyo', size }  マス目の絵（文字は quiz.js の盤面と同じ）
//   tiles … { v: ['t<ミノ><右へ回した回数>' | 'p<ぷよ><0>'] }
//   input … 言葉の答えの入力欄（文字数は出さない）
//
// 右側は RECORD（解くと読めるページ）と PUZZLE（問題）の 2 枚。解いた直後だけは移らず、PUZZLE の下にページを出す。
// ─────────────────────────────────────────────
window.NazoPage = (() => {
    const TET = 'IOTJLSZG';
    const PUYO = 'RBPGYO';
    // 札の絵（出現したときの向き）
    const PIECES = {
        I: ['IIII'], O: ['OO', 'OO'], T: ['.T.', 'TTT'], J: ['J..', 'JJJ'],
        L: ['..L', 'LLL'], S: ['.SS', 'SS.'], Z: ['ZZ.', '.ZZ'],
    };

    let selected = null;  // 選んでいる問題の k
    let tab = null;       // 'record' | 'puzzle'（null = 解けていれば record）
    let fresh = null;     // この画面で解いたばかりの問題の k（離れるまで PUZZLE の下にページを出す）
    let shown = '';       // 今出している中身。変わったときだけふわっと出す
    let message = null;   // { k, text, kind } 答えへの返事
    let loading = false;
    let failed = false;
    let sending = false;
    let waitUntil = 0;    // 外れた後、次に送れる時刻
    let draft = '';       // 入力欄の書きかけ（描き直しで消さない）

    const $ = id => document.getElementById(id);

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    function button(cls, icon, label, onClick, key) {
        const b = el('button', 'menu-btn ' + cls);
        b.append(el('span', 'menu-btn-icon', icon), el('span', '', label));
        b.onclick = onClick;
        if (key) b.dataset.navKey = key;
        return b;
    }

    // ─── 部品 ────────────────────────────────────
    function cells(rows, { rule = 'tet', size = 20 } = {}) {
        const box = el('div', 'nazo-cells');
        const width = Math.max(...rows.map(r => r.length));
        box.style.gridTemplateColumns = `repeat(${width}, ${size}px)`;
        box.style.gridAutoRows = `${size}px`;
        for (const row of rows) {
            for (let x = 0; x < width; x++) {
                const cell = el('i');
                const n = (rule === 'puyo' ? PUYO : TET).indexOf(row[x] || '.');
                if (n >= 0) {
                    const path = rule === 'puyo' ? `assets/images/p_images/puyo/puyo-${n}.png` : `assets/images/t_images/block-${n}.png`;
                    cell.style.backgroundImage = `url("${assetUrl(path)}")`;
                }
                box.append(cell);
            }
        }
        return box;
    }

    function rotated(rows, times) {
        for (let i = 0; i < times; i++) {
            rows = Array.from({ length: rows[0].length }, (_, x) => rows.map(r => r[x]).reverse().join(''));
        }
        return rows;
    }

    function tile(name) {
        const box = el('div', 'nazo-tile');
        const [kind, ch, turn] = name;
        box.append(kind === 'p' ? cells([ch], { rule: 'puyo', size: 40 }) : cells(rotated(PIECES[ch], Number(turn) || 0), { size: 17 }));
        return box;
    }

    function block(b, item) {
        if (b.t === 'text') {
            const p = el('p', 'nazo-text' + (b.big ? ' is-big' : '') + (b.center ? ' is-center' : ''), b.runs ? undefined : b.v);
            if (b.runs) window.Nazo.renderRuns(p, b.runs);
            return p;
        }
        if (b.t === 'cells') return cells(b.rows, b);
        if (b.t === 'tiles') {
            const row = el('div', 'nazo-tiles');
            b.v.forEach(name => row.append(tile(name)));
            return row;
        }
        if (b.t === 'input') return item && !item.solved ? answerForm(b, item) : null;
        return null;
    }

    // ─── 言葉の入力欄 ──────────────────────────────
    function answerForm(b, item) {
        const form = el('form', 'nazo-answer');
        const input = el('input', 'nazo-input');
        Object.assign(input, { type: 'text', autocomplete: 'off', spellcheck: false, maxLength: 40, id: 'nazo-answer-input', value: draft });
        input.setAttribute('aria-label', '答え');
        input.addEventListener('input', () => { draft = input.value; });
        // ゲームやメニューのキー操作へ文字を渡さない（Escape は app/focus_nav.js が先に受ける）
        input.addEventListener('keydown', e => e.stopPropagation());

        const send = button('btn-primary', '▶', 'ANSWER', null, 'answer');
        send.type = 'submit';
        form.addEventListener('submit', e => {
            e.preventDefault();
            answer(item.k, input.value);
        });
        form.append(input, send);
        return form;
    }

    async function answer(k, text) {
        if (sending || !text.trim() || Date.now() < waitUntil) return;
        const typing = document.activeElement?.id === 'nazo-answer-input';
        sending = true;
        tab = 'puzzle'; // 正解の中身が先に描き直されても、RECORD へは移らない
        const res = await window.Nazo.submit(k, 'text:' + text);
        sending = false;
        const say = {
            ok: '正解', near: '近い', ng: '違うようだ', none: '違うようだ',
            busy: '送りすぎです。少し待ってから試してください', error: '通信できませんでした。もう一度試してください',
        }[res.r];
        message = { k, text: res.say || say, kind: res.r === 'ok' ? 'ok' : res.r === 'near' ? 'near' : 'ng' };
        if (res.waitMs) waitUntil = Date.now() + res.waitMs;
        if (res.r === 'ok') {
            draft = '';
            fresh = k;
            tab = 'puzzle';
            window.SeManager?.play('clear');
        }
        render();
        if (res.r === 'ok') {
            window.FocusNav?.restoreFocus('next');
            document.querySelector('#nazo-detail .nazo-message')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
        }
        else if (typing) { $('nazo-answer-input')?.focus(); $('nazo-answer-input')?.select(); }
    }

    // ─── 右側（選んだ問題） ──────────────────────────
    // 戻ってきたページ（QUIZ の盤面の上にも出す。nazo.js）
    function paper(k) {
        const state = window.Nazo.state;
        const item = state?.items.find(it => it.k === k);
        if (!item || !item.page) return null;
        const page = el('section', 'nazo-paper');
        page.append(el('h3', 'nazo-heading', item.page.title), ...item.page.blocks.map(b => block(b, null)).filter(Boolean));
        if (item.page.corner) {
            const foot = el('div', 'nazo-paper-foot');
            if (state.stamp) {
                const stamp = el('div', 'nazo-stamp');
                stamp.append(...state.stamp.map(b => block({ size: 9, ...b }, null)).filter(Boolean));
                foot.append(stamp);
            }
            const corner = cells([item.page.corner], { rule: 'puyo', size: 18 });
            corner.classList.add('nazo-corner');
            foot.append(corner);
            page.append(foot);
        }
        return page;
    }

    const tabOf = item => tab || (item.solved ? 'record' : 'puzzle');

    // 記録と問題の切り替え。最初の 1 問を解くまでは出さない
    function renderTabs(box, state, item) {
        box.textContent = '';
        if (!state || !state.unlocked) return;
        for (const [id, label] of [['record', 'RECORD'], ['puzzle', 'PUZZLE']]) {
            const b = el('button', 'opt-btn', id === 'record' && !item.solved ? `🔒 ${label}` : label);
            b.classList.toggle('active', tabOf(item) === id);
            b.dataset.navKey = 'tab:' + id;
            b.onclick = () => { fresh = null; tab = id; render('tab:' + id); };
            box.append(b);
        }
    }

    function nextRow(state) {
        const next = state.items.find(it => !it.solved);
        if (!next) return [];
        const row = el('div', 'nazo-actions');
        row.append(button('btn-primary', '▶', 'NEXT', () => select(next.k, 'item:' + next.k), 'next'));
        return [row];
    }

    function detail(state, item) {
        const box = document.createDocumentFragment();
        if (tabOf(item) === 'record') {
            const page = paper(item.k);
            if (page) box.append(page, ...nextRow(state));
            else box.append(el('p', 'nazo-text is-center is-dim', 'このページは、まだ読めない。問題が解けると戻ってくる'));
            return box;
        }

        if (state.unlocked) box.append(el('h3', 'nazo-heading', item.title));
        box.append(...item.blocks.map(b => block(b, item)).filter(Boolean));
        if (message && message.k === item.k) {
            const msg = el('p', 'nazo-message', message.text);
            msg.dataset.kind = message.kind;
            msg.setAttribute('role', 'status');
            box.append(msg);
        }
        if (fresh === item.k) {
            const page = paper(item.k);
            if (page) { page.classList.add('is-new'); box.append(page); }
            box.append(...nextRow(state));
        } else if (!item.solved || window.Nazo.hintsOf(item.k).length) {
            box.append(hintBox(item));
        }
        return box;
    }

    // ヒントは 1 段ずつ。開いた分だけ取りに行き、次からは端末に覚えたものを出す
    function hintBox(item) {
        const box = el('div', 'nazo-hints');
        const opened = window.Nazo.hintsOf(item.k);
        opened.forEach((text, i) => {
            const p = el('p', 'nazo-hint');
            p.append(el('b', '', `HINT ${i + 1}`), el('span', '', text));
            box.append(p);
        });
        if (!item.solved && opened.length < item.hints) {
            const n = opened.length + 1;
            const b = button('btn-secondary', '💡', `HINT ${n}`, async () => {
                b.disabled = true;
                const res = await window.Nazo.hint(item.k, n);
                if (!res.text) message = { k: item.k, text: res.busy ? '少し待ってから開いてください' : '通信できませんでした。もう一度試してください', kind: 'ng' };
                render('hint');
            }, 'hint');
            box.append(b);
        }
        return box;
    }

    // ─── 全体 ────────────────────────────────────
    function render(focusKey) {
        const page = $('nazo-page');
        if (!page || !page.classList.contains('active')) return;
        const key = focusKey || window.FocusNav?.currentFocusKey?.();
        const state = window.Nazo.state;
        const list = $('nazo-list');
        const body = $('nazo-detail');
        const top = body.scrollTop;
        list.textContent = '';
        body.textContent = '';
        $('nazo-title').textContent = state ? state.menu.label : '';
        $('nazo-reset').style.display = state && state.unlocked ? '' : 'none';
        list.style.display = state && state.unlocked ? '' : 'none';

        if (!state) {
            renderTabs($('nazo-tabs'), null);
            const text = window.Nazo.closed ? 'いまは開いていません' : failed ? '通信できませんでした' : '読み込み中…';
            body.append(el('p', 'nazo-text is-center', text));
            if (failed && !window.Nazo.closed) {
                const row = el('div', 'nazo-actions');
                row.append(button('btn-secondary', '↺', 'RETRY', open, 'retry'));
                body.append(row);
            }
        } else {
            const item = state.items.find(it => it.k === selected) || state.items.find(it => !it.solved) || state.items[state.items.length - 1];
            selected = item.k;
            if (state.unlocked) renderList(list, state);
            body.append(detail(state, item));
            renderTabs($('nazo-tabs'), state, item);
            const now = item.k + ':' + tabOf(item);
            if (now === shown) body.scrollTop = top;
            else {
                body.scrollTop = 0;
                if (typeof replayMenuEnter === 'function') replayMenuEnter(body, 0, 'page-fade');
            }
            shown = now;
        }
        window.FocusNav?.restoreFocus(key);
    }

    function renderList(list, state) {
        let chapter = null;
        for (const it of state.items) {
            if (it.chapter !== chapter && it.chapter > 0) list.append(el('div', 'nazo-chapter', `CHAPTER ${it.chapter}`));
            chapter = it.chapter;
            const b = el('button', 'menu-btn btn-secondary nazo-item');
            b.append(el('span', 'nazo-mark', it.solved ? '●' : '○'), el('span', '', it.title));
            b.classList.toggle('is-selected', it.k === selected);
            b.classList.toggle('is-solved', it.solved);
            b.dataset.navKey = 'item:' + it.k;
            b.onclick = () => select(it.k);
            list.append(b);
        }
        for (const b of state.tail || []) list.append(block(b, null));
    }

    function select(k, focusKey) {
        if (k !== selected) draft = '';
        message = null;
        fresh = null;
        tab = null;
        selected = k;
        render(focusKey);
    }

    /** ページを開いたとき。覚えている中身があれば先に出し、裏で取り直す */
    async function open() {
        if (loading) return;
        loading = true;
        failed = false;
        message = null;
        fresh = null;
        tab = null;
        shown = '';
        render();
        try {
            await window.Nazo.refresh();
        } catch (e) {
            console.warn(e);
            failed = true;
        }
        loading = false;
        render();
    }

    async function confirmReset() {
        const ok = await window.TetDialog.choose({
            title: 'RESET',
            message: '最初からやり直します。解いた記録と開いたヒントは消えて、元に戻せません。よろしいですか？',
            buttons: [
                { label: 'CANCEL', value: false, kind: 'secondary', cancel: true },
                { label: 'RESET', value: true, kind: 'danger' },
            ],
            initial: false,
        });
        if (!ok) return;
        selected = null;
        tab = null;
        fresh = null;
        draft = '';
        message = null;
        failed = false;
        try { await window.Nazo.reset(); } catch (e) { console.warn(e); failed = true; render(); }
    }

    return { open, render, select, confirmReset, paper };
})();
