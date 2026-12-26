// ─────────────────────────────────────────────
// nazo.ts — NAZO のデータを配り、答えを確かめる（クライアント: public/nazo/）
//
// POST /api/nazo/state  {answers}            … 今の段階で見せてよいものだけを返す
// POST /api/nazo/answer {answers, k?, a, n?, d}  … a を確かめる（n＝案内のある惜しい答えを、これまでに何回出したか）
// POST /api/nazo/hint   {answers, k, n, d}   … ヒントを 1 段だけ返す
//
// answers は端末が持っている「それまでに正解した文字列」。毎回ここで確かめ直すので、サーバーは
// 一人ひとりの進み具合を持たない。読むだけのものも POST にする（URL はログと履歴に残るため）。
// ─────────────────────────────────────────────

import type { Env } from "./env";
import { isProdHost, pickDb } from "./env";
import { checkOrigin, error, json } from "./http";
import { type Answers, type NazoItem, type NazoMenu, type NazoMeta, isOpen, judge, openHints, progressOf, publicState } from "./nazo_core";

const NO_STORE = { headers: { "Cache-Control": "no-store" } };
const MAX_BODY = 32 * 1024;
const MAX_ANSWER = 400;

interface Data {
  meta: NazoMeta;
  items: NazoItem[];
}

// 全部で十数行なので、まとめて読んで少しのあいだ覚えておく（本番と開発で別）
const cache = new Map<string, { at: number; data: Data | null }>();

// null … 公開していない（表が無い・_meta が無い・open が false）
// undefined … 一時的に読めない（D1 の失敗など）。閉じたとは答えず、覚えもしない
async function load(req: Request, env: Env): Promise<Data | null | undefined> {
  const prod = isProdHost(new URL(req.url).hostname, env);
  const key = prod ? "prod" : "dev";
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < (prod ? 60_000 : 3_000)) return hit.data;

  let data: Data | null = null;
  try {
    const { results } = await pickDb(req, env)
      .prepare("SELECT k, body FROM nazo_items ORDER BY sort, k")
      .all<{ k: string; body: string }>();
    const metaRow = results.find((r) => r.k === "_meta");
    const meta = metaRow ? (JSON.parse(metaRow.body) as NazoMeta) : null;
    if (meta?.open) {
      data = {
        meta,
        items: results.filter((r) => r.k !== "_meta").map((r) => ({ ...(JSON.parse(r.body) as NazoItem), k: r.k })),
      };
    }
  } catch (e) {
    if (!/no such table/i.test(String(e))) {
      console.error("nazo load failed", e);
      return hit?.data; // 前に読めた中身があれば、古くてもそれを使う
    }
  }
  cache.set(key, { at: Date.now(), data });
  return data;
}

/** /api/me に添える、メニューの項目。閉じているあいだは null、一時的に読めないときは undefined（返事から省かれる） */
export async function nazoMenu(req: Request, env: Env): Promise<NazoMenu | null | undefined> {
  const data = await load(req, env);
  return data && data.meta.menu.before;
}

interface Body {
  answers: Answers;
  k: string | null;
  a: string;
  n: number;
  d: string;
}

async function readBody(req: Request): Promise<Body | null> {
  const text = await req.text();
  if (text.length > MAX_BODY) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const answers: Answers = {};
  if (raw.answers && typeof raw.answers === "object") {
    for (const [k, list] of Object.entries(raw.answers)) {
      if (Array.isArray(list)) answers[k] = list.filter((s): s is string => typeof s === "string" && s.length <= MAX_ANSWER);
    }
  }
  return {
    answers,
    k: typeof raw.k === "string" ? raw.k : null,
    a: typeof raw.a === "string" ? raw.a : "",
    n: typeof raw.n === "number" ? raw.n : 0,
    d: typeof raw.d === "string" ? raw.d.slice(0, 64) : "",
  };
}

// 端末ごとに細かく、回線ごとには緩く絞る（学校など、同じ回線から大勢が遊ぶことがある）
async function limited(req: Request, env: Env, device: string): Promise<boolean> {
  const ip = req.headers.get("CF-Connecting-IP") ?? "local";
  const [byDevice, byIp] = await Promise.all([
    env.NAZO_DEVICE_LIMIT.limit({ key: `${ip}:${device}` }),
    env.NAZO_IP_LIMIT.limit({ key: ip }),
  ]);
  return !byDevice.success || !byIp.success;
}

export async function handleNazo(req: Request, env: Env, action: string): Promise<Response> {
  if (!checkOrigin(req)) return error("bad_origin", 403);
  const body = await readBody(req);
  if (!body) return error("invalid_body", 400);

  const data = await load(req, env);
  if (data === undefined) return error("unavailable", 503);
  if (!data) return json({ closed: true }, NO_STORE);
  const { meta, items } = data;
  const progress = progressOf(items, body.answers);

  if (action === "state") return json(publicState(meta, items, progress), NO_STORE);

  if (action !== "answer" && action !== "hint") return error("not_found", 404);
  if (await limited(req, env, body.d)) return error("too_many", 429);

  if (action === "hint") {
    const it = items.find((i) => i.k === body.k && isOpen(i, progress));
    const text = it && openHints(it, progress.steps.get(it.k) ?? 0)[body.n - 1];
    return text === undefined ? error("not_found", 404) : json({ text }, NO_STORE);
  }

  if (!body.a || body.a.length > MAX_ANSWER) return error("invalid_body", 400);
  const v = judge(items, progress, body.k, body.a);
  if (v.r !== "ok" || !v.k || !v.item) {
    const guide = v.guide && body.n + 1 >= v.guide.after ? v.guide : undefined;
    return json({ r: v.r, k: v.k, say: guide?.say ?? v.say, counted: !!v.guide || undefined, guide: guide?.v, waitMs: v.r === "none" ? undefined : v.item?.waitMs }, NO_STORE);
  }
  // 正解: 足した後の中身も一緒に返す（端末は a を答えの一覧に足して覚える）
  const answers = { ...body.answers, [v.k]: [...(body.answers[v.k] ?? []).slice(0, v.step), body.a] };
  const after = progressOf(items, answers);
  const solved = after.solved.has(v.k);
  const say = v.item.steps[v.step ?? 0].say ?? (solved ? v.item.say : undefined);
  return json(
    { r: "ok", k: v.k, step: v.step, solved, say, state: publicState(meta, items, after) },
    NO_STORE,
  );
}
