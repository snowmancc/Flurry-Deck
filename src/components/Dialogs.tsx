import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, errorMessage, type BlockKind } from "../lib/api";
import { boardFileName } from "../lib/board";
import { folderName, PRESETS } from "../lib/presets";
import { promptFor } from "../lib/prompts";
import { keysLabel, SHORTCUTS } from "../lib/shortcuts";
import { usePrompts } from "../state/prompts";
import { useSessions } from "../state/sessions";
import { useStore, type BlockRequest, type ConfirmRequest, type NameRequest } from "../state/store";
import { KindIcon } from "./icons";
import { PromptsDialog } from "./PromptsDialog";

export function Modal({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`modal${wide ? " is-wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

function ConfirmDialog({ request, resolve }: { request: ConfirmRequest; resolve: (ok: boolean) => void }) {
  const close = useStore((s) => s.closeDialog);
  const answer = (ok: boolean) => {
    useStore.setState({ dialog: null });
    resolve(ok);
  };
  return (
    <Modal title={request.title} onClose={close}>
      <p style={{ whiteSpace: "pre-line" }}>{request.message}</p>
      {request.detail && <p className="muted">{request.detail}</p>}
      <div className="modal-actions">
        <button onClick={() => answer(false)}>取消</button>
        <button className={request.danger ? "danger" : "primary"} autoFocus onClick={() => answer(true)}>
          {request.okLabel}
        </button>
      </div>
    </Modal>
  );
}

function NameDialog({ request, resolve }: { request: NameRequest; resolve: (name: string | null) => void }) {
  const close = useStore((s) => s.closeDialog);
  const [name, setName] = useState(request.initial ?? "");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (request.selectTo === undefined) input.current?.select();
    else input.current?.setSelectionRange(0, request.selectTo);
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    useStore.setState({ dialog: null });
    resolve(trimmed);
  };
  return (
    <Modal title={request.title} onClose={close}>
      <form onSubmit={submit}>
        <label className="field">
          <span>{request.label}</span>
          <input
            ref={input}
            autoFocus
            value={name}
            spellCheck={false}
            maxLength={request.maxLength ?? 80}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="modal-actions">
          <button type="button" onClick={close}>
            取消
          </button>
          <button type="submit" className="primary" disabled={!name.trim()}>
            {request.okLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const KINDS: Array<{ kind: BlockKind; label: string; hint: string; available: boolean }> = [
  { kind: "cli", label: "CLI", hint: "終端機，可直接啟動 AI agent", available: true },
  { kind: "directory", label: "目錄", hint: "瀏覽、預覽與管理檔案", available: true },
  { kind: "whiteboard", label: "白板", hint: "畫圖與發想，存成檔案", available: true },
  { kind: "changes", label: "變更", hint: "還沒提交的變更，提交前檢查", available: true },
  { kind: "split", label: "多視窗", hint: "把畫面分成幾格，同時操作幾個工作區塊", available: true },
  { kind: "windows", label: "監控板", hint: "把工作區塊擺成視窗，只看不操作", available: true },
];

/** Which system prompt the block's agent is started with, and the whole of what it says. */
function PromptField({ value, onChange, onManage }: { value: string; onChange: (name: string) => void; onManage: () => void }) {
  const known = usePrompts((s) => s.list);
  const list = known ?? [];
  const chosen = list.find((p) => p.name === value);
  return (
    <div className="field">
      <label htmlFor="block-prompt">系統提示詞</label>
      {list.length === 0 && !value ? (
        <div className="input-row prompt-none">
          <span className="muted">清單是空的。先建立一份，就能在這裡選。</span>
          <button type="button" onClick={onManage}>
            建立…
          </button>
        </div>
      ) : (
        <div className="input-row">
          <select id="block-prompt" value={value} onChange={(e) => onChange(e.target.value)}>
            <option value="">無</option>
            {value && !chosen && <option value={value}>{value}（找不到）</option>}
            {list.map((p) => (
              <option key={p.name} value={p.name} disabled={p.problem !== null}>
                {p.name}
                {p.problem ? "（無法使用）" : ""}
              </option>
            ))}
          </select>
          <button type="button" onClick={onManage}>
            管理…
          </button>
        </div>
      )}
      {value && known && !chosen && <p className="notice">找不到這份系統提示詞，請重新選一份，或選「無」。</p>}
      {chosen && !chosen.problem && <pre className="prompt-preview">{chosen.text}</pre>}
      {value && (
        <span className="muted">
          每次啟動都附加在 Claude Code 原本的指示後面，整場對話都有效；只想交代一件事，直接打給它就好。它是要求，不是限制：真的不能做的事要靠權限設定。
        </span>
      )}
    </div>
  );
}

function BlockDialog({ request }: { request: BlockRequest }) {
  const close = useStore((s) => s.closeDialog);
  const editing = request.block;
  const [kind, setKind] = useState<string>(editing?.kind ?? "cli");
  const isCli = kind === "cli";
  const isBoard = kind === "whiteboard";
  /** A block that shows other blocks has no folder of its own. */
  const isWindows = kind === "windows" || kind === "split";
  const folderLabel = isCli ? "啟動目錄" : isBoard ? "存放的資料夾" : "資料夾";
  const [file, setFile] = useState(editing?.file ?? "");
  /** Whether the file name is still the one suggested from the name. */
  const [fileTouched, setFileTouched] = useState(Boolean(editing));
  const changeName = (value: string) => {
    setError(null);
    setName(value);
    if (!fileTouched) setFile(boardFileName(value));
  };
  const [name, setName] = useState(editing?.name ?? "");
  /** Whether the name is still the one suggested from the folder. */
  const [nameTouched, setNameTouched] = useState(Boolean(editing));
  const [cwd, setCwd] = useState(editing?.cwd ?? "");
  const [command, setCommand] = useState(editing?.command ?? "");
  const [prompt, setPrompt] = useState(editing?.prompt ?? "");
  /** The list of system prompts is open over this dialog. */
  const [managing, setManaging] = useState(false);
  const takesPrompt = isCli ? promptFor(command) : "no";
  useEffect(() => {
    void usePrompts.getState().load();
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useSessions((s) => (editing ? Boolean(s.sessions[editing.id]?.running) : false));

  const changeCwd = (value: string) => {
    setError(null);
    setCwd(value);
    if (!nameTouched) changeName(folderName(value));
  };

  const browse = async () => {
    try {
      const picked = await open({ directory: true, multiple: false, title: `選擇${folderLabel}`, defaultPath: cwd || undefined });
      const dir = Array.isArray(picked) ? picked[0] : picked;
      if (dir) changeCwd(dir);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const withPrompt = takesPrompt === "yes" ? prompt : "";
    const known = new Set(
      (useStore.getState().config?.workspaces ?? []).flatMap((w) => w.projects).flatMap((p) => p.blocks).map((b) => b.id),
    );
    try {
      const config = editing
        ? await api.updateBlock(editing.id, name, cwd, command, file, withPrompt)
        : await api.createBlock(
            request.projectId as string,
            name,
            kind as BlockKind,
            cwd,
            isCli ? command : "",
            isBoard ? file : "",
            withPrompt,
          );
      useStore.setState({ config, dialog: null, error: null });
      // A CLI block just made starts at once; every later start is asked for.
      if (!editing && isCli) {
        const made = config.workspaces
          .flatMap((w) => w.projects)
          .find((p) => p.id === request.projectId)
          ?.blocks.find((b) => !known.has(b.id));
        if (made) void useSessions.getState().restart(made.id);
      }
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  const launchChanged = editing && isCli && (cwd.trim() !== editing.cwd || command.trim() !== editing.command);

  if (managing) {
    return (
      <PromptsDialog
        onClose={({ made, renamed }) => {
          setManaging(false);
          // The one chosen here may have another name by now; one just made is what a block without any was waiting for.
          const now = renamed.reduce((name, [from, to]) => (name === from ? to : name), prompt);
          setPrompt(now || (made ?? ""));
        }}
      />
    );
  }

  return (
    <Modal title={editing ? "工作區塊設定" : "新增工作區塊"} onClose={close}>
      <form onSubmit={submit}>
        <div className="field">
          <span>類型{editing ? "（建立後不能變更）" : ""}</span>
          <div className="kind-options" role="radiogroup" aria-label="類型">
            {KINDS.filter((k) => !editing || k.kind === editing.kind).map((k) => (
              <label
                key={k.kind}
                className={`kind-option${kind === k.kind ? " is-picked" : ""}${k.available ? "" : " is-disabled"}`}
              >
                <input
                  type="radio"
                  name="kind"
                  value={k.kind}
                  checked={kind === k.kind}
                  disabled={!k.available}
                  onChange={() => {
                    setError(null);
                    setKind(k.kind);
                  }}
                />
                <KindIcon kind={k.kind} />
                <span>
                  <strong>{k.label}</strong>
                  <span className="muted">{k.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
        {!isWindows && (
        <label className="field">
          <span>{folderLabel}</span>
          <div className="input-row">
            <input
              autoFocus={!editing}
              value={cwd}
              spellCheck={false}
              placeholder="例如 C:\projects\my-app"
              onChange={(e) => changeCwd(e.target.value)}
            />
            <button type="button" onClick={() => void browse()}>
              瀏覽…
            </button>
          </div>
        </label>
        )}
        <label className="field">
          <span>名稱</span>
          <input
            key={isWindows ? "alone" : "after-folder"}
            autoFocus={isWindows && !editing}
            value={name}
            maxLength={80}
            onChange={(e) => {
              changeName(e.target.value);
              setNameTouched(true);
            }}
          />
        </label>
        {isBoard && (
          <div className="field">
            <label htmlFor="block-file">檔名</label>
            <input
              id="block-file"
              value={file}
              spellCheck={false}
              maxLength={255}
              placeholder="例如 點子.excalidraw"
              onChange={(e) => {
                setError(null);
                setFile(e.target.value);
                setFileTouched(true);
              }}
            />
            <span className="muted">
              白板存成這個資料夾裡的 .excalidraw 檔。資料夾裡已經有這個檔案時，會直接開啟它，不會覆蓋。
            </span>
          </div>
        )}
        {isCli && (
          <div className="field">
            <label htmlFor="block-command">啟動指令</label>
            <input
              id="block-command"
              value={command}
              spellCheck={false}
              maxLength={500}
              placeholder="留空則開啟命令列"
              onChange={(e) => {
                setError(null);
                setCommand(e.target.value);
              }}
            />
            <div className="presets">
              {PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className={`chip${command.trim() === p.command ? " is-picked" : ""}`}
                  title={p.hint}
                  onClick={() => setCommand(p.command)}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <span className="muted">程式在啟動目錄執行，結束時這個區塊的工作階段也結束。含空白的引數請用雙引號括起來。</span>
          </div>
        )}
        {takesPrompt === "yes" && <PromptField value={prompt} onChange={setPrompt} onManage={() => setManaging(true)} />}
        {takesPrompt === "own" && (
          <div className="field">
            <span>系統提示詞</span>
            <span className="muted">啟動指令裡已經自己帶了系統提示詞，以它為準。</span>
          </div>
        )}
        {launchChanged && running && <p className="notice">目錄與指令的變更會在下次啟動時生效。</p>}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" onClick={close}>
            取消
          </button>
          <button type="submit" className="primary" disabled={busy || !name.trim() || (!isWindows && !cwd.trim()) || (isBoard && !file.trim())}>
            {editing ? "儲存" : "建立"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Every shortcut, by where it works, for the user to look up. */
function ShortcutsDialog() {
  const close = useStore((s) => s.closeDialog);
  return (
    <Modal title="快捷鍵" onClose={close} wide>
      <div className="shortcut-groups">
        {SHORTCUTS.map((group) => (
          <section key={group.where} className="shortcut-group">
            <h3>{group.where}</h3>
            <dl>
              {group.shortcuts.map((s) => (
                <div key={keysLabel(s.keys)} className="shortcut-row">
                  <dt aria-label={keysLabel(s.keys)}>
                    {s.keys.map((k, i) => (
                      <span key={i}>
                        {i > 0 && <span className="shortcut-plus">+</span>}
                        <kbd>{k}</kbd>
                      </span>
                    ))}
                  </dt>
                  <dd>{s.what}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <div className="modal-actions">
        <button className="primary" onClick={close}>
          知道了
        </button>
      </div>
    </Modal>
  );
}

export function Dialogs() {
  const dialog = useStore((s) => s.dialog);
  if (!dialog) return null;
  if (dialog.type === "confirm") return <ConfirmDialog request={dialog.request} resolve={dialog.resolve} />;
  if (dialog.type === "name") return <NameDialog request={dialog.request} resolve={dialog.resolve} />;
  if (dialog.type === "shortcuts") return <ShortcutsDialog />;
  if (dialog.type === "prompts") return <PromptsDialog onClose={() => useStore.getState().closeDialog()} />;
  return <BlockDialog request={dialog.request} />;
}
