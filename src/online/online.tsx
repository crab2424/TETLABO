// @ts-check
import { jsx, Fragment } from "../jsx-runtime";

import { GameConnection } from "./connection";
import { Logger } from "./logger";
import {
  type Uuid,
  type RoomInfoNotification,
  Games,
  type UpdateRoomRequest,
  parseMatchSetting,
  type OnlineMatchSetting,
  parseZoneMatchSetting,
  type OnlineZoneMatchSetting,
  parseBattleKind,
  type BattleKind,
  accountMapFromRoom,
} from "./payload";
import { buildZoneSettingsGrid, type ZoneSettingsView } from "./zone_room_settings";
import { showToast, ToastColor } from "../components/toast";
import { AllTags, getTagName } from "./room";
import { OnlineGameController } from "./online_game";
import {
  getOnlineSelfSide,
  setOnlineSelfSide,
  type OnlineSelfSide,
} from "../battle/layout";
import {
  runBattlePreload,
  hideLoadingOverlay,
  isLoadingOverlayVisible,
  setLoadingPlayers,
  setLoadingCancel,
} from "../battle/loading_screen";

enum OnlineModeState {
  Disconnected,
  Connecting,
  RoomList,
  InRoom,
}

/** online系ページ用の簡易登場アニメ。CPU戦/メインメニュー等が使う initMenuAnimations
 * （particles.js、pageId固定の switch 文）はページID体系が違うため流用せず、
 * 対象ノードだけを渡す軽量版として個別実装する（第13ラウンド①）。 */
function applyEnterAnimation(nodes: (Element | null)[]): void {
  const targets = nodes.filter((n): n is HTMLElement => n instanceof HTMLElement);
  targets.forEach((node) => {
    node.classList.remove("menu-enter");
    node.style.opacity = "0";
    node.style.animation = "none";
    node.style.animationDelay = "";
  });
  void document.body.offsetWidth;
  targets.forEach((node, i) => {
    node.style.animation = "";
    node.style.animationDelay = `${i * 0.08}s`;
    node.style.opacity = "";
    node.classList.add("menu-enter");
  });
}

/** 入室の途中に出す待ち表示（接続中カードと同じ見た目）。 */
function joinWaitingCard(label: string): HTMLElement {
  return (
    <div class="online-top-content">
      <div class="ol-connect-card ol-join-card">
        <div class="ol-connect-step is-active">
          <span class="ol-connect-step-mark"></span>
          <span>{label}</span>
          <span class="ol-connect-step-dots"><span></span><span></span><span></span></span>
        </div>
      </div>
    </div>
  ) as HTMLElement;
}

// ─────────────────────────────────────────────
// FocusNav（キーボード操作、public/app/focus_nav.js）連携（第13ラウンド②b）
//
// online系はDOM構造がCPU戦の固定ページ体系と違い、ひとつの #online-top-container の中身が
// 状態遷移のたびに丸ごと置き換わる（接続中/エラー/ロビー/ルーム詳細/RM確認）。そのため
// FocusNavの登録は「online-top」1つに統一し、getItemsが呼ばれるたびに現在のDOMを見て
// どのビューかを判定する（既存の各render関数は一切変更しない＝マーカー用DOM追加も不要）。
// モーダル（Modal.showModal/hideModal）は #online-modal-container を専用ページ「online-modal」
// として扱い、開閉のたびにFocusNav側を明示的に切り替える。
type FocusItem = {
  el: HTMLElement;
  key?: string;
  onActivate?: (it: { el: HTMLElement }) => void;
  // type:'row' は FocusNav 側で ←/→ を onLeft/onRight に割り当てる（VS SETTINGS の行と同じ扱い）
  type?: "row";
  onLeft?: () => void;
  onRight?: () => void;
};

function focusNav(): any {
  return (window as any).FocusNav;
}

/** 最後の入力がパッド（FocusNav の合成キー）か（ロードマップ D §4.2）。
 * 合成キーでは文字入力・数値欄のブラウザ標準の動きが起きないので、入力欄に入らない判断に使う。 */
function isPadInput(): boolean {
  return !!focusNav()?.isPadInput?.();
}

/** ルーム一覧の10秒自動更新でDOMが作り直されても、同じ項目へフォーカスを戻すための識別子。
 * 静的ボタンは各所で data-focus-key を明示、ルーム項目は data-room-id から合成する。 */
function focusKeyOf(el: HTMLElement): string | undefined {
  if (el.dataset.focusKey) return el.dataset.focusKey;
  const room = el.closest<HTMLElement>(".online-room");
  if (room?.dataset.roomId) return "room:" + room.dataset.roomId;
  return undefined;
}

function toFocusItem(el: HTMLElement): FocusItem {
  const item: FocusItem = { el, key: focusKeyOf(el) };
  if (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA") {
    item.onActivate = (it) => {
      // パッドの A では文字の欄に入らない（合成キーでは文字を打てない。既定値のまま進める。§4.3）
      if (isPadInput()) return;
      (it.el as HTMLInputElement).focus();
      const withSelect = it.el as { select?: () => void };
      if (typeof withSelect.select === "function") {
        try { withSelect.select(); } catch { /* 非対応要素は無視 */ }
      }
    };
  }
  return item;
}

/** ルームのMATCH SETTINGS行（オーナーのみ .ms-row-editable）を1行1項目として扱う。
 * ON/OFF行: ←/→/Enter で切替。スライダー行: ←/→ で1ステップ、Enter で数値ボックスへ直接入力。 */
function msRowItem(row: HTMLElement): FocusItem {
  const item: FocusItem = { el: row, key: row.dataset.focusKey, type: "row" };
  const seg = row.querySelector<HTMLElement>(".ms-segment");
  if (seg) {
    const btns = Array.from(seg.querySelectorAll<HTMLElement>(".ms-seg-btn"));
    if (btns.length > 2) {
      // 3 つ以上の選択肢（ZONE TIME・ZONE CHARGE・PHASE 01/02/03 など）は ←/→ で隣へ、Enter で次へ（端で先頭へ）
      const cur = () => btns.findIndex((b) => b.classList.contains("active"));
      item.onLeft = () => { const i = cur(); if (i > 0) btns[i - 1].click(); };
      item.onRight = () => { const i = cur(); if (i < btns.length - 1) btns[i + 1].click(); };
      item.onActivate = () => btns[(cur() + 1) % btns.length].click();
      return item;
    }
    const toggle = () => seg.querySelector<HTMLElement>(".ms-seg-btn:not(.active)")?.click();
    item.onLeft = toggle;
    item.onRight = toggle;
    item.onActivate = toggle;
    return item;
  }
  const step = (row as any).__msStep as ((d: number) => void) | undefined;
  item.onLeft = () => step?.(-1);
  item.onRight = () => step?.(+1);
  item.onActivate = () => {
    // パッドの A では数値の欄に入らない（合成キーでは数字を打てず、B で抜けるしかなくなる。§4.1）。
    // 値は ←/→（押しっぱなしで繰り返し）で変えられる。キーボードの Enter は今のまま欄へ入る。
    if (isPadInput()) return;
    const num = row.querySelector<HTMLInputElement>(".ms-number");
    if (!num) return;
    num.focus();
    try { num.select(); } catch { /* 非対応は無視 */ }
  };
  return item;
}

/**
 * タブの行（ZONE BATTLE の MATCH SETTINGS の ALL / MARGIN / PHASE・部屋一覧の種類の絞り込み）を 1 項目として扱う。
 * ←/→ で切替（ローカルの VS 設定のタブ行 rowToggle と同じ）。Enter は次のタブ（端で先頭）。
 */
function tabsRowItem(row: HTMLElement): FocusItem {
  const btns = () => Array.from(row.querySelectorAll<HTMLElement>(".opt-btn")).filter((b) => b.style.display !== "none");
  const cur = () => btns().findIndex((b) => b.classList.contains("active"));
  return {
    el: row,
    key: row.dataset.focusKey,
    type: "row",
    onLeft: () => { const i = cur(); if (i > 0) btns()[i - 1].click(); },
    onRight: () => { const b = btns(); const i = cur(); if (i < b.length - 1) b[i + 1].click(); },
    onActivate: () => { const b = btns(); b[(cur() + 1) % b.length]?.click(); },
  };
}

/** <select> の値を d だけ動かす（wrap: 端で先頭へ回す）。変わったら change を投げる。 */
function stepSelect(sel: HTMLSelectElement, d: number, wrap: boolean): void {
  const n = sel.options.length;
  if (n === 0) return;
  let i = sel.selectedIndex + d;
  if (wrap) i = ((i % n) + n) % n;
  else if (i < 0 || i >= n) return;
  if (i === sel.selectedIndex) return;
  sel.selectedIndex = i;
  sel.dispatchEvent(new Event("change", { bubbles: true }));
}

/**
 * <select> を ←/→ で選ぶ行にする（設計 §2）。合成キー（パッド）ではネイティブの選択が開かないため。
 * ←/→ で前後（端で止める）、Enter で次（端で先頭へ）。フォーカス枠は ◀ ▶ を含む .ol-select-row に出す。
 */
function selectRowItem(sel: HTMLSelectElement): FocusItem {
  return {
    el: sel.closest<HTMLElement>(".ol-select-row") ?? sel,
    key: sel.dataset.focusKey ?? (sel.id ? "select:" + sel.id : undefined),
    type: "row",
    onLeft: () => stepSelect(sel, -1, false),
    onRight: () => stepSelect(sel, +1, false),
    onActivate: () => stepSelect(sel, +1, true),
  };
}

/** ◀ <select> ▶ の行。◀ ▶ はマウスでも押せる（label の中に置いても select を開かないよう既定動作を止める）。 */
function selectRow(sel: HTMLSelectElement): HTMLElement {
  const arrow = (d: number) => (
    <span
      class="ol-select-arrow"
      aria-hidden="true"
      onmousedown={(e: MouseEvent) => e.preventDefault()}
      onclick={(e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); stepSelect(sel, d, false); }}
    >
      {d < 0 ? "◀" : "▶"}
    </span>
  );
  return (
    <div class="ol-select-row">
      {arrow(-1)}
      {sel}
      {arrow(+1)}
    </div>
  ) as HTMLElement;
}

function collectFocusable(root: HTMLElement): FocusItem[] {
  // .online-room はクリックで入室する div（buttonではない）なので明示的に含める。
  // .ms-row-editable・.ms-tabs-row は行ごと1項目（中のボタン/inputは個別に拾わない）。
  return Array.from(
    root.querySelectorAll<HTMLElement>("button, input, select, .online-room, .ms-row-editable, .ms-tabs-row, .ol-code-spinner"),
  )
    .filter((el) => !el.matches(":disabled"))
    .filter((el) => el.classList.contains("ms-row-editable") || el.classList.contains("ms-tabs-row")
      || !el.closest(".ms-row-editable, .ms-tabs-row"))
    .map((el) => (el.classList.contains("ms-tabs-row") ? tabsRowItem(el)
      : el.classList.contains("ms-row-editable") ? msRowItem(el)
      : el.tagName === "SELECT" ? selectRowItem(el as HTMLSelectElement) : toFocusItem(el)));
}

/** #online-top-container 配下、モーダルや`.btn-danger`(破壊的操作)を除いた中から
 * キャンセル/CLOSE相当のボタンだけをEscape対象として選ぶ。複数ボタンがある画面で
 * 誤って退出・辞退等を選ばないよう、ラベル一致か.btn-secondaryのみを対象にする
 * （単一ボタンの画面＝alert等は、そのボタン自体が実質的なCLOSEとみなして許可）。 */
function pickEscapeButton(root: HTMLElement): HTMLElement | null {
  const buttons = Array.from(root.querySelectorAll<HTMLElement>("button"))
    .filter((b) => !b.matches(":disabled") && b.offsetParent !== null);
  const safe = buttons.filter((b) => !b.classList.contains("btn-danger"));
  const byLabel = safe.find((b) => /^(キャンセル|cancel|close|閉じる)$/i.test((b.textContent || "").trim()));
  if (byLabel) return byLabel;
  const bySecondary = safe.find((b) => b.classList.contains("btn-secondary"));
  if (bySecondary) return bySecondary;
  if (safe.length === 1) return safe[0];
  return null;
}

function onlineTopContainerEl(): HTMLElement | null {
  return document.getElementById("online-top-container");
}

function onlineTopGetItems(): FocusItem[] {
  const container = onlineTopContainerEl();
  return container ? collectFocusable(container) : [];
}

/** connecting中/接続失敗/ロビー/ルーム詳細/RM確認のどれかを、既存の目印DOMだけで判定する。 */
function onlineTopEscapeTarget(): HTMLElement | null {
  const container = onlineTopContainerEl();
  if (!container) return null;
  // RM確認(辞退)は確認を挟まず即座に効くため、Escapeの対象にしない（意図的にnull）。
  if (container.querySelector("#ol-rm-confirm")) return null;
  // ルーム詳細: EscapeでLEAVE＝「ルーム退出の確認」ダイアログを開く。押しただけでは退出せず、
  // ダイアログで改めて確認するため、破壊的操作だがEscapeの対象にしてよい。
  const roomLeave = container.querySelector<HTMLElement>(".online-header .btn-danger");
  if (roomLeave) return roomLeave;
  if (container.querySelector(".ol-connect-error")) {
    // 接続失敗: Escape は上の「◀ BACK」（カードには「再試行」だけが残る）
    return pickEscapeButton(container.querySelector<HTMLElement>(".online-header") || container);
  }
  if (container.querySelector("#ol-connect-card")) {
    return pickEscapeButton(container.querySelector<HTMLElement>(".online-header") || container);
  }
  if (container.querySelector("#online-rooms-container")) {
    return pickEscapeButton(container.querySelector<HTMLElement>(".online-header") || container);
  }
  return null;
}

/** LB/RB のタブ切替（§4.6）のあと、少しの間だけ描き直し（ロビーの絞り込みは非同期）でも面倒を見る。 */
let shoulderPending: { rowKey: string; until: number } | null = null;

/**
 * タブを切り替えたあとのフォーカス: 今の項目が見えていればそのまま、消えた（別のタブの行だった・
 * 絞り込みで部屋が消えた）ならタブ行へ。
 */
function settleFocusAfterTabSwitch(prevKey: string | null | undefined, rowKey: string): void {
  const FN = focusNav();
  if (!FN || FN.getActivePageId() !== "online-top") return;
  const visible = onlineTopGetItems().filter((it) => it.el.isConnected && it.el.offsetParent !== null);
  if (prevKey != null) {
    FN.restoreFocus(visible.some((it) => it.key === prevKey) ? prevKey : rowKey);
    return;
  }
  const cur = onlineTopContainerEl()?.querySelector<HTMLElement>(".is-focused");
  if (cur && visible.some((it) => it.el === cur)) return;
  FN.restoreFocus(rowKey);
}

/** LB(-1)/RB(+1): 見えているタブ行（ロビーの種類の絞り込み・ZONE BATTLE の MATCH SETTINGS）の前後のタブを押す。 */
function onlineTopShoulder(dir: number): void {
  const container = onlineTopContainerEl();
  if (!container) return;
  const row = Array.from(container.querySelectorAll<HTMLElement>(".ms-tabs-row")).find((r) => r.offsetParent !== null);
  if (!row) return;
  const rowKey = row.dataset.focusKey;
  const prevKey = focusNav()?.currentFocusKey?.() ?? null;
  const item = tabsRowItem(row);
  (dir < 0 ? item.onLeft : item.onRight)?.();
  if (!rowKey) return;
  settleFocusAfterTabSwitch(prevKey, rowKey);
  shoulderPending = { rowKey, until: Date.now() + 2000 };
}

function ensureOnlineTopFocusPage(): void {
  const FN = focusNav();
  if (!FN || FN.__onlineTopRegistered) return;
  FN.__onlineTopRegistered = true;
  FN.register("online-top", {
    root: document.getElementById("online-top-page"),
    getItems: onlineTopGetItems,
    escapeAction: onlineTopEscapeTarget,
    onShoulder: onlineTopShoulder,
    // 最初のフォーカス: RM 確認パネルは「OK！対戦する」、ルームは READY / GAME START
    // （DOM 順のままだと「辞退する」「◀ LEAVE」から始まり、Enter で辞退・退出確認になる）
    initialIndex: (els: HTMLElement[]) => {
      const idx = els.findIndex((el) => el.matches("#ol-rm-ok, [data-focus-initial]"));
      return idx >= 0 ? idx : 0;
    },
  });
  FN.register("online-modal", {
    root: document.getElementById("online-modal-container"),
    rootActiveClass: "online-modal-active",
    getItems: () => {
      const container = document.getElementById("online-modal-container");
      return container ? collectFocusable(container) : [];
    },
    escapeAction: () => {
      const container = document.getElementById("online-modal-container");
      return container ? pickEscapeButton(container) : null;
    },
  });
}

/** レンダー関数の末尾で呼ぶ。モーダル表示中はここでは何もしない
 * （Modal.showModal/hideModal側でonline-modalへの切替を専任している）。
 * preserveKey指定時（ロビーの10秒自動更新）は同じ項目へフォーカスを復元し、
 * 未指定時は素直にactivateしてトップへ戻す（登場アニメ再生時などと揃える）。 */
function syncOnlineTopFocus(preserveKey?: string | null, opts?: { fresh?: boolean }): void {
  ensureOnlineTopFocusPage();
  const FN = focusNav();
  if (!FN) return;
  if (FN.getActivePageId() === "online-modal") return;
  // ロード画面の表示中は、キー操作をロード画面（キャンセル）に置いたままにする。
  // 裏で部屋の通知による描き直しが来ても online-top へ切り替えない（Enter で辞退・退出に
  // なる不具合の対策）。閉じたときは focus_nav.js 側が online-top へ戻す。
  if (isLoadingOverlayVisible()) return;
  if (FN.getActivePageId() === "online-top" && !opts?.fresh) {
    FN.restoreFocus(preserveKey ?? null);
    // LB/RB の直後の描き直し（ロビーの絞り込み）: 今の項目が消えていたらタブ行へ
    const pending = shoulderPending;
    if (pending) {
      shoulderPending = null;
      if (Date.now() < pending.until) settleFocusAfterTabSwitch(preserveKey, pending.rowKey);
    }
  } else {
    FN.activate("online-top");
  }
}

class Modal {
  /** 退場が終わったら中身を消す予約 */
  private static clearTimer = 0;

  static isOpen(): boolean {
    return !!document.getElementById("online-modal-container")?.classList.contains("online-modal-active");
  }

  static showModal(content: HTMLElement) {
    const modalContainer = document.getElementById("online-modal-container");
    if (!modalContainer) {
      throw new Error("Failed to find modal container element");
    }
    window.clearTimeout(Modal.clearTimer); // 退場の途中で開き直した
    modalContainer.replaceChildren(content);
    modalContainer.classList.add("online-modal-active");
    ensureOnlineTopFocusPage();
    focusNav()?.activate("online-modal");
    // 入力欄の Enter で、そのダイアログ（設定画面は欄のある区画）の主ボタンを押す。
    // 入力中は FocusNav がキーを見ないため、Enter では何も起きず Esc→↓→Enter が必要だった。
    content.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return; // IME 変換の確定は除く
      const input = e.target as HTMLElement | null;
      if (!input || input.tagName !== "INPUT") return;
      const type = (input as HTMLInputElement).type;
      if (type !== "text" && type !== "number") return;
      const scope = input.closest<HTMLElement>(".online-settings-section, .ol-dialog") ?? content;
      const primary = scope.querySelector<HTMLButtonElement>(".btn-primary:not(:disabled)");
      if (!primary) return;
      e.preventDefault();
      e.stopPropagation();
      input.blur();
      primary.click();
      // ダイアログが閉じずに残る（設定画面の SAVE 等）ときは、キー操作の枠を出し直す
      if (primary.isConnected) {
        const FN = focusNav();
        if (FN?.getActivePageId() === "online-modal") FN.restoreFocus(null);
      }
    });
    // 入力欄が 1 つだけのダイアログ（コードで参加など）は、開いた直後から打てるようにする
    // ただし最後の入力がパッドなら入らない（合成キーは欄に文字を入れられず、A が欄の Enter として
    // 主ボタンを押してしまう。部屋を作るダイアログが既定値のまま作成される不具合だった。§4.2）
    const inputs = content.querySelectorAll<HTMLInputElement>("input[type=text], input[type=number]");
    if (inputs.length === 1 && content.classList.contains("ol-dialog") && !isPadInput()) {
      const only = inputs[0];
      requestAnimationFrame(() => {
        if (!only.isConnected) return;
        only.focus();
        try { only.select(); } catch { /* 非対応は無視 */ }
      });
    }
  }

  static hideModal() {
    const modalContainer = document.getElementById("online-modal-container");
    if (!modalContainer) {
      throw new Error("Failed to find modal container element");
    }
    modalContainer.classList.remove("online-modal-active");
    // 退場の間は中身が残るので、押したボタンや入力欄のフォーカスを先に外す
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && modalContainer.contains(focused)) focused.blur();
    // モーダルは常にonline-topの上に開く前提。閉じたらフォーカスを元の画面へ返す
    // （モーダルの内容はこのあと消えるため、二度と参照できなくなる前に必ず戻す）。
    // ★ syncOnlineTopFocus() は使わない: その関数は「アクティブページが既に online-modal
    //   なら何もしない」ガードを持つ（＝他のrender関数がモーダル表示中に誤って呼んで
    //   フォーカスを奪わないための保護）。しかしここは online-modal から抜ける瞬間そのものなので
    //   ガードに毎回引っかかり、FocusNavが online-modal に固定されたまま二度と online-top へ
    //   戻らず、以降キー操作が一切効かなくなる不具合があった。ここでは直接 activate する。
    ensureOnlineTopFocusPage();
    focusNav()?.activate("online-top");
    // 退場（components/overlay-motion.css の 0.13 秒）が終わってから中身を消す
    window.clearTimeout(Modal.clearTimer);
    Modal.clearTimer = window.setTimeout(() => modalContainer.replaceChildren(), 200);
  }

  static async alert(
    message: string,
    title?: string,
    okMessage: string = "OK",
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      const modalContent = (
        <div
          class="ol-dialog"
          style={{
            padding: "20px",
            gap: "10px",
            minWidth: "300px",
          }}
        >
          {title && <h2>{title}</h2>}
          <breakableDiv body={message} />
          <div>
            <button
              class="btn btn-save"
              onclick={() => {
                Modal.hideModal();
                resolve();
              }}
            >
              {okMessage}
            </button>
          </div>
        </div>
      );
      Modal.showModal(modalContent);
    });
  }

  static async confirm(
    message: string,
    title?: string,
    okMessage: string = "OK",
    cancelMessage: string = "Cancel",
    danger: boolean = false,
  ): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const modalContent = (
        <div
          class="ol-dialog"
          style={{
            padding: "20px",
            gap: "10px",
            minWidth: "300px",
          }}
        >
          {title && <h2>{title}</h2>}
          <breakableDiv body={message} />
          <div
            style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}
          >
            <button
              class="btn btn-secondary"
              onclick={() => {
                Modal.hideModal();
                resolve(false);
              }}
            >
              {cancelMessage}
            </button>
            <button
              class={"btn " + (danger ? "btn-danger" : "btn-primary")}
              onclick={() => {
                Modal.hideModal();
                resolve(true);
              }}
            >
              {okMessage}
            </button>
          </div>
        </div>
      );
      Modal.showModal(modalContent);
    });
  }

  static async prompt(
    message: string,
    title?: string,
    defaultValue: string = "",
    okMessage: string = "OK",
    cancelMessage?: string,
  ): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      const modalContent = (
        <div
          class="ol-dialog"
          style={{
            padding: "20px",
            gap: "10px",
            minWidth: "300px",
          }}
        >
          {title && <h2>{title}</h2>}
          <breakableDiv body={message} />
          <input
            id="online-prompt-input"
            type="text"
            value={defaultValue}
            style={{
              padding: "8px",
              borderRadius: "4px",
              border: "1px solid #555",
              backgroundColor: "#222",
              color: "#fff",
            }}
          />
          <div
            style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}
          >
            {cancelMessage && (
              <button
                class="btn btn-secondary"
                onclick={() => {
                  Modal.hideModal();
                  resolve(null);
                }}
              >
                {cancelMessage}
              </button>
            )}
            <button
              class="btn btn-primary"
              onclick={() => {
                const input = document.getElementById(
                  "online-prompt-input",
                ) as HTMLInputElement | null;
                if (!input) {
                  alert("Failed to find prompt input element.");
                  return;
                } else {
                  Modal.hideModal();
                  resolve(input.value);
                }
              }}
            >
              {okMessage}
            </button>
          </div>
        </div>
      );
      Modal.showModal(modalContent);
    });
  }

  /**
   * 数字の桁スピナーで入力するダイアログ（ロードマップ D §3。パッドから開いた JOIN BY CODE）。
   * PRACTICE の目標値スピナー（practice.js）と同じ操作: ←/→ で桁移動、↑/↓ でその桁を 0〜9 で回す
   * （パッドは FocusNav の DAS/ARR で繰り返す）、数字キーはその桁に入れて次の桁へ（最後の桁は上書き）、
   * Enter（A）で決定、Escape（B）で取消。開いている間は FocusNav.suspended でキーを奪う。
   * 決定で digits を連ねた文字列、取消で null。
   */
  static async codeSpinner(
    message: string,
    title: string,
    digits: number,
    okMessage: string = "OK",
    cancelMessage: string = "Cancel",
  ): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      const values = new Array<number>(digits).fill(0);
      let pos = 0;
      const boxes = values.map((_, i) => (
        <span class="ol-code-digit" onclick={() => { pos = i; render(); }}>0</span>
      ) as HTMLElement);
      const render = () => {
        boxes.forEach((b, i) => {
          b.textContent = String(values[i]);
          b.classList.toggle("is-active", i === pos);
        });
      };
      let done = false;
      const finish = (result: string | null) => {
        if (done) return;
        done = true;
        cleanup();
        Modal.hideModal();
        resolve(result);
      };
      const onKey = (e: KeyboardEvent) => {
        // 別のダイアログに置き換わった・ページを離れたときは、キーを奪うのをやめるだけ
        if (!modalContent.isConnected || !Modal.isOpen()) { cleanup(); return; }
        let handled = true;
        if (e.key === "Enter") { if (!e.repeat) finish(values.join("")); }
        else if (e.key === "Escape") finish(null);
        else if (e.key === "ArrowLeft") { pos = Math.max(0, pos - 1); render(); }
        else if (e.key === "ArrowRight") { pos = Math.min(digits - 1, pos + 1); render(); }
        else if (e.key === "ArrowUp") { values[pos] = (values[pos] + 1) % 10; render(); }
        else if (e.key === "ArrowDown") { values[pos] = (values[pos] + 9) % 10; render(); }
        else if (e.key.length === 1 && e.key >= "0" && e.key <= "9") {
          values[pos] = Number(e.key);
          pos = Math.min(digits - 1, pos + 1);
          render();
        } else handled = false;
        if (handled) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      };
      const cleanup = () => {
        document.removeEventListener("keydown", onKey, true);
        const FN = focusNav();
        if (FN) FN.suspended = false;
      };
      const modalContent = (
        <div
          class="ol-dialog"
          style={{
            padding: "20px",
            gap: "10px",
            minWidth: "300px",
          }}
        >
          <h2>{title}</h2>
          <breakableDiv body={message} />
          <div class="ol-code-spinner">{boxes}</div>
          <div class="ol-code-hint">←/→ 桁　↑/↓ 数字　A 決定　B キャンセル</div>
          <div
            style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}
          >
            <button class="btn btn-secondary" onclick={() => finish(null)}>
              {cancelMessage}
            </button>
            <button class="btn btn-primary" onclick={() => finish(values.join(""))}>
              {okMessage}
            </button>
          </div>
        </div>
      ) as HTMLElement;
      render();
      Modal.showModal(modalContent);
      const FN = focusNav();
      if (FN) FN.suspended = true;
      document.addEventListener("keydown", onKey, true);
    });
  }
}

/**
 * ルールアイコンを <img> ではなく背景画像の <span> として描画する。
 * RoomInfoNotification 受信のたびに画面を作り直すと <img> は要素ごと再生成され、
 * キャッシュ済みでも再デコードで「ちらつき」が出る。背景画像なら即描画されちらつかない。
 */
function gameIcon(game: Games, size: number) {
  return (
    <span
      style={{
        display: "inline-block",
        width: `${size}px`,
        height: `${size}px`,
        backgroundImage: `url(${Games.toIcon(game)})`,
        backgroundSize: "contain",
        backgroundRepeat: "no-repeat",
        backgroundPosition: "center",
        verticalAlign: "middle",
        flexShrink: "0",
      }}
    />
  );
}

const isSecureProtocol = location.protocol === "https:";

class OnlineMode {
  private readonly logger = new Logger("ONLINE:Loader");
  private userName: string = "さすらいの研究者";
  private connection: GameConnection | null = null;

  private _state: OnlineModeState = OnlineModeState.Disconnected;
  public get state(): OnlineModeState {
    return this._state;
  }
  public set state(value: OnlineModeState) {
    if (
      this._state === OnlineModeState.InRoom &&
      value !== OnlineModeState.InRoom
    ) {
      if (this.roomEventHandlerId) {
        this.connection!.removeReaderFunction(this.roomEventHandlerId);
        this.roomEventHandlerId = null;
      }
      if (this.matchSettingHandlerId) {
        this.connection!.removeReaderFunction(this.matchSettingHandlerId);
        this.matchSettingHandlerId = null;
      }
      if (this.gameController) {
        this.gameController.cleanup();
        this.gameController = null;
      }
      this.connection?.stopPingReporting();
      this.isRandomMatchRoom = false;
      this.clearRmConfirm();
      hideLoadingOverlay(true);
    }
    if (value !== OnlineModeState.RoomList) {
      this.stopRoomListAutoRefresh();
    }
    this._state = value;
  }

  public currentRoom: Omit<UpdateRoomRequest, "id"> | null = null;
  public roomEventHandlerId: Uuid | null = null;
  /** オーナーの対戦設定変更をメンバーへ通知するための購読ID */
  private matchSettingHandlerId: Uuid | null = null;
  private gameController: OnlineGameController | null = null;
  private roomListRefreshId: number | null = null;
  /** ルーム画面の「ping以外の状態」シグネチャ。pingだけの更新で全再構築しないための差分判定用 */
  private lastRoomSig: string | null = null;
  /** 直近のRoomInfoNotification（ownerId判定用。UpdateMatchSettingNotificationには
   *  ownerIdが含まれないため、通知が届いた時点の「自分がオーナーか」をここから引く）。 */
  private lastRoomInfo: RoomInfoNotification | null = null;
  /** ランダムマッチで入室したルームは両者の確認(OK)を経てオーナーがSTART */
  private isRandomMatchRoom = false;
  /** ランダムマッチ確認: 自分がOKを押したか（非オーナー=READY送信、オーナー=開始許可） */
  private rmConfirmed = false;
  /** ランダムマッチ確認: startMatch送信済み or StartMatchNotification受信済み */
  private rmStarting = false;
  /**
   * 確認パネルの無表示タイムアウト（安全網）。ユーザーに急かす表示はしないが、
   * 相手がタブを閉じた等で応答が返らない場合に片側が永久に固まらないよう、
   * 一定時間で自動的に再マッチングへ倒す。
   */
  private rmConfirmTimer: ReturnType<typeof setTimeout> | null = null;
  /** 確認パネル用の StartMatchNotification リスナーID */
  private rmStartNotifId: Uuid | null = null;
  /** 最後に受け取ったランダムマッチルームの情報（OK押下時の開始条件判定用） */
  private rmLatestRoom: RoomInfoNotification | null = null;
  /** 辞退・再キューの退出処理中（遅延通知による確認パネルの再描画・二重requeueを防ぐ） */
  private rmLeaving = false;
  /** 確認の無表示安全網タイムアウト（相手の応答が無いまま固まらないようにするだけで、UIには出さない） */
  private static readonly RM_CONFIRM_TIMEOUT_MS = 60000;

  /** 最後に選択したルール（TET/PUYO）を記憶・取得する */
  private getPreferredRule(): Games {
    const v = localStorage.getItem("tetlaboPreferredRule");
    return v === "puyo" ? "puyo" : "tet";
  }
  private setPreferredRule(rule: Games): void {
    localStorage.setItem("tetlaboPreferredRule", rule);
  }

  private stopRoomListAutoRefresh(): void {
    if (this.roomListRefreshId !== null) {
      clearInterval(this.roomListRefreshId);
      this.roomListRefreshId = null;
    }
  }

  /**
   * 対戦画面以外の online ページ（ロビー一覧・ルーム・ランダムマッチ確認）に入るたびに呼ぶ。
   * ★ online系ページは switchPage() を通らず .page の active を直接操作するため、
   *   BGM のページ連動（navigation.js の switchPage 内）が一切効かず、対戦後も
   *   online_bgm が鳴り続けていた。backToMainMenu() だけが switchPage を呼ぶため
   *   「メインメニューまで戻ると直る」という報告と一致する。
   *   crossfadeTo は isCurrent を見て冪等なので毎回呼んでよい。
   * ★ 2026-09-14: ロビー専用BGM(online_lobby_bgm＝online_1.ogg)に変更。対戦中は
   *   online_bgm(vs_1.ogg)のまま（変更なし）。対戦開始時のフェードは
   *   OnlineGameController.startBattle() 側（online_game.ts）が個別に行う。
   */
  private applyLobbyBgm(): void {
    // メインメニューからの切替（startLobbyBgmFromMenu）でフェードアウト待ちの間は、
    // クロスフェードで割り込まない（フェードインなしで鳴らす仕様のため）
    if (this.lobbyBgmPending) return;
    (window as any).BgmManager?.crossfadeTo("online_lobby_bgm");
  }

  private lobbyBgmPending = false;
  /** キー操作（←/→）での設定変更をまとめて送るタイマー。行ごとに持つ（報告書 7） */
  private msStepTimers = new Map<string, number>();
  /**
   * 送ったがまだルームの通知に反映されていない設定。次に送るときの土台に重ねる。
   * 描いたときの設定だけを土台にすると、返事の前に 2 つ目を送ったとき 1 つ目が古い値で
   * 上書きされていた（報告書 7）。
   */
  private msSentPatch: Record<string, unknown> = {};
  /** ZONE BATTLE の部屋の MATCH SETTINGS で開いているタブ・PHASE の小タブ（描き直しをまたいで残す。送らない） */
  private zoneSettingsView: ZoneSettingsView = { tab: "all", phase: 1 };
  /** 部屋一覧の種類の絞り込み（設計 §13 Q6） */
  private roomListFilter: "all" | BattleKind = "all";
  private msInflight = 0;
  /** 前回描いた MATCH SETTINGS の内容（設定＋ホストか）。同じなら作り直さない */
  private lastMsSig: string | null = null;

  /**
   * ルーム画面を描き直すとき、MATCH SETTINGS（.ol-ms-section）だけ元の要素を残し、
   * それ以外を新しい内容に差し替える。元の要素は一度も DOM から外さないので、
   * フォーカス・数値入力・スライダーのドラッグが続く。構造が想定と違えば false（呼び出し側で全差し替え）。
   */
  private patchRoomKeepingMsSection(container: HTMLElement, tree: Node): boolean {
    const oldSection = container.querySelector<HTMLElement>(".ol-room-main > .ol-ms-section");
    const oldMain = oldSection?.parentElement;
    const oldHeader = container.querySelector(":scope > .online-header");
    if (!oldSection || !oldMain || !oldHeader) return false;
    const tmp = document.createElement("div");
    tmp.append(tree);
    const newMain = tmp.querySelector(".ol-room-main");
    const newSection = newMain?.querySelector(":scope > .ol-ms-section");
    const newHeader = tmp.querySelector(":scope > .online-header");
    if (!newMain || !newSection || !newHeader) return false;
    newSection.remove();
    oldHeader.replaceWith(newHeader);
    for (const n of Array.from(oldMain.childNodes)) if (n !== oldSection) n.remove();
    for (const n of Array.from(newMain.childNodes)) oldMain.insertBefore(n, oldSection);
    return true;
  }
  private static readonly MENU_TO_LOBBY_FADE_MS = 1000;

  /**
   * メインメニュー → ONLINE の接続UI表示と同時に呼ぶ。流れているBGM(menu_bgm)を
   * フェードアウトし、音量が0になった時点でロビーBGMをフェードインなしで鳴らす。
   * 接続の成否・接続中かどうかに関係なく鳴らす（ONLINEページに居る限り）。
   */
  private startLobbyBgmFromMenu(): void {
    const bgm = (window as any).BgmManager;
    if (!bgm || this.lobbyBgmPending || bgm.isCurrent?.("online_lobby_bgm")) return;
    this.lobbyBgmPending = true;
    bgm.stop(false, OnlineMode.MENU_TO_LOBBY_FADE_MS, () => {
      this.lobbyBgmPending = false;
      // フェード中にメインメニューへ戻っていたら鳴らさない
      if (!document.getElementById("online-top-page")?.classList.contains("active")) return;
      bgm.play("online_lobby_bgm");
    });
  }

  /**
   * 対戦開始を承認したあとのロード画面。素材を読み終えてから解決する。
   *
   * ★ ここで待ってから READY / startMatch を送ることで、サーバー側の
   *   「オーナー以外の全員 READY で開始」判定がそのまま「全員のロードが終わるまで
   *   対戦が始まらない」として機能する（プロトコル・サーバーとも無改造）。
   *   ロード画面は StartMatchNotification 受信時に OnlineGameController が閉じる。
   */
  private async preloadForMatch(roomData: RoomInfoNotification): Promise<void> {
    const rules = roomData.players.map(([, , rule]) =>
      rule === "puyo" ? ("puyo" as const) : ("tet" as const),
    );
    this.updateLoadingPlayers(roomData);
    await runBattlePreload({ rules: [...new Set(rules)] });
    this.updateLoadingPlayers(roomData);
  }

  /** ロード画面の「各プレイヤーの準備状況」を RoomInfoNotification から更新する */
  private updateLoadingPlayers(roomData: RoomInfoNotification): void {
    const readySet = new Set(roomData.readyPlayers ?? []);
    setLoadingPlayers(
      roomData.players.map(([id, name]) => ({
        name,
        // オーナーは READY を持たない（開始操作が READY 相当）ので、開始通知まで準備中扱い
        ready: readySet.has(id),
      })),
    );
  }

  /** success:false 応答をトーストで通知する共通ヘルパー */
  private notifyIfFailed(
    res: { success: boolean; message?: string },
    action: string,
  ): void {
    if (!res.success) {
      showToast(
        "ONLINE",
        `${action}に失敗しました: ${res.message ?? "不明なエラー"}`,
        ToastColor["Error"],
      );
    }
  }

  constructor() {
    this.userName = this.getUserName();
    this.logger.log("OnlineMode instance created. (Not online connected yet)");
  }

  private backToMainMenu() {
    try {
      if (this.connection) {
        this.connection.close();
        this.connection = null;
      }
    } catch (e) { }
    this.state = OnlineModeState.Disconnected;
    // フェード途中で戻った場合、switchPage の crossfadeTo('menu_bgm') がフェードを打ち切り
    // onDone が呼ばれないため、ここで待ち状態を解除する（次回入場時に鳴らなくなるのを防ぐ）
    this.lobbyBgmPending = false;

    /// TODO: onlineの部分だけmodule化しているため，その他のファイルの関数を直で呼び出せない．
    /// 将来的にはすべてのファイルをモジュール化して、必要な関数をインポートして呼び出せるようにするべき．
    if ("switchPage" in window && typeof window.switchPage === "function") {
      window.switchPage("main-menu");
    } else {
      // フォールバック処理
      location.reload();
    }
  }

  /**
   * ユーザー名をローカルストレージから取得する。存在しない場合はnullを返す。
   * @returns {string | null} ユーザー名またはnull
   */
  private getUserNameNullable(): string | null {
    return localStorage.getItem("tetlaboUserName");
  }

  private getUserName(): string {
    // ★A(設計 v2.2.2 §7.2): ログイン中はDiscordの表示名を使う（自由入力名は無視）。
    // サーバー側でも強制上書きされるが、こちらは接続前のローカル表示(プロンプト回避含む)のため。
    const accountName = (window as any).Account?.me?.name;
    if (accountName) return accountName;
    const storedName = this.getUserNameNullable();
    if (storedName) {
      return storedName;
    }
    // 初回は init() の ensureUserName()（TETLABO のダイアログ）で保存済みになる。
    // ここまで来るのは保存前に呼ばれた場合だけなので、仮の名前を返す。
    return "さすらいの研究者";
  }

  /**
   * 初回入場時にユーザー名を TETLABO のダイアログで尋ねて保存する（OS の prompt は使わない）。
   * ログイン中（Discord の表示名を使う）・保存済みなら何もしない。
   */
  private async ensureUserName(): Promise<void> {
    if ((window as any).Account?.me?.name) return;
    if (this.getUserNameNullable()) return;
    const dialog = (window as any).TetDialog;
    let name: string | null = null;
    if (dialog?.choose) {
      const res = await dialog.choose({
        title: "USER NAME",
        message: "ONLINE で表示する名前を入力してください（1〜16文字・あとで設定から変更できます）。",
        input: { value: "さすらいの研究者", maxLength: 16, placeholder: "さすらいの研究者" },
        buttons: [{ label: "OK", value: "ok", kind: "primary" }],
        initial: "ok",
      });
      name = (res && typeof res === "object" ? res.text : null) ?? null;
    }
    name = (name ?? "").trim();
    if (!name) name = "Player";
    localStorage.setItem("tetlaboUserName", name);
    this.userName = name;
  }

  /**
   * 現在参加中のルームのページ
   * 可能なら，RoomInfoNotificationを受け取るたびにうまいこと更新する
   * @param roomData
   */
  private async roomDetailsPage(roomData: RoomInfoNotification) {
    // ルームに居ないときの通知では描画しない（遅延通知でルーム一覧の上に被さるのを防ぐ）
    if (this.state !== OnlineModeState.InRoom) return;

    // 同じルームに他プレイヤーが新しく入ってきたら入室SE（退室は鳴らさない）。
    // 入室直後の初回通知は lastRoomInfo=null（joinRoom でリセット）なので鳴らない。
    const prevRoom = this.lastRoomInfo;
    if (
      prevRoom &&
      prevRoom.roomId === roomData.roomId &&
      !this.isRandomMatchRoom &&
      roomData.players.some(
        ([id]) => id !== this.connection?.userId && !prevRoom.players.some(([pid]) => pid === id),
      )
    ) {
      (window as any).SeManager?.play("online_player_join");
    }

    this.lastRoomInfo = roomData;
    this.currentRoom = {
      roomId: roomData.roomId,
      roomName: roomData.roomName,
      maxPlayers: roomData.maxPlayers,
      tags: roomData.tags,
      isPublic: roomData.isPublic ?? false,
    };

    // Initialize game controller once per room session
    const myUserId = this.connection!.userId!;
    if (!this.gameController) {
      this.gameController = new OnlineGameController(
        this.connection!,
        roomData,
        myUserId,
      );
      this.gameController.listenForStart({
        onRoom: () => {
          // Come back to room page after match
          if (this.connection && this.gameController) {
            this.gameController = null;
            this.state = OnlineModeState.InRoom;
            this.joinRoom(roomData.roomId, false);
          }
        },
        onLeave: async () => {
          // Leave room
          if (this.connection) {
            try {
              await this.connection.leaveRoom({ roomId: roomData.roomId });
            } catch { }
            this.currentRoom = null;
            this.gameController = null;
            this.onlineTopPage();
          }
        },
        // S4: 切断の安全網（相手/自分どちらの復帰も間に合わなかった場合）が発火したときの強制終了。
        onForceLeave: async (message: string) => {
          await Modal.alert(message, "対戦終了");
          if (this.connection) {
            try {
              await this.connection.leaveRoom({ roomId: roomData.roomId });
            } catch { }
          }
          this.currentRoom = null;
          this.gameController = null;
          this.onlineTopPage();
        },
        isRandomMatch: this.isRandomMatchRoom,
      });
    } else {
      this.gameController.updateRoomInfo(roomData);
    }

    // ロード画面表示中は「相手の準備状況」だけ更新する（READY = ロード完了）
    if (isLoadingOverlayVisible()) this.updateLoadingPlayers(roomData);

    // ★ 対戦画面（カウントダウン〜リザルト〜遷移）が出ている間は、ルーム通知で
    //   ロビー/ランダムマッチ確認パネルを描き直さない。
    //   これが無いと、対戦後に相手が退出した通知で確認パネルが再生成され、
    //   players.length < 2 を検知して自動再マッチング（「マッチング中…」）へ飛んでしまう。
    //   対戦後の遷移は必ずリザルト画面のボタン（RETRY / ROOM / LEAVE）起点にする。
    if (this.gameController.isBattleActive) return;
    // 対戦中でないルーム通知（入室直後・RETRY後の戻り等）はロビーBGMへ戻す。
    this.applyLobbyBgm();

    const isOwner = roomData.ownerId === myUserId;
    // 部屋の種類（作った後は変わらない）。ZONE BATTLE は全員テト・部屋設定も ZONE BATTLE 用（設計 §3・§4）
    const isZone = parseBattleKind(roomData.battle) === "zone";
    const msServer: Record<string, unknown> = isZone
      ? { ...parseZoneMatchSetting(roomData.matchSetting) }
      : { ...parseMatchSetting(roomData.matchSetting) };
    // 送った設定が通知に反映されたら控えから外す。送信中が無ければ通知の値が正なので全部捨てる
    if (this.msInflight === 0) this.msSentPatch = {};
    else {
      for (const k of Object.keys(this.msSentPatch)) {
        if (JSON.stringify(msServer[k]) === JSON.stringify(this.msSentPatch[k])) delete this.msSentPatch[k];
      }
    }
    // 表示も送信中の変更を重ねた値にする（返事の途中の通知で一瞬元に戻って見えないように）
    const msAny = { ...msServer, ...this.msSentPatch };
    const ms = msAny as unknown as OnlineMatchSetting;
    const zs = msAny as unknown as OnlineZoneMatchSetting;
    const readySet = new Set(roomData.readyPlayers ?? []);
    const pingMap = new Map<Uuid, number>(roomData.pings ?? []);
    const accountMap = accountMapFromRoom(roomData);
    const nonOwners = roomData.players.filter(
      ([id]) => id !== roomData.ownerId,
    );
    const allReady = nonOwners.every(([id]) => readySet.has(id));
    const iAmReady = readySet.has(myUserId);

    // ★ 非オーナーとしてREADY待ち中（ロード画面表示中）に、オーナーが退出して自分に
    //   オーナー権限が委譲されると、StartMatchNotificationが二度と来ずロード画面が
    //   永久に残り進行不能になる（ユーザー報告で発覚）。「READY済み(iAmReady) かつ
    //   今の通知で自分がオーナーになっている」を検知したら自動で閉じる。
    if (!this.isRandomMatchRoom && isLoadingOverlayVisible() && isOwner && iAmReady) {
      hideLoadingOverlay(true);
      this.connection!.setReady({ roomId: roomData.roomId, ready: false }).catch(() => { });
      showToast("ONLINE", "オーナーが退出したため待機を中止しました", ToastColor["Info"]);
    }

    // ── ランダムマッチ: ルーム設定画面は一切出さず「両者確認パネル」を表示する ──
    //    （ROOMボタンや一覧戻りで「謎のランダム用ルーム設定画面」が露出するのを防ぐ）
    //    gameController の初期化は上で完了済み。両者がOKを押すまで対戦は始まらない:
    //    非オーナーのOK=READY送信、オーナーのOK=開始許可。両方揃った時点でSTART。
    if (this.isRandomMatchRoom) {
      this.rmLatestRoom = roomData;
      this.renderRandomMatchConfirm(roomData, isOwner);
      this.tryRmStart();
      return;
    }

    // ── ping 以外の状態が変わっていなければ DOM を作り直さず ping 表示だけ更新する ──
    // pingReport(5秒毎)で RoomInfoNotification が頻繁に来るため、毎回全再構築すると
    // アイコンのちらつきや入力・スクロール状態のリセットが起きる。差分でそれを防ぐ。
    const sig = JSON.stringify({
      battle: roomData.battle,
      players: roomData.players,
      owner: roomData.ownerId,
      ready: [...readySet].sort(),
      setting: roomData.matchSetting,
      tags: roomData.tags,
      name: roomData.roomName,
      code: roomData.code,
      max: roomData.maxPlayers,
      pub: roomData.isPublic ?? false,
    });
    const alreadyRendered = !!document.querySelector(".ms-grid");
    if (alreadyRendered && sig === this.lastRoomSig) {
      for (const [id, msVal] of pingMap) {
        const el = document.getElementById(`ol-ping-${id}`);
        if (el) el.textContent = `📶${msVal}ms`;
      }
      return; // 全再構築をスキップ
    }
    this.lastRoomSig = sig;
    // （ランダムマッチの自動READY/STARTは上の早期returnブロックで処理済み）

    /** マッチ設定の部分更新を送信する（失敗時はトースト） */
    const sendSetting = (patch: Record<string, unknown>) => {
      Object.assign(this.msSentPatch, patch);
      this.msInflight++;
      this.connection!.updateMatchSetting({
        roomId: roomData.roomId,
        setting: JSON.stringify({ ...msAny, ...this.msSentPatch }),
      }).then((r) => {
        if (!r.success) {
          for (const k of Object.keys(patch)) delete this.msSentPatch[k];
        }
        this.notifyIfFailed(r, "設定変更");
      }).catch(() => {
        for (const k of Object.keys(patch)) delete this.msSentPatch[k];
      }).finally(() => {
        this.msInflight = Math.max(0, this.msInflight - 1);
      });
    };

    /** ON/OFF トグル設定行（横並びセグメント） */
    const toggleRow = (
      label: string,
      key: keyof OnlineMatchSetting,
      value: boolean,
    ) => (
      <div
        class={"ms-row" + (isOwner ? " ms-row-editable" : "")}
        data-focus-key={"ms:" + String(key)}
      >
        <span class="ms-label">{label}</span>
        {isOwner ? (
          <div class="ms-segment">
            {[true, false].map((v) => (
              <button
                class={"ms-seg-btn" + (value === v ? " active" : "")}
                onclick={(e) => {
                  // 返事で描き直されるまでの間も見た目を合わせる（続けて押したとき、
                  // まだ active でない側を正しく選べるように）
                  const btn = e.currentTarget as HTMLElement;
                  btn.parentElement?.querySelectorAll(".ms-seg-btn").forEach((b) => {
                    b.classList.toggle("active", b === btn);
                  });
                  sendSetting({ [key]: v } as Partial<OnlineMatchSetting>);
                }}
              >
                {v ? "ON" : "OFF"}
              </button>
            ))}
          </div>
        ) : (
          <span class="ms-readonly">{value ? "ON" : "OFF"}</span>
        )}
      </div>
    );

    /** スライダー + カスタム数値入力の設定行 */
    const sliderRow = (
      label: string,
      key: keyof OnlineMatchSetting,
      value: number,
      min: number,
      max: number,
      step: number,
      unit: string,
      /** 値で単位の表示を変える（MARGIN TIME の 0 = INSTANT。ローカルの VS 設定と同じ表示） */
      unitOf?: (v: number) => string,
      /** 使わない行を薄くする（MARGIN OFF のときの MARGIN TIME。ローカルの is-inert と同じ。操作はできる） */
      inert = false,
    ) => {
      const u = (v: number) => (unitOf ? unitOf(v) : unit);
      const syncUnit = (rowEl: Element | null | undefined, v: number) => {
        const el = rowEl?.querySelector<HTMLElement>(".ms-unit");
        if (el) el.textContent = u(v);
      };
      let lastCommitted = value;
      const commit = (raw: string) => {
        let n = Number(raw);
        if (!Number.isFinite(n)) return;
        n = Math.max(min, Math.min(max, n));
        if (step >= 1) n = Math.round(n);
        else n = Math.round(n / step) * step;
        // Enter確定の直後に blur の change でも呼ばれるため、同じ値の再送はしない
        if (n === lastCommitted) return;
        lastCommitted = n;
        sendSetting({ [key]: n } as Partial<OnlineMatchSetting>);
      };
      const row = (
        <div
          class={"ms-row ms-row-slider" + (isOwner ? " ms-row-editable" : "") + (inert ? " is-inert" : "")}
          data-focus-key={"ms:" + String(key)}
        >
          <span class="ms-label">{label}</span>
          {isOwner ? (
            <div class="ms-slider-wrap">
              <input
                class="ms-slider"
                type="range"
                min={min}
                max={max}
                step={step}
                value={value}
                oninput={(e) => {
                  const num = (e.target as HTMLElement).parentElement?.querySelector<HTMLInputElement>(".ms-number");
                  if (num) num.value = (e.target as HTMLInputElement).value;
                  syncUnit((e.target as HTMLElement).parentElement, Number((e.target as HTMLInputElement).value));
                }}
                onchange={(e) => commit((e.target as HTMLInputElement).value)}
              />
              <input
                class="ms-number"
                type="number"
                min={min}
                max={max}
                step={step}
                value={value}
                onchange={(e) => commit((e.target as HTMLInputElement).value)}
                onkeydown={(e) => {
                  // 直接入力中の Enter で確定（blur で change が発火）し、行フォーカスへ戻る
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commit((e.target as HTMLInputElement).value);
                    (e.target as HTMLInputElement).blur();
                    focusNav()?.restoreFocus("ms:" + String(key));
                  }
                }}
              />
              <span class={"ms-unit" + (unitOf ? " ms-unit-wide" : "")}>{u(value)}</span>
            </div>
          ) : (
            <span class="ms-readonly">
              {unitOf && u(value) !== unit ? u(value) : `${value}${unit}`}
            </span>
          )}
        </div>
      ) as HTMLElement;
      // キー操作（←/→）での1ステップ変更。見た目は即時更新し、送信は連打をまとめて1回にする
      // （1押しごとに送るとサーバー応答の再描画と競合して値が戻ることがあるため）。
      (row as any).__msStep = (dir: number) => {
        const slider = row.querySelector<HTMLInputElement>(".ms-slider");
        const num = row.querySelector<HTMLInputElement>(".ms-number");
        if (!slider) return;
        let n = Number(slider.value) + dir * step;
        n = Math.max(min, Math.min(max, n));
        n = step >= 1 ? Math.round(n) : Math.round(n / step) * step;
        const text = step >= 1 ? String(n) : String(Number(n.toFixed(4)));
        slider.value = text;
        if (num) num.value = text;
        syncUnit(row, n);
        const timerKey = String(key);
        const prevTimer = this.msStepTimers.get(timerKey);
        if (prevTimer !== undefined) clearTimeout(prevTimer);
        this.msStepTimers.set(timerKey, window.setTimeout(() => {
          this.msStepTimers.delete(timerKey);
          commit(text);
        }, 250));
      };
      return row;
    };

    const onlineTopContainer = document.getElementById(
      "online-top-container",
    ) as HTMLDivElement | null;
    if (!onlineTopContainer) {
      throw new Error("Failed to find online top container element");
    }
    // 設定変更の通知で作り直しても、同じ行（設定/タグ等）へフォーカスを戻す
    const focusKeyBeforeRebuild = alreadyRendered ? focusNav()?.currentFocusKey?.() ?? null : null;
    // MATCH SETTINGS の部分を作り直してよいか（報告書 16）。設定と自分がホストかが前回と
    // 同じなら、元の要素を DOM に付けたまま残す。ほかの人の READY・入退室のたびに丸ごと
    // 作り直すと、ホストのスライダー操作・数値入力が途切れて値が戻っていた。
    const msSig = JSON.stringify({ ms: msAny, isOwner, isZone });
    const keepMsSection = alreadyRendered && msSig === this.lastMsSig;
    this.lastMsSig = msSig;
    const roomTree = (
      <>
        <div class="online-header">
          <button
            class="btn btn-danger"
            onclick={async () => {
              const isOnlyPlayer = roomData.players.length === 1;

              const confirmLeave = await Modal.confirm(
                isOnlyPlayer
                  ? "ルームから退出しますか？\n退出するとこのルームは解散されます。"
                  : isOwner
                    ? "ルームから退出しますか？\nルームのオーナーは別のプレイヤーになります。"
                    : "ルームから退出しますか？",
                "ルーム退出の確認",
                "退出",
                "キャンセル",
                true,
              );
              if (confirmLeave) {
                await this.connection!.leaveRoom({ roomId: roomData.roomId });
                this.currentRoom = null;
                showToast(
                  "ONLINE",
                  "ルームから退出しました。",
                  ToastColor["Info"],
                );
                this.onlineTopPage();
              } else {
                this.logger.info("User canceled leaving the room.");
              }
            }}
          >
            ◀ LEAVE
          </button>
          <h1>🌐 ONLINE</h1>
          <button
            class="btn btn-settings"
            onclick={this.settingsModal.bind(this)}
          >
            ⚙ SETTINGS
          </button>
        </div>
        <div class="online-top-content">
          <div class="width-full ol-room-main">
            <div class="flex width-full flex-row space-between">
              <h2>
                <>{roomData.roomName}</>
                &nbsp;
                <>{!(roomData.isPublic ?? false) ? "🔒" : "🌍"}</>
                {isZone && <span class="ol-battle-badge ol-battle-zone">ZONE BATTLE</span>}
              </h2>
              <div
                style={{ display: "flex", alignItems: "center", gap: "12px" }}
              >
                {isOwner && (
                  <button
                    class={
                      "online-room-tag" +
                      (!(roomData.isPublic ?? false)
                        ? " online-room-tag-enabled"
                        : "")
                    }
                    style={{ fontSize: "11px" }}
                    onclick={() => {
                      this.connection!.updateRoom({
                        roomId: roomData.roomId,
                        roomName: roomData.roomName,
                        maxPlayers: roomData.maxPlayers,
                        tags: roomData.tags,
                        isPublic: !(roomData.isPublic ?? false),
                      }).then((r) => this.notifyIfFailed(r, "公開設定変更"));
                    }}
                  >
                    {(roomData.isPublic ?? false)
                      ? "🌍 PUBLIC → 🔒 PRIVATE"
                      : "🔒 PRIVATE → 🌍 PUBLIC"}
                  </button>
                )}
                <div>
                  👤 {roomData.players.length} / {roomData.maxPlayers}
                </div>
              </div>
            </div>

            {roomData.code && (
              <div class="online-code-row">
                <span class="online-code-label">CODE</span>
                <button
                  class="online-code-value"
                  title="クリックでコピー"
                  onclick={() => {
                    navigator.clipboard
                      ?.writeText(roomData.code)
                      .then(() => {
                        showToast(
                          "ONLINE",
                          `ルームコード ${roomData.code} をコピーしました。`,
                          ToastColor["Success"],
                        );
                      })
                      .catch(() => {
                        showToast(
                          "ONLINE",
                          "コピーに失敗しました。",
                          ToastColor["Error"],
                        );
                      });
                  }}
                >
                  {roomData.code}
                </button>
              </div>
            )}

            <div>
              🏷️{" "}
              <>
                {AllTags.map((tag) => {
                  const TagEl = isOwner ? "button" : "span";
                  return (
                  <TagEl
                    data-focus-key={"tag:" + String(tag)}
                    onclick={() => {
                      if (isOwner) {
                        const hasTag = roomData.tags.includes(tag);
                        const newTags = hasTag
                          ? roomData.tags.filter((t) => t !== tag)
                          : [...roomData.tags, tag];
                        this.connection!.updateRoom({
                          roomId: roomData.roomId,
                          roomName: roomData.roomName,
                          maxPlayers: roomData.maxPlayers,
                          tags: newTags,
                          isPublic: roomData.isPublic ?? false,
                        });
                      }
                    }}
                    class={
                      "online-room-tag" +
                      (roomData.tags.includes(tag)
                        ? " online-room-tag-enabled"
                        : "")
                    }
                  >
                    {getTagName(tag)}
                  </TagEl>
                  );
                })}
              </>
            </div>

            <spaceRow space={12} />

            {/* ── プレイヤー一覧 + ルール選択 ── */}
            <div
              style={{ display: "flex", flexDirection: "column", gap: "6px" }}
            >
              {roomData.players.map(([id, name, game]) => (
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "6px 0",
                  }}
                >
                  <span
                    style={{
                      fontSize: "14px",
                      display: "flex",
                      alignItems: "center",
                      gap: "6px",
                    }}
                  >
                    {accountMap.has(id) && (
                      <img
                        class="online-player-avatar"
                        src={accountMap.get(id)!.avatarUrl}
                        alt=""
                      />
                    )}
                    <span>
                      {name}
                      {id === roomData.ownerId ? <> 👑</> : ""}
                      {id === myUserId ? (
                        <span
                          style={{ color: "var(--text-dim)", fontSize: "12px" }}
                        >
                          {" "}
                          (You)
                        </span>
                      ) : (
                        ""
                      )}
                    </span>
                    {pingMap.has(id) && (
                      <span
                        id={`ol-ping-${id}`}
                        style={{
                          fontFamily: "Orbitron, monospace",
                          fontSize: "10px",
                          color: "var(--text-dim)",
                        }}
                      >
                        📶{pingMap.get(id)}ms
                      </span>
                    )}
                    {id !== roomData.ownerId &&
                      (readySet.has(id) ? (
                        <span
                          style={{
                            fontFamily: "Orbitron, monospace",
                            fontSize: "10px",
                            color: "var(--success, #4CAF50)",
                          }}
                        >
                          ✅ READY
                        </span>
                      ) : (
                        <span
                          style={{
                            fontFamily: "Orbitron, monospace",
                            fontSize: "10px",
                            color: "var(--text-dim)",
                          }}
                        >
                          … WAITING
                        </span>
                      ))}
                  </span>
                  {id === myUserId && !isZone ? (
                    // READY 中はルール変更不可（相手が見た条件と食い違うのを防ぐ）。
                    // ZONE BATTLE の部屋は全員テトなのでルールの切替を出さない（下の表示だけ）
                    // READY を解除すれば再び変更できる。
                    <div
                      style={{
                        display: "flex",
                        gap: "4px",
                        ...(iAmReady ? { opacity: "0.4" } : {}),
                      }}
                    >
                      <button
                        class={
                          "online-room-tag" +
                          (game === "tet" ? " online-room-tag-enabled" : "")
                        }
                        disabled={iAmReady || undefined}
                        onclick={() => {
                          if (iAmReady) return;
                          this.setPreferredRule("tet");
                          this.connection!.updatePlayerRule({
                            roomId: roomData.roomId,
                            rule: "tet",
                          }).then((r) => this.notifyIfFailed(r, "ルール変更"));
                        }}
                      >
                        {gameIcon("tet", 12)} TET
                      </button>
                      <button
                        class={
                          "online-room-tag" +
                          (game === "puyo" ? " online-room-tag-enabled" : "")
                        }
                        disabled={iAmReady || undefined}
                        onclick={() => {
                          if (iAmReady) return;
                          this.setPreferredRule("puyo");
                          this.connection!.updatePlayerRule({
                            roomId: roomData.roomId,
                            rule: "puyo",
                          }).then((r) => this.notifyIfFailed(r, "ルール変更"));
                        }}
                      >
                        {gameIcon("puyo", 12)} PUYO
                      </button>
                    </div>
                  ) : (
                    <span
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "4px",
                        fontSize: "12px",
                        color: "var(--text-dim)",
                      }}
                    >
                      {gameIcon(game, 14)}
                      {Games.toAlt(game)}
                    </span>
                  )}
                </div>
              ))}
            </div>

            <spaceRow space={12} />

            {/* ── READY / GAME START ── */}
            {isOwner ? (
              allReady && roomData.players.length >= 2 ? (
                <button
                  class="menu-btn btn-versus-primary"
                  style={{ width: "100%" }}
                  data-focus-initial=""
                  onclick={async () => {
                    // 先に自分の素材を読み終えてから開始要求を送る（全員のロード完了後に開始）
                    let cancelled = false;
                    await this.preloadForMatch(roomData);
                    // ★ preloadBattleAssets は必ず解決するため、中断はフラグで表現する（S3⑤）。
                    setLoadingCancel({
                      label: "キャンセル",
                      onCancel: () => {
                        cancelled = true;
                        hideLoadingOverlay(true);
                      },
                    });
                    if (cancelled) return;
                    const result = await this.connection!.startMatch({
                      roomId: roomData.roomId,
                    });
                    if (cancelled) return;
                    if (!result.success) {
                      hideLoadingOverlay(true);
                      await Modal.alert(
                        result.message || "ゲーム開始に失敗しました。",
                        "エラー",
                      );
                    }
                  }}
                >
                  <span class="menu-btn-icon">▶</span>
                  <span>GAME START</span>
                </button>
              ) : (
                <>
                  <button
                    class="menu-btn btn-versus-primary"
                    style={{
                      width: "100%",
                      opacity: "0.4",
                      cursor: "not-allowed",
                    }}
                    disabled
                  >
                    <span class="menu-btn-icon">▶</span>
                    <span>GAME START</span>
                  </button>
                  <div
                    style={{
                      textAlign: "center",
                      color: "var(--text-dim)",
                      fontFamily: "Orbitron, monospace",
                      fontSize: "11px",
                      marginTop: "8px",
                    }}
                  >
                    {roomData.players.length < 2
                      ? "2人以上が揃うと開始できます"
                      : "全プレイヤーのREADYを待っています…"}
                  </div>
                </>
              )
            ) : (
              <>
                <button
                  class={
                    "menu-btn " +
                    (iAmReady ? "btn-secondary" : "btn-versus-primary")
                  }
                  style={{ width: "100%" }}
                  data-focus-initial=""
                  onclick={async () => {
                    // ★ READY = 「素材のロードまで終わって本当に開始できる」の意味。
                    //   READY を立てるときだけロード画面を挟み、解除時はそのまま送る。
                    if (!iAmReady) {
                      await this.preloadForMatch(roomData);
                      // ★ 承認後もキャンセルできるようにする（S3⑤）。
                      setLoadingCancel({
                        label: "キャンセル",
                        onCancel: () => {
                          this.connection!
                            .setReady({ roomId: roomData.roomId, ready: false })
                            .catch(() => { });
                          hideLoadingOverlay(true);
                        },
                      });
                    }
                    const r = await this.connection!.setReady({
                      roomId: roomData.roomId,
                      ready: !iAmReady,
                    });
                    if (!r.success) hideLoadingOverlay(true);
                    this.notifyIfFailed(r, "READY変更");
                  }}
                >
                  <span class="menu-btn-icon">{iAmReady ? "↩" : "✔"}</span>
                  <span>{iAmReady ? "CANCEL READY" : "READY"}</span>
                </button>
                <div
                  style={{
                    textAlign: "center",
                    color: "var(--text-dim)",
                    fontFamily: "Orbitron, monospace",
                    fontSize: "11px",
                    marginTop: "8px",
                  }}
                >
                  {iAmReady
                    ? "ホストのゲーム開始を待っています…"
                    : "準備ができたら READY を押してください"}
                </div>
              </>
            )}

            <spaceRow space={16} />

            {/* ── マッチ設定 ── */}
            <div
              class="ol-ms-section"
              style={{
                borderTop: "1px solid var(--border)",
                paddingTop: "12px",
              }}
            >
              <div
                style={{
                  fontFamily: "Orbitron, monospace",
                  fontSize: "11px",
                  letterSpacing: "2px",
                  color: "var(--text-dim)",
                  marginBottom: "10px",
                }}
              >
                MATCH SETTINGS{" "}
                <span style={{ fontSize: "10px" }}>
                  {isOwner
                    ? "（変更すると全員のREADYが解除されます）"
                    : "（オーナーのみ変更可）"}
                </span>
              </div>
              {isZone ? buildZoneSettingsGrid({
                setting: zs,
                isOwner,
                view: this.zoneSettingsView,
                send: (patch) => sendSetting(patch as Record<string, unknown>),
              }) : <div class="ms-grid">
                {toggleRow("HOLD", "holdEnabled", ms.holdEnabled)}
                {toggleRow("B2B BONUS", "b2bBonus", ms.b2bBonus)}
                {toggleRow("DMG ON CLEAR", "garbageDamageOnClear", ms.garbageDamageOnClear,)}
                {sliderRow("SET TO", "setTarget", ms.setTarget, 1, 9, 1, " wins",)}
                {sliderRow("GARBAGE ×", "garbageMultiplier", ms.garbageMultiplier, 0, 3, 0.1, "x",)}
                {toggleRow("MARGIN", "marginEnabled", ms.marginEnabled)}
                {sliderRow("MARGIN TIME", "marginTime", ms.marginTime, 0, 300, 1, "s",
                  (v) => (v === 0 ? "INSTANT" : "s"), !ms.marginEnabled)}
                {sliderRow("HOLE RATE", "garbageHoleRate", ms.garbageHoleRate, 0, 100, 1, "%",)}
                {sliderRow("OJAMA RATE", "ojamaRate", ms.ojamaRate, 0, 200, 1, "%",)}
              </div>}
            </div>
          </div>
        </div>
      </>
    ) as Node;
    if (!(keepMsSection && this.patchRoomKeepingMsSection(onlineTopContainer, roomTree))) {
      onlineTopContainer.replaceChildren(roomTree);
    }
    // ルーム画面を最初に描くときだけ登場アニメ（通知での描き直しでは動かさない）
    if (!alreadyRendered) {
      const main = onlineTopContainer.querySelector(".ol-room-main");
      applyEnterAnimation([
        onlineTopContainer.querySelector(".online-header"),
        ...(main ? Array.from(main.children).filter((el) => (el as HTMLElement).offsetHeight > 0) : []),
      ]);
    }
    syncOnlineTopFocus(focusKeyBeforeRebuild, { fresh: !alreadyRendered });
  }

  /**
   * ルームに参加する処理
   * @param roomId 参加するルームのID
   * @param sendJoinRequest ルーム参加リクエストをサーバーに送信するかどうか。通常はtrueだが，ルーム作成処理に内部で参加処理があるため、その場合はfalseを指定して参加リクエストを送信しないようにする。
   */
  private async joinRoom(roomId: Uuid, sendJoinRequest: boolean = true) {
    // ルームに入る瞬間に一覧の自動更新を確実に止める（放置中に一覧が一瞬表示される不具合の防止）
    this.stopRoomListAutoRefresh();
    this.lastRoomSig = null; // 新しいルームでは必ず一度フル描画する
    this.lastMsSig = null;
    this.lastRoomInfo = null;
    this.msSentPatch = {};
    this.zoneSettingsView = { tab: "all", phase: 1 };
    this.msStepTimers.forEach((t) => clearTimeout(t));
    this.msStepTimers.clear();
    this.state = OnlineModeState.InRoom;

    const onlineTopContainer = document.getElementById(
      "online-top-container",
    ) as HTMLDivElement | null;
    if (!onlineTopContainer) {
      throw new Error("Failed to find online top container element");
    }

    onlineTopContainer.replaceChildren(
      <>
        <div class="online-header">
          <button class="btn btn-secondary" disabled>
            ◀ BACK
          </button>
          <h1>🌐 ONLINE</h1>
          <button class="btn btn-settings" disabled>
            ⚙ SETTINGS
          </button>
        </div>
        {joinWaitingCard("ルームに入室しています")}
      </>,
    );

    if (sendJoinRequest) {
      const result = await this.connection!.joinRoom({
        roomId,
        username: this.userName,
        rule: this.getPreferredRule(),
      });
      if (!result.success) {
        this.logger.error(`Failed to join room ${roomId}: ${result.message}`);
        await Modal.alert(
          result.message || "不明なエラー",
          "ルームに参加できませんでした",
        );
        this.onlineTopPage();
        return;
      }
      this.logger.info(`Joined room with ID: ${roomId}`);

      this.currentRoom = {
        roomId,
        roomName: "",
        maxPlayers: 0,
        tags: [],
        isPublic: false,
      };
    } else {
      this.logger.info(`Joined room with ID: ${roomId} (no join request sent)`);
    }

    onlineTopContainer.replaceChildren(
      <>
        <div class="online-header">
          <button
            class="btn btn-secondary"
            onclick={async () => {
              // ルームの情報が届く前に戻るときも、サーバーへ退出を送る（送らないと部屋に名前が残る）
              try {
                await this.connection!.leaveRoom({ roomId });
              } catch { }
              this.currentRoom = null;
              this.onlineTopPage();
            }}
          >
            ◀ BACK
          </button>
          <h1>🌐 ONLINE</h1>
          <button
            class="btn btn-settings"
            onclick={this.settingsModal.bind(this)}
          >
            ⚙ SETTINGS
          </button>
        </div>
        {joinWaitingCard("ルームの情報を受け取っています")}
      </>,
    );

    // 古いハンドラが残っていると多重描画になるため、登録前に必ず解除する
    if (this.roomEventHandlerId) {
      this.connection!.removeReaderFunction(this.roomEventHandlerId);
      this.roomEventHandlerId = null;
    }
    this.roomEventHandlerId = this.connection!.onGetRoomInfoNotifications(
      (notification) => {
        if (notification.roomId === roomId) {
          this.logger.log(
            "Received room info notification for current room:",
            notification,
          );
          this.roomDetailsPage(notification);
        } else {
          this.logger.log(
            "Received room info notification for another room (ignoring):",
            notification,
          );
        }
      },
    );

    // オーナーの対戦設定変更をメンバーへ通知する。サーバーは設定変更時にREADYを
    // 全解除するが(update_match_setting)、READY承認後のロード画面（「ホストの
    // ゲーム開始を待っています…」）は自分から明示的にキャンセルするまで閉じない実装
    // のため、これが無いと非オーナーは「承認したままなのに開始できない」状態で
    // 気付けず固まって見える。設定が変わったことを知らせ、ロード画面表示中なら閉じる。
    if (this.matchSettingHandlerId) {
      this.connection!.removeReaderFunction(this.matchSettingHandlerId);
      this.matchSettingHandlerId = null;
    }
    this.matchSettingHandlerId = this.connection!.onUpdateMatchSetting((notif) => {
      if (notif.roomId !== roomId) return;
      const myUserId = this.connection!.userId!;
      if (this.lastRoomInfo?.ownerId === myUserId) return; // 自分の変更なので通知不要
      // 通知は READY が解除された人にだけ出す（報告済み B）。READY していない人には、
      // 変わった値がルーム画面の MATCH SETTINGS にそのまま出るので知らせなくてよい。
      // READY 中はロード画面が出ている。部屋の通知が先に来て readyPlayers から外れて
      // いても、ロード画面の有無で判定できる。READY が外れると次の変更では出ない＝
      // スライダーを続けて動かされても 1 枚で済む。
      const wasReady =
        isLoadingOverlayVisible() ||
        !!this.lastRoomInfo?.readyPlayers?.includes(myUserId);
      if (!wasReady) return;
      showToast(
        "ONLINE",
        "オーナーが対戦設定を変更しました。READYをやり直してください。",
        ToastColor["Info"],
      );
      if (isLoadingOverlayVisible()) {
        hideLoadingOverlay(true);
      }
    });

    this.connection!.roomInfoNotificationRequest({});
    this.connection!.startPingReporting(roomId);
  }

  /** ルーム作成ダイアログを表示し、作成して入室する */
  private async createRoomPage() {
    type CreateRoomForm = {
      roomName: string;
      maxPlayers: number;
      isPublic: boolean;
      battle: BattleKind;
    };
    const form = await new Promise<CreateRoomForm | null>((resolve) => {
      const readForm = (): CreateRoomForm => {
        const nameInput = document.getElementById(
          "online-create-room-name",
        ) as HTMLInputElement | null;
        const maxInput = document.getElementById(
          "online-create-max-players",
        ) as HTMLSelectElement | null;
        const visInput = document.getElementById(
          "online-create-visibility",
        ) as HTMLSelectElement | null;
        const battleInput = document.getElementById(
          "online-create-battle",
        ) as HTMLSelectElement | null;
        return {
          roomName: nameInput?.value?.trim() || this.userName + "の部屋",
          maxPlayers: Number(maxInput?.value) || 4,
          isPublic: visInput?.value === "public",
          battle: parseBattleKind(battleInput?.value),
        };
      };
      const modalContent = (
        <div
          class="ol-dialog"
          style={{
            padding: "20px",
            gap: "12px",
            minWidth: "320px",
          }}
        >
          <h2>ルーム作成</h2>
          <label
            style={{ display: "flex", flexDirection: "column", gap: "4px" }}
          >
            BATTLE
            {selectRow(
              <select id="online-create-battle" class="settings-online-input">
                <option value="versus">VERSUS（テト・ぷよ）</option>
                <option value="zone">ZONE BATTLE（テトのみ・ZONE あり）</option>
              </select> as HTMLSelectElement,
            )}
            <span class="ol-create-note">作成後は変更できません</span>
          </label>
          <label
            style={{ display: "flex", flexDirection: "column", gap: "4px" }}
          >
            ルーム名
            <input
              id="online-create-room-name"
              class="settings-online-input"
              type="text"
              value={this.userName + "の部屋"}
            />
          </label>
          <label
            style={{ display: "flex", flexDirection: "column", gap: "4px" }}
          >
            最大人数
            {selectRow(
              <select
                id="online-create-max-players"
                class="settings-online-input"
              >
                <option value="4">4人</option>
                <option value="3">3人</option>
                <option value="2">2人</option>
              </select> as HTMLSelectElement,
            )}
          </label>
          <label
            style={{ display: "flex", flexDirection: "column", gap: "4px" }}
          >
            公開設定
            {selectRow(
              <select id="online-create-visibility" class="settings-online-input">
                <option value="private">🔒 プライベート（コード参加のみ）</option>
                <option value="public">🌍 パブリック（一覧に表示）</option>
              </select> as HTMLSelectElement,
            )}
          </label>
          <div
            style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}
          >
            <button
              class="btn btn-secondary"
              onclick={() => {
                Modal.hideModal();
                resolve(null);
              }}
            >
              キャンセル
            </button>
            <button
              class="btn btn-primary"
              onclick={() => {
                const values = readForm();
                Modal.hideModal();
                resolve(values);
              }}
            >
              作成
            </button>
          </div>
        </div>
      );
      Modal.showModal(modalContent);
    });
    if (!form) return;

    const { roomName, maxPlayers, isPublic, battle } = form;

    const { roomId } = await this.connection!.createRoom({
      roomName,
      maxPlayers,
      tags: [],
      username: this.userName,
      // ZONE BATTLE の部屋は全員テト（サーバーもテトに置き換える）
      rule: battle === "zone" ? "tet" : this.getPreferredRule(),
      isPublic,
      battle,
    });
    this.logger.info("Created room with ID:", roomId);
    this.currentRoom = {
      roomId,
      roomName,
      maxPlayers,
      tags: [],
      isPublic,
    };
    this.joinRoom(roomId, false);
  }

  /** ランダムマッチ開始。ルール選択 → マッチング → 成立したら両者確認(OK)へ
   * @param skipRuleSelect 再キュー時など、ルール選択モーダルを出さず前回ルールで探す */
  private async startRandomMatch(skipRuleSelect = false) {
    this.rmLeaving = false; // 新しい探索の開始で退出中状態は無効化
    // まず自分のルールを選択してもらう
    const selectedRule = skipRuleSelect
      ? this.getPreferredRule()
      : await new Promise<Games | null>((resolve) => {
      let chosen: Games = this.getPreferredRule();
      const makeBtn = (rule: Games, label: string) => (
        <button
          class={
            "online-room-tag" +
            (chosen === rule ? " online-room-tag-enabled" : "")
          }
          style={{ fontSize: "14px", padding: "8px 16px" }}
          onclick={(e: Event) => {
            chosen = rule;
            // ボタンの active 状態を更新
            const parent = (e.target as HTMLElement).parentElement;
            parent
              ?.querySelectorAll("button")
              .forEach((b) => b.classList.remove("online-room-tag-enabled"));
            (e.target as HTMLElement).classList.add("online-room-tag-enabled");
          }}
        >
          {label}
        </button>
      );
      const content = (
        <div
          class="ol-dialog"
          style={{
            padding: "24px",
            gap: "16px",
            minWidth: "300px",
            alignItems: "center",
          }}
        >
          <h2>🎲 ランダムマッチ</h2>
          <div style={{ color: "var(--text-dim)", fontSize: "13px" }}>
            使用ルールを選んでください
          </div>
          <div style={{ display: "flex", gap: "12px" }}>
            {makeBtn("tet", "TET")}
            {makeBtn("puyo", "PUYO")}
          </div>
          <div style={{ color: "var(--text-dim)", fontSize: "11px" }}>
            ※ 相手ルールは問いません
          </div>
          <div style={{ display: "flex", gap: "10px" }}>
            <button
              class="btn btn-secondary"
              onclick={() => {
                Modal.hideModal();
                resolve(null);
              }}
            >
              キャンセル
            </button>
            <button
              class="btn btn-primary"
              onclick={() => {
                Modal.hideModal();
                resolve(chosen);
              }}
            >
              マッチング開始
            </button>
          </div>
        </div>
      );
      Modal.showModal(content);
    });
    if (selectedRule === null) {
      // ルール選択キャンセル: 再マッチ経路では既にルームを退出済みなので、確実にロビーへ戻す
      // （背後のロビーは表示済みのままモーダルだけ閉じる操作なので登場アニメは再生しない）
      this.onlineTopPage(true);
      return;
    }

    this.setPreferredRule(selectedRule);

    const res = await this.connection!.joinRandomMatch({
      username: this.userName,
      rule: selectedRule,
    });
    if (res.matched && res.roomId) {
      this.isRandomMatchRoom = true;
      this.joinRoom(res.roomId, false);
      return;
    }

    // 待機: マッチ成立時はサーバーが RoomInfoNotification を配ってくるのでそれを合図にする
    let finished = false;
    const handlerId = this.connection!.onGetRoomInfoNotifications((notif) => {
      if (finished) return;
      finished = true;
      this.connection!.removeReaderFunction(handlerId);
      Modal.hideModal();
      // 「対戦相手が見つかりました」のトーストは確認パネルの初回描画が出す（ここでも出すと 2 枚になる）
      this.isRandomMatchRoom = true;
      this.joinRoom(notif.roomId, false);
    });

    Modal.showModal(
      <div
        class="ol-dialog"
        style={{
          padding: "24px",
          gap: "16px",
          minWidth: "300px",
          alignItems: "center",
        }}
      >
        <h2>🔍 マッチング中…</h2>
        <div style={{ color: "var(--text-dim)" }}>対戦相手を探しています</div>
        <button
          class="btn btn-secondary"
          onclick={async () => {
            finished = true;
            this.connection!.removeReaderFunction(handlerId);
            Modal.hideModal();
            try {
              await this.connection!.cancelRandomMatch();
            } catch { }
            showToast(
              "ONLINE",
              "マッチングをキャンセルしました。",
              ToastColor["Info"],
            );
            // 謎のランダム用ルーム画面を出さず、確実にロビーへ戻す
            // （背後のロビーは表示済みのままモーダルだけ閉じる操作なので登場アニメは再生しない）
            this.onlineTopPage(true);
          }}
        >
          キャンセル
        </button>
      </div>,
    );
  }

  /** ランダムマッチ成立後の両者確認パネルを描画・更新する（RoomInfoNotificationごとに呼ばれる） */
  private renderRandomMatchConfirm(
    roomData: RoomInfoNotification,
    isOwner: boolean,
  ) {
    const myUserId = this.connection!.userId!;
    const me = roomData.players.find(([id]) => id === myUserId) ?? null;
    const opponent =
      roomData.players.find(([id]) => id !== myUserId) ?? null;
    const container = document.getElementById("online-top-container");
    if (!container) return;
    if (this.rmLeaving) return; // 退出処理中の遅延通知は無視

    const panelExists = !!document.getElementById("ol-rm-confirm");

    // 確認中に相手が退出した → 自動で再マッチング
    if (panelExists && !this.rmStarting && roomData.players.length < 2) {
      this.requeueRandomMatch(
        roomData.roomId,
        "相手がマッチングを辞退しました。再度相手を探します…",
      );
      return;
    }

    if (!panelExists) {
      // ── 初回描画: 確認状態を初期化 ──
      this.rmConfirmed = false;
      this.rmStarting = false;
      this.rmLeaving = false;
      this.applyLobbyBgm();
      (window as any).SeManager?.play("online_match_found");
      showToast("ONLINE", "⚔ 対戦相手が見つかりました！", ToastColor["Success"]);
      // 対戦開始通知が来たらタイマーを確実に止める（開始処理自体は gameController 側が行う）
      this.rmStartNotifId = this.connection!.onStartMatchNotification(() => {
        this.rmStarting = true;
        this.clearRmConfirmTimer();
        if (this.rmStartNotifId) {
          this.connection?.removeReaderFunction(this.rmStartNotifId);
          this.rmStartNotifId = null;
        }
      });
      container.replaceChildren(
        <>
          <div class="online-header">
            <button class="btn btn-secondary" disabled>
              ◀ BACK
            </button>
            <h1>🌐 ONLINE</h1>
            <button class="btn btn-settings" disabled>
              ⚙ SETTINGS
            </button>
          </div>
          <div class="ol-rm-confirm" id="ol-rm-confirm">
            <div class="ol-vs-row">
              <div class="ol-vs-player ol-vs-player-self" id="ol-rm-self-card">
                <span class="ol-vs-player-name">{me ? me[1] : this.userName}</span>
                <span class="online-room-tag online-room-tag-enabled">
                  {me && me[2] === "puyo" ? "PUYO" : "TET"}
                </span>
                <span class="ol-vs-player-state" id="ol-rm-self-state">確認中…</span>
              </div>
              <div class="ol-vs-badge">VS</div>
              <div class="ol-vs-player ol-vs-player-opp" id="ol-rm-opp-card">
                <span class="ol-vs-player-name" id="ol-rm-opp-name">???</span>
                <span
                  id="ol-rm-opp-rule"
                  class="online-room-tag online-room-tag-enabled"
                ></span>
                <span class="ol-vs-player-state" id="ol-rm-opp-state">確認中…</span>
              </div>
            </div>
            <div id="ol-rm-status" class="ol-rm-status"></div>
            <div class="ol-rm-actions">
              <button
                class="btn btn-danger"
                onclick={() => this.declineRandomMatch(roomData.roomId)}
              >
                辞退する
              </button>
              <button
                class="btn btn-primary"
                id="ol-rm-ok"
                onclick={() => this.confirmRandomMatch(roomData.roomId, isOwner)}
              >
                OK！対戦する
              </button>
            </div>
          </div>
        </>,
      );
      // ★ 表示上のカウントダウンは出さない（ユーザー指定）。ただし相手がタブを閉じた等で
      //   応答が返らないまま片側が永久に固まらないよう、無表示の安全網だけ残す。
      this.rmConfirmTimer = setTimeout(() => {
        if (this.rmStarting) return;
        this.requeueRandomMatch(
          roomData.roomId,
          this.rmConfirmed
            ? "相手の確認がありませんでした。再度相手を探します…"
            : "時間切れです。再度相手を探します…",
        );
      }, OnlineMode.RM_CONFIRM_TIMEOUT_MS);
    }

    // 相手情報は通知のたびに更新（在室中の名前・ルール変更に追従）
    const nameEl = document.getElementById("ol-rm-opp-name");
    if (nameEl) nameEl.textContent = opponent ? opponent[1] : "???";
    const ruleEl = document.getElementById("ol-rm-opp-rule");
    if (ruleEl) {
      ruleEl.textContent = opponent
        ? opponent[2] === "puyo"
          ? "PUYO"
          : "TET"
        : "";
    }

    // ── READY状態の反映（S3④） ──
    // 自分のバッジは rmConfirmed（楽観表示）ではなく、サーバーの readyPlayers を真とする
    // （setReady 送信に失敗した場合に「押した」表示のまま嘘をつかないため）。
    const readySet = new Set(roomData.readyPlayers ?? []);
    const meReady = me ? readySet.has(me[0]) : false;
    const oppReady = opponent ? readySet.has(opponent[0]) : false;
    const selfCard = document.getElementById("ol-rm-self-card");
    const selfState = document.getElementById("ol-rm-self-state");
    if (selfCard) selfCard.classList.toggle("is-ready", meReady);
    if (selfState) selfState.textContent = meReady ? "READY ✓" : "確認中…";
    const oppCard = document.getElementById("ol-rm-opp-card");
    const oppState = document.getElementById("ol-rm-opp-state");
    if (oppCard) oppCard.classList.toggle("is-ready", oppReady);
    if (oppState) oppState.textContent = opponent ? (oppReady ? "READY ✓" : "確認中…") : "";

    const status = document.getElementById("ol-rm-status");
    if (status && !this.rmStarting) {
      status.textContent = meReady && oppReady
        ? "開始します…"
        : meReady
          ? "相手の確認を待っています…"
          : "OKを押すと対戦を開始します";
    }
    // 初回描画はフォーカスを「OK！対戦する」から始める（直前のマッチング画面の位置を引き継がない）
    syncOnlineTopFocus(null, { fresh: !panelExists });
  }

  /** 確認パネルのOKボタン。非オーナー=READY送信、オーナー=開始許可を立てて条件チェック */
  private async confirmRandomMatch(roomId: Uuid, isOwner: boolean) {
    if (this.rmConfirmed || this.rmStarting) return;
    this.rmConfirmed = true;
    const okBtn = document.getElementById("ol-rm-ok") as HTMLButtonElement | null;
    if (okBtn) okBtn.disabled = true;
    const status = document.getElementById("ol-rm-status");
    if (status) status.textContent = "相手の確認を待っています…";

    // ★ OK（対戦開始の承認）の直後にロード画面。読み終えてから READY / 開始要求を送る。
    //   確認パネルのタイムアウトはロード中に走らせない（辞退扱いにしないため）。
    this.clearRmConfirmTimer();
    if (this.rmLatestRoom) await this.preloadForMatch(this.rmLatestRoom);
    if (this.rmLeaving) { hideLoadingOverlay(true); return; } // ロード中に辞退/相手退出

    // ★ 承認後もキャンセルできるようにする（S3⑤）。押すと READY を解除して確認パネルへ戻る。
    setLoadingCancel({
      label: "キャンセル",
      onCancel: () => {
        this.connection!.setReady({ roomId, ready: false }).catch(() => { });
        this.rmConfirmed = false;
        if (okBtn) okBtn.disabled = false;
        hideLoadingOverlay(true);
        // プリロード開始時に一度止めた安全網タイマーを張り直す
        this.rmConfirmTimer = setTimeout(() => {
          if (this.rmStarting) return;
          this.requeueRandomMatch(
            roomId,
            this.rmConfirmed
              ? "相手の確認がありませんでした。再度相手を探します…"
              : "時間切れです。再度相手を探します…",
          );
        }, OnlineMode.RM_CONFIRM_TIMEOUT_MS);
      },
    });

    // ★ オーナーも setReady(true) を送る（サーバーの start_match 判定は「オーナー以外の
    //   全員READY」なのでオーナーのREADYは開始条件に影響しない＝確認パネルの表示目的だけに使える）。
    //   非オーナーからオーナーのOKが見えるようにするための送信（S3④）。
    this.connection!
      .setReady({ roomId, ready: true })
      .then((r) => this.notifyIfFailed(r, "準備完了の送信"))
      .catch(() => { });
    if (isOwner) {
      // 相手のREADYが先に届いているケースがあるので、通知を待たずここでも開始条件を見る
      this.tryRmStart();
    }
  }

  /** オーナー側: 自分がOK済み かつ 非オーナー全員READY なら対戦開始要求を送る */
  private tryRmStart() {
    const rd = this.rmLatestRoom;
    if (
      !rd ||
      !this.isRandomMatchRoom ||
      this.rmStarting ||
      this.rmLeaving ||
      !this.rmConfirmed
    )
      return;
    const myUserId = this.connection?.userId;
    if (!myUserId || rd.ownerId !== myUserId) return;
    const readySet = new Set(rd.readyPlayers ?? []);
    const nonOwners = rd.players.filter(([id]) => id !== rd.ownerId);
    if (rd.players.length < 2 || !nonOwners.every(([id]) => readySet.has(id)))
      return;
    this.rmStarting = true;
    const status = document.getElementById("ol-rm-status");
    if (status) status.textContent = "対戦を開始します…";
    this.connection!
      .startMatch({ roomId: rd.roomId })
      .then((r) => {
        if (!r.success) {
          this.rmStarting = false;
          this.notifyIfFailed(r, "対戦開始");
        }
      })
      .catch(() => {
        this.rmStarting = false;
      });
  }

  /** 確認パネルの「辞退する」。ルームを抜けてロビーへ戻る */
  private async declineRandomMatch(roomId: Uuid) {
    if (this.rmStarting || this.rmLeaving) return;
    this.rmLeaving = true;
    this.clearRmConfirm();
    hideLoadingOverlay(true);
    try {
      await this.connection!.leaveRoom({ roomId });
    } catch { }
    this.currentRoom = null;
    showToast("ONLINE", "マッチングを辞退しました。", ToastColor["Info"]);
    // state setter (InRoom→RoomList) が gameController / isRandomMatchRoom を後始末する
    // ランダムマッチのキャンセル系操作と同様、直前までロビー由来のフローに居たため登場アニメは再生しない
    this.onlineTopPage(true);
  }

  /** 確認のタイムアウト・相手退出時: ルームを抜けて同じルールで自動再マッチング */
  private async requeueRandomMatch(roomId: Uuid, message: string) {
    if (this.rmLeaving) return;
    this.rmLeaving = true;
    this.clearRmConfirm();
    hideLoadingOverlay(true);
    showToast("ONLINE", message, ToastColor["Info"]);
    try {
      await this.connection!.leaveRoom({ roomId });
    } catch { }
    this.currentRoom = null;
    try {
      this.gameController?.cleanup();
    } catch { }
    this.gameController = null;
    this.isRandomMatchRoom = false;
    await this.startRandomMatch(true);
  }

  private clearRmConfirmTimer() {
    if (this.rmConfirmTimer !== null) {
      clearTimeout(this.rmConfirmTimer);
      this.rmConfirmTimer = null;
    }
  }

  /** 確認パネル関連の状態・リスナー・タイマーを全て破棄する */
  private clearRmConfirm() {
    this.clearRmConfirmTimer();
    if (this.rmStartNotifId) {
      this.connection?.removeReaderFunction(this.rmStartNotifId);
      this.rmStartNotifId = null;
    }
    this.rmConfirmed = false;
    this.rmLatestRoom = null;
  }

  /** 6桁コードでルームに参加する */
  private async joinRoomByCode() {
    // パッドから開いたときは桁スピナー（合成キーでは入力欄に数字を打てない。ロードマップ D §3）。
    // キーボード・マウスから開いたときは今までどおり入力欄（打てる・貼り付けられる）。
    const code = isPadInput()
      ? await Modal.codeSpinner(
        "6桁のルームコードを入力してください。",
        "コードで参加",
        6,
        "参加",
        "キャンセル",
      )
      : await Modal.prompt(
        "6桁のルームコードを入力してください。",
        "コードで参加",
        "",
        "参加",
        "キャンセル",
      );
    if (code === null) return;
    const trimmed = code.trim();
    if (!/^\d{6}$/.test(trimmed)) {
      showToast(
        "ONLINE",
        "コードは6桁の数字で入力してください。",
        ToastColor["Warning"],
      );
      return;
    }
    const res = await this.connection!.joinByCode({
      code: trimmed,
      username: this.userName,
      rule: this.getPreferredRule(),
    });
    if (res.success && res.roomId) {
      this.joinRoom(res.roomId, false);
    } else {
      await Modal.alert(
        res.message || "不明なエラー",
        "ルームに参加できませんでした",
      );
    }
  }

  /**
   * オンラインのルーム一覧の画面
   */
  /** skipEnterAnim: 10秒毎の自動更新からの再描画時のみ true にする
   *  （毎回アニメすると一覧が定期的に再登場する新規バグになるため）。 */
  /** @param manualRefresh 「🔄 更新」から呼ばれたとき true（一覧を短くフェードさせて押せたことを見せる） */
  private async onlineTopPage(skipEnterAnim = false, manualRefresh = false) {
    this.state = OnlineModeState.RoomList;
    this.applyLobbyBgm();

    const { rooms: allRooms, onlineCount, inMatchCount } = await this.connection!.getRooms();
    // 種類の絞り込み（VERSUS / ZONE BATTLE。設計 §13 Q6）
    const filter = this.roomListFilter;
    const rooms = allRooms.filter((r) => filter === "all" || parseBattleKind(r.battle) === filter);
    this.logger.log("Received rooms from server:", rooms);

    // 直後に state が変わっていたら描画しない（自動更新とページ遷移の競合防止）
    if (this.state !== OnlineModeState.RoomList) return;

    this.userName = this.getUserName();

    const onlineTopContainer = document.getElementById(
      "online-top-container",
    ) as HTMLDivElement | null;
    if (!onlineTopContainer) {
      throw new Error("Failed to find online top container element");
    }
    // 10秒毎の自動更新でも同じ項目へフォーカスを戻せるよう、作り直す前に記録しておく。
    const focusKeyBeforeRebuild = skipEnterAnim ? focusNav()?.currentFocusKey?.() ?? null : null;
    // 一覧のスクロール位置も残す（10 秒ごとの更新で先頭へ戻っていた）
    const listScrollTop = skipEnterAnim
      ? document.getElementById("online-rooms-container")?.scrollTop ?? 0
      : 0;
    onlineTopContainer.replaceChildren(
      <>
        <div class="online-header">
          <button
            class="btn btn-secondary"
            data-focus-key="lobby-back"
            onclick={this.backToMainMenu.bind(this)}
          >
            ◀ BACK
          </button>
          <h1>🌐 ONLINE</h1>
          <button
            class="btn btn-settings"
            data-focus-key="lobby-settings"
            onclick={this.settingsModal.bind(this)}
          >
            ⚙ SETTINGS
          </button>
        </div>
        {onlineCount !== undefined && (
          <div class="online-count-badge">
            ● {onlineCount} ONLINE{inMatchCount ? `  ·  ${inMatchCount} IN MATCH` : ""}
          </div>
        )}
        <div class="online-top-content online-list-layout">
          {/* 上段: [ルーム一覧 + 更新] ... [ルーム作成] */}
          <div class="online-list-header">
            <div class="online-list-title">
              <h2 style={{ margin: "0" }}>ルーム一覧</h2>
              <button
                class="btn btn-secondary"
                data-focus-key="lobby-refresh"
                onclick={() => this.onlineTopPage(true, true)}
              >
                🔄 更新
              </button>
            </div>
            <button
              class="btn btn-save"
              data-focus-key="lobby-create"
              onclick={this.createRoomPage.bind(this)}
            >
              ＋ ルーム作成
            </button>
          </div>
          {/* 種類の絞り込み（行として 1 フォーカス・←/→ で切替。tabsRowItem） */}
          <div class="option-toggle ol-room-filter ms-tabs-row" data-focus-key="lobby-filter">
            {([["all", "ALL"], ["versus", "VERSUS"], ["zone", "ZONE BATTLE"]] as const).map(([v, text]) => (
              <button
                class={"opt-btn" + (filter === v ? " active" : "") + (v === "zone" ? " ol-filter-zone" : "")}
                data-filter={v}
                onclick={() => {
                  if (this.roomListFilter === v) return;
                  this.roomListFilter = v;
                  this.onlineTopPage(true, true);
                }}
              >
                {text}
              </button>
            ))}
          </div>

          {/* 中段: ルーム一覧（縦スクロール） */}
          <div id="online-rooms-container">
            {rooms.length > 0 ? (
              rooms.map((room) => (
                <div
                  class="online-room"
                  data-room-id={room.id}
                  onclick={() => this.joinRoom(room.id, true)}
                >
                  <div class="online-room-main">
                    <span class="online-room-name">
                      {room.locked ? "🔒 " : ""}
                      {room.roomName}
                      {parseBattleKind(room.battle) === "zone" && (
                        <span class="ol-battle-badge ol-battle-zone">ZONE BATTLE</span>
                      )}
                    </span>
                    <span class="online-room-count">
                      👤 {room.players}/{room.maxPlayers}
                    </span>
                  </div>
                  {room.tags && room.tags.length > 0 && (
                    <div class="online-room-tags">
                      {room.tags.map((tag) => (
                        <span class="online-room-tag online-room-tag-enabled">
                          {getTagName(tag)}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))
            ) : (
              <div class="online-rooms-empty">
                {filter === "all" || allRooms.length === 0
                  ? "現在ルームはありません．"
                  : `${filter === "zone" ? "ZONE BATTLE" : "VERSUS"} のルームはありません．`}
              </div>
            )}
          </div>

          {/* 下段: [ランダムマッチ, コードで参加] */}
          <div class="online-list-footer">
            <button
              class="btn btn-primary"
              data-focus-key="lobby-random"
              onclick={() => this.startRandomMatch()}
            >
              🎲 ランダムマッチ
            </button>
            <button
              class="btn btn-primary"
              data-focus-key="lobby-code"
              onclick={this.joinRoomByCode.bind(this)}
            >
              🔢 コードで参加
            </button>
          </div>
        </div>
      </>,
    );

    const roomsEl = document.getElementById("online-rooms-container");
    if (roomsEl && listScrollTop > 0) roomsEl.scrollTop = listScrollTop;
    if (manualRefresh && roomsEl) {
      roomsEl.classList.remove("ol-rooms-refreshed");
      void roomsEl.offsetWidth;
      roomsEl.classList.add("ol-rooms-refreshed");
    }
    if (!skipEnterAnim) {
      applyEnterAnimation([
        onlineTopContainer.querySelector(".online-header"),
        onlineTopContainer.querySelector(".online-count-badge"),
        onlineTopContainer.querySelector(".online-list-header"),
        onlineTopContainer.querySelector(".ol-room-filter"),
        document.getElementById("online-rooms-container"),
        onlineTopContainer.querySelector(".online-list-footer"),
      ]);
    }
    syncOnlineTopFocus(focusKeyBeforeRebuild);

    // 一覧表示中は10秒ごとに自動更新する。
    // ルームに入っている間は絶対に発火させない（一覧が一瞬表示される不具合の防止）。
    this.stopRoomListAutoRefresh();
    this.roomListRefreshId = window.setInterval(() => {
      const battleActive = document
        .getElementById("versus-page")
        ?.classList.contains("active");
      if (this.state === OnlineModeState.RoomList && !battleActive) {
        this.onlineTopPage(true);
      } else {
        this.stopRoomListAutoRefresh();
      }
    }, 10000);
  }

  /** 保存済みユーザー名をサーバーへ反映する。在室中はルーム全員の表示、
   * ランダムマッチ待機中は待機列エントリが更新される（未接続時は何もしない） */
  private pushNameToServer() {
    if (
      !this.connection ||
      (this.state !== OnlineModeState.RoomList &&
        this.state !== OnlineModeState.InRoom)
    )
      return;
    const roomId =
      this.state === OnlineModeState.InRoom && this.currentRoom
        ? this.currentRoom.roomId
        : null;
    this.connection
      .updatePlayerName({ roomId, username: this.userName })
      .then((r) => this.notifyIfFailed(r, "名前の変更"))
      .catch(() => { });
  }

  /** 設定モーダルの LOGIN WITH DISCORD。ルーム在室中はロビーへ戻る確認を挟む（設計 v2.2.2 §6.3）。 */
  private async loginWithDiscordFromSettings(): Promise<void> {
    if (this.state === OnlineModeState.InRoom && this.currentRoom) {
      const ok = await Modal.confirm(
        "Discordでログインするため、いったんロビーから退出します。よろしいですか？",
        "LOGIN WITH DISCORD",
        "ログイン",
        "キャンセル",
      );
      if (!ok) return;
      try {
        await this.connection?.leaveRoom({ roomId: this.currentRoom.roomId });
      } catch {
        // 退出に失敗してもログイン自体は試みる（ページ遷移で状態はリセットされる）
      }
      this.currentRoom = null;
    }
    (window as any).Account?.login("online");
  }

  private async settingsModal() {
    const accountMe = (window as any).Account?.me ?? null;
    const selfSide = getOnlineSelfSide();
    const applySelfSide = (side: OnlineSelfSide) => {
      setOnlineSelfSide(side);
      document.querySelectorAll<HTMLButtonElement>(".online-side-btn").forEach((button) => {
        button.classList.toggle("active", button.dataset.side === side);
      });
    };
    const modalContent = (
      <div class="online-settings-modal">
        <div class="online-settings-heading">
          <span class="online-settings-kicker">ONLINE</span>
          <h2>SETTINGS</h2>
        </div>
        <div class="online-settings-section">
          <div class="online-settings-label">USER NAME</div>
          {accountMe ? (
            // ★A(設計 v2.2.2 §7.2): ログイン中は自由入力を無効化し、Discordの表示名が
            // 使われることを示す（実際の強制はサーバー側 game.rs でも行われる）。
            <div class="online-settings-help">
              Discordの表示名（{accountMe.name}）が使われます。
            </div>
          ) : (
            <>
              <label>
                <input
                  class="settings-online-input"
                  id="online-mode-username-input"
                  type="text"
                  value={this.userName}
                />
              </label>
              <button
                class="btn btn-primary"
                onclick={() => {
                  const input = document.getElementById(
                    "online-mode-username-input",
                  ) as HTMLInputElement | null;
                  if (!input) {
                    console.error(
                      "Failed to find username input element in settings modal.",
                    );
                    return;
                  }
                  const newName = input.value.trim();
                  if (!newName || [...newName].length > 16) {
                    showToast(
                      "ONLINE",
                      "名前は1〜16文字で入力してください。",
                      ToastColor["Warning"],
                    );
                    return;
                  }
                  localStorage.setItem("tetlaboUserName", newName);
                  this.userName = newName;
                  // 在室・待機列中ならサーバー側の表示名も即時更新する
                  this.pushNameToServer();
                  showToast(
                    "ONLINE",
                    "ユーザー名を保存しました！",
                    ToastColor["Success"],
                  );
                }}
              >
                SAVE
              </button>
            </>
          )}
        </div>
        <div class="online-settings-section">
          <div class="online-settings-label">YOUR FIELD POSITION</div>
          <div class="online-settings-help">
            この設定は自分の画面にのみ反映されます。相手の表示には影響しません。
          </div>
          <div class="online-side-segment">
            <button
              id="online-side-left-btn"
              class={"online-side-btn" + (selfSide === "left" ? " active" : "")}
              data-side="left"
              onclick={() => applySelfSide("left")}
            >
              LEFT
            </button>
            <button
              id="online-side-right-btn"
              class={"online-side-btn" + (selfSide === "right" ? " active" : "")}
              data-side="right"
              onclick={() => applySelfSide("right")}
            >
              RIGHT
            </button>
          </div>
        </div>
        <div class="online-settings-section">
          <div class="online-settings-label">ACCOUNT</div>
          {accountMe ? (
            <div class="online-account-status">
              <img class="online-account-avatar" src={accountMe.avatarUrl} alt="" />
              <span class="online-account-name">{accountMe.name}</span>
            </div>
          ) : (
            <>
              <div class="online-settings-help">
                Discordでログインすると、記録がランキングに登録され、対戦相手にも表示名とアイコンが表示されます。
              </div>
              <button
                class="btn btn-primary"
                onclick={() => this.loginWithDiscordFromSettings()}
              >
                LOGIN WITH DISCORD
              </button>
            </>
          )}
        </div>

        <hr />

        <div>
          <button
            class="btn btn-save"
            onclick={() => {
              Modal.hideModal();
            }}
          >
            CLOSE
          </button>
        </div>
      </div>
    );
    Modal.showModal(modalContent);
  }

  /** 接続中UI（.ol-connect-card）のステップ定義。順番どおりに埋まっていく。 */
  private static readonly CONNECT_STEPS: Array<{
    key: "signaling" | "peer" | "datachannel" | "clock";
    label: string;
  }> = [
    { key: "signaling", label: "サーバーへ接続" },
    { key: "peer", label: "通信経路を確立" },
    { key: "datachannel", label: "データチャネル確立" },
    { key: "clock", label: "時刻同期" },
  ];

  /** 現在の接続試行を取り消すためのフラグ（cancel/retry のたびに張り直す） */
  private connectCancelled = false;

  /** 接続中カードのステップ表示を更新する（done件数だけ渡す。0..4） */
  private renderConnectSteps(doneCount: number): void {
    const wrap = document.getElementById("ol-connect-steps");
    if (!wrap) return;
    wrap.replaceChildren(
      ...OnlineMode.CONNECT_STEPS.map((step, i) => {
        const done = i < doneCount;
        const active = i === doneCount;
        return (
          <div class={`ol-connect-step${done ? " is-done" : ""}${active ? " is-active" : ""}`}>
            <span class="ol-connect-step-mark">{done ? "✓" : active ? "" : "○"}</span>
            <span>{step.label}</span>
            {active && (
              <span class="ol-connect-step-dots"><span></span><span></span><span></span></span>
            )}
          </div>
        );
      }),
    );
    const bar = document.getElementById("ol-connect-bar-fill");
    if (bar) {
      bar.style.transform = `scaleX(${doneCount / OnlineMode.CONNECT_STEPS.length})`;
    }
  }

  /** 接続に失敗したときの表示へ切り替える（再試行 / メインメニューへ戻る の2ボタン） */
  private renderConnectError(message: string): void {
    const card = document.getElementById("ol-connect-card");
    if (!card) return;
    card.replaceChildren(
      <>
        <div class="ol-connect-error" title={message}>
          サーバーに接続できませんでした
          <div class="ol-connect-error-help">通信環境を確かめて、もう一度お試しください。</div>
        </div>
        <div class="ol-connect-actions">
          <button class="btn btn-primary" onclick={() => this.attemptConnect()}>
            再試行
          </button>
        </div>
      </>,
    );
    // 接続はもう終わっているので、上の「◀ キャンセル」を「◀ BACK」に変える
    // （カードにあった「メインメニューへ戻る」と同じ動きのボタンが 2 つ並んでいた）
    const headerBtn = document.querySelector<HTMLElement>("#online-top-container .online-header .btn-secondary");
    if (headerBtn) headerBtn.textContent = "◀ BACK";
    syncOnlineTopFocus();
  }

  /** 接続中カードのDOMを（初回・再試行とも）出す */
  private renderConnectingUI(): void {
    const onlineTopContainer = document.getElementById(
      "online-top-container",
    ) as HTMLDivElement | null;
    if (!onlineTopContainer) {
      throw new Error("Failed to find online top container element");
    }
    onlineTopContainer.replaceChildren(
      <>
        <div class="online-header">
          <button
            class="btn btn-secondary"
            onclick={() => {
              this.connectCancelled = true;
              try { this.connection?.close(); } catch { }
              this.backToMainMenu();
            }}
          >
            ◀ キャンセル
          </button>
          <h1>🌐 ONLINE</h1>
          <button class="btn btn-settings" disabled>
            ⚙ SETTINGS
          </button>
        </div>
        <div class="ol-connect-card" id="ol-connect-card">
          <div class="ol-connect-steps" id="ol-connect-steps"></div>
          <div class="ol-connect-bar">
            <div class="ol-connect-bar-fill" id="ol-connect-bar-fill"></div>
          </div>
        </div>
      </>,
    );
    this.renderConnectSteps(0);
    syncOnlineTopFocus();
  }

  /** サーバーへの初回接続を試みる。init() からと、失敗時の「再試行」ボタンから呼ばれる。 */
  private async attemptConnect(): Promise<void> {
    this.state = OnlineModeState.Connecting;
    this.connectCancelled = false;
    this.renderConnectingUI();
    this.startLobbyBgmFromMenu();

    const pages = document.querySelectorAll(".page");
    pages.forEach((p) => p.classList.remove("active"));
    const onlinePage = document.getElementById("online-top-page");
    if (onlinePage) onlinePage.classList.add("active");
    syncOnlineTopFocus();

    const tetlaboServerUrl =
      `ws${isSecureProtocol ? "s" : ""}://` + (localStorage.getItem("tetlaboServerUrl") || "api.tetlabo.com") + "/ws";

    let connection: GameConnection | null = null;
    // ★ ready() が解決する（＝データチャネル確立）まで true にしない。
    //   旧実装は「catch側で errorOccurred=true を立てる」非同期フラグに頼っており、
    //   初回接続中に WebSocket が閉じたとき、ws.onclose起点のこのコールバックが
    //   catch より先に走る競合で「接続失敗」なのに Modal.alert＋即メインメニュー行きに
    //   化けることがあった（新設の再試行UIが一瞬も見えない）。
    //   ready() が成功して初めて立つこのフラグなら競合しない。
    let connectionEstablished = false;

    try {
      connection = new GameConnection(
        tetlaboServerUrl,
        async () => {
          if (this.connectCancelled) return;
          if (connectionEstablished) {
            // S4③: 対戦中に自分の再接続が尽きた場合は、相手切断時の強制LEAVEと同じ経路
            // （Modal + leaveRoom + ロビーへ）に寄せる。backToMainMenu だと戻り先が重い。
            if (this.gameController?.isBattleActive) {
              this.logger.warn(
                "Connection to the online server has been closed during a battle.",
              );
              this.gameController.forceLeaveDueToSelfDisconnect();
              return;
            }
            await Modal.alert("オンラインサーバーとの接続が切断されました。");
            this.logger.warn(
              "Connection to the online server has been closed.",
            );
            this.backToMainMenu();
          } else {
            // 初回接続中の切断は connection.ready() 側が reject するので、
            // その catch (renderConnectError) に UI を任せる。ここでは何もしない。
            this.logger.warn(
              "Connection closed during initialization, not showing alert.",
            );
          }
        },
        {
          // 瞬断時: ICE restart で復旧を試みている間の表示
          onReconnecting: () => {
            showToast(
              "再接続中…",
              "通信が不安定です。接続の復旧を試みています。",
              ToastColor.Warning,
            );
            // S4③: 対戦中はトーストだけでは気づけないため、自分の盤面にも切断UIを出す。
            this.gameController?.showSelfDisconnected();
          },
          onReconnected: () => {
            showToast(
              "再接続しました",
              "接続が回復しました。",
              ToastColor.Success,
            );
            this.gameController?.hideSelfDisconnected();
            // 切断中に変わった部屋の顔ぶれを取り直す（切断中の GameOver・勝敗はサーバーが
            // 付け替えの完了時に送り直す。不具合 2026-11-11 online #5）
            if (this.gameController) {
              try { this.connection?.roomInfoNotificationRequest({}); } catch { /* 部屋に居なければ不要 */ }
            }
          },
          onProgress: (stage) => {
            if (this.connectCancelled) return;
            const idx = OnlineMode.CONNECT_STEPS.findIndex((s) => s.key === stage);
            if (idx >= 0) this.renderConnectSteps(idx + 1);
          },
        },
      );
      if (!connection) {
        throw new Error("Failed to create GameConnection");
      }
      await connection.ready();
      if (this.connectCancelled) return;
      connectionEstablished = true;
      this.connection = connection;
      (window as any)._olConn = connection; // E2Eテスト用フック（再接続検証など）

      console.log(await connection.sendBinaryPing());
      console.log(await connection.sendJsonPing());

      // サーバーとの時刻オフセットを確定（開始同期・マージン公平性の基盤）
      try {
        await connection.syncClock();
      } catch (e) {
        this.logger.warn("Clock sync failed (continuing with offset=0):", e);
      }
      if (this.connectCancelled) return;
      this.renderConnectSteps(OnlineMode.CONNECT_STEPS.length);

      this.onlineTopPage();

      this.logger.info("Successfully connected to the online server.");
    } catch (e) {
      if (this.connectCancelled) return;
      this.logger.error("Failed to connect to the online server:", e);
      // ready() が失敗した場合 this.connection は未セットのため、
      // 半開きの PeerConnection/WebSocket をここで明示的に解放する。
      try {
        connection?.close();
      } catch { }
      this.renderConnectError(`${e}`);
    }
  }

  public async init() {
    await this.ensureUserName();
    await this.attemptConnect();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const tetlaboServerUrl = localStorage.getItem("tetlaboServerUrl");

  console.log("[ONLINE:INIT]", "WebSocket signaling URL:", tetlaboServerUrl);

  const onlineBtn = document.getElementById(
    "online-mode-button",
  ) as HTMLButtonElement | null;
  if (onlineBtn) {
    onlineBtn.onclick = () => {
      const onlineMode = new OnlineMode();
      onlineMode.init();
    };
  }
});
