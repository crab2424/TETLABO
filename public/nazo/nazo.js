// ─────────────────────────────────────────────
// nazo.js — NAZO の進み具合・通信・ほかのモードとのつなぎ
//
// 問題の中身はここに書かない。サーバー（worker/nazo.ts）が今の段階で見せてよい分だけを返す。
// 端末が持つのは「それまでに正解した文字列」で、サーバーは毎回それを確かめ直す。
//
// localStorage 'tetlabo_nazo':
//   { v, device, owners: { guest|<アカウント id>: Owner } }
//   Owner = { epoch   … 最初からやり直した回数
//             opened  … 画面を一度でも開いたか。開くまでは何も送らず、ほかのモードにも何も出さない
//             solved  … { k: [正解した文字列（段の順）] }   at … { k: 解いた時刻 }
//             hints   … { k: [開いたヒントの文] }
//             unread  … 遊んでいる間に正解して、まだ画面を見ていない
//             queue   … 送れなかった答え [{ k, a }]
//             state   … 最後に受け取った中身（起動直後・通信できないときに使う） }
// ─────────────────────────────────────────────
window.Nazo = (() => {
    const STORAGE_KEY = 'tetlabo_nazo';
    const QUEUE_MAX = 5;

    let data = _load();
    let serverMenu = null; // 起動時にサーバーから届いたメニューの項目（まだ始めていない人に出すもの）
    let menu = null;      // 今出しているメニューの項目（null = 出さない）
    let closed = false;   // サーバーが「公開していない」と答えた
    let chain = Promise.resolve(); // 答えは 1 つずつ送る（返事の順が入れ替わると、古い中身で上書きしてしまう）

    // ─── 保存 ────────────────────────────────────
    function _load() {
        let d = null;
        try { d = JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch { /* 壊れていれば作り直す */ }
        if (!d || typeof d !== 'object' || !d.owners) d = { v: 1, owners: {} };
        if (!d.device) d.device = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
        return d;
    }

    function _save() {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch { /* 保存できなくても遊べる */ }
    }

    function _ownerId() {
        return (window.Account && window.Account.me && window.Account.me.id) || 'guest';
    }

    function _owner(id = _ownerId()) {
        return (data.owners[id] ||= { epoch: 0, opened: false, solved: {}, at: {}, hints: {}, unread: false, queue: [], state: null });
    }

    // ログインしたら、ゲストで進めた分をアカウントへ移す（正解は足しても減らないので確認は出さない）
    function _adoptGuest() {
        const id = _ownerId();
        const guest = data.owners.guest;
        if (id === 'guest' || !guest || !guest.opened) return;
        const o = _owner(id);
        for (const [k, list] of Object.entries(guest.solved)) {
            if ((o.solved[k] || []).length >= list.length) continue;
            o.solved[k] = list;
            o.at[k] = guest.at[k];
        }
        for (const [k, list] of Object.entries(guest.hints)) {
            if ((o.hints[k] || []).length < list.length) o.hints[k] = list;
        }
        o.queue = o.queue.concat(guest.queue).slice(-QUEUE_MAX);
        o.unread = o.unread || guest.unread;
        o.opened = true;
        o.state = null; // 合わせた後の中身はサーバーに聞き直す
        delete data.owners.guest;
        _save();
    }

    // ─── 通信 ────────────────────────────────────
    async function _post(action, body) {
        const res = await fetch('/api/nazo/' + action, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...body, d: data.device }),
        });
        if (res.status === 429) return { busy: true };
        if (!res.ok) throw new Error('nazo ' + res.status);
        return res.json();
    }

    // 受け取った中身を覚えて、画面とほかのモードへ反映する。通信中に持ち主が替わっていたら owner だけ更新する
    function _apply(o, state) {
        closed = !!state.closed;
        if (!closed) o.state = state;
        _save();
        _publish();
    }

    function _publish() {
        const o = _owner();
        const state = !closed && o.opened ? o.state : null;
        menu = closed ? null : state ? state.menu : serverMenu;
        _renderMenu();
        if (typeof setHiddenQuizLevels === 'function') setHiddenQuizLevels(state ? _levels(state) : []);
        window.NazoPage?.render();
    }

    async function refresh() {
        const o = _owner();
        o.opened = true;
        _save();
        _apply(o, await _post('state', { answers: o.solved }));
    }

    // 答えを送る。k が null の行動（始めた・終わった など）は、開いている問題の全部と比べられる
    //   返り値 { r: 'ok'|'near'|'ng'|'none'|'busy'|'error', say, waitMs, solved, k }
    function submit(k, a) {
        const run = chain.then(async () => {
            const o = _owner();
            const res = await _post('answer', { answers: o.solved, k: k || undefined, a });
            if (res.busy) return { r: 'busy' };
            if (res.closed) { _apply(o, res); return { r: 'none' }; }
            if (res.r === 'ok') {
                o.solved[res.k] = (o.solved[res.k] || []).slice(0, res.step).concat(a);
                if (res.solved) o.at[res.k] = Date.now();
                _apply(o, res.state);
            }
            return res;
        }).catch(e => { console.warn(e); return { r: 'error' }; });
        chain = run;
        return run;
    }

    async function hint(k, n) {
        const o = _owner();
        const list = (o.hints[k] ||= []);
        if (list[n - 1]) return { text: list[n - 1] };
        try {
            const res = await _post('hint', { answers: o.solved, k, n });
            if (res.text) { list[n - 1] = res.text; _save(); }
            return res;
        } catch (e) {
            console.warn(e);
            return { error: true };
        }
    }

    // ─── 遊んでいる間の行動 ────────────────────────
    // 開いている問題が待っている種類だけを送る（それ以外の遊びの内容は送らない）
    function _action(kind, a) {
        const o = _owner();
        if (closed || !o.opened || !o.state) return;
        if (!o.state.items.some(it => it.listen.includes(kind))) return;
        submit(null, a).then(res => _afterAction(o, null, a, res));
    }

    function _afterAction(o, k, a, res) {
        if (res.r === 'error' || res.r === 'busy') {
            if (!o.queue.some(q => q.k === k && q.a === a)) o.queue = o.queue.concat({ k, a }).slice(-QUEUE_MAX);
            _save();
            return;
        }
        if (res.r !== 'ok') return;
        o.unread = true;
        _save();
        _renderMenu();
        window.SeManager?.play('clear');
        if (res.say) window.showNoticeToast?.(menu ? menu.label : '', res.say);
    }

    async function _flushQueue() {
        const o = _owner();
        const queue = o.queue;
        if (!queue.length) return;
        o.queue = [];
        _save();
        for (const { k, a } of queue) _afterAction(o, k, a, await submit(k, a));
    }

    window.GameEvents?.on('start', d => _action('start', `start:${d.mode}:${d.level ?? '-'}:${d.goal ?? '-'}`));
    window.GameEvents?.on('goal', d => _action('goal', `goal:${d.mode}:${d.rule}:${d.type}:${d.value}`));
    window.GameEvents?.on('end', d => _action('end', `end:${d.mode}:${d.clear ? 'clear' : 'over'}:${d.score}:${d.lines}`));

    // ─── QUIZ の一覧に足す問題（形は quiz/quiz.js の QUIZ_HIDDEN） ────────
    function _levels(state) {
        return state.items.filter(it => it.level).map(it => ({
            clearCondition: { type: 'none' },
            allowHold: false,
            description: '',
            ...it.level,
            id: it.k,
            hidden: true,
            solved: it.solved,
            backLabel: state.menu.label,
            onBack: () => _backToPage(it.k),
            onEnd: result => _onLevelEnd(it, result),
        }));
    }

    function _backToPage(k) {
        stopAllGames();
        _switchToPuyoLayout(false);
        window.NazoPage?.select(k);
        switchPage('nazo');
    }

    async function _onLevelEnd(it, result) {
        if (result.over) return null;
        if (_owner().state?.items.find(x => x.k === it.k)?.solved) return { message: 'この問題は、もう解けている' };
        const a = `board:${result.rule}:${result.count}:${result.next}:${result.rows.join('/') || '-'}`;
        const res = await submit(it.k, a);
        if (res.r === 'ok') return { message: res.say || '正解', kind: 'ok' };
        if (res.r === 'near' || res.r === 'ng') return { message: res.say || '違うようだ', kind: res.r };
        if (res.r === 'none') return null;
        _afterAction(_owner(), it.k, a, res);
        return { message: res.r === 'busy' ? '送りすぎです。少し待ってからメニューに戻ると、送り直します' : '通信できませんでした。メニューに戻ると、送り直します', kind: 'ng' };
    }

    // ─── メニューのボタン ──────────────────────────
    function _renderMenu() {
        const btn = document.getElementById('main-menu-nazo-btn');
        if (!btn) return;
        const wasHidden = btn.style.display === 'none';
        btn.style.display = menu ? '' : 'none';
        if (!menu) return;
        btn.querySelector('.mode-btn-icon').textContent = menu.icon;
        btn.querySelector('.mode-btn-label').textContent = menu.label;
        btn.querySelector('.mode-btn-desc').textContent = menu.desc;
        btn.classList.toggle('has-news', !!_owner().unread);
        if (wasHidden && typeof replayMenuEnter === 'function') replayMenuEnter(btn);
    }

    /** /api/me の返事に添えられた項目（公開していなければ null、通信できなければ undefined） */
    function onMenu(item) {
        _adoptGuest();
        if (item !== undefined) {
            closed = !item;
            serverMenu = item;
        }
        _publish();
        const o = _owner();
        if (item && o.opened) refresh().then(_flushQueue).catch(e => console.warn(e));
    }

    /** ページを移ったとき（app/navigation.js） */
    function onSwitchPage(pageId) {
        const o = _owner();
        if (pageId === 'nazo') {
            o.unread = false;
            _save();
            _renderMenu();
        }
        if ((pageId === 'nazo' || pageId === 'main-menu') && !closed && o.opened) _flushQueue();
    }

    /** 最初からやり直す */
    function reset() {
        const o = _owner();
        Object.assign(o, { epoch: o.epoch + 1, solved: {}, at: {}, hints: {}, unread: false, queue: [], state: null });
        _save();
        return refresh();
    }

    return {
        onMenu, onSwitchPage, refresh, submit, hint, reset,
        get state() { return closed ? null : _owner().state; },
        get closed() { return closed; },
        hintsOf: k => (_owner().hints[k] || []).filter(Boolean),
    };
})();

// ログアウトなど、/api/me を読み直さずに持ち主が替わったとき
window.Account?.onChange(() => window.Nazo.onMenu(undefined));
