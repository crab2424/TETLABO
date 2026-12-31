// ─────────────────────────────────────────────
// nazo_page.js — NAZO の画面（nazo-page）
//
// サーバーから届いた「部品の並び」を上から描く。HTML は受け取らず、文字は必ず文字として入れる。
//   text  … { v } または { runs: [[文字, 濃さ 0〜1], …] }、big / center
//   cells … { rows, rule: 'tet'|'puyo', size, dim, from, always }  マス目の絵（文字は quiz.js の盤面と同じ）。
//           dim＝暗くする文字 / from＝初めに見せて、rows へ入れ替わる絵（下と左をそろえる）
//           always＝盤面の上の帯にも出す（ふだんは、同じ絵が盤面に残っているので帯では省く）
//   tiles … { v: ['t<ミノ><右へ回した回数>' | 'p<ぷよ><0>' | '?'（読めない札）| '='＋文字] }
//   arrange … { v: 札の並び }  並べ替えて回せる札。答えは tiles:<札>,<札>,…
//   fill … { rows: [[見出し, [札 | '' = 空き | '^' = 上の空きとつながった席, …]], …], cols: [列の見出し], v: 選べる札 }  空き 1 つに札をはめる。答えは tiles:<札>
//   stack … { v: ぷよの段の並び（上から）, rest, restLabel }  縦に並べ替える段。答えは tiles:<段>,<段>,…。
//           1 段目が解けたら、並びは動かせなくなる。rest は横に見せておくだけの組
//   swap … { v: ミノの文字の並び, rows: 始まる盤面 }  1 枚だけ替えられる NEXT。替えた並びで、その問題の盤面を始める
//   level … { label }  その問題の盤面を始めるボタン
//   roster … { rows: [[見出し, 文字, 文字], …] }  見出し付きの札の表。文字の代わりに '@me' と書くと、遊んでいる人の名前
//   people … { v: [[文字, 一言], …] }  人の一覧
//   input … 言葉の答えの入力欄（文字数は出さない）
//
// 右側は PUZZLE（問題）と RECORD（解くと読めるページ）の 2 枚。解いたら、その場で RECORD に切り替わる。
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
    let listed = null;    // 一覧で見える所まで送った問題の k
    let shown = '';       // 今出している中身。変わったときだけふわっと出す
    let message = null;   // { k, text, kind } 答えへの返事
    let loading = false;
    let failed = false;
    let sending = false;
    const waits = {};     // k → 外れた後、次に送れる時刻
    let waitTimer = null;
    const filled = {};    // k → 空きにはめた札
    let drafts = {};      // k → 入力欄の書きかけ（描き直しても、ほかの問題を見て戻っても消さない）
    const arranged = {};  // k → { v: 札の今の並び, held: 選んでいる番号 | null }
    const swapped = {};   // k → { at: 替えた番号, to: 替えた後のミノ, held: 選んでいる番号 | null }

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
    function cells(rows, { rule = 'tet', size = 20, dim = '', from } = {}) {
        if (from) {
            const pair = el('div', 'nazo-morph');
            pair.append(cells(from, { rule, size }), cells(rows, { rule, size, dim }));
            return pair;
        }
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
                    if (dim.includes(row[x])) cell.className = 'is-dim';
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
        if (kind === '?' || kind === '=') {
            box.classList.add(kind === '?' ? 'is-unknown' : 'is-letter');
            box.textContent = kind === '?' ? '?' : name.slice(1);
            return box;
        }
        box.append(kind === 'p' ? cells([ch], { rule: 'puyo', size: 40 }) : cells(rotated(PIECES[ch], Number(turn) || 0), { size: 17 }));
        return box;
    }

    function block(b, item) {
        if (b.t === 'text') {
            const p = el('p', 'nazo-text' + (b.big ? ' is-big' : '') + (b.center ? ' is-center' : ''), b.runs ? undefined : b.v);
            if (b.runs) window.Nazo.renderRuns(p, b.runs);
            return p;
        }
        if (b.t === 'cells') {
            const pic = cells(b.rows, b);
            pic.classList.toggle('is-always', !!b.always);
            return pic;
        }
        if (b.t === 'tiles') {
            const row = el('div', 'nazo-tiles');
            b.v.forEach(name => row.append(tile(name)));
            return row;
        }
        if (b.t === 'people') {
            const list = el('div', 'nazo-people');
            for (const [name, note] of b.v) list.append(tile('=' + name), el('span', '', note));
            return list;
        }
        if (b.t === 'fill') return fillForm(b, item);
        if (b.t === 'stack') return stackForm(b, item);
        if (b.t === 'swap') return swapForm(b, item);
        if (b.t === 'level') return item && startButton(item.k, null, b.label);
        if (b.t === 'roster') return roster(b);
        if (b.t === 'arrange') return item && !item.solved ? arrangeForm(b, item) : block({ t: 'tiles', v: b.v }, null);
        if (b.t === 'input') return item && !item.solved ? answerForm(b, item) : null;
        return null;
    }

    // 選んで別の 1 つを選ぶと入れ替わるボタンの並び（st = { v, held }）
    function swapButtons(st, draw) {
        const swap = (i, j) => {
            [st.v[i], st.v[j]] = [st.v[j], st.v[i]];
            st.held = null;
            message = null;
            render('tile:' + j);
        };
        return st.v.map((name, i) => {
            const t = el('button', 'nazo-tile-btn');
            t.append(draw(name));
            t.classList.toggle('is-held', st.held === i);
            t.setAttribute('aria-pressed', String(st.held === i));
            t.dataset.navKey = 'tile:' + i;
            t.onclick = () => {
                if (st.held !== null && st.held !== i) { swap(st.held, i); return; }
                st.held = st.held === i ? null : i;
                render('tile:' + i);
            };
            t.draggable = true;
            t.ondragstart = e => { e.dataTransfer.setData('text/plain', String(i)); e.dataTransfer.effectAllowed = 'move'; };
            t.ondragover = e => e.preventDefault();
            t.ondrop = e => {
                e.preventDefault();
                const from = Number(e.dataTransfer.getData('text/plain'));
                if (Number.isInteger(from) && from !== i && st.v[from]) swap(from, i);
            };
            return t;
        });
    }

    // ─── 縦に積む段 ───────────────────────────────
    function stackForm(b, item) {
        const open = !!item && !item.solved && item.step === 0;
        const done = item && !open ? window.Nazo.solvedWith(item.k, 0).slice('tiles:'.length).split(',') : null;
        const st = open ? (arranged[item.k] ||= { v: [...b.v], held: null }) : { v: done || b.v, held: null };
        const strip = row => cells([row], { rule: 'puyo', size: 18 }); // ページの隅の色と同じ大きさ
        const box = el('div', 'nazo-stack');
        const pile = el('div', 'nazo-pile');
        pile.append(...(open ? swapButtons(st, strip) : st.v.map(strip)));
        const side = el('div', 'nazo-stack-side');
        side.append(el('span', 'nazo-slot-head', b.restLabel), cells([b.rest], { rule: 'puyo', size: 18 }));
        if (open) {
            side.append(answerButton(item.k, () => answer(item.k, 'tiles:' + st.v.join(','))));
        } else if (item) side.append(startButton(item.k));
        // 返事は段の横に出す（下に足すと隠れ、段の位置も動く）。場所は説明の文と共用
        const say = item && !item.solved ? messageRow(item) : [];
        const note = el('div', 'nazo-stack-note');
        note.append(...(say.length || !open ? say : [el('p', 'nazo-help', '段を選び、別の段を選ぶと\n入れ替わる')]));
        side.append(note);
        box.append(pile, side);
        return box;
    }

    // ─── 1 枚だけ替えられる NEXT ───────────────────────
    function swapForm(b, item) {
        const solved = !item || item.solved;
        const st = solved ? { at: null, held: null } : (swapped[item.k] ||= { at: null, to: '', held: null });
        const now = solved && item ? [...window.Nazo.solvedWith(item.k).split(':')[3]] : b.v.map((ch, i) => (i === st.at ? st.to : ch));
        const box = el('div', 'nazo-arrange is-tight');
        const row = el('div', 'nazo-tiles');
        box.append(row);
        now.forEach((ch, i) => {
            if (solved) { row.append(tile('t' + ch + '0')); return; }
            const t = el('button', 'nazo-tile-btn');
            t.append(tile('t' + ch + '0'));
            t.classList.toggle('is-held', st.held === i);
            t.setAttribute('aria-pressed', String(st.held === i));
            t.dataset.navKey = 'tile:' + i;
            t.onclick = () => { st.held = st.held === i ? null : i; render('tile:' + i); };
            row.append(t);
        });
        if (!solved) {
            const choices = el('div', 'nazo-tiles is-small');
            for (const ch of Object.keys(PIECES)) {
                const t = el('button', 'nazo-tile-btn');
                t.append(tile('t' + ch + '0'));
                t.classList.toggle('is-off', st.held === null);
                t.classList.toggle('is-held', st.held !== null && now[st.held] === ch);
                t.setAttribute('aria-disabled', String(st.held === null));
                t.dataset.navKey = 'choice:' + ch;
                t.onclick = () => {
                    if (st.held === null) return;
                    if (ch !== b.v[st.held]) Object.assign(st, { at: st.held, to: ch });
                    else if (st.at === st.held) st.at = null;
                    render('choice:' + ch);
                };
                choices.append(t);
            }
            box.append(choices, el('p', 'nazo-help', '札を選び、下のミノを選ぶと替わる。替えられるのは 1 枚だけ'));
        }
        if (item) {
            const actions = el('div', 'nazo-answer');
            actions.append(cells(b.rows, { size: 16 }), startButton(item.k, now));
            box.append(actions);
        }
        return box;
    }

    function startButton(k, next, label) {
        return button('btn-primary', '▶', label || 'START', () => window.Nazo.play(k, next), 'level');
    }

    // ─── 札の表 ─────────────────────────────────────
    // 遊んでいる人の名前は、ログインしていれば Discord の名前。ここで出すだけで、どこにも送らない・残さない
    function roster(b) {
        const table = el('div', 'nazo-roster');
        for (const [head, ...names] of b.rows) {
            table.append(el('span', 'nazo-slot-head', head));
            for (const name of names) {
                table.append(name === '@me' ? el('span', 'nazo-roster-me', window.Account?.me?.name || 'あなた') : tile('=' + name));
            }
        }
        return table;
    }

    // ─── 並べ替えて回す札 ────────────────────────────
    // 札を選んで別の札を選ぶと入れ替わる（マウスは引きずっても入れ替わる）。TURN は選んでいる札を右へ回す
    function arrangeForm(b, item) {
        const st = (arranged[item.k] ||= { v: [...b.v], held: null });
        const box = el('div', 'nazo-arrange');
        const row = el('div', 'nazo-tiles');
        row.append(...swapButtons(st, tile));
        const actions = el('div', 'nazo-answer');
        const turn = button('btn-secondary', '↻', 'TURN', () => {
            const name = st.held === null ? '' : st.v[st.held];
            if (!name) return;
            // ぷよは回しても見た目が変わらない
            const i = st.held;
            if (name[0] === 't') st.v[i] = name.slice(0, 2) + (Number(name[2]) + 1) % 4;
            st.held = null; // 選んだままだと、次に押した札と入れ替わってしまう
            message = null;
            render('tile:' + i);
        }, 'turn');
        turn.classList.toggle('is-off', st.held === null);
        turn.setAttribute('aria-disabled', String(st.held === null));
        actions.append(turn, answerButton(item.k, () => answer(item.k, 'tiles:' + st.v.join(','))));
        box.append(row, el('p', 'nazo-help', '札を選び、別の札を選ぶと入れ替わる。TURN を押すと、選んでいる札の向きが 1 回変わる'), actions);
        return box;
    }

    // ─── 空きに札をはめる ────────────────────────────
    // 札を選ぶと空きに入り、別の札を選ぶと入れ替わる。解いた後は、答えの札を入れて見せる
    function fillForm(b, item) {
        const open = !!item && !item.solved;
        const put = open ? filled[item.k] : item && window.Nazo.solvedWith(item.k).slice('tiles:'.length);
        const box = el('div', 'nazo-arrange');
        const table = el('div', 'nazo-slots');
        table.style.gridTemplateColumns = `auto repeat(${b.cols.length}, auto)`;
        table.append(el('span'), ...b.cols.map(c => el('span', 'nazo-slot-head', c)));
        for (const [row, [head, names]] of b.rows.entries()) {
            table.append(el('span', 'nazo-slot-head', head));
            b.cols.forEach((_, i) => {
                const name = names[i];
                if (name === '^') return;
                if (name !== '') { table.append(name ? tile(name) : el('span')); return; }
                const slot = put ? tile(put) : el('div', 'nazo-tile');
                slot.classList.add('is-slot');
                const span = b.rows.slice(row + 1).findIndex(([, below]) => below[i] !== '^');
                const tall = span < 0 ? b.rows.length - row : span + 1;
                if (tall > 1) { slot.classList.add('is-tall'); slot.style.gridRow = `span ${tall}`; }
                table.append(slot);
            });
        }
        box.append(table);
        if (!open) return box;
        const row = el('div', 'nazo-tiles is-small');
        b.v.forEach((name, i) => {
            const t = el('button', 'nazo-tile-btn');
            t.append(tile(name));
            t.classList.toggle('is-held', put === name);
            t.setAttribute('aria-pressed', String(put === name));
            t.dataset.navKey = 'tile:' + i;
            t.onclick = () => {
                filled[item.k] = put === name ? null : name;
                message = null;
                render('tile:' + i);
            };
            row.append(t);
        });
        const actions = el('div', 'nazo-answer');
        const send = answerButton(item.k, () => { if (put) answer(item.k, 'tiles:' + put); });
        if (!put) { send.classList.add('is-off'); send.setAttribute('aria-disabled', 'true'); }
        actions.append(send);
        box.append(row, el('p', 'nazo-help', '札を選ぶと、空いた所に入る。別の札を選ぶと入れ替わる'), actions);
        return box;
    }

    // 答えるボタン。外れた後に待つ問題では、送れるようになるまでの秒数を出す
    function answerButton(k, onClick) {
        const b = button('btn-primary', '▶', 'ANSWER', onClick, 'answer');
        b.classList.add('nazo-send');
        b.dataset.k = k;
        showWait(b);
        return b;
    }

    function showWait(b) {
        const left = Math.ceil(((waits[b.dataset.k] || 0) - Date.now()) / 1000);
        b.lastElementChild.textContent = left > 0 ? `WAIT ${left}` : 'ANSWER';
        b.classList.toggle('is-wait', left > 0);
        if (left > 0) {
            clearTimeout(waitTimer);
            waitTimer = setTimeout(() => document.querySelectorAll('.nazo-send').forEach(showWait), 250);
        }
    }

    // ─── 言葉の入力欄 ──────────────────────────────
    function answerForm(b, item) {
        const form = el('form', 'nazo-answer');
        const input = el('input', 'nazo-input');
        Object.assign(input, { type: 'text', autocomplete: 'off', spellcheck: false, maxLength: 40, id: 'nazo-answer-input', value: drafts[item.k] || '' });
        input.setAttribute('aria-label', '答え');
        input.addEventListener('input', () => { drafts[item.k] = input.value; });
        // ゲームやメニューのキー操作へ文字を渡さない（Escape は app/focus_nav.js が先に受ける）
        input.addEventListener('keydown', e => e.stopPropagation());

        const send = answerButton(item.k, null);
        send.type = 'submit';
        form.addEventListener('submit', e => {
            e.preventDefault();
            if (input.value.trim()) answer(item.k, 'text:' + input.value);
        });
        form.append(input, send);
        return form;
    }

    async function answer(k, a) {
        if (sending || Date.now() < (waits[k] || 0)) return;
        const typing = document.activeElement?.id === 'nazo-answer-input';
        sending = true;
        tab = 'puzzle'; // 返事の一言と一緒に切り替えるので、中身が先に描き直されても RECORD へは移らない
        const res = await window.Nazo.submit(k, a);
        sending = false;
        const say = {
            ok: '正解', near: '近い', ng: '違うようだ', none: '違うようだ',
            busy: '送りすぎです。少し待ってから試してください', error: '通信できませんでした。もう一度試してください',
        }[res.r];
        message = { k, text: res.say || say, kind: res.r === 'ok' ? 'ok' : res.r === 'near' ? 'near' : 'ng' };
        tab = null;
        if (res.waitMs) waits[k] = Date.now() + res.waitMs;
        if (res.r === 'ok') {
            drafts[k] = '';
            window.SeManager?.play('clear');
        }
        render();
        if (res.r !== 'ok') document.querySelector('.nazo-message')?.scrollIntoView({ block: 'nearest' }); // 枠の下に隠れていることがある
        if (res.r === 'ok') window.FocusNav?.restoreFocus(['next', 'level'].find(key => document.querySelector(`#nazo-detail [data-nav-key="${key}"]`)) || 'item:' + k);
        else if (typing) { $('nazo-answer-input')?.focus(); $('nazo-answer-input')?.select(); }
    }

    // ─── 右側（選んだ問題） ──────────────────────────
    // 戻ってきたページ（QUIZ の盤面の上にも出す。nazo.js）。
    // 盤面の上に収まらない長いページは page.brief に数を書く。盤面の上（short）では、初めのその数だけを出す
    function paper(k, short = false) {
        const state = window.Nazo.state;
        const item = state?.items.find(it => it.k === k);
        if (!item || !item.page) return null;
        const page = el('section', 'nazo-paper');
        const brief = short && item.page.brief;
        page.append(el('h3', 'nazo-heading', item.page.title), ...item.page.blocks.slice(0, brief || undefined).map(b => block(b, null)).filter(Boolean));
        if (brief) page.append(el('p', 'nazo-help', `続きは ${state.menu.label} で`));
        if (short) page.append(...footOf(state, item));
        return page;
    }

    // 解いたページの印と、隅の色。ARCHIVE では PUZZLE でも RECORD でも同じ所（枠の下）に出し、送らずに見比べられる
    function footOf(state, item) {
        if (!item.page?.corner) return [];
        const foot = el('div', 'nazo-paper-foot');
        if (state.stamp) {
            const stamp = el('div', 'nazo-stamp');
            stamp.append(...state.stamp.map(b => block({ size: 9, ...b }, null)).filter(Boolean));
            foot.append(stamp);
        }
        const corner = cells([item.page.corner], { rule: 'puyo', size: 18 });
        corner.classList.add('nazo-corner');
        foot.append(corner);
        return [foot];
    }

    const tabOf = item => tab || (item.solved ? 'record' : 'puzzle');

    // 記録と問題の切り替え。最初の 1 問を解くまでは出さない
    function renderTabs(box, state, item) {
        box.textContent = '';
        if (!state || !state.unlocked) return;
        for (const [id, label] of [['puzzle', 'PUZZLE'], ['record', 'RECORD']]) {
            const b = el('button', 'opt-btn', id === 'record' && !item.solved ? `🔒 ${label}` : label);
            b.classList.toggle('active', tabOf(item) === id);
            b.dataset.navKey = 'tab:' + id;
            b.onclick = () => showTab(id, 'item:' + item.k);
            box.append(b);
        }
    }

    function showTab(id, focusKey) {
        tab = id;
        render(focusKey);
    }

    function messageRow(item) {
        if (!message || message.k !== item.k) return [];
        const msg = el('p', 'nazo-message', message.text);
        msg.dataset.kind = message.kind;
        msg.setAttribute('role', 'status');
        return [msg];
    }

    function nextRow(state) {
        const next = state.items.find(it => !it.solved);
        // 全部解いた直後は、NEXT の代わりに終わりの文を出す（一覧の下にもあるが、送らないと見えないことがある）
        if (!next) return message?.kind === 'ok' ? (state.tail || []).map(b => block({ ...b, center: true }, null)) : [];
        const row = el('div', 'nazo-actions');
        row.append(button('btn-primary', '▶', 'NEXT', () => { tab = null; select(next.k, 'item:' + next.k); }, 'next'));
        return [row];
    }

    function detail(state, item) {
        const box = document.createDocumentFragment();
        if (tabOf(item) === 'record') {
            const page = paper(item.k);
            if (page) box.append(...messageRow(item), page, ...nextRow(state));
            else box.append(el('p', 'nazo-text is-center is-dim', 'このページは、まだ読めない。PUZZLE の問題が解けると戻ってくる'));
            return box;
        }

        if (state.unlocked) box.append(el('h3', 'nazo-heading', item.title));
        box.append(...item.blocks.map(b => block(b, item)).filter(Boolean));
        // ほかの画面に出していた手がかりは、解いた後か、順に見つけるものなら見つけた後から、ここで見返せる
        for (const d of item.decor || []) {
            if (!d.keep && (item.solved || (d.mark && window.Nazo.hasSeen(item.k, d.mark)))) box.append(...d.blocks.map(b => block(b, null)).filter(Boolean));
        }
        if (!item.solved && !item.blocks.some(b => b.t === 'stack')) box.append(...messageRow(item)); // stackForm は自分で出す
        if (!item.solved || window.Nazo.hintsOf(item.k).length) {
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
        const listTop = list.scrollTop;
        list.textContent = '';
        body.textContent = '';
        $('nazo-foot').textContent = '';
        $('nazo-title').textContent = state ? state.menu.label : '';
        $('nazo-container').classList.toggle('has-list', !!(state && state.unlocked));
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
            tab = tabOf(item); // 決まったら、ほかの問題へ移っても勝手には変えない
            if (state.unlocked) renderList(list, state);
            list.scrollTop = listTop;
            if (listed !== item.k) showInList(list); // 選んだ項目が変わったときだけ、見える所まで送る
            listed = item.k;
            body.append(detail(state, item));
            $('nazo-foot').append(...footOf(state, item));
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

    function showInList(list) {
        const el = list.querySelector('.is-selected');
        if (!el) return;
        const box = list.getBoundingClientRect(), r = el.getBoundingClientRect();
        if (r.top < box.top + 8) list.scrollTop += r.top - box.top - 8;
        else if (r.bottom > box.bottom - 8) list.scrollTop += r.bottom - box.bottom + 8;
    }

    function renderList(list, state) {
        let chapter = null;
        for (const it of state.items) {
            if (it.chapter !== chapter && it.chapter > 0) list.append(el('div', 'nazo-chapter', it.chapterName || `CHAPTER ${it.chapter}`));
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

    // タブはそのまま（同じタブのまま、問題だけを見比べられる）
    function select(k, focusKey) {
        message = null;
        selected = k;
        render(focusKey);
    }

    /** ページを開いたとき。覚えている中身があれば先に出し、裏で取り直す */
    async function open() {
        if (loading) return;
        loading = true;
        failed = false;
        message = null;
        tab = null;
        shown = '';
        listed = null;
        const empty = !window.Nazo.state;
        render();
        try {
            await window.Nazo.refresh();
        } catch (e) {
            console.warn(e);
            failed = true;
        }
        loading = false;
        render();
        // 中身が届くまでは BACK しか無いので、フォーカスを開いた問題へ移す
        if (empty && window.Nazo.state && $('nazo-page').classList.contains('active')) {
            window.FocusNav?.restoreFocus(window.Nazo.state.unlocked ? 'item:' + selected : 'input');
        }
    }

    async function confirmReset() {
        const ok = await window.TetDialog.choose({
            title: 'RESET',
            message: '最初からやり直します。解いた記録と開いたヒントは消えて、元に戻せません。タイトルへ戻ります。よろしいですか？',
            buttons: [
                { label: 'CANCEL', value: false, kind: 'secondary', cancel: true },
                { label: 'RESET', value: true, kind: 'danger' },
            ],
            initial: false,
        });
        if (!ok) return;
        selected = null;
        tab = null;
        drafts = {};
        for (const k of Object.keys(filled)) delete filled[k];
        message = null;
        failed = false;
        for (const k of Object.keys(arranged)) delete arranged[k];
        for (const k of Object.keys(swapped)) delete swapped[k];
        await window.Nazo.reset();
        navigatePage('title');
    }

    return { open, render, select, showTab, confirmReset, paper, block };
})();
