/** The surface a screenshot is marked on, in its own file so the drawing component is only fetched when asked for. */
import { useEffect, useRef, useState } from "react";
import { convertToExcalidrawElements, Excalidraw, exportToBlob, getCommonBounds, MainMenu } from "@excalidraw/excalidraw";
import type { BinaryFileData, ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import type { Shot } from "../lib/annotate";
import { useTheme } from "../lib/theme";

/** What the surface can be asked once it is there. */
export interface Marked {
  /** Whether anything is on it. */
  isEmpty(): boolean;
  /** All of it as a PNG; `shrunk` when it was too large to be made at its own size. Null when empty. */
  toPicture(): Promise<{ image: Blob; shrunk: boolean } | null>;
}

/** The longest side the picture given to an agent may have, in pixels. */
const PICTURE_MOST = 4096;
/** The ground left around it. */
const PADDING = 8;
/** The pen's colour: one that shows on most screens. */
const PEN = "#e03131";

function startingWith(shot: Shot | null): ExcalidrawInitialDataState {
  const appState = { currentItemStrokeColor: PEN, currentItemStrokeWidth: 2, currentItemRoughness: 0, viewBackgroundColor: "#ffffff" };
  if (!shot) return { appState };
  const id = "clipboard-shot" as BinaryFileData["id"];
  return {
    appState,
    elements: convertToExcalidrawElements([{ type: "image", x: 0, y: 0, width: shot.width, height: shot.height, fileId: id }]),
    files: { [id]: { id, dataURL: shot.dataURL as BinaryFileData["dataURL"], mimeType: "image/png", created: Date.now() } },
  };
}

export default function AnnotateCanvas({ shot, onReady }: { shot: Shot | null; onReady: (marked: Marked) => void }) {
  const [canvas, setCanvas] = useState<ExcalidrawImperativeAPI | null>(null);
  const theme = useTheme((s) => s.theme);
  const [initial] = useState(() => startingWith(shot));
  const ready = useRef(onReady);
  ready.current = onReady;

  useEffect(() => {
    if (!canvas) return;
    // This surface has one use: the pen is in hand from the start, and the whole picture is in view.
    // Asked for once the component has settled: any sooner and it goes back to its own first tool.
    const fit = window.setTimeout(() => {
      canvas.setActiveTool({ type: "freedraw" });
      const elements = canvas.getSceneElements();
      if (elements.length > 0) canvas.scrollToContent(elements, { fitToContent: true, animate: false });
    }, 50);
    ready.current({
      isEmpty: () => canvas.getSceneElements().length === 0,
      async toPicture() {
        const elements = canvas.getSceneElements();
        if (elements.length === 0) return null;
        const [minX, minY, maxX, maxY] = getCommonBounds(elements);
        const shrunk = Math.max(maxX - minX, maxY - minY) + 2 * PADDING > PICTURE_MOST;
        const image = await exportToBlob({
          elements,
          appState: { ...canvas.getAppState(), exportBackground: true, exportWithDarkMode: false, exportEmbedScene: false, viewBackgroundColor: "#ffffff" },
          files: canvas.getFiles(),
          mimeType: "image/png",
          exportPadding: PADDING,
          ...(shrunk ? { maxWidthOrHeight: PICTURE_MOST } : {}),
        });
        return { image, shrunk };
      },
    });
    return () => window.clearTimeout(fit);
  }, [canvas]);

  return (
    <Excalidraw
      excalidrawAPI={setCanvas}
      initialData={initial}
      langCode="zh-TW"
      theme={theme}
      autoFocus
      UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false, toggleTheme: false } }}
    >
      <MainMenu>
        <MainMenu.DefaultItems.ClearCanvas />
      </MainMenu>
    </Excalidraw>
  );
}
