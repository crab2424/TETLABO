/**
 * 描画の準備（ロード画面の間に、プレイ中に出る画像・演出を一度描いておく）。
 *
 * 初めて描く種類の図形・文字・画像は、GPU 側の準備（シェーダーの生成・画像の転送）で 30〜200ms ほど
 * 画面が止まることがある。ロード画面の間に同じ描画を済ませて、試合中に止まらないようにする。
 *
 * - ロード画面は背面が透けるので、素材は見えない濃さ（STAGE_OPACITY）の舞台の中だけで描く。
 *   ★ 0 や display:none / visibility:hidden にすると描画そのものが省かれて準備にならない。
 * - できるだけ本物の描画関数・本物の CSS クラスを使う（描き方が違うと別の準備が要り、効かないため）。
 *   演出を足したら、ここにも 1 つ足すこと。
 * - GPU の準備は「同じフレーム（同じ層）に何が混ざるか」でも別になる。全部を 1 枚に描くだけでは
 *   「ぷよだけのフレーム」などの準備が残るので、キャンバスは場面（scene）を分けて描き、DOM は層を分ける。
 * - 盤面・時計・乱数・録画には触らない。1 回描けば残るので、ルールごとにページで 1 回だけ。
 */

type Rule = "tet" | "puyo";

// 明るさ 1 段階（1/255）ぶん。白を描いても画面の値はほとんど変わらない
const STAGE_OPACITY = "0.004";
const FRAMES = 48;
/** 1 つの場面を続けて描くフレーム数。場面は順に繰り返す */
const SCENE_FRAMES = 2;
/** GPU の準備でフレームが延びても、ここまでで打ち切って試合へ進む */
const MAX_MS = 3000;

// public/ のクラシックスクリプトのトップレベル宣言（window には乗らない）
declare const Game: any;
declare const PuyoGame: any;
declare const ClearFx: any;
declare const Asset: any;
declare const PConfig: any;
declare const ZONE_RING_HTML: string;
declare const renderGarbageGaugeGroups: (el: HTMLElement, groups: { n: number; ready: boolean }[]) => void;

type Draw = (frame: number) => void;

const warmed = new Set<Rule>();
let running: Promise<void> | null = null;

function div(parent: HTMLElement, className: string, text = "", css = ""): HTMLElement {
  const e = document.createElement("div");
  e.className = className;
  if (text) e.textContent = text;
  if (css) e.style.cssText = css;
  parent.appendChild(e);
  return e;
}

function canvas(parent: HTMLElement | null, w: number, h: number, options?: CanvasRenderingContext2DSettings) {
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  cv.style.cssText = `position:absolute;left:0;top:0;width:${w}px;height:${h}px;box-sizing:border-box`;
  parent?.appendChild(cv);
  return { cv, ctx: cv.getContext("2d", options)! };
}

/** ほかの演出と混ざらない、自分だけの層 */
function layer(parent: HTMLElement, css = ""): HTMLElement {
  return div(parent, "", "", `position:absolute;left:0;top:0;will-change:transform;${css}`);
}

/** カウントダウンと終了演出（両ルール共通） */
function addCommon(stage: HTMLElement): void {
  for (const t of ["321", "START!"]) {
    div(div(stage, "field-overlay countdown-overlay active"), "countdown-text countdown-pop", t);
  }
  for (const [t, cls] of [["WIN! FINISH!", "finish-clear"], ["LOSE... GAME OVER", "finish-gameover"]]) {
    div(div(stage, "field-overlay finish-overlay active"), `finish-text ${cls}`, t);
  }
}

function addTet(stage: HTMLElement): Draw {
  const images: HTMLImageElement[] = (Asset.blockImages || []).filter(Boolean);
  const main = canvas(stage, 320, 656, { desynchronized: true }); // 盤面と同じ指定（tet/render.js）
  const side = canvas(stage, 128, 432);
  const fixed = canvas(null, 320, 656); // 固定ブロックのキャッシュ
  const grid = canvas(null, 320, 656);
  Game.prototype.drawGrid.call({}, grid.ctx);

  // 消去名のラベル
  const labels = layer(stage, "width:320px");
  for (const [t, cls] of [
    ["4-LINES", "four font-orbitron"],
    ["T-SPIN MINI SINGLE", "mini font-tech"],
    ["T-SPIN DOUBLE TRIPLE", "tspin font-tech"],
    ["BACK-TO-BACK", "b2b font-orbitron"],
    ["PERFECT CLEAR", "pc font-orbitron"],
    ["0123456789 REN", "ren font-orbitron"],
  ]) div(labels, `action-label ${cls}`, t);

  // 予告・攻撃のゲージ
  renderGarbageGaugeGroups(div(layer(stage, "height:640px"), "garbage-gauge", "", "left:0"), [{ n: 3, ready: true }, { n: 3, ready: true }, { n: 20, ready: false }]);
  const attack = div(layer(stage, "width:320px;height:640px"), "attack-gauge", "", "right:0");
  for (let i = 0; i < 4; i++) div(attack, `attack-block c-${i}`);

  // ZONE: 輪・枠の光・終了と PHASE の表示
  const ring = div(layer(stage), "versus-zone-area is-active", "", "left:0");
  ring.innerHTML = ZONE_RING_HTML;
  ring.querySelector(".zone-ring-sub")!.textContent = "0.123456789";
  const ready = div(layer(stage), "versus-zone-area is-ready is-full", "", "left:90px");
  ready.innerHTML = ZONE_RING_HTML;
  ready.querySelector(".zone-ring-key")!.textContent = "SHIFT";
  const fills = Array.from(stage.querySelectorAll<SVGElement>(".zone-ring-fill, .zone-ring-halo"));
  const lines: SVGElement[] = [];
  for (const cls of ["zone-active", "zone-active zone-hot"]) {
    const box = div(stage, cls, "", "position:absolute;inset:0;will-change:transform");
    const els: any = { container: box, canvas: main.cv, frame: null };
    Game.prototype._zoneFrameEls.call({}, els);
    lines.push(...(els.frameLines || []));
  }
  for (const phase of ["", " zone-phase-popup"]) {
    const popup = div(stage, `zone-end-popup show${phase}`);
    div(popup, "zone-end-lines", phase ? "PHASE 0123456789" : "ZONE 0123456789 LINES");
    div(popup, "zone-end-score", "ATTACK +0123456789");
  }

  const fx = new ClearFx();
  const zone: any = { zoneActive: true, requestRedraw() {} };
  return (frame) => {
    const { ctx } = main;
    // 0: 盤面だけ 1: 消去 2: ZONE の段数と終了の光 3: 全部
    const scene = Math.floor(frame / SCENE_FRAMES) % 4;
    ctx.clearRect(0, 0, 320, 656);
    ctx.fillStyle = "#0a0a0f";
    ctx.fillRect(0, 0, 320, 656);
    ctx.drawImage(grid.cv, 0, 0);
    fixed.ctx.clearRect(0, 0, 320, 656);
    images.forEach((img, i) => fixed.ctx.drawImage(img, (i % 10) * 32, 600 - (frame % 4) * 32, 32, 32));
    ctx.drawImage(fixed.cv, 0, -32);
    ctx.globalAlpha = 0.25;
    images.forEach((img, i) => ctx.drawImage(img, (i % 10) * 32, 300, 32, 32));
    ctx.globalAlpha = 1;
    side.ctx.clearRect(0, 0, 128, 432);
    side.ctx.save();
    side.ctx.scale(0.8, 0.8);
    images.forEach((img, i) => side.ctx.drawImage(img, (i % 4) * 32, Math.floor(i / 4) * 32, 32, 32));
    side.ctx.restore();
    if (scene === 3) {
      // ゴーストの枠線（設定 GHOST: LINE）
      ctx.strokeStyle = "rgba(255,255,255,0.9)";
      ctx.lineWidth = 2;
      ctx.strokeRect(33, 33, 30, 30);
    }
    if (scene >= 2) {
      zone.zoneLines = 1 + (frame % 20);
      if (!zone._zoneFx) zone._zoneFx = { t: performance.now(), lines: 10 };
      Game.prototype._zoneDrawField.call(zone, ctx);
    }
    if (frame % 16 === 0) {
      fx.tetClear([{ y: 10 }, { y: 11 }, { y: 12 }, { y: 13 }], 4, null, true, 32, 320);
      for (let i = 0; i < 4; i++) fx.line(400 + i * 32, "#ffffff", 400, 4, 0);
    }
    if (scene === 1 || scene === 3) fx.draw(ctx, 320, 640, -16);

    // 輪・枠の長さは発動中と同じように毎フレーム変える
    const k = 1 - (frame % FRAMES) / FRAMES;
    for (const p of fills) p.style.strokeDasharray = `${(k * 100).toFixed(2)} 200`;
    for (const p of lines) p.style.strokeDasharray = `${k.toFixed(4)} 2`;
  };
}

function addPuyo(stage: HTMLElement): Draw {
  const main = canvas(stage, 320, 656);
  const next = canvas(stage, 128, 259);
  const cs: number = PConfig.cellSize;
  const keys = Object.keys(PuyoGame._sharedImages || {});
  const self: any = { _images: PuyoGame._sharedImages || {}, _animMs: 0, suppressBlink: false };
  const puyo = (ctx: CanvasRenderingContext2D, ...a: unknown[]) => PuyoGame.prototype._drawPuyo.call(self, ctx, ...a);

  // 連鎖の文字（本物を作って舞台へ移す）・おじゃま予告
  const chain: any = { _chainTextScale: 1 };
  const text: HTMLElement = PuyoGame.prototype._ensureChainTextEl.call(chain);
  chain._chainNumEl.textContent = "0123456789";
  text.style.left = "160px";
  text.style.top = "200px";
  text.style.display = "flex";
  layer(stage, "width:320px;height:400px").appendChild(text);
  const yokoku = layer(stage, "display:flex");
  for (const img of ["comet", "crown", "moon", "star", "rock", "big", "small"]) {
    yokoku.appendChild(PuyoGame.prototype._makeYokokuImg.call({}, { img, size: img === "comet" ? 60 : 51 }));
  }

  const fx = new ClearFx();
  return (frame) => {
    const { ctx } = main;
    // 0: ぷよだけ（落下中と同じ） 1: 光・つながり・揺れ 2: 消去 3: ALL CLEAR 4: 全部
    const scene = Math.floor(frame / SCENE_FRAMES) % 5;
    const all = scene === 4;
    self._animMs += 16;
    ctx.clearRect(0, 0, 320, 656);
    ctx.fillStyle = "#0a0a0f";
    ctx.fillRect(0, 0, 320, 656);
    ctx.save();
    ctx.scale(320 / (PConfig.cols * cs), 656 / (PConfig.rows * cs));
    PuyoGame.prototype._drawDeadMark.call(self, ctx, cs);
    for (let i = 0; i < 6; i++) puyo(ctx, i * cs, cs, i + 1, cs, 0);
    ctx.globalAlpha = 0.22; // ゴースト
    puyo(ctx, cs, 2 * cs, 2, cs, 0);
    ctx.globalAlpha = 1;
    if (scene === 1 || all) {
      // 全部の絵（つながりの絵は 4 方向に回す）・光・揺れ
      for (let i = 0; i < 6; i++) puyo(ctx, i * cs, 2 * cs, i + 1, cs, i % 3);
      puyo(ctx, 0, 2 * cs, 1, cs, 0, { timer: self._animMs });
      keys.forEach((key, i) => {
        puyo(ctx, (i % 6) * cs, (3 + Math.floor(i / 6)) * cs, 1, cs, 0, null, { key, angle: ((frame % 4) * Math.PI) / 2 });
      });
    }
    if (all) {
      ctx.beginPath(); // ゴーストの枠線（設定 GHOST: LINE）
      ctx.arc(2.5 * cs, 2.5 * cs, cs / 2 - 2, 0, Math.PI * 2);
      ctx.strokeStyle = "#e74c3c";
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    if (frame % 10 === 0) {
      fx.puyoErase([1, 2, 3, 4, 5, 6].map((color, i) => ({ x: i * cs, y: 8 * cs, color })), 5, cs);
    }
    if (scene === 2 || all) fx.draw(ctx, PConfig.cols * cs, PConfig.rows * cs);
    ctx.restore();
    if (scene >= 3) PuyoGame.prototype._drawAllClear.call(self, ctx, 320, 656);

    next.ctx.clearRect(0, 0, 128, 259);
    // NEXT は半端な位置へ滑る（整数の位置だけだと別の準備になる）
    for (let i = 0; i < 6; i++) puyo(next.ctx, (i % 2) * 48 + 0.5, Math.floor(i / 2) * 48 + frame * 0.7, i + 1, 42, 0);
  };
}

async function run(rules: Rule[]): Promise<void> {
  // 隠れたタブではフレームが回らない。準備済みにせず、次のロードでやり直す
  if (document.hidden) return;
  const stage = div(document.body, "", "",
    `position:fixed;left:0;top:0;width:320px;height:656px;opacity:${STAGE_OPACITY};pointer-events:none;overflow:hidden;z-index:1099`);
  stage.setAttribute("aria-hidden", "true");
  try {
    addCommon(stage);
    const draws: Draw[] = [];
    if (rules.includes("tet")) draws.push(addTet(stage));
    if (rules.includes("puyo")) draws.push(addPuyo(stage));
    const finished = await new Promise<boolean>((resolve, reject) => {
      let frame = 0;
      let raf = 0;
      const timer = setTimeout(() => {
        cancelAnimationFrame(raf);
        resolve(false);
      }, MAX_MS);
      const tick = () => {
        try {
          for (const draw of draws) draw(frame);
        } catch (e) {
          clearTimeout(timer);
          reject(e);
          return;
        }
        if (++frame < FRAMES) raf = requestAnimationFrame(tick);
        else {
          clearTimeout(timer);
          resolve(true);
        }
      };
      raf = requestAnimationFrame(tick);
    });
    // 遅くて打ち切ったときもほとんど描けているので、毎回待たせないよう済みにする
    if (finished || !document.hidden) for (const r of rules) warmed.add(r);
  } catch (e) {
    // 準備は無くても遊べる。毎回失敗を繰り返さないよう済みにして進む
    console.warn("[warmup] failed; continuing.", e);
    for (const r of rules) warmed.add(r);
  } finally {
    stage.remove();
  }
}

/** まだ描いていないルールがあるか */
export function needsWarmup(rules: Rule[]): boolean {
  return rules.some((r) => !warmed.has(r));
}

/** 画像・フォントの読み込みが済んだ後に呼ぶ。済んでいるルールは何もしない。必ず解決する */
export async function warmUpDrawing(rules: Rule[]): Promise<void> {
  while (running) await running; // 追い越された開始処理のぶん
  const rest = [...new Set(rules)].filter((r) => !warmed.has(r));
  if (rest.length === 0) return;
  running = run(rest).finally(() => {
    running = null;
  });
  await running;
}
