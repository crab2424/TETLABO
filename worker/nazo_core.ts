// ─────────────────────────────────────────────
// nazo_core.ts — NAZO の照合と「どこまで見せるか」の計算（D1・通信に触れない部分）
//
// scripts/nazo.ts（上げる前の検査）も同じ関数を使う。中身（問題文・答え）はここに書かない。
// ─────────────────────────────────────────────

/** 画面の部品（形はクライアントの public/nazo/nazo_page.js が決める。サーバーは中を見ない） */
export type Block = { t: string; [key: string]: unknown } & Timed;

/** 出す時期。need＝全部解けてから / until＝全部解けるまで / step＝その問題自身の段が、この数だけ解けてから。端末には送らない */
export interface Timed {
  need?: string[];
  until?: string[];
  step?: number;
}

export interface NazoStep {
  /** 正解。matchAnswer の書き方（`*`＝何でも、`|`＝どちらか）。公開後は消さずに足すだけにする */
  answers: string[];
  /** 惜しい答えと、そのときの一言。guide＝この惜しい答えが after 回続いたら、一言を say に替えて v（置く場所。形は quiz.js の guide）を渡す */
  near?: { m: string; say: string; guide?: { after: number; say?: string; v: string[][] } }[];
  /** 盤面の見方。mask＝どのブロックかを見ない / trim＝左右の空の列を切る */
  view?: ("mask" | "trim")[];
  /** 外れたときの一言（無ければ画面の決まり文句） */
  ng?: string;
  /** この段が解けたときの一言（最後の段で無ければ、問題の say） */
  say?: string;
}

/** 画面 page に並ぶ要素 items を選べるようにする。答えは pick:<items の中の value の文字> */
export interface NazoPick extends Timed {
  page: string;
  items: string;
  value: string;
  label: string;
}

/** ほかの画面に足すもの。after＝この要素の後ろ / when＝この条件のときだけ（配列なら、どれかに合うとき） / keep＝解いた後も残す（ボタンは消える）。
 *  mark＝順に見つけるもの。前にある mark を端末が全部送ってくるまで出さない（端末は、見えたものの mark を answers[k + SEEN] に足す） */
export interface NazoDecor extends Timed {
  page: string;
  after: string;
  when?: Record<string, string | number> | Record<string, string | number>[];
  keep?: boolean;
  mark?: string;
  blocks: Block[];
}

/** 文だけなら初めから、{ v, step } なら自身の段がその数だけ解けてから開ける（step は後ろほど大きくする） */
export type NazoHint = string | { v: string; step: number };

export interface NazoItem {
  k: string;
  chapter: number;
  /** 一覧の見出し（無ければ「CHAPTER 番号」） */
  chapterName?: string;
  /** 全部解けていれば開く */
  requires: string[];
  title: string;
  blocks: Block[];
  steps: NazoStep[];
  /** 端末に送ってほしい通知の種類（start / goal / end。enter＝その問題の盤面を始めた） */
  listen?: string[];
  /** 盤面。形は public/quiz/quiz.js の QUIZ_HIDDEN。step を書くと、その段が解けるまで送らない */
  level?: { step?: number; rule: "tet" | "puyo"; tab?: "tet" | "nazo"; num?: string; label?: string; [key: string]: unknown };
  decor?: NazoDecor[];
  /** 解いた後は送らない */
  pick?: NazoPick;
  hints: NazoHint[];
  /** 正解したときの短い知らせ */
  say?: string;
  /** 外れた後、次に送れるまでの時間 */
  waitMs?: number;
  /** 解いた後にだけ返す */
  page?: { title: string; blocks: Block[]; corner?: string; brief?: number };
}

export interface NazoMenu {
  label: string;
  desc: string;
  icon: string;
}

export interface NazoMeta {
  open: boolean;
  /** 最初の 1 問の k。解くまではこの問題の画面だけを出す */
  entry: string;
  /** 解く前・解いた後のメニューの項目 */
  menu: { before: NazoMenu; after: NazoMenu };
  /** 最後の 1 問の k。まだ公開していなければ無い */
  last?: string;
  /** last を解くまでのロゴの見た目（文字と濃さの組）。echo は最初の 1 問を解くまで一緒に反応させるメニューのボタン */
  logo?: { runs: [string, number][]; echo?: string };
  /** 解いた問題のページに押す印（need / until を書ける） */
  stamp?: Block[];
  /** 今読める問題を全部解いたときに出す */
  tail?: Block[];
}

export type Answers = Record<string, string[]>;

// ── 文字列をそろえる ────────────────────────────────────────────────────
/** 言葉の答え: 全角半角・大文字小文字・ひらがなカタカナの違いと、空白・記号を無くす（長音「ー」は残す） */
export function normalizeText(s: string): string {
  return s
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))
    .replace(/[^\p{L}\p{N}ー]/gu, "");
}

/** 盤面の段（上から。`/` 区切り）を、問題の見方に合わせる */
export function viewRows(rows: string, view: readonly string[]): string {
  if (rows === "-") return rows;
  let list = rows.split("/");
  if (view.includes("mask")) list = list.map((r) => r.replace(/[^.]/g, "#"));
  if (view.includes("trim")) {
    const used = (x: number) => list.some((r) => (r[x] ?? ".") !== ".");
    const width = Math.max(...list.map((r) => r.length));
    let from = 0;
    let to = width - 1;
    while (from < to && !used(from)) from++;
    while (to > from && !used(to)) to--;
    list = list.map((r) => r.slice(from, to + 1));
  }
  return list.join("/");
}

function tokenMatches(pattern: string, actual: string): boolean {
  return pattern.split("|").some((alt) => {
    if (!alt.includes("*")) return alt === actual;
    const re = alt
      .split("*")
      .map((p) => p.replace(/[.\\+?^${}()|[\]]/g, "\\$&"))
      .join(".*");
    return new RegExp(`^${re}$`).test(actual);
  });
}

/** 答えの種類（最初の `:` まで） */
export function kindOf(s: string): string {
  const i = s.indexOf(":");
  return i < 0 ? s : s.slice(0, i);
}

/** `:` で区切った欄ごとに比べる。欄の中の `,` は並び。`*` だけの欄は何でもよい */
export function matchAnswer(pattern: string, actual: string, view: readonly string[] = []): boolean {
  const kind = kindOf(actual);
  if (kindOf(pattern) !== kind) return false;
  if (kind === "text") {
    const got = normalizeText(actual.slice(5));
    return got !== "" && pattern.slice(5).split("|").some((alt) => normalizeText(alt) === got);
  }
  const p = pattern.split(":");
  const a = actual.split(":");
  if (p.length !== a.length) return false;
  if (kind === "board" && a.length === 5) a[4] = viewRows(a[4], view); // board:<ルール>:<数>:<NEXT>:<段>
  return p.every((seg, i) => {
    if (seg === "*") return true;
    const pt = seg.split(",");
    const at = a[i].split(",");
    return pt.length === at.length && pt.every((t, j) => tokenMatches(t, at[j]));
  });
}

type Near = NonNullable<NazoStep["near"]>[number];
export type Verdict = { r: "ok" | "near" | "ng" | "none"; say?: string; guide?: Near["guide"] };

// 普段の遊びと区別できない行動。外れても何も言わない
const SILENT_KINDS = ["start", "goal", "end", "enter"];

export function judgeStep(step: NazoStep, actual: string): Verdict {
  if (step.answers.some((m) => matchAnswer(m, actual, step.view))) return { r: "ok" };
  const near = step.near?.find((n) => matchAnswer(n.m, actual, step.view));
  if (near) return { r: "near", say: near.say, guide: near.guide };
  const kind = kindOf(actual);
  if (SILENT_KINDS.includes(kind) || !step.answers.some((m) => kindOf(m) === kind)) return { r: "none" };
  return { r: "ng", say: step.ng };
}

/** 見つけた mark の一覧を入れる欄の名前（問題の k に付ける）。端末の public/nazo/nazo.js と同じ */
export const SEEN = ".seen";

// ── どこまで解けているか ────────────────────────────────────────────────
export interface Progress {
  /** 解けた段の数（全部の段が解けていれば steps.length） */
  steps: Map<string, number>;
  solved: Set<string>;
  /** 端末が見つけた mark（問題ごと） */
  seen: Map<string, readonly string[]>;
}

/** 送られてきた正解を 1 つずつ確かめ直す。前提の問題が解けていない答えは数えない */
export function progressOf(items: readonly NazoItem[], answers: Answers): Progress {
  const p: Progress = { steps: new Map(), solved: new Set(), seen: new Map(items.map((it) => [it.k, answers[it.k + SEEN] ?? []])) };
  for (let changed = true; changed; ) {
    changed = false;
    for (const it of items) {
      if (p.solved.has(it.k) || !isOpen(it, p)) continue;
      const given = answers[it.k] ?? [];
      let n = 0;
      while (n < it.steps.length && typeof given[n] === "string" && judgeStep(it.steps[n], given[n]).r === "ok") n++;
      p.steps.set(it.k, n);
      if (n >= it.steps.length) {
        p.solved.add(it.k);
        changed = true;
      }
    }
  }
  return p;
}

export function isOpen(it: NazoItem, p: Progress): boolean {
  return it.requires.every((k) => p.solved.has(k));
}

/** 今の段階で出してよいものだけを選び、時期の欄を落とす */
function onTime<T extends Timed>(list: readonly T[], p: Progress, done: number): Omit<T, keyof Timed>[] {
  return list
    .filter(({ need = [], until, step = 0 }) => done >= step && need.every((k) => p.solved.has(k)) && !until?.every((k) => p.solved.has(k)))
    .map(({ need: _need, until: _until, step: _step, ...rest }) => rest);
}

/** 今の段で開けるヒント */
export function openHints(it: NazoItem, step: number): string[] {
  return it.hints.filter((h) => typeof h === "string" || step >= h.step).map((h) => (typeof h === "string" ? h : h.v));
}

/** 順に見つけるものは、次の 1 つまで。解いた後は全部 */
export function foundDecor(it: NazoItem, p: Progress): NazoDecor[] {
  const seen = p.seen.get(it.k) ?? [];
  let open = true;
  return (it.decor ?? []).filter((d) => {
    if (!d.mark || p.solved.has(it.k)) return true;
    const show = open;
    open &&= seen.includes(d.mark);
    return show;
  });
}

/** 一覧に出す盤面の番号「章-何番目」。まだ開いていない問題も数に入れて、後から番号が変わらないようにする */
function levelNumber(items: readonly NazoItem[], it: NazoItem): string {
  const same = items.filter((o) => o.chapter === it.chapter && o.level?.tab === "nazo");
  return `${it.chapter}-${same.indexOf(it) + 1}`;
}

/** 端末に返す中身。開いていない問題は、名前も数も入れない */
export function publicState(meta: NazoMeta, items: readonly NazoItem[], p: Progress) {
  const unlocked = p.solved.has(meta.entry);
  const visible = items.filter((it) => isOpen(it, p));
  return {
    menu: unlocked ? meta.menu.after : meta.menu.before,
    unlocked,
    entry: meta.entry,
    items: visible.map((it) => {
      const solved = p.solved.has(it.k);
      const step = p.steps.get(it.k) ?? 0;
      let level;
      if (it.level && step >= (it.level.step ?? 0)) {
        const { step: _step, ...rest } = it.level;
        const num = it.level.num ?? levelNumber(items, it);
        level = { ...rest, num, label: it.level.label ?? `NAZO ${num}` };
      }
      return {
        k: it.k,
        chapter: it.chapter,
        chapterName: it.chapterName,
        title: it.title,
        solved,
        step,
        blocks: onTime(it.blocks, p, step),
        hints: openHints(it, step).length,
        listen: solved ? [] : (it.listen ?? []),
        level,
        decor: it.decor && onTime(foundDecor(it, p), p, step),
        pick: it.pick && !solved ? onTime([it.pick], p, step)[0] : undefined,
        page: solved && it.page ? { ...it.page, blocks: onTime(it.page.blocks, p, step) } : undefined,
      };
    }),
    logo: meta.last && p.solved.has(meta.last) ? undefined : meta.logo && { ...meta.logo, echo: unlocked ? undefined : meta.logo.echo },
    stamp: unlocked && meta.stamp ? onTime(meta.stamp, p, 0) : undefined,
    tail: visible.every((it) => p.solved.has(it.k)) && meta.tail ? onTime(meta.tail, p, 0) : undefined,
  };
}

/** 今回の 1 つを確かめる。k を付けない行動は、開いている問題の全部と比べる */
export function judge(
  items: readonly NazoItem[],
  p: Progress,
  k: string | null,
  actual: string,
): Verdict & { k?: string; item?: NazoItem; step?: number } {
  let best: (Verdict & { k?: string; item?: NazoItem; step?: number }) | null = null;
  for (const it of items) {
    if ((k !== null && it.k !== k) || p.solved.has(it.k) || !isOpen(it, p)) continue;
    const step = p.steps.get(it.k) ?? 0;
    const v = judgeStep(it.steps[step], actual);
    if (v.r === "ok") return { ...v, k: it.k, item: it, step };
    if (v.r !== "none" && (!best || (best.r === "ng" && v.r === "near"))) best = { ...v, k: it.k, item: it, step };
  }
  return best ?? { r: "none" };
}
