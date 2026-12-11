import { useEffect, useRef, useState } from "react";
import { api, errorMessage, type Block } from "../lib/api";
import { parseScene } from "../lib/board";
import { useTheme } from "../lib/theme";
import { KindIcon } from "./icons";

/**
 * A whiteboard as a picture of its file, for where the drawing component
 * cannot work: on a windows block shown at another size. Nothing can be
 * changed here, and the file is only read.
 */
export function WhiteboardStill({ block }: { block: Block }) {
  const theme = useTheme((s) => s.theme);
  const holder = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState<string | null>(null);
  const path = `${block.cwd.replace(/[\\/]+$/, "")}\\${block.file}`;

  useEffect(() => {
    let alive = true;
    let seen: number | null = null;
    const draw = async () => {
      try {
        const file = await api.boardRead(block.id);
        const scene = parseScene(file.content);
        const { sceneSvg } = await import("./WhiteboardCanvas");
        const svg = await sceneSvg(scene, theme === "dark");
        if (!alive) return;
        seen = file.mtime;
        holder.current?.replaceChildren(...(svg ? [svg] : []));
        setNote(svg ? null : "空白的白板");
      } catch (e) {
        if (!alive) return;
        holder.current?.replaceChildren();
        setNote(errorMessage(e));
      }
    };
    void draw();
    // What is drawn elsewhere, or was still being saved, shows up by itself.
    const timer = window.setInterval(async () => {
      const now = await api.boardStat(block.id).catch(() => null);
      if (alive && now !== seen) void draw();
    }, 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [block.id, block.cwd, block.file, theme]);

  return (
    <section className="block-view">
      <header className="block-header">
        <span className="block-icon">
          <KindIcon kind={block.kind} />
        </span>
        <h1>{block.name}</h1>
        <span className="block-meta" title={path}>
          <span className="meta-cwd">{path}</span>
        </span>
        <span className="status-chip" title="版面回到 100% 才能畫">
          僅供檢視
        </span>
      </header>
      <div className="whiteboard-still">
        <div className="still-picture" ref={holder} />
        {note && <p className="muted">{note}</p>}
      </div>
    </section>
  );
}
