-- NAZO のデータ。worker/nazo.ts。中身はリポジトリに置かず、scripts/nazo.ts で作者の手元から上げる。
-- 表が空のあいだは、画面に入口も出ない。
CREATE TABLE nazo_items (
  k     TEXT PRIMARY KEY,     -- 外に出す名前（意味のない文字列）。'_meta' は全体の設定
  sort  INTEGER NOT NULL,     -- 並び順
  body  TEXT NOT NULL,        -- JSON（形は worker/nazo_core.ts の NazoItem / NazoMeta）
  rev   INTEGER NOT NULL      -- 上げた回ごとの番号（古い回の行を消すのに使う）
);
