// ─────────────────────────────────────────────
// nazo.js — NAZO の進み具合・通信・ほかのモードとのつなぎ
//
// 問題の中身はここに書かない。サーバー（worker/nazo.ts）が今の段階で見せてよい分だけを返す。
// 端末が持つのは「それまでに正解した文字列」で、サーバーは毎回それを確かめ直す。
//
// localStorage 'tetlabo_nazo':
//   { v, device, last, owners: { guest|<アカウント id>: Owner } }
//   last  … 最後に確かめられた持ち主。ログインしているか分からない間は、この人の続きを出す
//   Owner = { epoch   … 最初からやり直した回数
//             opened  … 画面を一度でも開いたか。開くまでは何も送らず、ほかのモードにも何も出さない
//             solved  … { k: [正解した文字列（段の順）] }   at … { k: 解いた時刻 }
//             hints   … { k: [開いたヒントの文] }
//             tries   … { k: { n: 案内のある惜しい答えを出した回数, guide: 届いた案内（quiz.js の guide） } }
//             unread  … 遊んでいる間に正解して、まだ画面を見ていない
//                         順に見つけるものは、見えた印を k + SEEN の欄に足す
//             stale   … 見つけた印を足した後、まだ中身を取り直せていない
//             queue   … 送れなかった答え [{ k, a }]
//             guest   … ゲストから移した分。アカウントのやり直しの回数が多くても、次に揃えるときに足す
//             local   … アカウントと揃えない（開発用の章飛ばし。scripts/nazo-dev-client.js）
//             state   … 最後に受け取った中身（起動直後・通信できないときに使う） }
// ─────────────────────────────────────────────
window.Nazo = (() => {
    const STORAGE_KEY = 'tetlabo_nazo';
    const QUEUE_MAX = 5;
    const SEEN = '.seen'; // worker/nazo_core.ts と同じ

    let data = _load();
    let serverMenu = null; // 起動時にサーバーから届いたメニューの項目（まだ始めていない人に出すもの）
    let menu = null;      // 今出しているメニューの項目（null = 出さない）
    let closed = false;   // サーバーが「公開していない」と答えた（読めなかっただけのときは変えない）
    let closedAt = 0;     // closed になった時刻
    const startedOk = {};  // 盤面を始めて正解になった問題の一言（k → 文）。終わったときに出す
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
        if (window.Account && !window.Account.known) return data.last || 'guest';
        return window.Account?.me?.id || 'guest';
    }

    function _owner(id = _ownerId()) {
        return (data.owners[id] ||= { epoch: 0, opened: false, solved: {}, at: {}, hints: {}, unread: false, queue: [], state: null });
    }

    // ログインしたら、ゲストで進めた分をアカウントへ移す（正解は足しても減らないので確認は出さない）
    function _adoptGuest() {
        if (window.Account && !window.Account.known) return;
        const id = _ownerId();
        if (data.last !== id) { data.last = id; _save(); }
        const guest = data.owners.guest;
        if (id === 'guest' || !guest || !guest.opened || guest.local) return;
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
        o.guest = { solved: guest.solved, at: guest.at, hints: guest.hints };
        o.state = null; // 合わせた後の中身はサーバーに聞き直す
        delete data.owners.guest;
        _save();
    }

    // ─── 端末間の共有（config/cloud_sync.js の区分 nazo） ───────────────
    /**
     * アカウントにある進み具合 remote（無ければ null）を、この端末の分と合わせて取り込む。
     * やり直した回数（epoch）が多い方が勝ち、同じなら足し合わせる（正解は足しても減らない）。
     * @returns アカウントへ送る中身。remote と同じなら null
     */
    function mergeSync(uid, remote) {
        const o = data.owners[uid];
        if (o?.local) return null;
        const mine = o ? { epoch: o.epoch, opened: !!o.opened, solved: o.solved, at: o.at, hints: o.hints } : null;
        const r = remote && Number.isInteger(remote.epoch) ? { epoch: remote.epoch, opened: !!remote.opened, solved: remote.solved || {}, at: remote.at || {}, hints: remote.hints || {} } : null;
        if (!r) return mine && (mine.opened || mine.epoch) ? mine : null;
        const guest = o?.guest;
        if (o) delete o.guest;
        const all = !mine || r.epoch > mine.epoch ? (guest ? _union({ opened: true, ...guest }, r) : r) : mine.epoch > r.epoch ? mine : _union(mine, r);
        if (JSON.stringify(all) !== JSON.stringify(mine)) _takeSync(uid, all, !mine || all.epoch > mine.epoch);
        return JSON.stringify(all) === JSON.stringify(r) ? null : all;
    }

    // 長さが同じなら r を残す（両方の端末が自分の分を送り合って終わらない、ということが無いように）
    function _union(mine, r) {
        const all = { epoch: r.epoch, opened: r.opened || mine.opened, solved: { ...r.solved }, at: { ...r.at, ...mine.at, ...r.at }, hints: { ...r.hints } };
        for (const [k, list] of Object.entries(mine.solved)) {
            const have = all.solved[k] || [];
            if (k.endsWith(SEEN)) all.solved[k] = [...new Set([...have, ...list])];
            else if (list.length > have.length) all.solved[k] = list;
        }
        for (const [k, list] of Object.entries(mine.hints)) {
            const have = all.hints[k] || [];
            all.hints[k] = Array.from({ length: Math.max(have.length, list.length) }, (_, i) => have[i] || list[i] || null);
        }
        return all;
    }

    function _takeSync(uid, all, restarted) {
        const o = _owner(uid);
        Object.assign(o, structuredClone(all), { stale: true });
        if (restarted) Object.assign(o, { state: null, tries: {}, queue: [], unread: false });
        _save();
        if (o !== _owner()) return;
        if (o.opened) _flushQueue(); // 合わせた後の中身を取り直す
        else _publish();
    }

    const _touchSync = () => window.CloudSync?.touchNazo();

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
        _setClosed(!!state.closed);
        if (!closed) o.state = state;
        _save();
        _publish();
    }

    function _setClosed(v) {
        closed = v;
        if (v) closedAt = Date.now();
    }

    function _publish() {
        const o = _owner();
        const state = !closed && o.opened ? o.state : null;
        menu = closed ? null : state ? state.menu : serverMenu;
        _renderMenu();
        _applyLogo(state && state.logo);
        if (typeof setHiddenQuizLevels === 'function') setHiddenQuizLevels(state ? _levels(state) : []);
        window.NazoPage?.render();
        decorate();
    }

    async function refresh() {
        const o = _owner();
        o.opened = true;
        _save();
        await _reload(o);
    }

    // 今の段階の中身を取り直す。答えの返事と入れ違いにならないよう、同じ列に並べる
    function _reload(o) {
        const run = chain.then(async () => {
            const sent = JSON.stringify(o.solved);
            const state = await _post('state', { answers: o.solved });
            if (state.busy) throw new Error('nazo busy');
            if (JSON.stringify(o.solved) === sent) o.stale = false;
            _apply(o, state);
        });
        chain = run.catch(() => {});
        return run;
    }

    // 答えを送る。k が null の行動（始めた・終わった など）は、開いている問題の全部と比べられる
    //   返り値 { r: 'ok'|'near'|'ng'|'none'|'busy'|'error', say, waitMs, solved, k }
    function submit(k, a) {
        const run = chain.then(async () => {
            const o = _owner();
            const res = await _post('answer', { answers: o.solved, k: k || undefined, a, n: o.tries?.[k]?.n });
            if (res.busy) return { r: 'busy' };
            if (res.closed) { _apply(o, res); return { r: 'none' }; }
            if (res.r === 'ok') {
                o.solved[res.k] = (o.solved[res.k] || []).slice(0, res.step).concat(a);
                if (res.solved) o.at[res.k] = Date.now();
                _apply(o, res.state);
                _touchSync();
            } else if (res.counted) {
                const t = ((o.tries ||= {})[res.k] ||= { n: 0 });
                t.n++;
                if (res.guide) t.guide = res.guide;
                _save();
                window._quizManager?.refreshGuide();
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
            if (res.text) { list[n - 1] = res.text; _save(); _touchSync(); }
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
            _retryLater();
            return;
        }
        if (res.r === 'near' && res.say) window.showNoticeToast?.(menu ? menu.label : '', res.say);
        if (res.r !== 'ok') return;
        o.unread = true;
        _save();
        _renderMenu();
        window.SeManager?.play('clear');
        if (res.say) window.showNoticeToast?.(menu ? menu.label : '', res.say);
    }

    // 送れなかった答えを、古い順に送り直す。返事が来るまでは queue から消さない
    let flushing = false;
    let retryTimer = null;
    let retryMs = 0;

    async function _flushQueue() {
        if (flushing) return;
        flushing = true;
        try {
            const o = _owner();
            if (o.stale) {
                try { await _reload(o); } catch (e) { console.warn(e); _retryLater(); return; }
                retryMs = 0;
            }
            while (o.queue.length && !closed && o === _owner()) {
                const q = o.queue[0];
                const res = await submit(q.k, q.a);
                if (closed) return;
                if (res.r === 'error' || res.r === 'busy') { _retryLater(); return; }
                retryMs = 0;
                o.queue = o.queue.filter(x => x !== q);
                _save();
                _afterAction(o, q.k, q.a, res);
            }
        } finally {
            flushing = false;
        }
    }

    // 画面を移らなくても送り直す（20 秒後から、間を倍にして 5 分まで）
    function _retryLater() {
        clearTimeout(retryTimer);
        retryMs = Math.min(retryMs ? retryMs * 2 : 20000, 300000);
        retryTimer = setTimeout(_flushQueue, retryMs);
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
            get backLabel() { return menu ? menu.label : ''; }, // 解いた瞬間に名前が変わることがある
            onBack: () => _backToPage(it.k),
            onStart: it.listen.includes('enter') ? () => _onLevelStart(it) : undefined,
            onEnd: result => _onLevelEnd(it, result),
            // 途中でやり直した分も、案内を出すまでの回数に入れる
            onQuit: it.level.countQuit && !it.solved ? result => { submit(it.k, _boardAnswer(result)); } : undefined,
            get guide() { return _owner().tries?.[it.k]?.guide; },
        }));
    }

    const _boardAnswer = r => `board:${r.rule}:${r.count}:${r.next}:${r.rows.join('/') || '-'}`;

    /** 一覧に並ばない盤面を、NAZO の画面から始める。next＝替えた後の NEXT（ミノの文字の並び） */
    function play(k, next) {
        const level = _levels(_owner().state).find(l => l.id === k);
        if (!level) return;
        if (next) level.nextPieces = next.map(ch => 'IOTJLSZ'.indexOf(ch));
        currentGameMode = GAME_MODES.quiz;
        currentQuizLevel = level;
        startGameFromModeCheck();
    }

    function _backToPage(k) {
        stopAllGames();
        _switchToPuyoLayout(false);
        window.NazoPage?.select(k);
        switchPage('nazo');
    }

    // 始めるだけで正解になる問題。返した一言は盤面の上に出る
    async function _onLevelStart(it) {
        const a = `enter:${it.level.rule}`;
        const res = await submit(it.k, a);
        if (res.r === 'ok') {
            startedOk[it.k] = res.say || '正解';
            _owner().unread = true; // 置かずにやめても、メニューに印を残す
            _save();
            _renderMenu();
            window.SeManager?.play('clear');
            return startedOk[it.k];
        }
        if (res.r === 'error' || res.r === 'busy') _afterAction(_owner(), it.k, a, res);
        return '';
    }

    const _paperOf = k => window.NazoPage?.paper(k, true);

    async function _onLevelEnd(it, result) {
        await chain; // 始めたときの返事がまだなら待つ
        const said = startedOk[it.k];
        if (said) {
            delete startedOk[it.k];
            // すぐ置き終わると盤面の上の 2 行を読み切れないので、ここでは 1 文につなげて出す
            return { message: (it.level.startText || '') + said, kind: 'ok', extra: _paperOf(it.k) };
        }
        if (result.over) return null;
        if (_owner().state?.items.find(x => x.k === it.k)?.solved) return result.goal === undefined ? { message: 'この問題は、もう解けている' } : null;
        const a = _boardAnswer(result);
        const res = await submit(it.k, a);
        if (res.r === 'ok') return { message: res.say || '正解', kind: 'ok', extra: _paperOf(it.k) };
        if (res.r === 'near' || res.r === 'ng') return { message: res.say || '不正解', kind: res.r };
        if (res.r === 'none') return null;
        _afterAction(_owner(), it.k, a, res);
        return { message: res.r === 'busy' ? '送りすぎです。少し待ってからメニューに戻ると、送り直します' : '通信できませんでした。メニューに戻ると、送り直します', kind: 'ng' };
    }

    // ─── ほかの画面への差し込み ──────────────────────
    // どの画面の、どの条件で、何を出すかはサーバーから届く（item.decor）。
    // 画面を移ったときと、準備画面の選択が変わったときに呼ぶ
    let entering = false; // 画面を移った直後（ほかの枠の登場に合わせて遅らせる）
    let taps = { k: null, list: [], note: '' }; // 続けて押すボタンの途中（画面を離れたら数え直す）

    function _context() {
        return {
            mode: currentGameMode?.id, battle: versusBattle, playerRule: versusPlayerRule,
            cpuRule: versusCpuRule, cpuLevel: selectedCpuLevel, testRule, testOpponent,
        };
    }

    // 中身が変わらないものは作り直さない（登場の動きとフォーカスを切らない）
    function decorate() {
        const hadFocus = !!document.querySelector('.nazo-decor .is-focused');
        const old = new Map([...document.querySelectorAll('.nazo-decor')].map(e => [e.nazoKey, e]));
        const o = _owner();
        const items = closed || !o.opened || !o.state || !window.NazoPage ? [] : o.state.items;
        const now = _context();
        for (const it of items) {
            for (const d of it.decor || []) {
                if (it.solved && !d.keep) continue;
                if (!document.getElementById(d.page + '-page')?.classList.contains('active')) continue;
                // when が配列なら、どれか 1 つに合えばよい
                if (![].concat(d.when || {}).some(w => Object.entries(w).every(([key, v]) => now[key] === v))) continue;
                const key = JSON.stringify([it.k, it.solved, d, taps.k === it.k && taps]);
                if (old.delete(key)) continue;
                const box = document.createElement('div');
                box.className = 'nazo-decor';
                box.nazoKey = key;
                if (d.mark && !it.solved && !hasSeen(it.k, d.mark)) _watchSeen(box, it.k, d.mark);
                for (const b of d.blocks) {
                    if (b.t !== 'tap') box.append(window.NazoPage.block(b, null));
                    else if (!it.solved) box.append(_tapButton(it, b));
                }
                const anchor = document.querySelector(d.after);
                box.nazoPlace = it.k + d.after;
                const prev = [...old.values()].find(e => e.nazoPlace === box.nazoPlace);
                anchor?.after(box);
                // 同じ場所の中身が替わるだけなら枠は動かさず、札だけを入れ替わりに薄くする
                if (prev) { _crossfadeTiles(prev, box); continue; }
                // 列に直に並ぶ枠は、ほかの枠と同じ動きで出す（枠の中に足す札は、その枠と一緒に動く）
                if (anchor?.parentElement.classList.contains('check-col')) window.replayMenuEnter?.(box, entering ? 5 : 0);
            }
        }
        old.forEach(e => e.remove());
        if (hadFocus) window.FocusNav?.restoreFocus('nazo-tap');
        _renderPicks(items);
    }

    // ─── 順に見つけるもの ─────────────────────────────
    // 次の 1 つはサーバーがまだ配っていない。枠が本当に画面に入ったら印を覚え、続きを取りに行く
    const hasSeen = (k, mark) => (_owner().solved[k + SEEN] || []).includes(mark);

    const seenWatcher = new IntersectionObserver(entries => {
        for (const e of entries) {
            if (!e.isIntersecting) continue;
            seenWatcher.unobserve(e.target);
            const { k, mark } = e.target.nazoMark;
            if (hasSeen(k, mark)) continue;
            const o = _owner();
            o.solved[k + SEEN] = (o.solved[k + SEEN] || []).concat(mark);
            o.stale = true;
            _save();
            _touchSync();
            window.NazoPage?.render();
            _flushQueue();
        }
    }, { threshold: 0.6 });

    function _watchSeen(box, k, mark) {
        box.nazoMark = { k, mark };
        seenWatcher.observe(box);
    }

    function _crossfadeTiles(from, to) {
        const a = from.querySelector('.nazo-tiles:not(.is-leaving)');
        const b = to.querySelector('.nazo-tiles');
        if (!a || !b || a.innerHTML === b.innerHTML) return;
        a.querySelector('.is-leaving')?.remove();
        a.classList.remove('is-coming');
        a.classList.add('is-leaving');
        a.setAttribute('aria-hidden', 'true');
        b.classList.add('is-coming');
        b.append(a);
        setTimeout(() => a.remove(), 250);
    }

    // ─── 画面に並ぶものから 1 つ選ぶ ───────────────────
    // どの画面の何を選べるかはサーバーから届く（item.pick）。要素の先頭に小さなボタンを足す
    let picked = null; // 外れた後の待ち { value, text, until }（until = 次に選べる時刻。返事を待つ間は無い）

    function _renderPicks(items) {
        const it = items.find(x => x.pick && document.getElementById(x.pick.page + '-page')?.classList.contains('active'));
        if (!it) {
            document.querySelectorAll('.nazo-pick').forEach(b => b.remove());
            return;
        }
        document.querySelectorAll(`#${it.pick.page}-page ${it.pick.items}`).forEach(entry => {
            const valueEl = entry.querySelector(it.pick.value);
            if (!valueEl) return;
            let btn = entry.querySelector('.nazo-pick');
            if (!btn) {
                btn = document.createElement('button');
                btn.className = 'nazo-pick';
                valueEl.parentElement.append(btn);
            }
            const value = valueEl.textContent.trim();
            const wrong = picked?.value === value;
            const left = picked?.until ? `あと ${Math.max(1, Math.ceil((picked.until - Date.now()) / 1000))} 秒` : '';
            const text = !picked ? it.pick.label : wrong ? picked.text + (left && `（${left}）`) : left || it.pick.label;
            if (btn.textContent !== text) btn.textContent = text;
            btn.classList.toggle('is-wrong', wrong);
            btn.setAttribute('aria-disabled', String(!!picked));
            btn.onclick = () => _pick(it, value);
        });
    }

    async function _pick(it, value) {
        if (picked) return;
        const mine = picked = { value, text: '…' };
        decorate();
        const res = await submit(it.k, 'pick:' + value);
        const failed = res.r === 'error' || res.r === 'busy';
        if (res.r === 'ok' || res.r === 'none') picked = null;
        else {
            mine.text = failed ? '通信できませんでした' : res.say || '不正解';
            mine.until = Date.now() + (failed ? 3000 : res.waitMs || 2000);
            const timer = setInterval(() => {
                if (Date.now() >= mine.until) { clearInterval(timer); picked = null; }
                decorate();
            }, 250);
        }
        if (res.r === 'ok') _afterAction(_owner(), it.k, '', res);
        decorate();
        window.FocusNav?.restoreFocus();
    }

    // of 回押すと、押した順を答えとして送る。off は押せないボタン（枠の高さをそろえるために出す）
    function _tapButton(it, b) {
        const mine = taps.k === it.k ? taps : { list: [], note: '' };
        const wrap = document.createElement('div');
        wrap.className = 'nazo-tap';
        const btn = document.createElement('button');
        btn.className = 'menu-btn btn-secondary';
        btn.textContent = b.label;
        btn.disabled = !!b.off || mine.list.length >= b.of;
        btn.onclick = () => _tap(it, b);
        const count = document.createElement('p');
        count.className = 'nazo-tap-count';
        count.setAttribute('role', 'status');
        count.textContent = mine.note || Array.from({ length: b.of }, (_, i) => (i < mine.list.length ? '●' : '○')).join(' ');
        wrap.append(btn, count);
        return wrap;
    }

    async function _tap(it, b) {
        if (taps.k !== it.k || taps.note) taps = { k: it.k, list: [], note: '' };
        const run = taps;
        run.list.push(b.v);
        window.SeManager?.play('menu_decide');
        decorate();
        if (run.list.length < b.of) return;
        const res = await submit(it.k, 'tap:' + run.list.join(','));
        const failed = res.r === 'error' || res.r === 'busy';
        run.list = [];
        run.note = failed ? '通信できませんでした。もう一度試してください' : res.r === 'ok' ? '' : res.say || '不正解';
        if (!failed) _afterAction(_owner(), it.k, '', { ...res, r: res.r === 'ok' ? 'ok' : 'ng' });
        decorate();
    }

    // ─── ロゴ ────────────────────────────────────
    // サーバーから届いた「文字と濃さの組」でロゴを描く。濃さが 1 未満の文字は乱れて見える（css/pages/nazo.css）。
    // 色は 1 文字ずつ付ける（親の文字抜きのグラデーションのままだと、薄い文字の下にも色が出る）
    function renderRuns(el, runs) {
        const list = runs.flatMap(([text, alpha]) => [...text].map(ch => [ch, alpha]));
        el.textContent = '';
        el.classList.add('nazo-logo');
        el.setAttribute('aria-label', list.map(([ch, a]) => (a < 1 ? ' ' : ch)).join('').replace(/ +/g, ' ').trim());
        list.forEach(([ch, alpha], i) => {
            const s = document.createElement('span');
            s.textContent = ch;
            s.setAttribute('aria-hidden', 'true');
            s.style.setProperty('--p', `${Math.round(100 * (i + 0.5) / list.length)}%`);
            if (alpha < 1) {
                s.className = 'is-faint';
                s.dataset.ch = ch;
                s.style.setProperty('--a', alpha);
                s.style.setProperty('--i', i);
            }
            el.append(s);
        });
    }

    let logo = null;      // 今出しているロゴ（null = いつものロゴ）
    const LOGOS = '.title-main-title, .menu-title, .credits-title, #header-area h1';

    function _applyLogo(next) {
        logo = next || null;
        const key = logo ? JSON.stringify(logo.runs) : '';
        document.querySelectorAll(LOGOS).forEach(el => {
            if ((el.dataset.nazoLogo || '') === key) return; // 同じ見た目なら触らない（乱れの動きを切らない）
            if (!el.dataset.logoText) el.dataset.logoText = el.textContent;
            el.dataset.nazoLogo = key;
            if (logo) { renderRuns(el, logo.runs); return; }
            el.textContent = el.dataset.logoText;
            el.classList.remove('nazo-logo');
            el.removeAttribute('aria-label');
        });
        document.querySelectorAll('.mode-btn.nazo-echo').forEach(b => b.classList.remove('nazo-echo'));
        if (logo && /^[a-z-]+$/.test(logo.echo || '')) document.querySelector(`.mode-btn-${logo.echo}`)?.classList.add('nazo-echo');
    }

    // ─── メニューのボタン ──────────────────────────
    let menuShownAt = 0; // メインメニューを出した時刻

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
        // 遅れて届いたときも、ほかの項目の登場順（core/particles.js の delay 6）を追い越さない
        if (wasHidden) window.replayMenuEnter?.(btn, Math.max(0, 6 - (performance.now() - menuShownAt) / 80));
    }

    /** /api/me の返事に添えられた項目（公開していなければ null、分からなければ undefined = 今の表示を保つ） */
    function onMenu(item) {
        _adoptGuest();
        if (item !== undefined) {
            _setClosed(!item);
            serverMenu = item;
        }
        _publish();
        const o = _owner();
        if (item && o.opened) refresh().then(_flushQueue).catch(e => console.warn(e));
    }

    /** ページを移ったとき（app/navigation.js） */
    function onSwitchPage(pageId) {
        if (pageId === 'main-menu') menuShownAt = performance.now();
        const o = _owner();
        _applyLogo(logo); // CREDITS は開くときに初めて読み込まれる
        taps = { k: null, list: [], note: '' };
        document.querySelectorAll('.nazo-decor').forEach(e => e.remove());
        entering = true;
        decorate();
        entering = false;
        if (pageId === 'nazo') {
            o.unread = false;
            _save();
            _renderMenu();
        }
        if ((pageId === 'nazo' || pageId === 'main-menu' || o.stale) && !closed && o.opened) _flushQueue();
        // 閉じた後に公開し直されたら、読み直さなくても戻る（始めた人だけ、1 分に 1 回まで聞く）
        if (pageId === 'main-menu' && closed && o.opened && Date.now() - closedAt > 60000) {
            closedAt = Date.now();
            refresh().then(_flushQueue).catch(e => console.warn(e));
        }
    }

    /** 最初からやり直す。一度も開いていない状態まで戻す（ロゴも、メニューの項目も） */
    async function reset() {
        await chain; // 返事を待っている答えが、消した後に書き戻されないように
        const o = _owner();
        Object.assign(o, { epoch: o.epoch + 1, opened: false, solved: {}, at: {}, hints: {}, unread: false, queue: [], state: null, stale: false, tries: {} });
        _save();
        _touchSync();
        _publish();
    }

    function boot() {
        const o = _owner();
        if (o.opened && o.state) _publish();
    }

    return {
        boot, onMenu, onSwitchPage, refresh, submit, hint, reset, renderRuns, decorate, hasSeen, play, mergeSync,
        get state() { return closed ? null : _owner().state; },
        get closed() { return closed; },
        solvedWith: (k, step = -1) => (_owner().solved[k] || []).at(step) || '', // step … 何段目の答えか（-1 = 最後）
        hintsOf: k => (_owner().hints[k] || []).filter(Boolean),
    };
})();

// 前に開いた人には、通信を待たずに起動時から出す（公開を閉じていれば、/api/me の返事で元に戻る）
window.Nazo.boot();

// ログアウトなど、/api/me を読み直さずに持ち主が替わったとき
window.Account?.onChange(() => window.Nazo.onMenu(undefined));
