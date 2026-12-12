/** The drawing component itself, kept in its own file so it is only fetched when a whiteboard is shown. */
import { useEffect, useRef, useState } from "react";
import { Excalidraw, exportToBlob, exportToCanvas, exportToSvg, getCommonBounds, getSceneVersion, MainMenu, serializeAsJSON } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { useTheme } from "../lib/theme";

interface Props {
  initial: ExcalidrawInitialDataState;
  /** Called with a short description of the drawing whenever the component reports anything. */
  onChanged: (signature: string) => void;
  /** Called once the component can be asked for the drawing: as the text of its file, or as a picture. */
  onReady: (
    canvas: ExcalidrawImperativeAPI,
    serialize: () => string,
    toImage: (fitted?: boolean) => Promise<Picture | null>,
    toRegion: (region: Region) => Promise<Blob | null>,
  ) => void;
}

/** A picture of the drawing; `shrunk` when it was too large to be made at its own size. */
export interface Picture {
  image: Blob;
  shrunk: boolean;
}

/** A rectangle of the window, in the pointer's own measure. */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The longest side a picture of a region, or one that is to be fitted, may have, in pixels. */
const REGION_MOST = 4096;
/** The ground left around a picture of the drawing. */
const PADDING = 24;

/**
 * What of the drawing lies in a rectangle marked on screen, as a PNG: drawn
 * afresh rather than taken off the screen, so it is sharp and on the drawing's
 * own light ground like every other picture of it. Null when nothing is drawn.
 */
async function regionImage(canvas: ExcalidrawImperativeAPI, region: Region): Promise<Blob | null> {
  const elements = canvas.getSceneElements();
  if (elements.length === 0) return null;
  const state = canvas.getAppState();
  const zoom = state.zoom.value;
  // The rectangle as a place on the drawing.
  const left = (region.x - state.offsetLeft) / zoom - state.scrollX;
  const top = (region.y - state.offsetTop) / zoom - state.scrollY;
  const width = region.width / zoom;
  const height = region.height / zoom;
  const scale = Math.min(Math.max(1, zoom * 2), 4, REGION_MOST / Math.max(width, height));
  const [minX, minY] = getCommonBounds(elements);
  const whole = await exportToCanvas({
    elements,
    appState: { ...state, exportBackground: false, exportWithDarkMode: false },
    files: canvas.getFiles(),
    exportPadding: 0,
    getDimensions: (w: number, h: number) => ({ width: Math.ceil(w * scale), height: Math.ceil(h * scale), scale }),
  });
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(width * scale));
  out.height = Math.max(1, Math.round(height * scale));
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = state.viewBackgroundColor || "#ffffff";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(whole, (minX - left) * scale, (minY - top) * scale);
  return new Promise((resolve) => out.toBlob(resolve, "image/png"));
}

/**
 * The drawing as a PNG: what is selected, or all of it when nothing is.
 * Always on the drawing's own light ground, which reads best elsewhere.
 * Null when there is nothing to show.
 */
async function drawingImage(canvas: ExcalidrawImperativeAPI, fitted: boolean): Promise<Picture | null> {
  const all = canvas.getSceneElements();
  const state = canvas.getAppState();
  const chosen = all.filter((e) => state.selectedElementIds[e.id]);
  const elements = chosen.length > 0 ? chosen : all;
  if (elements.length === 0) return null;
  const [minX, minY, maxX, maxY] = getCommonBounds(elements);
  // Only a picture that is to be fitted is made smaller, and only when it is too large.
  const shrunk = fitted && Math.max(maxX - minX, maxY - minY) + 2 * PADDING > REGION_MOST;
  const image = await exportToBlob({
    elements,
    appState: { ...state, exportBackground: true, exportWithDarkMode: false, exportEmbedScene: false },
    files: canvas.getFiles(),
    mimeType: "image/png",
    exportPadding: PADDING,
    ...(shrunk ? { maxWidthOrHeight: REGION_MOST } : {}),
  });
  return { image, shrunk };
}

/** A saved drawing as a picture that fits whatever holds it; null when nothing is drawn. */
export async function sceneSvg(
  scene: { elements: unknown[]; appState: Record<string, unknown>; files: Record<string, unknown> },
  dark: boolean,
): Promise<SVGSVGElement | null> {
  const elements = (scene.elements as { isDeleted?: boolean }[]).filter((e) => !e.isDeleted);
  if (elements.length === 0) return null;
  const svg = await exportToSvg({
    elements: elements as never,
    appState: { ...scene.appState, exportBackground: true, exportWithDarkMode: dark },
    files: scene.files as never,
    exportPadding: 24,
  });
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  return svg;
}

export default function WhiteboardCanvas({ initial, onChanged, onReady }: Props) {
  const [canvas, setCanvas] = useState<ExcalidrawImperativeAPI | null>(null);
  /** The same look as the rest of Flurry. */
  const theme = useTheme((s) => s.theme);
  const ready = useRef(onReady);
  ready.current = onReady;

  useEffect(() => {
    if (!canvas) return;
    ready.current(
      canvas,
      () => serializeAsJSON(canvas.getSceneElements(), canvas.getAppState(), canvas.getFiles(), "local"),
      (fitted = false) => drawingImage(canvas, fitted),
      (region) => regionImage(canvas, region),
    );
  }, [canvas]);

  return (
    <Excalidraw
      excalidrawAPI={setCanvas}
      initialData={initial}
      langCode="zh-TW"
      theme={theme}
      onChange={(elements, appState, files) => {
        onChanged(
          `${getSceneVersion(elements)}|${elements.length}|${Object.keys(files).length}|${appState.viewBackgroundColor}|${appState.gridModeEnabled}`,
        );
      }}
      UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: false } }}
    >
      {/* Only what works on a drawing that lives in one file on this computer. */}
      <MainMenu>
        <MainMenu.DefaultItems.SaveAsImage />
        <MainMenu.DefaultItems.SearchMenu />
        <MainMenu.DefaultItems.ClearCanvas />
        <MainMenu.Separator />
        <MainMenu.DefaultItems.ChangeCanvasBackground />
      </MainMenu>
    </Excalidraw>
  );
}
