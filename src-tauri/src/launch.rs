//! Turning a block's start command into a program to run.

use crate::models::{AppError, AppResult};
use std::path::{Path, PathBuf};

/// A start command is one line of text.
pub fn check_command(command: &str) -> AppResult<String> {
    let command = command.trim();
    if command.chars().count() > 500 || command.chars().any(|c| c.is_control()) {
        return Err(AppError::invalid("啟動指令必須是 500 字以內的一行文字"));
    }
    Ok(command.to_string())
}

/// Split a command into its words. Text inside double quotes is one word,
/// spaces included; the quotes themselves are dropped. Backslashes are kept
/// as they are, since they are part of Windows paths.
pub fn split_command(command: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut started = false;
    let mut quoted = false;
    for c in command.chars() {
        if c == '"' {
            quoted = !quoted;
            started = true;
        } else if c.is_whitespace() && !quoted {
            if started {
                words.push(std::mem::take(&mut word));
                started = false;
            }
        } else {
            word.push(c);
            started = true;
        }
    }
    if started {
        words.push(word);
    }
    words
}

fn has_separator(name: &str) -> bool {
    name.contains('/') || name.contains('\\')
}

/// Find a program the way the command line would: in each folder of `dirs`,
/// trying each of `exts` (which includes "" where a bare name can be run).
pub fn find_program(name: &str, dirs: &[PathBuf], exts: &[String]) -> Option<PathBuf> {
    if name.is_empty() {
        return None;
    }
    let with_exts = |base: &Path| -> Option<PathBuf> {
        // A name that already has an extension is tried as it is first.
        if base.extension().is_some() && base.is_file() {
            return Some(base.to_path_buf());
        }
        exts.iter()
            .map(|ext| PathBuf::from(format!("{}{ext}", base.to_string_lossy())))
            .find(|candidate| candidate.is_file())
    };
    if has_separator(name) {
        return with_exts(Path::new(name));
    }
    dirs.iter().find_map(|dir| with_exts(&dir.join(name)))
}

fn search_dirs() -> Vec<PathBuf> {
    std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default()
}

fn search_exts() -> Vec<String> {
    if cfg!(windows) {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into())
            .split(';')
            .filter(|e| !e.is_empty())
            .map(str::to_string)
            .collect()
    } else {
        vec![String::new()]
    }
}

fn is_batch(path: &Path) -> bool {
    path.extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .is_some_and(|e| e == "cmd" || e == "bat")
}

/// Program and arguments for the words of a command on Windows, given where
/// its program was found. A program is started directly. A batch file (how
/// tools installed with npm appear) cannot be, and a name that was not found
/// may be something only the command interpreter knows; both are handed to
/// it, as typed, so it looks the name up itself.
pub fn windows_launch(words: &[String], found: Option<&Path>) -> (String, Vec<String>) {
    match found {
        Some(path) if !is_batch(path) => (path.to_string_lossy().to_string(), words[1..].to_vec()),
        _ => {
            let mut args = vec!["/d".to_string(), "/c".to_string()];
            args.extend(words.iter().cloned());
            ("cmd.exe".to_string(), args)
        }
    }
}

/// The command line a block gets when it has no start command.
pub fn default_shell() -> (String, Vec<String>) {
    if cfg!(windows) {
        let program = find_program("pwsh", &search_dirs(), &search_exts())
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| "powershell.exe".to_string());
        (program, vec!["-NoLogo".to_string()])
    } else {
        (std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string()), Vec::new())
    }
}

/// Whether this is a command an agent prints for going on with a conversation:
/// `claude --resume <id>` or `codex resume <id>`, and nothing else. It is read
/// from what a program printed, so nothing looser is ever run.
pub fn is_resume(command: &str) -> bool {
    let words = split_command(command);
    let known = matches!(
        words.iter().map(String::as_str).collect::<Vec<_>>().as_slice(),
        ["claude", "--resume", _] | ["codex", "resume", _]
    );
    known && {
        let id = &words[2];
        (8..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
    }
}

/// Program and arguments that run a block's start command.
pub fn resolve(command: &str) -> (String, Vec<String>) {
    let words = split_command(command);
    if words.is_empty() {
        return default_shell();
    }
    if cfg!(windows) {
        let found = find_program(&words[0], &search_dirs(), &search_exts());
        windows_launch(&words, found.as_deref())
    } else {
        ("/bin/sh".to_string(), vec!["-c".to_string(), command.trim().to_string()])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn only_an_agents_own_resume_command_is_one() {
        assert!(is_resume("claude --resume 1f2e3d4c-5b6a-4789-8abc-def012345678"));
        assert!(is_resume("codex resume 019a2b3c-4d5e-7f60-8a9b-0c1d2e3f4a5b"));
        assert!(!is_resume("claude --resume"));
        assert!(!is_resume("claude --resume abc"));
        assert!(!is_resume("claude --resume 1f2e3d4c-5b6a-4789-8abc-def012345678 --dangerously-skip-permissions"));
        assert!(!is_resume("claude --resume \"1f2e3d4c & calc\""));
        assert!(!is_resume("powershell --resume 1f2e3d4c-5b6a-4789-8abc-def012345678"));
        assert!(!is_resume(""));
    }

    #[test]
    fn quotes_keep_words_together() {
        assert_eq!(split_command("claude --continue"), words(&["claude", "--continue"]));
        assert_eq!(split_command("  a   b  "), words(&["a", "b"]));
        assert_eq!(split_command(r#"node "my script.js" --name "A B""#), words(&["node", "my script.js", "--name", "A B"]));
        assert_eq!(split_command(r#""C:\Program Files\x\run.exe" -v"#), words(&[r"C:\Program Files\x\run.exe", "-v"]));
        // Quotes in the middle of a word join it; an empty pair is an empty word.
        assert_eq!(split_command(r#"--path="a b" """#), words(&["--path=a b", ""]));
        // A quote left open runs to the end.
        assert_eq!(split_command(r#"say "one two"#), words(&["say", "one two"]));
        assert!(split_command("   ").is_empty());
    }

    #[test]
    fn a_command_is_one_short_line() {
        assert_eq!(check_command("  claude  ").unwrap(), "claude");
        assert_eq!(check_command("").unwrap(), "");
        assert_eq!(check_command("a\nb").unwrap_err().kind, "invalid");
        assert_eq!(check_command(&"x".repeat(501)).unwrap_err().kind, "invalid");
        assert!(check_command(&"x".repeat(500)).is_ok());
    }

    #[test]
    fn programs_are_found_in_the_search_folders() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        std::fs::write(second.path().join("tool.cmd"), "").unwrap();
        std::fs::write(second.path().join("tool.exe"), "").unwrap();
        std::fs::write(first.path().join("other.exe"), "").unwrap();
        std::fs::create_dir(first.path().join("tool.exe")).unwrap();
        let dirs = vec![first.path().to_path_buf(), second.path().to_path_buf()];
        let exts = words(&[".exe", ".cmd"]);

        // Extensions are tried in order; a folder of that name does not count.
        assert_eq!(find_program("tool", &dirs, &exts), Some(second.path().join("tool.exe")));
        assert_eq!(find_program("tool.cmd", &dirs, &exts), Some(second.path().join("tool.cmd")));
        assert_eq!(find_program("other", &dirs, &exts), Some(first.path().join("other.exe")));
        assert_eq!(find_program("missing", &dirs, &exts), None);
        assert_eq!(find_program("", &dirs, &exts), None);

        // A path is looked at where it points, not in the search folders.
        let direct = second.path().join("tool").to_string_lossy().to_string();
        assert_eq!(find_program(&direct, &[], &exts), Some(second.path().join("tool.exe")));
        let nowhere = first.path().join("tool").to_string_lossy().to_string();
        assert_eq!(find_program(&nowhere, &dirs, &exts), None);
    }

    #[test]
    fn batch_files_and_unknown_names_go_through_the_interpreter() {
        let cmd = words(&["claude", "--continue", "a b"]);
        assert_eq!(
            windows_launch(&cmd, Some(Path::new(r"C:\bin\claude.exe"))),
            (r"C:\bin\claude.exe".to_string(), words(&["--continue", "a b"]))
        );
        let through = ("cmd.exe".to_string(), words(&["/d", "/c", "claude", "--continue", "a b"]));
        assert_eq!(windows_launch(&cmd, Some(Path::new(r"C:\npm\claude.CMD"))), through);
        assert_eq!(windows_launch(&cmd, Some(Path::new(r"C:\npm\claude.bat"))), through);
        assert_eq!(windows_launch(&cmd, None), through);
    }

    #[test]
    fn no_command_means_the_command_line() {
        let (program, _) = resolve("   ");
        assert!(!program.is_empty());
        assert_eq!(resolve(""), default_shell());
    }
}
