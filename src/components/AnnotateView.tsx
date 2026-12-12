/**
 * Marking a screenshot for an agent: what is on the clipboard is laid on a
 * drawing surface, a few strokes and words are added, and it is given to the
 * program of a CLI block the way a drawing from a whiteboard is. Nothing is
 * saved: closing it leaves no trace.
 */
import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { clipboardShot, lastShotTarget, rememberShotAtOnce, rememberShotTarget, shotSendsAtOnce, useAnnotate, type Shot } from "../lib/annotate";
import { api, errorMessage } from "../lib/api";
import { AGENT_LABEL } from "../lib/attention";
import { commandLabel } from "../lib/presets";
import { AFTER_PICTURE_MS, asTyped, BEFORE_ENTER_MS, ENTER, PASTE_PICTURE, takesPictures, WORDS_MOST } from "../lib/send";
import { useSessions } from "../state/sessions";
import { activeWorkspace, useStore } from "../state/store";
import type { Marked } from "./AnnotateCanvas";

const Canvas = lazy(() => import("./AnnotateCanvas"));

const wait = (ms: number) => new Promise((done) => window.setTimeout(done, ms));

export function AnnotateView() {
  const close = useAnnotate((s) => s.close);
  const config = useStore((s) => s.config);
  const sessions = useSessions((s) => s.sessions);
  const agents = useSessions((s) => s.agents);
  /** What was on the clipboard when this was opened; undefined until it has been looked at. */
  const [shot, setShot] = useState<Shot | null | undefined>(undefined);
  const [chosen, setChosen] = useState(lastShotTarget);
  const [words, setWords] = useState("");
  const [atOnce, setAtOnce] = useState(shotSendsAtOnce);
  const [busy, setBusy] = useState(false);
  const marked = useRef<Marked | null>(null);

  useEffect(() => {
    let alive = true;
    clipboardShot()
      .then((found) => alive && setShot(found))
      .catch((e) => {
        if (!alive) return;
        useStore.getState().setError(`無法讀取剪貼簿的圖片：${errorMessage(e)}`);
        setShot(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  const targets = (activeWorkspace(config)?.projects ?? [])
    .flatMap((p) => p.blocks)
    .filter((b) => b.kind === "cli" && sessions[b.id]?.running);
  const target = targets.find((b) => b.id === chosen) ?? targets[0];
  /** A program that is not Claude Code has no use for a picture, and a marked screenshot is nothing else. */
  const plain = target ? !takesPictures(sessions[target.id]?.command ?? "") : false;

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!target || plain || busy) return;
    const setError = useStore.getState().setError;
    const session = useSessions.getState().sessions[target.id];
    if (!session?.running) {
      setError(`「${target.name}」已經結束，沒有送達。`);
      return;
    }
    setBusy(true);
    try {
      const picture = await marked.current?.toPicture();
      if (!picture) {
        setError("還沒有東西可以送：先貼上截圖（Ctrl+V），或畫點什麼。");
        return;
      }
      const typed = asTyped(words);
      await navigator.clipboard.write([new ClipboardItem({ "image/png": picture.image })]);
      await api.sessionWrite(session.id, PASTE_PICTURE);
      // The program reads the clipboard itself: the words follow once it has had the time.
      if (typed) {
        await wait(AFTER_PICTURE_MS);
        await api.sessionWrite(session.id, typed);
      }
      if (atOnce) {
        // Not before the agent has the picture: Enter any sooner would send the words without it.
        await wait(BEFORE_ENTER_MS);
        await api.sessionWrite(session.id, ENTER);
      }
      rememberShotTarget(target.id);
      setError(null);
      useStore.getState().setNotice(picture.shrunk ? "截圖很大，已縮小後送出。" : null);
      useAnnotate.getState().say(atOnce ? `已送出給 ${target.name}` : `已送到 ${target.name}`);
      close();
    } catch (err) {
      setError(`沒有送達「${target.name}」：${errorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="annotate" role="dialog" aria-modal="true" aria-label="截圖標註">
      <header className="annotate-head">
        <h2>截圖標註</h2>
        <span className="muted">
          {shot === null ? "剪貼簿裡沒有圖片：先用系統的截圖工具截圖，再到畫布上按 Ctrl+V 貼上。" : "在畫布上按 Ctrl+V 可以再貼一張。不會存檔，關掉就沒了。"}
        </span>
        <button type="button" className="annotate-close" onClick={close}>
          關閉
        </button>
      </header>
      <div className="annotate-canvas">
        {shot !== undefined && (
          <Suspense fallback={<p className="muted annotate-loading">載入中…</p>}>
            <Canvas shot={shot} onReady={(m) => (marked.current = m)} />
          </Suspense>
        )}
      </div>
      <form className="annotate-foot" onSubmit={(e) => void send(e)}>
        {target ? (
          <>
            <label className="annotate-target">
              <span>送給</span>
              <select aria-label="送給" value={target.id} onChange={(e) => setChosen(e.target.value)}>
                {targets.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}（{commandLabel(sessions[b.id]?.command ?? "")}
                    {agents[b.id] ? `・${AGENT_LABEL[agents[b.id].state]}` : ""}）
                  </option>
                ))}
              </select>
            </label>
            <input
              className="annotate-words"
              aria-label="要說的話"
              value={words}
              maxLength={WORDS_MOST}
              spellCheck={false}
              disabled={plain}
              placeholder="要說的話（可不填），例如：血條跟頭像重疊"
              onChange={(e) => setWords(e.target.value)}
            />
            {plain ? (
              <span className="notice annotate-plain">「{target.name}」不是 Claude Code，收不了圖片。</span>
            ) : (
              <label className="send-at-once annotate-at-once" title="勾選後會替你按 Enter；不勾選就停在它的輸入列，由你送出">
                <input
                  type="checkbox"
                  checked={atOnce}
                  onChange={(e) => {
                    rememberShotAtOnce(e.target.checked);
                    setAtOnce(e.target.checked);
                  }}
                />
                <span>直接送出</span>
              </label>
            )}
            <button type="submit" className="primary" disabled={plain || busy || shot === undefined}>
              {busy ? "送出中…" : atOnce ? "送出" : "送到輸入列"}
            </button>
          </>
        ) : (
          <span className="notice annotate-plain">這個 workspace 沒有執行中的 CLI 區塊：先啟動要收圖的 agent，再回來送。</span>
        )}
      </form>
    </div>,
    document.body,
  );
}
