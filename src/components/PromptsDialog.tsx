import { useEffect, useRef, useState } from "react";
import { api, errorMessage, isAppError, type Prompt } from "../lib/api";
import { usePrompts } from "../state/prompts";
import { useStore } from "../state/store";
import { Modal } from "./Dialogs";
import { IconPlus } from "./icons";

/** What is being written: a new prompt, or one there is (`original`) as it was when it was opened. */
interface Draft {
  original: string | null;
  name: string;
  text: string;
  /** The mark of the text it began as; null to save whatever the file now holds. */
  expected: string | null;
  /** What it began as, to tell whether anything was changed. */
  from: { name: string; text: string };
}

const blank = (): Draft => ({ original: null, name: "", text: "", expected: null, from: { name: "", text: "" } });
const opened = (p: Prompt): Draft => ({ original: p.name, name: p.name, text: p.text, expected: p.mark, from: { name: p.name, text: p.text } });

/** Something to be answered before going on. */
interface Question {
  text: string;
  detail?: string[];
  ok: string;
  go: () => void;
}

/** What was done while the dialog was open, for a block being set up to follow. */
export interface PromptsDone {
  /** The last one made. */
  made: string | null;
  /** Those given another name, in order. */
  renamed: Array<[from: string, to: string]>;
}

/** The system prompts: a list, and the one that is being written. */
export function PromptsDialog({ onClose }: { onClose: (done: PromptsDone) => void }) {
  const list = usePrompts((s) => s.list) ?? [];
  const config = useStore((s) => s.config);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [said, setSaid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [busy, setBusy] = useState(false);
  const done = useRef<PromptsDone>({ made: null, renamed: [] });

  useEffect(() => {
    void usePrompts.getState().load();
  }, []);

  const current = draft?.original ? list.find((p) => p.name === draft.original) : undefined;
  const changed = draft !== null && (draft.name !== draft.from.name || draft.text !== draft.from.text);

  /** The blocks that use a prompt, each with its workspace. */
  const users = (name: string) =>
    config.workspaces.flatMap((w) => w.projects.flatMap((p) => p.blocks.filter((b) => b.prompt === name).map((b) => `${w.name} › ${b.name}`)));

  /** Do something that leaves the draft behind: asked first when it would be lost. */
  const leaving = (go: () => void) => {
    const next = () => {
      setQuestion(null);
      setError(null);
      setSaid(false);
      go();
    };
    if (!changed) return next();
    setQuestion({ text: "這份還沒儲存，離開後這次的修改就沒了。", ok: "放棄修改", go: next });
  };
  const close = () => {
    if (question) setQuestion(null);
    else leaving(() => onClose(done.current));
  };

  const edit = (change: Partial<Draft>) => {
    setSaid(false);
    setDraft((d) => d && { ...d, ...change });
  };

  const save = async () => {
    if (!draft || busy) return;
    setBusy(true);
    setError(null);
    try {
      const name = draft.name.trim();
      const next = await api.promptSave(draft.original, name, draft.text, draft.expected);
      useStore.setState({ config: next });
      if (draft.original === null) done.current.made = name;
      else if (draft.original !== name) {
        done.current.renamed.push([draft.original, name]);
        if (done.current.made === draft.original) done.current.made = name;
      }
      await usePrompts.getState().load();
      const kept = usePrompts.getState().list?.find((p) => p.name === name);
      setDraft(kept ? opened(kept) : null);
      setSaid(true);
    } catch (e) {
      setError(errorMessage(e));
      // Said once: saving again is then the user's answer.
      if (isAppError(e) && e.kind === "conflict") edit({ expected: null });
    } finally {
      setBusy(false);
    }
  };

  const remove = (name: string) => {
    const using = users(name);
    const go = async () => {
      setQuestion(null);
      try {
        await api.promptDelete(name);
        if (done.current.made === name) done.current.made = null;
        await usePrompts.getState().load();
        setDraft(null);
        setSaid(false);
        setError(null);
      } catch (e) {
        setError(errorMessage(e));
      }
    };
    setQuestion({
      text: using.length > 0 ? `刪除「${name}」？這些區塊正在用它，下次啟動時要重新選：` : `刪除「${name}」？目前沒有區塊在用它。`,
      detail: using,
      ok: "刪除（進資源回收筒）",
      go: () => void go(),
    });
  };

  return (
    <Modal title="系統提示詞" onClose={close} wide>
      <p className="muted">
        寫一次，哪個 workspace 的 Claude Code 區塊都選得到；選了之後，那個區塊每次啟動都帶著它。例如角色、工作流程，或不要碰的東西。
      </p>
      <div className="prompts" inert={question !== null}>
        <div className="prompts-list">
          <button type="button" className="prompt-new" onClick={() => leaving(() => setDraft(blank()))}>
            <IconPlus /> 新增一份
          </button>
          {list.map((p) => {
            const count = users(p.name).length;
            return (
              <button
                type="button"
                key={p.name}
                className={`prompt-item${draft?.original === p.name ? " is-picked" : ""}`}
                aria-current={draft?.original === p.name}
                title={p.name}
                onClick={() => draft?.original !== p.name && leaving(() => setDraft(opened(p)))}
              >
                <span className="prompt-name">{p.name}</span>
                {p.problem ? <span className="prompt-problem">無法使用</span> : count > 0 && <span className="muted">{count} 個區塊</span>}
              </button>
            );
          })}
        </div>
        {draft ? (
          <form
            className="prompt-editor"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {current?.problem && <p className="notice">這個檔案無法使用：{current.problem}。可以在這裡重寫，或打開資料夾處理。</p>}
            <label className="field">
              <span>名稱</span>
              <input
                key={draft.original ?? "new"}
                autoFocus={draft.original === null}
                value={draft.name}
                maxLength={80}
                spellCheck={false}
                placeholder="例如 小步提交"
                onChange={(e) => edit({ name: e.target.value })}
              />
            </label>
            <label className="field prompt-text">
              <span>內容</span>
              <textarea
                value={draft.text}
                spellCheck={false}
                placeholder={"例如：\n每次只改一件事。\n改完先測試。\n等我同意才提交。"}
                onChange={(e) => edit({ text: e.target.value })}
              />
            </label>
            <div className="prompt-actions">
              {draft.original !== null && (
                <button type="button" className="ghost prompt-delete" onClick={() => remove(draft.original as string)}>
                  刪除…
                </button>
              )}
              {said && !changed && (
                <span className="muted" role="status">
                  已儲存
                </span>
              )}
              <button type="submit" className="primary" disabled={busy || !changed || !draft.name.trim() || !draft.text.trim()}>
                儲存
              </button>
            </div>
          </form>
        ) : (
          <div className="prompt-editor is-empty muted">{list.length === 0 ? "還沒有系統提示詞。先新增一份。" : "選一份來看或修改。"}</div>
        )}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {question && (
        <div className="prompt-question" role="alertdialog" aria-label={question.text}>
          <p>{question.text}</p>
          {question.detail && question.detail.length > 0 && (
            <ul>
              {question.detail.map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          )}
          <div>
            <button type="button" onClick={() => setQuestion(null)}>
              取消
            </button>
            <button type="button" className="danger" autoFocus onClick={question.go}>
              {question.ok}
            </button>
          </div>
        </div>
      )}
      <div className="modal-actions">
        <button type="button" className="prompts-folder" onClick={() => void api.promptsReveal().catch((e) => setError(errorMessage(e)))}>
          開啟資料夾
        </button>
        <button type="button" className="prompts-close" onClick={close}>
          關閉
        </button>
      </div>
    </Modal>
  );
}
