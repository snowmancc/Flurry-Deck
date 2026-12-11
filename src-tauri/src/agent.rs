//! What agents say about themselves. Claude Code can run a command at set
//! moments of a session (its "hooks"): Flurry gives it one, for its own
//! terminals only, that hands each moment back to Flurry. Nothing of the
//! user's settings is touched: the hooks are passed on the command line.
//!
//! The command is this same program started with `--hook <event>`. It gets
//! the event's details on its input, leaves them as a file in a folder Flurry
//! reads, prints nothing and always succeeds, so it can never change what
//! the agent does.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{IsTerminal, Read};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const ENV_DIR: &str = "FLURRY_HOOK_DIR";
pub const ENV_BLOCK: &str = "FLURRY_BLOCK_ID";
pub const ENV_SESSION: &str = "FLURRY_SESSION_ID";

/// The most of an event's details that is read: some carry whole files.
const MOST: u64 = 1024 * 1024;

/// The moments Flurry asks to be told of, and which of them (by tool or kind) when not all.
const EVENTS: &[(&str, Option<&str>)] = &[
    ("SessionStart", None),
    ("UserPromptSubmit", None),
    ("PreToolUse", Some("AskUserQuestion|ExitPlanMode")),
    ("PermissionRequest", None),
    ("PostToolUse", None),
    ("PostToolUseFailure", None),
    ("Notification", None),
    ("Elicitation", None),
    ("ElicitationResult", None),
    ("Stop", None),
    ("StopFailure", None),
    ("SessionEnd", None),
];

/// What a hook left for Flurry.
#[derive(Serialize, Deserialize)]
struct Report {
    block: String,
    session: String,
    event: String,
    /// The event's details as given, when they could be read.
    payload: Option<Value>,
}

/// One thing an agent said about itself, as the view is told.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentEvent {
    pub block_id: String,
    /// The terminal session it came from, so that word from one that has ended is not taken for the next.
    pub session_id: String,
    /// "working", "permission", "question", "done", "error", or "idle" (nothing to say).
    pub state: &'static str,
    pub message: String,
    /// The command that goes on with this conversation, when the agent gave its id.
    pub resume: Option<String>,
}

/// When started as a hook: leave the report and say so. Never fails, never prints.
pub fn run_as_hook() -> bool {
    let args: Vec<String> = std::env::args().collect();
    let at = args.iter().position(|a| a == "--hook");
    let dir = std::env::var_os(ENV_DIR).filter(|d| !d.is_empty());
    // Also when the flag was lost on the way (an agent that runs the command
    // without its arguments): started inside one of Flurry's terminals with
    // its input fed by a program, this is not someone opening Flurry.
    if at.is_none() && (dir.is_none() || std::io::stdin().is_terminal()) {
        return false;
    }
    let mut text = String::new();
    let _ = std::io::stdin().take(MOST).read_to_string(&mut text);
    let payload: Option<Value> = serde_json::from_str(&text).ok();
    let event = at
        .and_then(|i| args.get(i + 1).cloned())
        .or_else(|| payload.as_ref().and_then(|p| p["hook_event_name"].as_str().map(str::to_string)))
        .unwrap_or_default();
    if let (Some(dir), Ok(block)) = (dir, std::env::var(ENV_BLOCK)) {
        let report = Report { block, session: std::env::var(ENV_SESSION).unwrap_or_default(), event, payload };
        let _ = leave(Path::new(&dir), &report);
    }
    true
}

fn leave(dir: &Path, report: &Report) -> std::io::Result<()> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let name = format!("{now:032}-{}", std::process::id());
    let part = dir.join(format!("{name}.part"));
    std::fs::write(&part, serde_json::to_vec(report).unwrap_or_default())?;
    // Under its final name only once it is whole.
    std::fs::rename(part, dir.join(format!("{name}.json")))
}

/// The settings that make Claude Code tell Flurry of its moments.
pub fn settings(exe: &Path) -> String {
    let program = exe.to_string_lossy().replace('\\', "/");
    let mut hooks = serde_json::Map::new();
    for (event, matcher) in EVENTS {
        let mut entry = json!({
            "hooks": [{ "type": "command", "command": program, "args": ["--hook", event], "timeout": 5 }]
        });
        if let Some(m) = matcher {
            entry["matcher"] = json!(m);
        }
        hooks.insert(event.to_string(), json!([entry]));
    }
    serde_json::to_string_pretty(&json!({ "hooks": hooks })).unwrap_or_default()
}

/// The command with Flurry's hooks added, when it starts Claude Code and
/// does not bring settings of its own; any other command as it is.
pub fn with_hooks(command: &str, settings: &Path) -> String {
    let words = crate::launch::split_command(command);
    let Some(first) = words.first() else { return command.to_string() };
    let name = Path::new(first)
        .file_stem()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if name != "claude" || words.iter().any(|w| w == "--settings" || w.starts_with("--settings=")) {
        return command.to_string();
    }
    format!("{} --settings \"{}\"", command.trim(), settings.to_string_lossy())
}

fn text(payload: &Value, key: &str) -> String {
    payload[key].as_str().unwrap_or_default().trim().to_string()
}

fn is_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// What an event means for the block's state. None: nothing changes.
fn meaning(event: &str, payload: &Value) -> Option<(&'static str, String)> {
    let tool = text(payload, "tool_name");
    Some(match event {
        "SessionStart" | "SessionEnd" => ("idle", String::new()),
        "UserPromptSubmit" | "PostToolUse" | "PostToolUseFailure" | "ElicitationResult" => ("working", String::new()),
        "PreToolUse" if tool == "AskUserQuestion" => {
            let asked = payload["tool_input"]["questions"][0]["question"].as_str().unwrap_or_default();
            ("question", asked.trim().to_string())
        }
        "PreToolUse" if tool == "ExitPlanMode" => ("permission", "計畫等你核准".to_string()),
        "PermissionRequest" if tool == "AskUserQuestion" || tool == "ExitPlanMode" => return None,
        "PermissionRequest" => ("permission", if tool.is_empty() { String::new() } else { format!("要使用 {tool}") }),
        "Elicitation" => ("question", text(payload, "message")),
        "Notification" => match text(payload, "notification_type").as_str() {
            "permission_prompt" => ("permission", text(payload, "message")),
            "elicitation_dialog" | "elicitation_url_dialog" | "agent_needs_input" => ("question", text(payload, "message")),
            _ => return None,
        },
        "Stop" => ("done", text(payload, "last_assistant_message")),
        "StopFailure" => {
            let detail = text(payload, "error_details");
            ("error", if detail.is_empty() { text(payload, "error") } else { detail })
        }
        _ => return None,
    })
}

fn interpret(report: Report) -> Option<AgentEvent> {
    let payload = report.payload.unwrap_or(Value::Null);
    let (state, message) = meaning(&report.event, &payload)?;
    let id = text(&payload, "session_id");
    Some(AgentEvent {
        block_id: report.block,
        session_id: report.session,
        state,
        message,
        resume: is_id(&id).then(|| format!("claude --resume {id}")),
    })
}

/// The reports waiting in the folder, oldest first; each is taken away as it is read.
pub fn collect(dir: &Path) -> Vec<AgentEvent> {
    let Ok(read) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut files: Vec<PathBuf> = read
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();
    let mut events = Vec::new();
    for file in files {
        let report = std::fs::read(&file).ok().and_then(|bytes| serde_json::from_slice::<Report>(&bytes).ok());
        let _ = std::fs::remove_file(&file);
        events.extend(report.and_then(interpret));
    }
    events
}

/// Make the folder ready (what was left from another time is of no use now)
/// and hand on whatever arrives in it from then on.
pub fn listen(dir: PathBuf, tell: impl Fn(AgentEvent) + Send + 'static) {
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::create_dir_all(&dir);
    std::thread::spawn(move || loop {
        for event in collect(&dir) {
            tell(event);
        }
        std::thread::sleep(Duration::from_millis(150));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report(event: &str, payload: Value) -> Report {
        Report { block: "b".into(), session: "s".into(), event: event.into(), payload: Some(payload) }
    }

    fn state(event: &str, payload: Value) -> Option<(&'static str, String)> {
        interpret(report(event, payload)).map(|e| (e.state, e.message))
    }

    #[test]
    fn waiting_for_the_user_is_told_from_having_finished() {
        assert_eq!(state("UserPromptSubmit", json!({})), Some(("working", String::new())));
        assert_eq!(
            state("Notification", json!({"notification_type": "permission_prompt", "message": "Claude needs your permission to use Bash"})),
            Some(("permission", "Claude needs your permission to use Bash".into()))
        );
        assert_eq!(state("PermissionRequest", json!({"tool_name": "Bash"})), Some(("permission", "要使用 Bash".into())));
        assert_eq!(
            state("PreToolUse", json!({"tool_name": "AskUserQuestion", "tool_input": {"questions": [{"question": "Which one?"}]}})),
            Some(("question", "Which one?".into()))
        );
        assert_eq!(state("PreToolUse", json!({"tool_name": "ExitPlanMode"})).unwrap().0, "permission");
        assert_eq!(state("PostToolUse", json!({"tool_name": "Bash"})), Some(("working", String::new())));
        assert_eq!(state("Stop", json!({"last_assistant_message": " All done. "})), Some(("done", "All done.".into())));
        assert_eq!(state("StopFailure", json!({"error": "rate_limit"})), Some(("error", "rate_limit".into())));
        assert_eq!(state("SessionEnd", json!({})), Some(("idle", String::new())));
    }

    #[test]
    fn what_says_nothing_about_the_state_changes_nothing() {
        assert_eq!(state("Notification", json!({"notification_type": "idle_prompt"})), None);
        assert_eq!(state("Notification", json!({"notification_type": "auth_success"})), None);
        // Asking a question is not a permission: it is told of once, as a question.
        assert_eq!(state("PermissionRequest", json!({"tool_name": "AskUserQuestion"})), None);
        assert_eq!(state("PreToolUse", json!({"tool_name": "Bash"})), None);
        assert_eq!(state("SomethingNew", json!({})), None);
        // Details that could not be read still tell what the event's name tells.
        let bare = Report { block: "b".into(), session: "s".into(), event: "PostToolUse".into(), payload: None };
        assert_eq!(interpret(bare).unwrap().state, "working");
    }

    #[test]
    fn the_conversation_can_be_gone_on_with_from_any_event() {
        let id = "1f2e3d4c-5b6a-4789-8abc-def012345678";
        let e = interpret(report("SessionStart", json!({"session_id": id}))).unwrap();
        assert_eq!(e.resume.as_deref(), Some("claude --resume 1f2e3d4c-5b6a-4789-8abc-def012345678"));
        assert!(crate::launch::is_resume(e.resume.as_deref().unwrap()));
        assert_eq!(interpret(report("Stop", json!({"session_id": "x; calc"}))).unwrap().resume, None);
        assert_eq!(interpret(report("Stop", json!({}))).unwrap().resume, None);
    }

    #[test]
    fn only_claude_code_is_given_the_hooks() {
        let s = Path::new(r"C:\Users\me\AppData\Roaming\dev.flurry.app\claude-hooks.json");
        let added = r#" --settings "C:\Users\me\AppData\Roaming\dev.flurry.app\claude-hooks.json""#;
        assert_eq!(with_hooks("claude -c", s), format!("claude -c{added}"));
        assert_eq!(with_hooks(r#""C:\tools\Claude.EXE" --resume abc"#, s), format!(r#""C:\tools\Claude.EXE" --resume abc{added}"#));
        assert_eq!(with_hooks("claude --settings mine.json", s), "claude --settings mine.json");
        assert_eq!(with_hooks("codex", s), "codex");
        assert_eq!(with_hooks("node claude.js", s), "node claude.js");
        assert_eq!(with_hooks("", s), "");
        // What is added is one word again when the command is taken apart.
        let words = crate::launch::split_command(&with_hooks("claude", s));
        assert_eq!(words, vec!["claude", "--settings", &s.to_string_lossy()]);
    }

    #[test]
    fn the_settings_name_this_program_for_each_moment() {
        let parsed: Value = serde_json::from_str(&settings(Path::new(r"C:\Program Files\Flurry\flurry.exe"))).unwrap();
        let stop = &parsed["hooks"]["Stop"][0]["hooks"][0];
        assert_eq!(stop["command"], "C:/Program Files/Flurry/flurry.exe");
        assert_eq!(stop["args"], json!(["--hook", "Stop"]));
        assert_eq!(parsed["hooks"]["PreToolUse"][0]["matcher"], "AskUserQuestion|ExitPlanMode");
        assert!(parsed["hooks"]["Stop"][0].get("matcher").is_none());
        assert_eq!(parsed["hooks"].as_object().unwrap().len(), EVENTS.len());
    }

    #[test]
    fn reports_are_read_in_order_and_taken_away() {
        let dir = tempfile::tempdir().unwrap();
        leave(dir.path(), &report("UserPromptSubmit", json!({}))).unwrap();
        std::thread::sleep(Duration::from_millis(5));
        leave(dir.path(), &report("Stop", json!({"last_assistant_message": "ok"}))).unwrap();
        std::fs::write(dir.path().join("half.part"), "{").unwrap();
        std::fs::write(dir.path().join("0-junk.json"), "not json").unwrap();
        let got: Vec<&str> = collect(dir.path()).iter().map(|e| e.state).collect::<Vec<_>>();
        assert_eq!(got, vec!["working", "done"]);
        assert!(collect(dir.path()).is_empty());
        // What is not yet whole is left for later; what cannot be read is not kept.
        assert!(dir.path().join("half.part").exists());
        assert!(!dir.path().join("0-junk.json").exists());
    }
}
