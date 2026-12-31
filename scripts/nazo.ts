// ─────────────────────────────────────────────
// nazo.ts — NAZO のデータを検査して D1 へ上げる（作者の手元だけで使う）
//
//   pnpm nazo check          手元のファイルを検査する（通信しない）
//   pnpm nazo push           検査してから開発用 D1（プレビューと pnpm dev が見る）へ上げる
//   pnpm nazo push --local   手元だけの D1（wrangler dev --local が見る）へ上げる
//   pnpm nazo push --prod    本番 D1 へ上げる（確認の言葉を打つまで進まない）
//
// データの置き場所は git 管理外の source_assets/memory/mode/nazo/data/（_meta.json と 1 問 1 ファイル）。
// 中身（問題文・答え）をこのファイルやコミットに書かないこと（リポジトリは公開）。
// ─────────────────────────────────────────────
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { type Answers, type NazoItem, type NazoMeta, type Timed, foundDecor, judgeStep, progressOf, SEEN } from "../worker/nazo_core.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATA = join(ROOT, "source_assets/memory/mode/nazo/data");

/** 手元のファイルの形。D1 へは doc・tests を落とし、requires を k に直して上げる */
interface Source extends Omit<NazoItem, "level"> {
  /** 作者用の名前（ファイル名と同じ）。外には出さない */
  doc: string;
  /** 盤面は文字の段（rows）と NEXT の文字（next）で書く */
  level?: { rule: "tet" | "puyo"; step?: number; rows?: string[]; next: string[]; [key: string]: unknown };
  /** [送る文字列, 期待する結果, 何段目か（省略時 0）] */
  tests: [string, "ok" | "near" | "ng" | "none", number?][];
}

const errors: string[] = [];
const fail = (msg: string) => errors.push(msg);

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(join(DATA, file), "utf8")) as T;
}

function loadSources(): Source[] {
  const files = readdirSync(DATA).filter((f) => f.endsWith(".json") && !f.startsWith("_"));
  const list = files.map((f) => {
    const src = readJson<Source>(f);
    src.doc = f.replace(/\.json$/, "");
    if (!src.k) {
      // 外に出す名前は最初の 1 回だけ作って書き戻す。公開後は変えない（遊んでいる人の進み具合が切れる）
      src.k = "k" + randomBytes(4).toString("hex");
      const { doc: _doc, k, ...rest } = src;
      writeFileSync(join(DATA, f), JSON.stringify({ k, ...rest }, null, 2) + "\n");
      console.log(`${src.doc}: 外に出す名前を作りました（${k}）`);
    }
    return src;
  });
  return list.sort((a, b) => a.chapter - b.chapter || order(a) - order(b));
}

const order = (s: Source) => (s as unknown as { sort?: number }).sort ?? 0;

// ── 盤面の文字を quiz.js の番号に直す ──────────────────────────────────
const TET_CELL: Record<string, number> = { ".": 0, I: 1, O: 2, T: 3, J: 4, L: 5, S: 6, Z: 7, "#": 8 };
const TET_NEXT = "IOTJLSZ";
const PUYO_CELL = ".RBPGYO";

function toLevel(src: Source): NazoItem["level"] {
  const lv = src.level;
  if (!lv) return undefined;
  const { rows = [], next, ...rest } = lv;
  const cell = (c: string) => (lv.rule === "tet" ? TET_CELL[c] : PUYO_CELL.indexOf(c));
  const width = lv.rule === "tet" ? 10 : 6;
  const field = rows.map((r) => {
    const cells = [...r].map(cell);
    if (cells.length !== width || cells.some((c) => c === undefined || c < 0)) fail(`${src.doc}: 盤面の段がおかしい「${r}」`);
    return cells;
  });
  if (lv.rule === "tet") {
    const nextPieces = next.map((c) => TET_NEXT.indexOf(c));
    if (nextPieces.some((n) => n < 0)) fail(`${src.doc}: NEXT がおかしい`);
    return { ...rest, initialField: field, nextPieces };
  }
  const nextPuyoPairs = next.map((p) => [...p].map((c) => PUYO_CELL.indexOf(c)));
  if (nextPuyoPairs.some((p) => p.length !== 2 || p.some((n) => n < 1))) fail(`${src.doc}: NEXT がおかしい`);
  return { ...rest, initialPuyoField: field, nextPuyoPairs };
}

function build(): { meta: NazoMeta; items: NazoItem[]; sources: Source[] } {
  const sources = loadSources();
  const byDoc = new Map(sources.map((s) => [s.doc, s.k]));
  const toK = (doc: string, where: string) => {
    const k = byDoc.get(doc);
    if (!k) fail(`${where}: 「${doc}」という問題が無い`);
    return k ?? "";
  };
  const timed = <T extends Timed>(list: T[], where: string): T[] =>
    list.map((x) => ({
      ...x,
      ...(x.need && { need: x.need.map((d) => toK(d, where)) }),
      ...(x.until && { until: x.until.map((d) => toK(d, where)) }),
    }));
  const items = sources.map((src) => {
    const { doc, tests: _tests, level: _level, ...rest } = src;
    delete (rest as { sort?: number }).sort;
    return {
      ...rest,
      blocks: timed(src.blocks, doc),
      decor: src.decor && timed(src.decor, doc),
      page: src.page && { ...src.page, blocks: timed(src.page.blocks, doc) },
      requires: src.requires.map((d) => toK(d, doc)),
      level: toLevel(src),
    } as NazoItem;
  });
  const meta = readJson<NazoMeta>("_meta.json");
  return {
    meta: {
      ...meta,
      entry: toK(meta.entry, "_meta"),
      last: meta.last && toK(meta.last, "_meta"),
      stamp: meta.stamp && timed(meta.stamp, "_meta"),
      tail: meta.tail && timed(meta.tail, "_meta"),
    },
    items,
    sources,
  };
}

// ── ぷよの連鎖（検査用。12 段目までつながる・4 つで消える・おじゃまは隣が消えると消える） ──
const trimRows = (rows: string[]) => {
  const cut = Math.min(...rows.map((r) => r.search(/[^.]/)).filter((n) => n >= 0));
  return rows.map((r) => r.slice(cut).replace(/\.+$/, "")).join("/");
};

/** 1 組の置き方の全部について、連鎖の数と、始まりから終わりまでの盤面（1 連鎖ごと。空なら "-"） */
function puyoPlays(rows: string[], pair: string): { chain: number; boards: string[] }[] {
  const start = Array.from({ length: 6 }, (_, x) => rows.map((r) => r[x]).reverse().filter((c) => c !== "."));
  const draw = (cols: string[][]) =>
    Array.from({ length: Math.max(...cols.map((c) => c.length)) }, (_, y) => cols.map((c) => c[y] ?? ".").join("")).reverse().join("/") || "-";
  const pop = (cols: string[][]): string[][] | null => {
    const near = (x: number, y: number) => [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]].filter(([a, b]) => cols[a]?.[b] && b < 12);
    const seen = new Set<string>();
    const gone = new Set<string>();
    for (let x = 0; x < 6; x++) {
      for (let y = 0; y < Math.min(12, cols[x].length); y++) {
        if (cols[x][y] === "O" || seen.has(`${x},${y}`)) continue;
        const group = [[x, y]];
        seen.add(`${x},${y}`);
        for (const [a, b] of group) {
          for (const [c, d] of near(a, b)) {
            if (cols[c][d] !== cols[x][y] || seen.has(`${c},${d}`)) continue;
            seen.add(`${c},${d}`);
            group.push([c, d]);
          }
        }
        if (group.length < 4) continue;
        for (const [a, b] of group) {
          gone.add(`${a},${b}`);
          for (const [c, d] of near(a, b)) if (cols[c][d] === "O") gone.add(`${c},${d}`);
        }
      }
    }
    return gone.size ? cols.map((col, x) => col.filter((_, y) => !gone.has(`${x},${y}`))) : null;
  };
  const plays = [];
  for (const [a, b] of pair[0] === pair[1] ? [pair] : [pair, pair[1] + pair[0]]) {
    for (let x = 0; x < 6; x++) {
      for (const dx of x < 5 ? [0, 1] : [0]) {
        let cols = start.map((c) => [...c]);
        cols[x].push(a);
        cols[x + dx].push(b);
        const boards = [draw(cols)];
        for (let next = pop(cols); next; next = pop(cols)) boards.push(draw((cols = next)));
        plays.push({ chain: boards.length - 1, boards });
      }
    }
  }
  return plays;
}

// ── ミノを真下に落とすだけで盤面を空にできるか（検査用） ──
const MINOS: Record<string, string[]> = {
  I: ["XXXX"], O: ["XX", "XX"], T: [".X.", "XXX"], J: ["X..", "XXX"], L: ["..X", "XXX"], S: [".XX", "XX."], Z: ["XX.", ".XX"],
};
const turns = (p: string[]): string[][] => {
  const out: string[][] = [];
  for (let i = 0; i < 4; i++) {
    if (!out.some((o) => o.join() === p.join())) out.push(p);
    p = Array.from(p[0], (_, x) => p.map((r) => r[x]).reverse().join(""));
  }
  return out;
};

/** rows は上の段から。next を順に落とし、最後に何も残らない置き方があるか */
function dropsClean(rows: string[], next: string[]): boolean {
  const go = (field: string[], i: number): boolean => {
    // field は下の段から
    if (i === next.length) return field.length === 0;
    const total = field.join("").replaceAll(".", "").length + 4 * (next.length - i);
    if (total % 10) return false;
    for (const shape of turns(MINOS[next[i]])) {
      const p = [...shape].reverse();
      for (let x = 0; x + p[0].length <= 10; x++) {
        const fits = (y: number) => y >= 0 && p.every((r, j) => [...r].every((c, a) => c === "." || (field[y + j]?.[x + a] ?? ".") === "."));
        let y = field.length;
        while (fits(y - 1)) y--;
        if (y + p.length > total / 10) continue; // 消せる段数より上に出たら、もう空にならない
        const after = Array.from({ length: Math.max(field.length, y + p.length) }, (_, j) => {
          const r = [...(field[j] ?? "..........")];
          [...(p[j - y] ?? "")].forEach((c, a) => { if (c !== ".") r[x + a] = "#"; });
          return r.join("");
        });
        if (go(after.filter((r) => r.includes(".")), i + 1)) return true;
      }
    }
    return false;
  };
  return go([...rows].reverse(), 0);
}

// ── 検査 ────────────────────────────────────────────────────────────────
function check({ items, sources }: ReturnType<typeof build>) {
  const seen = new Set<string>();
  const html = readFileSync(join(ROOT, "index.html"), "utf8");
  const pageFiles = new Map(
    [...readFileSync(join(ROOT, "public/config/pages.js"), "utf8").matchAll(/^\s*'?([\w-]+)'?:\s+'([\w/-]+\.html)\?/gm)].map((m) => [m[1], m[2]]),
  );
  for (const [i, src] of sources.entries()) {
    if (seen.has(src.k)) fail(`${src.doc}: k が重なっている`);
    seen.add(src.k);
    if (src.k.includes(src.doc)) fail(`${src.doc}: k から問題の名前が読める`);
    for (const d of src.decor ?? []) {
      // 画面の中身が別のファイルに分かれていることがある（config/pages.js が読み込む）
      const text = pageFiles.has(d.page) ? readFileSync(join(ROOT, "public", pageFiles.get(d.page)!), "utf8") : html;
      if (!/^#[\w-]+$/.test(d.after) || !text.includes(`id="${d.after.slice(1)}"`)) fail(`${src.doc}: 差し込み先「${d.after}」が画面に無い`);
      if (!text.includes(`id="${d.page}-page"`)) fail(`${src.doc}: 差し込み先の画面「${d.page}」が無い`);
    }
    // 順に見つけるものが、1 つ見つけるたびに 1 つずつ増えるか
    const marks = (src.decor ?? []).flatMap((d) => d.mark ?? []);
    if (new Set(marks).size !== marks.length) fail(`${src.doc}: mark が重なっている`);
    for (let n = 0; n < marks.length; n++) {
      const shown = foundDecor(items[i], progressOf(items, { [src.k + SEEN]: marks.slice(0, n) })).flatMap((d) => d.mark ?? []);
      if (shown.join() !== marks.slice(0, n + 1).join()) fail(`${src.doc}: ${n} つ見つけた後に出るものがおかしい`);
    }
    if (src.pick) {
      // 選ばせる要素と、正解の値が 1 か所だけにあるか（後から足した分で答えが増えていないか）
      const { page, items: item, value } = src.pick;
      const file = join(ROOT, `public/pages/${page}.html`);
      const text = existsSync(file) ? readFileSync(file, "utf8") : "";
      if (!text.includes(`id="${page}-page"`) || !text.includes(`class="${item.slice(1)}"`)) fail(`${src.doc}: 選ばせる要素「${page} ${item}」が無い`);
      for (const [str, want] of src.tests) {
        if (want !== "ok" || !str.startsWith("pick:")) continue;
        const n = text.split(`class="${value.slice(1)}">${str.slice(5)}<`).length - 1;
        if (n !== 1) fail(`${src.doc}: 正解の値が ${n} か所にある`);
      }
    }
    // 段を積む問題: 段はほかの問題のページの隅と同じか。正しい並びが、始まる盤面と同じか。
    // 正解の盤面になる置き方が 1 通りだけか。解いた後の絵が、その途中か終わりに本当に出るか
    for (const b of src.blocks.filter((x) => x.t === "stack")) {
      const strips = b.v as string[];
      const corners = sources.flatMap((s) => s.page?.corner ?? []);
      if (new Set(strips).size !== strips.length) fail(`${src.doc}: 同じ段が 2 つある`);
      if ([...strips].sort().join() !== [...corners].sort().join()) fail(`${src.doc}: 積む段が、ページの隅の色と合わない`);
      if (src.level?.next.join() !== b.rest) fail(`${src.doc}: 残りの 1 組と、始まる盤面の NEXT が違う`);
      if (src.steps[0].answers[0] !== `tiles:${src.level?.rows?.join()}`) fail(`${src.doc}: 正しい並びと、始まる盤面が違う`);
      const plays = puyoPlays(src.level?.rows ?? [], b.rest as string);
      const wins = plays.filter((p) => judgeStep(items[i].steps[1], `board:puyo:${p.chain}:${b.rest}:${p.boards.at(-1)}`).r === "ok");
      if (wins.length !== 1) fail(`${src.doc}: 正解になる置き方が ${wins.length} 通りある`);
      for (const pic of (src.page?.blocks ?? []).filter((x) => x.t === "cells")) {
        const want = trimRows(pic.rows as string[]);
        if (!wins.some((p) => p.boards.some((x) => trimRows(x.split("/")) === want))) fail(`${src.doc}: 解いた後の絵が、盤面に出ない`);
      }
    }
    // NEXT を 1 枚だけ替える問題: 見せる盤面と始まる盤面が同じか。真下に落とすだけで解けるのが、正解の並びだけか
    for (const b of src.blocks.filter((x) => x.t === "swap")) {
      const rows = src.level?.rows ?? [];
      const v = b.v as string[];
      const shape = (list: string[]) => list.map((r) => r.replace(/[^.]/g, "#")).join();
      if (shape(b.rows as string[]) !== shape(rows)) fail(`${src.doc}: 見せる盤面と、始まる盤面が違う`);
      if (v.join() !== src.level?.next.join()) fail(`${src.doc}: 見せる NEXT と、始まる盤面の NEXT が違う`);
      if (!src.level?.noSoftDrop) fail(`${src.doc}: ソフトドロップが使えると、別の解が残る`);
      const all = new Set([v.join(""), ...v.flatMap((_, at) => Object.keys(MINOS).map((c) => v.with(at, c).join("")))]);
      const clean = [...all].filter((s) => dropsClean(rows, [...s]));
      if (clean.length !== 1) fail(`${src.doc}: 解ける並びが ${clean.length} 通りある`);
      for (const s of all) {
        const r = judgeStep(items[i].steps[0], `board:tet:${rows.length}:${s}:-`).r;
        if ((r === "ok") !== clean.includes(s)) fail(`${src.doc}: 解ける並びと、正解の並びが違う`);
      }
    }
    if (src.level?.tab === "nazo" && (!src.level.num || sources.some((s) => s !== src && s.level?.tab === "nazo" && s.level.num === src.level?.num)))
      fail(`${src.doc}: 一覧のボタンの字（num）が無いか、ほかの問題と同じ`);
    if (src.hints.length !== 3) fail(`${src.doc}: ヒントが 3 段でない`);
    if (!src.tests?.some(([, want]) => want === "ok")) fail(`${src.doc}: 正解になる tests が無い`);
    for (const [str, want, step = 0] of src.tests ?? []) {
      const got = judgeStep(items[i].steps[step], str).r;
      if (got !== want) fail(`${src.doc}: 「${str}」は ${want} のはずが ${got}`);
    }
  }

  // tests の正解だけを使って、最後まで開くか
  const answers: Answers = {};
  for (const src of sources) {
    answers[src.k] = src.steps.map((_, step) => src.tests.find(([, want, s = 0]) => want === "ok" && s === step)?.[0] ?? "");
  }
  const { solved } = progressOf(items, answers);
  for (const src of sources) if (!solved.has(src.k)) fail(`${src.doc}: 正解を順に入れても開かない・解けない`);

  checkLeak(sources);
}

/** 問題文・ページの文・ヒント・盤面が、公開されるファイルに無いか */
function checkLeak(sources: Source[]) {
  const secrets = new Map<string, string>();
  const collect = (doc: string, v: unknown) => {
    if (typeof v === "string") {
      if (/^[-.#A-Z*/:,|0-9a-z_]*$/.test(v)) {
        if (v.length >= 16) secrets.set(v, doc); // 盤面の並び
        return;
      }
      for (const part of v.split(/[。\n「」]/)) if (part.trim().length >= 10) secrets.set(part.trim(), doc);
    } else if (v && typeof v === "object") Object.values(v).forEach((x) => collect(doc, x));
  };
  for (const s of sources) {
    collect(s.doc, { pick: s.pick?.label, blocks: s.blocks, steps: s.steps, hints: s.hints, page: s.page, say: s.say, tests: s.tests, decor: s.decor?.map((d) => d.blocks) });
    if (s.level) collect(s.doc, { rows: s.level.rows?.join("/"), startText: s.level.startText });
    collect(s.doc, s.k + "/".repeat(16 - Math.min(16, s.k.length)));
    secrets.set(s.k, s.doc);
  }
  const listed = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 })
    .split("\n")
    .filter(Boolean);
  const dist = existsSync(join(ROOT, "dist"))
    ? readdirSync(join(ROOT, "dist"), { recursive: true, encoding: "utf8" }).map((f) => join("dist", f))
    : [];
  for (const f of [...listed, ...dist]) {
    const path = join(ROOT, f);
    if (!/\.(m?[jt]sx?|json|html|css|md|txt|sql|svg|cjs|jsonc)$/.test(f) || !existsSync(path) || statSync(path).size > 8 << 20) continue;
    const text = readFileSync(path, "utf8");
    for (const [s, doc] of secrets) if (text.includes(s)) fail(`漏れ: ${doc} の中身が ${f} にある`);
  }
}

// ── D1 へ上げる ─────────────────────────────────────────────────────────
const quote = (s: string) => `'${s.replaceAll("'", "''")}'`;

async function push({ meta, items }: ReturnType<typeof build>, flags: Set<string>) {
  const prod = flags.has("--prod");
  const local = flags.has("--local");
  const db = prod ? "tetlabo" : "tetlabo-dev";
  if (prod) {
    if (local) throw new Error("--prod と --local は同時に使えません");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const word = await rl.question(`本番（${db}）へ ${items.length} 問を上げて公開します。続けるなら「公開」と打ってください: `);
    rl.close();
    if (word.trim() !== "公開") return console.log("やめました。");
  }

  const rev = Date.now();
  const rows: [string, number, unknown][] = [["_meta", -1, meta], ...items.map((it, i): [string, number, unknown] => [it.k, i, it])];
  // 新しい行を書いてから古い回の行を消す（途中で止まっても、遊んでいる人の画面が空にならない）
  const sql = rows
    .map(([k, sort, body]) => `INSERT OR REPLACE INTO nazo_items (k, sort, body, rev) VALUES (${quote(k)}, ${sort}, ${quote(JSON.stringify(body))}, ${rev});`)
    .concat(`DELETE FROM nazo_items WHERE rev <> ${rev};`)
    .join("\n");
  const out = join(DATA, ".out");
  mkdirSync(out, { recursive: true });
  const file = join(out, `${db}.sql`);
  writeFileSync(file, sql + "\n");
  execFileSync("npx", ["wrangler", "d1", "execute", db, local ? "--local" : "--remote", "--yes", "--file", file], { cwd: ROOT, stdio: "inherit" });
  console.log(`${local ? "手元の " : ""}${db} へ ${items.length} 問を上げました。`);
}

const [command, ...rest] = process.argv.slice(2);
if (command !== "check" && command !== "push") {
  console.log("使い方: pnpm nazo check | push [--local | --prod]");
  process.exit(1);
}
const built = build();
check(built);
if (errors.length) {
  console.error(errors.map((e) => `✗ ${e}`).join("\n"));
  process.exit(1);
}
console.log(`検査: ${built.items.length} 問、問題なし`);
if (command === "push") await push(built, new Set(rest));
