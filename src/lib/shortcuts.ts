/** Every keyboard shortcut Flurry has, for the table the user can look them up in. Keep it in step with the code that handles them. */

export interface Shortcut {
  /** The keys, each one as written on the keyboard; pressed together. */
  keys: string[];
  what: string;
}

export interface ShortcutGroup {
  /** Where the keys work. */
  where: string;
  shortcuts: Shortcut[];
}

export const SHORTCUTS: ShortcutGroup[] = [
  {
    where: "任何地方",
    shortcuts: [
      { keys: ["Ctrl", "Shift", "A"], what: "到下一個需要你的區塊" },
      { keys: ["Ctrl", "Shift", "B"], what: "回到跳過去之前的地方（在多視窗裡回到原本那一格）；再按一次回到按下時的地方" },
      { keys: ["Ctrl", "Shift", "S"], what: "標註剪貼簿裡的截圖，送給 agent" },
      { keys: ["F11"], what: "進入或離開專心模式" },
      { keys: ["Esc"], what: "關閉對話框或選單" },
    ],
  },
  {
    where: "終端機",
    shortcuts: [
      { keys: ["Ctrl", "C"], what: "有選取文字時複製；沒有選取時交給程式（通常是中斷）" },
      { keys: ["Ctrl", "V"], what: "貼上" },
    ],
  },
  {
    where: "目錄（檔案清單有焦點時）",
    shortcuts: [
      { keys: ["↑"], what: "選上一個" },
      { keys: ["↓"], what: "選下一個" },
      { keys: ["→"], what: "展開資料夾" },
      { keys: ["←"], what: "收合資料夾" },
      { keys: ["Enter"], what: "展開或收合資料夾" },
      { keys: ["F2"], what: "重新命名" },
      { keys: ["Delete"], what: "刪除" },
    ],
  },
  {
    where: "白板",
    shortcuts: [{ keys: ["Esc"], what: "框選要複製或送出的範圍時，取消框選" }],
  },
  {
    where: "截圖標註",
    shortcuts: [{ keys: ["Ctrl", "V"], what: "在畫布上再貼一張截圖" }],
  },
  {
    where: "監控板",
    shortcuts: [{ keys: ["Ctrl", "滾輪"], what: "放大或縮小" }],
  },
];

/** The keys as one line, e.g. "Ctrl+Shift+A". */
export function keysLabel(keys: string[]): string {
  return keys.join("+");
}
