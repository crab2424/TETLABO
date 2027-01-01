// ─────────────────────────────────────────────
// nazo-dev.ts — ARCHIVE を章の途中から始める、作者用のボタン（dev サーバーだけ）
//
//   GET /__nazo-dev/client.js  … 画面に足すボタン（scripts/nazo-dev-client.js）
//   GET /__nazo-dev/starts     … 始められる所の一覧 [{ label, solved }]。solved は、そこまでの正解の文字列
//
// 正解は手元のデータ（git 管理外）の tests から読む。リポジトリは公開なので、ここには書かない。
// apply: "serve" なので、ビルド（プレビュー・本番）には何も入らない。
// 守り: dev サーバーは LAN と外向きの入口にも開いているため、localhost で開いたときだけ返す。
// ─────────────────────────────────────────────
import type { Plugin } from "vite";
import type { IncomingMessage } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { NazoItem, NazoMeta } from "../worker/nazo_core.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATA = join(ROOT, "source_assets/memory/mode/nazo/data");
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

interface Source extends NazoItem {
  sort?: number;
  tests: [string, string, number?][];
}

function isLocal(req: IncomingMessage): boolean {
  const site = req.headers["sec-fetch-site"];
  return (
    LOOPBACK.has(req.socket.remoteAddress ?? "") &&
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host ?? "") &&
    (!site || site === "same-origin" || site === "none")
  );
}

function starts(): { label: string; solved: Record<string, string[]> }[] {
  const read = (f: string) => JSON.parse(readFileSync(join(DATA, f), "utf8"));
  const meta = read("_meta.json") as NazoMeta;
  const items = (readdirSync(DATA).filter((f) => f.endsWith(".json") && !f.startsWith("_")).map((f) => ({ doc: f.slice(0, -5), ...read(f) })) as (Source & { doc: string })[])
    .sort((a, b) => a.chapter - b.chapter || (a.sort ?? 0) - (b.sort ?? 0));
  const final = items.find((it) => it.doc === meta.last)?.chapter;
  const answersOf = (it: Source) =>
    it.steps.map((_, i) => {
      const ok = it.tests.find(([, r, step = 0]) => r === "ok" && step === i);
      if (!ok) throw new Error(`${it.title}: ${i + 1} 段目の正解が tests に無い`);
      return ok[0];
    });
  // 章の最初の問題から。最後の章だけは、どの問題からでも
  return items.flatMap((it, i) => {
    if (it.chapter < 1 || (it.chapter !== final && items[i - 1]?.chapter === it.chapter)) return [];
    return [{
      label: it.chapter === final ? `最終章 ${it.title}` : `第${it.chapter}章`,
      solved: Object.fromEntries(items.slice(0, i).map((x) => [x.k, answersOf(x)])),
    }];
  });
}

export function nazoDev(): Plugin {
  return {
    name: "nazo-dev",
    apply: "serve",
    transformIndexHtml: {
      order: "post",
      handler: (_html, ctx) =>
        ctx.path === "/index.html" ? [{ tag: "script", attrs: { src: "/__nazo-dev/client.js" }, injectTo: "body" }] : [],
    },
    configureServer(server) {
      server.middlewares.use("/__nazo-dev", (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        const url = (req.url ?? "").split("?")[0];
        if (url === "/client.js") {
          res.setHeader("Content-Type", "text/javascript; charset=utf-8");
          res.end(isLocal(req) ? readFileSync(join(ROOT, "scripts/nazo-dev-client.js"), "utf8") : "");
          return;
        }
        if (url !== "/starts" || !isLocal(req)) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        try {
          res.end(JSON.stringify(starts()));
        } catch (e) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: String(e) }));
        }
      });
    },
  };
}
