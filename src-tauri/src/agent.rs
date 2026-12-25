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
    /// The agent took up the system prompt it was started with: the
    /// conversation was just compacted, or a new one begun in its place.
    pub renewed: bool,
}

/// How much an agent has used, as it tells the program that writes its status line.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub block_id: String,
    pub session_id: String,
    pub model: String,
    /// How full this conversation's window is, 0 to 100, counted the way the agent does.
    pub context_percent: Option<f64>,
    /// What is in the window now, and how much it holds, in tokens.
    pub context_tokens: Option<u64>,
    pub context_size: Option<u64>,
    /// What this conversation would have cost at list price, in US dollars.
    pub cost_usd: Option<f64>,
    /// The account's allowance over five hours and over seven days; None when the agent did not say.
    pub five_hour: Option<Limit>,
    pub seven_day: Option<Limit>,
}

/// How much of an allowance is used, 0 to 100, and when it starts afresh (seconds since 1970).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Limit {
    pub percent: f64,
    pub resets_at: Option<u64>,
}

/// What reaches Flurry from an agent's side.
#[derive(Debug, PartialEq)]
pub enum Word {
    Event(AgentEvent),
    Usage(Usage),
}

/// The event name a status line's figures are left under.
const STATUS: &str = "StatusLine";

/// Whether these are the details a status line is given, not a hook's.
fn is_status(payload: &Value) -> bool {
    payload["hook_event_name"].is_null() && (payload["context_window"].is_object() || payload["rate_limits"].is_object() || payload["cost"].is_object())
}

/// The line shown under the agent's input, in place of one the user may have
/// set up themselves: the model's name and no more. The figures are shown by
/// Flurry itself, once each: the allowances under the list, the window in the
/// block's heading.
fn status_line(payload: &Value) -> String {
    payload["model"]["display_name"].as_str().unwrap_or_default().trim().to_string()
}

/// When started as a hook: leave the report and say so. Never fails; prints
/// only when it is the agent's status line that is asked for.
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
    // The status line is asked for without a word to tell it by: its details do that.
    let status = at.is_none() && payload.as_ref().is_some_and(is_status);
    let event = if status {
        STATUS.to_string()
    } else {
        at.and_then(|i| args.get(i + 1).cloned())
            .or_else(|| payload.as_ref().and_then(|p| p["hook_event_name"].as_str().map(str::to_string)))
            .unwrap_or_default()
    };
    if status {
        use std::io::Write;
        let _ = writeln!(std::io::stdout(), "{}", status_line(payload.as_ref().unwrap_or(&Value::Null)));
    }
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
    serde_json::to_string_pretty(&json!({ "hooks": hooks, "statusLine": { "type": "command", "command": status_command(exe) } }))
        .unwrap_or_default()
}

/// This program as the agent's status line. It is given no word to go by (it
/// knows a status line by what it is handed), so the command is the program
/// alone. Claude Code hands the command to a shell, Git Bash or PowerShell,
/// and the two do not agree on how a path with spaces is written: so the
/// path is given in its short form, which has none. Where there is no short
/// form it is quoted, which Git Bash runs.
fn status_command(exe: &Path) -> String {
    let plain = |p: &Path| p.to_string_lossy().replace('\\', "/");
    let program = plain(exe);
    if !program.chars().any(char::is_whitespace) {
        return program;
    }
    match short_path(exe).map(|p| plain(&p)) {
        Some(short) if !short.chars().any(char::is_whitespace) => short,
        _ => format!("\"{program}\""),
    }
}

#[cfg(windows)]
fn short_path(path: &Path) -> Option<PathBuf> {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut out = vec![0u16; 1024];
    // SAFETY: both buffers are valid for the lengths given, and the input ends in a zero.
    let len = unsafe { windows_sys::Win32::Storage::FileSystem::GetShortPathNameW(wide.as_ptr(), out.as_mut_ptr(), out.len() as u32) } as usize;
    (len > 0 && len < out.len()).then(|| PathBuf::from(std::ffi::OsString::from_wide(&out[..len])))
}

#[cfg(not(windows))]
fn short_path(_path: &Path) -> Option<PathBuf> {
    None
}

/// Whether the words of a command start Claude Code.
fn is_claude(words: &[String]) -> bool {
    words
        .first()
        .and_then(|first| Path::new(first).file_stem())
        .is_some_and(|name| name.to_string_lossy().eq_ignore_ascii_case("claude"))
}

/// Whether one of these options is among the words of a command, as `--x y` or `--x=y`.
fn brings(words: &[String], options: &[&str]) -> bool {
    words.iter().any(|w| options.contains(&w.split('=').next().unwrap_or_default()))
}

/// The options by which a command says itself what the system prompt is.
const PROMPT_OPTIONS: &[&str] =
    &["--system-prompt", "--system-prompt-file", "--append-system-prompt", "--append-system-prompt-file"];

/// Whether a system prompt can be added to the command: it starts Claude
/// Code and does not bring one of its own, which is then the one that counts.
pub fn takes_prompt(command: &str) -> bool {
    let words = crate::launch::split_command(command);
    is_claude(&words) && !brings(&words, PROMPT_OPTIONS)
}

/// The command with a system prompt, kept in `file`, added after the agent's
/// own: it takes nothing of that away.
pub fn with_prompt(command: &str, file: &Path) -> String {
    if !takes_prompt(command) {
        return command.to_string();
    }
    format!("{} --append-system-prompt-file \"{}\"", command.trim(), file.to_string_lossy())
}

/// The command with Flurry's hooks added, when it starts Claude Code and
/// does not bring settings of its own; any other command as it is.
pub fn with_hooks(command: &str, settings: &Path) -> String {
    let words = crate::launch::split_command(command);
    if !is_claude(&words) || brings(&words, &["--settings"]) {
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

fn limit(of: &Value) -> Option<Limit> {
    let percent = of["used_percentage"].as_f64()?;
    Some(Limit { percent: percent.clamp(0.0, 100.0), resets_at: of["resets_at"].as_u64() })
}

fn usage(report: Report) -> Usage {
    let p = report.payload.unwrap_or(Value::Null);
    let window = &p["context_window"];
    Usage {
        block_id: report.block,
        session_id: report.session,
        model: p["model"]["display_name"].as_str().unwrap_or_default().trim().to_string(),
        context_percent: window["used_percentage"].as_f64().map(|v| v.clamp(0.0, 100.0)),
        context_tokens: window["total_input_tokens"].as_u64(),
        context_size: window["context_window_size"].as_u64(),
        cost_usd: p["cost"]["total_cost_usd"].as_f64().filter(|c| *c >= 0.0),
        five_hour: limit(&p["rate_limits"]["five_hour"]),
        seven_day: limit(&p["rate_limits"]["seven_day"]),
    }
}

fn interpret(report: Report) -> Option<Word> {
    if report.event == STATUS {
        return Some(Word::Usage(usage(report)));
    }
    event(report).map(Word::Event)
}

fn event(report: Report) -> Option<AgentEvent> {
    let payload = report.payload.unwrap_or(Value::Null);
    let (state, message) = meaning(&report.event, &payload)?;
    let id = text(&payload, "session_id");
    Some(AgentEvent {
        block_id: report.block,
        session_id: report.session,
        state,
        message,
        resume: is_id(&id).then(|| format!("claude --resume {id}")),
        renewed: report.event == "SessionStart" && matches!(payload["source"].as_str(), Some("compact" | "clear")),
    })
}

/// The record of which reports arrived, kept beside the folder they arrive in.
fn record_file(dir: &Path) -> PathBuf {
    dir.with_file_name("agent-reports.log")
}

/// The record is begun again once it has grown past this.
const RECORD_MOST: u64 = 1024 * 1024;

/// One line for the record: when, from where, which report and of what kind,
/// and what it was taken to mean. Nothing of what was said or done is in it,
/// so that a state that was told wrongly can be traced without keeping the conversation.
fn noted(report: &Report, seconds: u64) -> Option<String> {
    if report.event == STATUS {
        return None;
    }
    let payload = report.payload.as_ref().unwrap_or(&Value::Null);
    let word = |key: &str| {
        let value: String = text(payload, key).chars().filter(|c| c.is_ascii_alphanumeric() || "_-.:".contains(*c)).take(60).collect();
        if value.is_empty() { "-".to_string() } else { value }
    };
    let state = meaning(&report.event, payload).map_or("-", |(state, _)| state);
    Some(format!(
        "{seconds} {} {} {} tool={} type={} mode={} source={} agent={} -> {state}",
        report.block,
        report.session,
        if report.event.is_empty() { "-" } else { &report.event },
        word("tool_name"),
        word("notification_type"),
        word("permission_mode"),
        word("source"),
        word("agent_type"),
    ))
}

fn record(dir: &Path, lines: &[String]) {
    use std::io::Write;
    if lines.is_empty() {
        return;
    }
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(record_file(dir)) {
        let _ = file.write_all((lines.join("\n") + "\n").as_bytes());
    }
}

/// The reports waiting in the folder, oldest first; each is taken away as it is read.
pub fn collect(dir: &Path) -> Vec<Word> {
    let Ok(read) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut files: Vec<PathBuf> = read
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();
    let seconds = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let (mut events, mut lines) = (Vec::new(), Vec::new());
    for file in files {
        let report = std::fs::read(&file).ok().and_then(|bytes| serde_json::from_slice::<Report>(&bytes).ok());
        let _ = std::fs::remove_file(&file);
        lines.extend(report.as_ref().and_then(|r| noted(r, seconds)));
        events.extend(report.and_then(interpret));
    }
    record(dir, &lines);
    events
}

/// Make the folder ready (what was left from another time is of no use now)
/// and hand on whatever arrives in it from then on.
pub fn listen(dir: PathBuf, tell: impl Fn(Word) + Send + 'static) {
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::create_dir_all(&dir);
    if std::fs::metadata(record_file(&dir)).is_ok_and(|m| m.len() > RECORD_MOST) {
        let _ = std::fs::remove_file(record_file(&dir));
    }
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
        super::event(report(event, payload)).map(|e| (e.state, e.message))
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
        assert_eq!(super::event(bare).unwrap().state, "working");
    }

    #[test]
    fn the_conversation_can_be_gone_on_with_from_any_event() {
        let id = "1f2e3d4c-5b6a-4789-8abc-def012345678";
        let e = super::event(report("SessionStart", json!({"session_id": id}))).unwrap();
        assert_eq!(e.resume.as_deref(), Some("claude --resume 1f2e3d4c-5b6a-4789-8abc-def012345678"));
        assert!(crate::launch::is_resume(e.resume.as_deref().unwrap()));
        assert_eq!(super::event(report("Stop", json!({"session_id": "x; calc"}))).unwrap().resume, None);
        assert_eq!(super::event(report("Stop", json!({}))).unwrap().resume, None);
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
    fn a_system_prompt_is_added_to_claude_code_unless_it_brings_one() {
        let (file, s) = (Path::new(r"C:\my files\in use\b1.md"), Path::new(r"C:\my files\hooks.json"));
        let added = r#" --append-system-prompt-file "C:\my files\in use\b1.md""#;
        assert_eq!(with_prompt(" claude ", file), format!("claude{added}"));
        assert_eq!(with_prompt("claude --resume 1f2e3d4c", file), format!("claude --resume 1f2e3d4c{added}"));
        for own in [
            "claude --system-prompt x",
            "claude --append-system-prompt=x",
            "claude --append-system-prompt-file a.md",
            "claude --system-prompt-file=a.md",
            "codex",
            "",
        ] {
            assert!(!takes_prompt(own));
            assert_eq!(with_prompt(own, file), own);
        }
        // Not to be taken for one: another option that begins alike.
        assert!(takes_prompt("claude --system-prompt-snapshot off"));
        // Together with the hooks both reach the program whole.
        assert_eq!(
            crate::launch::split_command(&with_hooks(&with_prompt("claude -c", file), s)),
            vec!["claude", "-c", "--append-system-prompt-file", &file.to_string_lossy(), "--settings", &s.to_string_lossy()]
        );
    }

    #[test]
    fn the_record_tells_which_report_came_and_nothing_of_what_was_said() {
        let asked = report(
            "PermissionRequest",
            json!({"tool_name": "Bash", "permission_mode": "auto", "agent_type": "general purpose", "tool_input": {"command": "secret"}, "message": "secret"}),
        );
        assert_eq!(
            noted(&asked, 7).unwrap(),
            "7 b s PermissionRequest tool=Bash type=- mode=auto source=- agent=generalpurpose -> permission"
        );
        let told = noted(&report("Notification", json!({"notification_type": "idle_prompt", "message": "secret"})), 8).unwrap();
        assert_eq!(told, "8 b s Notification tool=- type=idle_prompt mode=- source=- agent=- -> -");
        assert_eq!(noted(&report(STATUS, json!({})), 9), None);
        // Kept beside the folder, which is emptied at every start.
        let dir = tempfile::tempdir().unwrap();
        let hooks = dir.path().join("hooks");
        std::fs::create_dir_all(&hooks).unwrap();
        leave(&hooks, &asked).unwrap();
        collect(&hooks);
        let kept = std::fs::read_to_string(dir.path().join("agent-reports.log")).unwrap();
        assert!(kept.ends_with("-> permission\n") && !kept.contains("secret"));
    }

    #[test]
    fn it_is_known_when_the_prompt_is_taken_up_again() {
        let renewed = |event: &str, source: &str| super::event(report(event, json!({"source": source}))).unwrap().renewed;
        assert!(renewed("SessionStart", "compact") && renewed("SessionStart", "clear"));
        assert!(!renewed("SessionStart", "startup") && !renewed("SessionStart", "resume") && !renewed("Stop", "compact"));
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
    fn a_status_line_is_known_by_what_it_is_handed_and_gives_the_usage() {
        let handed = json!({
            "session_id": "abc",
            "model": {"id": "x", "display_name": " Opus "},
            "cost": {"total_cost_usd": 1.25},
            "context_window": {"used_percentage": 47.6, "total_input_tokens": 95200, "context_window_size": 200000},
            "rate_limits": {"five_hour": {"used_percentage": 62.0, "resets_at": 1790000000u64}, "seven_day": {"used_percentage": null}}
        });
        assert!(is_status(&handed));
        assert!(!is_status(&json!({"hook_event_name": "Stop", "cost": {}})));
        assert!(!is_status(&json!({"session_id": "abc"})));
        assert_eq!(status_line(&handed), "Opus");
        let Some(Word::Usage(u)) = interpret(report(STATUS, handed)) else { panic!("not usage") };
        assert_eq!((u.block_id.as_str(), u.session_id.as_str(), u.model.as_str()), ("b", "s", "Opus"));
        assert_eq!((u.context_percent, u.context_tokens, u.context_size, u.cost_usd), (Some(47.6), Some(95200), Some(200000), Some(1.25)));
        assert_eq!(u.five_hour, Some(Limit { percent: 62.0, resets_at: Some(1790000000) }));
        // An allowance the agent did not give a figure for is not one that is at nought.
        assert_eq!(u.seven_day, None);
        // Early in a conversation, and for accounts without allowances, most of it is missing.
        let Some(Word::Usage(bare)) = interpret(report(STATUS, json!({"context_window": {"used_percentage": null}}))) else { panic!() };
        assert_eq!((bare.context_percent, bare.five_hour.clone(), bare.cost_usd), (None, None, None));
        assert_eq!(status_line(&json!({"context_window": {}})), "");
    }

    #[test]
    fn the_status_line_command_is_run_by_either_shell() {
        let parsed: Value = serde_json::from_str(&settings(Path::new(r"C:\tools\flurry.exe"))).unwrap();
        assert_eq!(parsed["statusLine"], json!({"type": "command", "command": "C:/tools/flurry.exe"}));
        // A path with spaces that has no short form (it does not exist) is quoted.
        assert_eq!(status_command(Path::new(r"Q:\no such\flurry.exe")), "\"Q:/no such/flurry.exe\"");
    }

    #[test]
    fn reports_are_read_in_order_and_taken_away() {
        let dir = tempfile::tempdir().unwrap();
        leave(dir.path(), &report("UserPromptSubmit", json!({}))).unwrap();
        std::thread::sleep(Duration::from_millis(5));
        leave(dir.path(), &report("Stop", json!({"last_assistant_message": "ok"}))).unwrap();
        std::fs::write(dir.path().join("half.part"), "{").unwrap();
        std::fs::write(dir.path().join("0-junk.json"), "not json").unwrap();
        let got: Vec<&str> = collect(dir.path())
            .iter()
            .map(|w| match w {
                Word::Event(e) => e.state,
                Word::Usage(_) => "usage",
            })
            .collect();
        assert_eq!(got, vec!["working", "done"]);
        assert!(collect(dir.path()).is_empty());
        // What is not yet whole is left for later; what cannot be read is not kept.
        assert!(dir.path().join("half.part").exists());
        assert!(!dir.path().join("0-junk.json").exists());
    }
}
