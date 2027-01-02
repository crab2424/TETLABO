// nazo-dev-client.js — ARCHIVE の下に、章の途中から始めるボタンを出す（scripts/nazo-dev.ts が dev サーバーでだけ配る）
//
// 進み具合（localStorage 'tetlabo_nazo'。形は public/nazo/nazo.js）の、今の持ち主の分だけを書き換えて読み直す。
// 最初に飛んだときに元の進み具合を控え、「元に戻す」で戻す。続けて飛んでも、控えは最初のもののまま。
// 飛んでいる間（local: true）は、アカウントへは送らず、ほかの端末の分も取り込まない。
(async () => {
    const KEY = 'tetlabo_nazo';
    const BACKUP = 'tetlabo_nazo_dev_backup'; // { 持ち主: 元の進み具合 | null（無かった） }
    const OPEN = 'tetlabo_nazo_dev_open';     // 読み直した後に ARCHIVE を開く

    const read = key => JSON.parse(localStorage.getItem(key) || 'null') || {};
    const ownerId = () => window.Account?.me?.id || 'guest';

    // 返事待ちの通信が古い進み具合を書き戻さないよう、ページを離れる瞬間に書く
    function rewrite(change) {
        addEventListener('pagehide', () => {
            const data = read(KEY);
            const backup = read(BACKUP);
            data.v ||= 1;
            data.owners ||= {};
            change(data.owners, backup, ownerId());
            localStorage.setItem(KEY, JSON.stringify(data));
            localStorage.setItem(BACKUP, JSON.stringify(backup));
            sessionStorage.setItem(OPEN, '1');
        }, { once: true });
        location.reload();
    }

    const jump = solved => rewrite((owners, backup, id) => {
        if (!(id in backup)) backup[id] = owners[id] || null;
        owners[id] = { local: true, epoch: owners[id]?.epoch || 0, opened: true, solved, at: {}, hints: {}, tries: {}, unread: false, queue: [], state: null };
    });

    const restore = () => rewrite((owners, backup, id) => {
        if (backup[id]) owners[id] = backup[id];
        else delete owners[id];
        delete backup[id];
    });

    if (sessionStorage.getItem(OPEN)) {
        sessionStorage.removeItem(OPEN);
        const go = () => switchPage('nazo');
        if (document.readyState === 'complete') go();
        else addEventListener('load', go, { once: true });
    }

    const res = await fetch('/__nazo-dev/starts');
    const list = await res.json().catch(() => null);
    if (!res.ok || !list) { console.warn('nazo-dev:', list?.error || res.status); return; }

    const row = document.createElement('div');
    row.id = 'nazo-dev';
    row.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:6px;font-size:11px;color:var(--text-dim)';
    const add = (label, key, onClick) => {
        const b = document.createElement('button');
        b.className = 'opt-btn';
        b.style.cssText = 'flex:none;width:auto;padding:5px 10px;font-size:11px';
        b.textContent = label;
        b.dataset.navKey = 'dev:' + key;
        b.onclick = onClick;
        row.append(b);
        return b;
    };
    row.append('DEV ここから始める');
    list.forEach((s, i) => add(s.label, i, () => jump(s.solved)));
    const back = add('元に戻す', 'back', restore);
    // 持ち主はログインの確認が済むと変わるので、画面を開くたびに見直す
    const sync = () => { back.style.display = ownerId() in read(BACKUP) ? '' : 'none'; };
    sync();
    window.Account?.onChange(sync);
    document.getElementById('nazo-container').append(row);
})();
