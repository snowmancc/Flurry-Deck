/** The small menu that opens under a button or at a right-click. */
import { useEffect, useRef, useState, type MouseEvent } from "react";

export interface MenuItem {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  /** One of a set of choices: whether it is the one in force. Menus with choices keep a column for the mark. */
  checked?: boolean;
  /** A few words at the far side, such as how the thing is doing. */
  note?: string;
  /** The note is something to look at, not just a fact. */
  noteNew?: boolean;
  onSelect: () => void;
}

/** A line between groups of items, or a few words over a group. */
export type MenuEntry = MenuItem | { separator: true } | { heading: string };

export interface MenuState {
  x: number;
  y: number;
  items: MenuEntry[];
}

export function ContextMenu({ menu, onClose }: { menu: MenuState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });

  // Keep the menu inside the window.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPos({
      left: Math.max(4, Math.min(menu.x, window.innerWidth - width - 4)),
      top: Math.max(4, Math.min(menu.y, window.innerHeight - height - 4)),
    });
  }, [menu]);

  useEffect(() => {
    const onDown = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  const marks = menu.items.some((item) => "checked" in item && item.checked !== undefined);

  return (
    <div ref={ref} className="menu" role="menu" style={pos}>
      {menu.items.map((item, i) =>
        "separator" in item ? (
          <div key={i} className="menu-separator" role="separator" />
        ) : "heading" in item ? (
          <div key={i} className="menu-heading" title={item.heading}>
            {item.heading}
          </div>
        ) : (
          <button
            key={i}
            role={item.checked === undefined ? "menuitem" : "menuitemradio"}
            aria-checked={item.checked}
            className={item.danger ? "menu-danger" : undefined}
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
          >
            {marks && (
              <span className="menu-mark" aria-hidden="true">
                {item.checked ? "✓" : ""}
              </span>
            )}
            <span className="menu-label">{item.label}</span>
            {item.note && <span className={`menu-note${item.noteNew ? " is-new" : ""}`}>{item.note}</span>}
          </button>
        ),
      )}
    </div>
  );
}

/** Where a menu for this click goes: under a button, or at the pointer of a right-click. */
export function menuAt(e: MouseEvent, items: MenuEntry[]): MenuState {
  e.preventDefault();
  e.stopPropagation();
  const anchored = e.type === "click";
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return { x: anchored ? rect.left : e.clientX, y: anchored ? rect.bottom + 4 : e.clientY, items };
}
