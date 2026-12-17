//! The changes not yet committed in a changes block's folder, as the user's
//! own git sees them. Only read: git is run so that it writes nothing to the
//! repository and runs no program the repository's own settings name, without
//! a window of its own, and is ended when it takes too long.

use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};

/// The most files listed; past this the list says how many there are.
pub const LIST_MOST: usize = 500;
/// The most lines of one file's differences shown…
pub const DIFF_LINES_MOST: usize = 5000;
/// …and the most of git's output read for them.
pub const DIFF_BYTES_MOST: usize = 1024 * 1024;
/// How long git is given before it is ended.
pub const TIMEOUT: Duration = Duration::from_secs(10);
/// New files up to this size have their lines counted.
const COUNT_MOST: u64 = 1024 * 1024;
/// How much of a file is looked at to tell whether it is text.
const SNIFF: usize = 8000;

/// Why the changes could not be listed. Each is told to the user as it is,
/// never as "nothing has changed".
#[derive(Debug, Clone, PartialEq)]
pub enum Problem {
    /// No git on this computer.
    NoGit,
    /// The folder is not in a repository.
    NotRepo,
    /// Git refuses a repository that belongs to someone else.
    Unsafe,
    /// The folder is not there.
    Missing,
    /// Git did not answer in time and was ended.
    Timeout,
    Failed(String),
}

impl Problem {
    pub fn state(&self) -> &'static str {
        match self {
            Problem::NoGit => "no-git",
            Problem::NotRepo => "not-repo",
            Problem::Unsafe => "unsafe",
            Problem::Missing => "missing",
            Problem::Timeout => "timeout",
            Problem::Failed(_) => "error",
        }
    }

    pub fn message(&self) -> String {
        match self {
            Problem::NoGit => "找不到 git。這個區塊用電腦上的 Git 列出變更，請先安裝 Git（git-scm.com）。".into(),
            Problem::NotRepo => "這個資料夾不在 Git 版本庫裡。變更區塊只能用在版本庫裡的資料夾。".into(),
            Problem::Unsafe => "Git 拒絕讀取這個版本庫，因為它的擁有者不是目前的 Windows 帳號（常見於別的帳號建立、或從別台電腦複製來的資料夾）。要讓 Git 信任它，請用 Git 的 safe.directory 設定；FlurryDeck 不會替你改。".into(),
            Problem::Missing => "找不到這個資料夾。".into(),
            Problem::Timeout => format!("Git 超過 {} 秒沒有回應，已經結束它。", TIMEOUT.as_secs()),
            Problem::Failed(m) => format!("Git 回報錯誤：{m}"),
        }
    }
}

/// What a run of git gave.
struct Ran {
    ok: bool,
    out: Vec<u8>,
    err: String,
    /// The output went past the most that was to be read; the rest was not.
    overflow: bool,
}

/// Git, as every run of it here is set up.
fn git(dir: &Path) -> Command {
    let mut command = Command::new("git");
    command
        .current_dir(dir)
        // Do not refresh and write the index while looking: that would be a
        // change to the repository, and one the watching would see.
        .arg("--no-optional-locks")
        // A repository's own settings can name programs for git to run.
        .args(["-c", "core.fsmonitor=false"])
        .args(["-c", "core.quotepath=false"])
        .args(["-c", "color.ui=false"])
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        // Its messages in English, to be recognised.
        .env("LC_ALL", "C")
        .env("LANGUAGE", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

thread_local! {
    /// How many times git was started from this thread: each start costs
    /// tens of milliseconds on Windows, and the tests keep them few.
    static RUNS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Run git in `dir`, reading at most `most` bytes of what it prints.
fn run(dir: &Path, args: &[&str], most: usize) -> Result<Ran, Problem> {
    RUNS.with(|r| r.set(r.get() + 1));
    let mut child = git(dir).args(args).spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            Problem::NoGit
        } else {
            Problem::Failed(e.to_string())
        }
    })?;
    let overflow = Arc::new(AtomicBool::new(false));
    let mut stdout = child.stdout.take().expect("piped");
    let mut stderr = child.stderr.take().expect("piped");
    let over = overflow.clone();
    let reading = std::thread::spawn(move || {
        let mut out = Vec::new();
        let mut chunk = [0u8; 64 * 1024];
        loop {
            match stdout.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    out.extend_from_slice(&chunk[..n]);
                    if out.len() > most {
                        out.truncate(most);
                        over.store(true, Ordering::SeqCst);
                        break; // the pipe is let go of, and git stops
                    }
                }
            }
        }
        out
    });
    let erring = std::thread::spawn(move || {
        let mut err = Vec::new();
        let _ = (&mut stderr).take(64 * 1024).read_to_end(&mut err);
        err
    });
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if overflow.load(Ordering::SeqCst) => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            Ok(None) if started.elapsed() > TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(Problem::Timeout);
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(5)),
            Err(e) => return Err(Problem::Failed(e.to_string())),
        }
    };
    let out = reading.join().unwrap_or_default();
    let err = String::from_utf8_lossy(&erring.join().unwrap_or_default()).trim().to_string();
    let overflow = overflow.load(Ordering::SeqCst);
    Ok(Ran {
        ok: overflow || status.is_some_and(|s| s.success()),
        out,
        err,
        overflow,
    })
}

/// What a failed run of git means.
fn failure(err: &str) -> Problem {
    let lower = err.to_ascii_lowercase();
    if lower.contains("dubious ownership") || lower.contains("safe.directory") {
        Problem::Unsafe
    } else if lower.contains("not a git repository") || lower.contains("must be run in a work tree") {
        Problem::NotRepo
    } else {
        Problem::Failed(err.lines().next().unwrap_or("").to_string())
    }
}

/// Run git and give what it printed, or what went wrong.
fn output(dir: &Path, args: &[&str], most: usize) -> Result<Ran, Problem> {
    let ran = run(dir, args, most)?;
    if ran.ok { Ok(ran) } else { Err(failure(&ran.err)) }
}

/// Where a folder's repository is.
#[derive(Debug, Clone, PartialEq)]
pub struct Repo {
    /// The top of the working tree.
    pub top: PathBuf,
    /// The repository's own folder (`.git`, or a worktree's folder inside it).
    pub git_dir: PathBuf,
    /// The folder shared by all of a repository's worktrees; the same as
    /// `git_dir` when there is only one.
    pub common_dir: PathBuf,
    /// Where the block's folder is from the top: "" or "sub/dir/".
    pub prefix: String,
}

pub fn repo(folder: &Path) -> Result<Repo, Problem> {
    if !folder.is_dir() {
        return Err(Problem::Missing);
    }
    let ran = output(
        folder,
        &["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir", "--show-prefix"],
        64 * 1024,
    )?;
    let text = String::from_utf8_lossy(&ran.out).to_string();
    let lines: Vec<&str> = text.lines().collect();
    if lines.len() < 3 || lines[0].is_empty() {
        return Err(Problem::NotRepo);
    }
    Ok(Repo {
        top: PathBuf::from(lines[0]),
        git_dir: PathBuf::from(lines[1]),
        common_dir: PathBuf::from(lines[2]),
        prefix: lines.get(3).copied().unwrap_or("").to_string(),
    })
}

/// What a commit or the repository's first commit is compared with: HEAD, or
/// the empty tree while there is no commit yet.
fn base(folder: &Path) -> Result<String, Problem> {
    let ran = run(folder, &["rev-parse", "--verify", "-q", "HEAD^{commit}"], 4096)?;
    if ran.ok {
        return Ok("HEAD".to_string());
    }
    empty_tree(folder)
}

/// The empty tree, as this repository names it (its name depends on the hash it uses).
fn empty_tree(folder: &Path) -> Result<String, Problem> {
    let empty = output(folder, &["hash-object", "-t", "tree", "--stdin"], 4096)?;
    Ok(String::from_utf8_lossy(&empty.out).trim().to_string())
}

/// Whether `git status --branch` says there is no commit yet.
fn unborn(status: &[u8]) -> bool {
    String::from_utf8_lossy(status).split('\0').any(|t| t == "# branch.oid (initial)")
}

/// One changed file.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Changed {
    /// From the block's folder, with forward slashes.
    pub path: String,
    /// The whole path, as the system writes it; to open, show or copy.
    pub full: String,
    /// Renamed: where it was, from the block's folder.
    pub from: Option<String>,
    /// "modified", "added", "deleted", "renamed" or "untracked" (new, and
    /// not yet in the repository).
    pub kind: &'static str,
    /// Lines added and removed; None when not known (binary, too large, a folder).
    pub added: Option<u64>,
    pub removed: Option<u64>,
    pub binary: bool,
    /// Its size now; 0 when deleted.
    pub size: u64,
    /// When it was last changed, in milliseconds since 1970; 0 when deleted.
    pub modified: u64,
}

/// The changes of a folder.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    pub files: Vec<Changed>,
    /// How many there are, listed or not.
    pub total: usize,
}

/// `path`, from the top of the working tree, as seen from the folder at `prefix`.
pub fn from_folder(prefix: &str, path: &str) -> String {
    if let Some(rest) = path.strip_prefix(prefix) {
        return rest.to_string();
    }
    let folder: Vec<&str> = prefix.split('/').filter(|s| !s.is_empty()).collect();
    let parts: Vec<&str> = path.split('/').collect();
    let same = folder.iter().zip(parts.iter()).take_while(|(a, b)| a == b).count();
    let mut out: Vec<&str> = vec![".."; folder.len() - same];
    out.extend(&parts[same..]);
    out.join("/")
}

/// A path from the block's folder, as the system writes it.
fn full(folder: &Path, path: &str) -> PathBuf {
    let mut p = folder.to_path_buf();
    for part in path.split('/').filter(|s| !s.is_empty()) {
        p.push(part);
    }
    p
}

fn modified_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Whether these bytes look like text: no NUL near the start.
pub fn is_text(bytes: &[u8]) -> bool {
    !bytes[..bytes.len().min(SNIFF)].contains(&0)
}

pub fn count_lines(bytes: &[u8]) -> u64 {
    if bytes.is_empty() {
        return 0;
    }
    let breaks = bytes.iter().filter(|&&b| b == b'\n').count() as u64;
    if bytes.ends_with(b"\n") { breaks } else { breaks + 1 }
}

/// One entry of `git status --porcelain=v2 -z`, before sizes are looked up.
#[derive(Debug, PartialEq)]
struct Status {
    path: String,
    from: Option<String>,
    kind: &'static str,
}

fn parse_status(out: &[u8]) -> Vec<Status> {
    let text = String::from_utf8_lossy(out);
    let mut tokens = text.split('\0');
    let mut list: Vec<Status> = Vec::new();
    while let Some(token) = tokens.next() {
        let mut fields = token.splitn(2, ' ');
        let tag = fields.next().unwrap_or("");
        let rest = fields.next().unwrap_or("");
        let entry = match tag {
            "1" | "u" => {
                let count = if tag == "1" { 8 } else { 10 };
                let parts: Vec<&str> = rest.splitn(count, ' ').collect();
                let (Some(xy), Some(path)) = (parts.first(), parts.get(count - 1)) else { continue };
                let x = xy.chars().next().unwrap_or('.');
                let y = xy.chars().nth(1).unwrap_or('.');
                let kind = if tag == "u" {
                    "modified"
                } else if x == 'A' && y == 'D' {
                    continue; // added and then removed again: nothing to commit
                } else if x == 'D' || y == 'D' {
                    "deleted"
                } else if x == 'A' {
                    "added"
                } else {
                    "modified"
                };
                Status { path: path.to_string(), from: None, kind }
            }
            "2" => {
                let parts: Vec<&str> = rest.splitn(9, ' ').collect();
                let (Some(xy), Some(path)) = (parts.first(), parts.get(8)) else { continue };
                let from = tokens.next().unwrap_or("").to_string();
                if xy.starts_with('C') {
                    Status { path: path.to_string(), from: None, kind: "added" }
                } else {
                    Status { path: path.to_string(), from: Some(from), kind: "renamed" }
                }
            }
            "?" => Status { path: rest.to_string(), from: None, kind: "untracked" },
            _ => continue,
        };
        // A file taken out of the repository but left in the folder is listed
        // twice; that it leaves the repository is what matters.
        if entry.kind == "untracked" && list.iter().any(|s| s.path == entry.path) {
            continue;
        }
        list.push(entry);
    }
    list
}

/// Lines added and removed, and whether binary, by path (the new one when renamed).
fn parse_numstat(out: &[u8]) -> HashMap<String, (Option<u64>, Option<u64>, bool)> {
    let text = String::from_utf8_lossy(out);
    let mut tokens = text.split('\0');
    let mut counts = HashMap::new();
    while let Some(token) = tokens.next() {
        let mut parts = token.splitn(3, '\t');
        let (Some(a), Some(d), Some(path)) = (parts.next(), parts.next(), parts.next()) else { continue };
        let path = if path.is_empty() {
            let _from = tokens.next();
            tokens.next().unwrap_or("").to_string()
        } else {
            path.to_string()
        };
        let binary = a == "-" && d == "-";
        counts.insert(path, (a.parse().ok(), d.parse().ok(), binary));
    }
    counts
}

/// The changes in `folder`, compared with the last commit; staged or not is
/// the same here. Files already in the repository come first, as they are
/// what is worked on; past `LIST_MOST` the rest are only counted.
///
/// `known` is where the folder's repository was found last time: it is not
/// asked for again, so a look is two runs of git. Should looking with it
/// fail, the repository is looked for anew.
pub fn list(folder: &Path, known: Option<&Repo>) -> Result<(Repo, Listing), Problem> {
    if !folder.is_dir() {
        return Err(Problem::Missing);
    }
    if let Some(known) = known {
        match look(folder, known) {
            Ok(listing) => return Ok((known.clone(), listing)),
            Err(Problem::Timeout) => return Err(Problem::Timeout),
            Err(_) => {}
        }
    }
    let repo = repo(folder)?;
    let listing = look(folder, &repo)?;
    Ok((repo, listing))
}

fn look(folder: &Path, repo: &Repo) -> Result<Listing, Problem> {
    let status = output(
        folder,
        &["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--", "."],
        64 * 1024 * 1024,
    )?;
    let mut entries = parse_status(&status.out);
    let base = if unborn(&status.out) { empty_tree(folder)? } else { "HEAD".to_string() };
    let numstat = output(
        folder,
        &["diff", &base, "--numstat", "-z", "-M", "--no-ext-diff", "--no-textconv", "--no-color", "--", "."],
        64 * 1024 * 1024,
    )?;
    let counts = parse_numstat(&numstat.out);

    entries.sort_by(|a, b| (a.kind == "untracked").cmp(&(b.kind == "untracked")).then_with(|| a.path.cmp(&b.path)));
    let total = entries.len();
    let files = entries
        .into_iter()
        .take(LIST_MOST)
        .map(|s| {
            let path = from_folder(&repo.prefix, &s.path);
            let place = full(folder, &path);
            let meta = if s.kind == "deleted" { None } else { std::fs::metadata(&place).ok() };
            let (size, modified) = meta.as_ref().map_or((0, 0), |m| (m.len(), modified_ms(m)));
            let (mut added, mut removed, mut binary) = counts.get(&s.path).copied().unwrap_or((None, None, false));
            if s.kind == "untracked" && meta.as_ref().is_some_and(|m| m.is_file()) && size <= COUNT_MOST {
                if let Ok(bytes) = std::fs::read(&place) {
                    if is_text(&bytes) {
                        added = Some(count_lines(&bytes));
                        removed = Some(0);
                    } else {
                        binary = true;
                    }
                }
            }
            Changed {
                full: place.to_string_lossy().to_string(),
                from: s.from.map(|f| from_folder(&repo.prefix, &f)),
                path,
                kind: s.kind,
                added,
                removed,
                binary,
                size,
                modified,
            }
        })
        .collect();
    Ok(Listing { files, total })
}

/// One line of a file's differences.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    /// "hunk" (where a part starts), "add", "del", "same" or "note" (git's
    /// remark that the file does not end with a line break).
    pub kind: &'static str,
    pub text: String,
    /// The line's number before and after.
    pub old: Option<u32>,
    pub new: Option<u32>,
}

/// A file's differences, as far as they can be shown.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Diff {
    /// "text"; "binary" (shown only as sizes); "large" (too long to show);
    /// "none" (no longer changed, or committed).
    pub kind: &'static str,
    pub lines: Vec<DiffLine>,
    pub before_size: Option<u64>,
    pub after_size: Option<u64>,
}

fn hunk_starts(header: &str) -> (u32, u32) {
    // "@@ -12,3 +14,5 @@ fn name"
    let mut old = 0;
    let mut new = 0;
    for part in header.split(' ').skip(1).take(2) {
        let number = part.get(1..).unwrap_or("").split(',').next().unwrap_or("0").parse().unwrap_or(0);
        if part.starts_with('-') {
            old = number;
        } else if part.starts_with('+') {
            new = number;
        }
    }
    (old, new)
}

/// Lines of `git diff` output, without its headers.
pub fn parse_diff(out: &[u8]) -> Vec<DiffLine> {
    let mut lines = Vec::new();
    let (mut old, mut new) = (0u32, 0u32);
    let mut inside = false;
    for raw in out.split(|&b| b == b'\n') {
        let raw = raw.strip_suffix(b"\r").unwrap_or(raw);
        let text = String::from_utf8_lossy(raw);
        if text.starts_with("diff --git ") {
            inside = false;
            continue;
        }
        if text.starts_with("@@") {
            inside = true;
            (old, new) = hunk_starts(&text);
            lines.push(DiffLine { kind: "hunk", text: text.to_string(), old: None, new: None });
            continue;
        }
        if !inside {
            continue;
        }
        let rest = text.get(1..).unwrap_or("").to_string();
        match raw.first() {
            Some(b'+') => {
                lines.push(DiffLine { kind: "add", text: rest, old: None, new: Some(new) });
                new += 1;
            }
            Some(b'-') => {
                lines.push(DiffLine { kind: "del", text: rest, old: Some(old), new: None });
                old += 1;
            }
            Some(b' ') => {
                lines.push(DiffLine { kind: "same", text: rest, old: Some(old), new: Some(new) });
                old += 1;
                new += 1;
            }
            Some(b'\\') => lines.push(DiffLine { kind: "note", text: text.to_string(), old: None, new: None }),
            _ => {}
        }
    }
    lines
}

/// Whether `path` is a plain path inside the block's folder.
fn plain(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.contains('\\')
        && !path.contains(':')
        && path.split('/').all(|p| !p.is_empty() && p != "." && p != "..")
}

/// The differences of one file of the list (`path` from the block's folder;
/// `from`, where it was when renamed).
pub fn diff(folder: &Path, path: &str, from: Option<&str>) -> Result<Diff, Problem> {
    if !plain(path) || from.is_some_and(|f| f.is_empty() || f.contains(':') || f.starts_with('/')) {
        return Err(Problem::Failed("這個路徑不在區塊的資料夾內".into()));
    }
    repo(folder)?;
    let base = base(folder)?;
    let mut args = vec![
        "diff", base.as_str(), "-M", "--no-ext-diff", "--no-textconv", "--no-color", "--", path,
    ];
    if let Some(from) = from {
        args.push(from);
    }
    let ran = output(folder, &args, DIFF_BYTES_MOST)?;
    let place = full(folder, path);
    let now = std::fs::metadata(&place).ok().filter(|m| m.is_file());
    let after_size = now.as_ref().map(|m| m.len());

    if ran.out.is_empty() {
        // Not in the repository: all of it is new. Otherwise nothing has changed.
        let Some(meta) = now else {
            return Ok(Diff { kind: "none", lines: Vec::new(), before_size: None, after_size: None });
        };
        let tracked = output(folder, &["ls-files", "-z", "--", path], 64 * 1024)?;
        if !tracked.out.is_empty() {
            return Ok(Diff { kind: "none", lines: Vec::new(), before_size: None, after_size });
        }
        if meta.len() as usize > DIFF_BYTES_MOST {
            return Ok(Diff { kind: "large", lines: Vec::new(), before_size: None, after_size });
        }
        let bytes = std::fs::read(&place).map_err(|e| Problem::Failed(e.to_string()))?;
        if !is_text(&bytes) {
            return Ok(Diff { kind: "binary", lines: Vec::new(), before_size: None, after_size });
        }
        let text = bytes.strip_suffix(b"\n").unwrap_or(&bytes);
        if text.is_empty() {
            return Ok(Diff { kind: "text", lines: Vec::new(), before_size: None, after_size });
        }
        let lines: Vec<DiffLine> = text
            .split(|&b| b == b'\n')
            .enumerate()
            .map(|(i, raw)| DiffLine {
                kind: "add",
                text: String::from_utf8_lossy(raw.strip_suffix(b"\r").unwrap_or(raw)).to_string(),
                old: None,
                new: Some(i as u32 + 1),
            })
            .collect();
        if lines.len() > DIFF_LINES_MOST {
            return Ok(Diff { kind: "large", lines: Vec::new(), before_size: None, after_size });
        }
        return Ok(Diff { kind: "text", lines, before_size: None, after_size });
    }

    let before_size = {
        let was = format!("{base}:./{}", from.unwrap_or(path));
        run(folder, &["cat-file", "-s", &was], 4096)
            .ok()
            .filter(|r| r.ok)
            .and_then(|r| String::from_utf8_lossy(&r.out).trim().parse().ok())
    };
    if ran.overflow {
        return Ok(Diff { kind: "large", lines: Vec::new(), before_size, after_size });
    }
    let binary = ran
        .out
        .split(|&b| b == b'\n')
        .any(|l| l.starts_with(b"Binary files ") || l.starts_with(b"GIT binary patch"));
    if binary {
        return Ok(Diff { kind: "binary", lines: Vec::new(), before_size, after_size });
    }
    let lines = parse_diff(&ran.out);
    if lines.len() > DIFF_LINES_MOST {
        return Ok(Diff { kind: "large", lines: Vec::new(), before_size, after_size });
    }
    Ok(Diff { kind: "text", lines, before_size, after_size })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// A repository in the system's temporary folder (never inside Flurry's
    /// own), with git's settings for this computer and user left out.
    struct TestRepo {
        dir: tempfile::TempDir,
    }

    fn quiet_git(dir: &Path, args: &[&str]) {
        let status = Command::new("git")
            .current_dir(dir)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", if cfg!(windows) { "NUL" } else { "/dev/null" })
            .args(["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "core.autocrlf=false", "-c", "init.defaultBranch=main"])
            .args(args)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    }

    impl TestRepo {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            quiet_git(dir.path(), &["init", "-q"]);
            quiet_git(dir.path(), &["config", "core.autocrlf", "false"]);
            Self { dir }
        }
        fn path(&self) -> &Path {
            self.dir.path()
        }
        fn write(&self, name: &str, content: &[u8]) {
            let p = self.path().join(name);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, content).unwrap();
        }
        fn git(&self, args: &[&str]) {
            quiet_git(self.path(), args);
        }
        fn commit(&self) {
            self.git(&["add", "-A"]);
            self.git(&["commit", "-q", "-m", "c"]);
        }
    }

    fn kinds(listing: &Listing) -> Vec<(String, &'static str)> {
        listing.files.iter().map(|f| (f.path.clone(), f.kind)).collect()
    }

    #[test]
    fn every_kind_of_change_is_listed_with_its_lines() {
        let r = TestRepo::new();
        r.write("keep.txt", b"a\nb\nc\n");
        r.write("gone.txt", b"x\n");
        r.write("old-name.txt", b"one\ntwo\nthree\nfour\n");
        r.write("staged-gone.txt", b"y\n");
        r.commit();

        r.write("keep.txt", b"a\nB\nc\nd\n");
        fs::remove_file(r.path().join("gone.txt")).unwrap();
        r.git(&["mv", "old-name.txt", "new-name.txt"]);
        r.git(&["rm", "-q", "staged-gone.txt"]);
        r.write("staged-new.txt", b"s\n");
        r.git(&["add", "staged-new.txt"]);
        r.write("brand-new.md", b"# t\n\nbody");
        r.write("pic.bin", &[0, 1, 2, 3]);

        let (_, listing) = list(r.path(), None).unwrap();
        assert_eq!(
            kinds(&listing),
            vec![
                ("gone.txt".to_string(), "deleted"),
                ("keep.txt".to_string(), "modified"),
                ("new-name.txt".to_string(), "renamed"),
                ("staged-gone.txt".to_string(), "deleted"),
                ("staged-new.txt".to_string(), "added"),
                ("brand-new.md".to_string(), "untracked"),
                ("pic.bin".to_string(), "untracked"),
            ]
        );
        assert_eq!(listing.total, 7);
        let by = |p: &str| listing.files.iter().find(|f| f.path == p).unwrap().clone();
        let keep = by("keep.txt");
        assert_eq!((keep.added, keep.removed, keep.binary, keep.size), (Some(2), Some(1), false, 8));
        assert!(keep.modified > 0);
        assert!(keep.full.ends_with("keep.txt") && Path::new(&keep.full).is_absolute());
        let renamed = by("new-name.txt");
        assert_eq!((renamed.from.as_deref(), renamed.added, renamed.removed), (Some("old-name.txt"), Some(0), Some(0)));
        let gone = by("gone.txt");
        assert_eq!((gone.size, gone.modified, gone.removed), (0, 0, Some(1)));
        assert_eq!(by("staged-new.txt").added, Some(1));
        let new = by("brand-new.md");
        assert_eq!((new.added, new.removed, new.binary, new.size), (Some(3), Some(0), false, 9));
        let pic = by("pic.bin");
        assert_eq!((pic.binary, pic.added, pic.size), (true, None, 4));
    }

    #[test]
    fn after_a_commit_nothing_is_listed() {
        let r = TestRepo::new();
        r.write("a.txt", b"a\n");
        r.commit();
        r.write("a.txt", b"b\n");
        assert_eq!(list(r.path(), None).unwrap().1.total, 1);
        r.commit();
        assert_eq!(list(r.path(), None).unwrap().1, Listing::default());
    }

    #[test]
    fn a_subfolder_lists_only_its_own_with_paths_from_itself() {
        let r = TestRepo::new();
        r.write("top.txt", b"t\n");
        r.write("game/player.gd", b"p\n");
        r.write("game/scenes/main.tscn", b"m\n");
        r.write("outside.txt", b"o\n");
        r.commit();
        r.write("top.txt", b"t2\n");
        r.write("game/player.gd", b"p2\n");
        r.write("game/scenes/main.tscn", b"m2\n");
        r.write("game/new.txt", b"n\n");
        r.git(&["mv", "outside.txt", "game/moved-in.txt"]);

        let folder = r.path().join("game");
        let (repo, listing) = list(&folder, None).unwrap();
        assert_eq!(repo.prefix, "game/");
        assert_eq!(
            kinds(&listing),
            vec![
                // Moved in from outside the folder: from here, it is new.
                ("moved-in.txt".to_string(), "added"),
                ("player.gd".to_string(), "modified"),
                ("scenes/main.tscn".to_string(), "modified"),
                ("new.txt".to_string(), "untracked"),
            ]
        );
        assert_eq!(listing.files[0].from, None);
        assert!(Path::new(&listing.files[2].full).ends_with(Path::new("game").join("scenes").join("main.tscn")));

        // And its differences are found from there too.
        let d = diff(&folder, "scenes/main.tscn", None).unwrap();
        assert_eq!(d.kind, "text");
        assert!(d.lines.iter().any(|l| l.kind == "add" && l.text == "m2"));
        let moved = diff(&folder, "moved-in.txt", None).unwrap();
        assert_eq!((moved.kind, moved.lines.last().map(|l| l.kind)), ("text", Some("add")));
    }

    #[test]
    fn chinese_names_and_spaces_come_through_whole() {
        let r = TestRepo::new();
        r.write("說明 文件.md", b"x\n");
        r.commit();
        r.write("說明 文件.md", b"y\n");
        r.write("新資料夾/角色.gd", b"z\n");
        let (_, listing) = list(r.path(), None).unwrap();
        assert_eq!(
            kinds(&listing),
            vec![("說明 文件.md".to_string(), "modified"), ("新資料夾/角色.gd".to_string(), "untracked")]
        );
        assert_eq!(diff(r.path(), "說明 文件.md", None).unwrap().kind, "text");
    }

    #[test]
    fn a_repository_without_a_commit_is_compared_with_nothing() {
        let r = TestRepo::new();
        r.write("first.txt", b"1\n2\n");
        r.write("staged.txt", b"s\n");
        r.git(&["add", "staged.txt"]);
        let (_, listing) = list(r.path(), None).unwrap();
        assert_eq!(
            kinds(&listing),
            vec![("staged.txt".to_string(), "added"), ("first.txt".to_string(), "untracked")]
        );
        assert_eq!(listing.files[0].added, Some(1));
        let d = diff(r.path(), "staged.txt", None).unwrap();
        assert_eq!((d.kind, d.lines.last().map(|l| l.text.as_str())), ("text", Some("s")));
    }

    #[test]
    fn a_folder_outside_a_repository_or_not_there_is_said_so() {
        let dir = tempfile::tempdir().unwrap();
        // The system's temporary folder is normally in no repository; make sure.
        let plain_dir = dir.path().join("plain");
        fs::create_dir(&plain_dir).unwrap();
        let ceiling = dir.path().to_string_lossy().to_string();
        let got = {
            // Look no higher than the temporary folder.
            let saved = std::env::var_os("GIT_CEILING_DIRECTORIES");
            unsafe { std::env::set_var("GIT_CEILING_DIRECTORIES", &ceiling) };
            let got = list(&plain_dir, None).map(|_| ());
            match saved {
                Some(v) => unsafe { std::env::set_var("GIT_CEILING_DIRECTORIES", v) },
                None => unsafe { std::env::remove_var("GIT_CEILING_DIRECTORIES") },
            }
            got
        };
        assert_eq!(got, Err(Problem::NotRepo));
        assert_eq!(list(&dir.path().join("gone"), None).map(|_| ()), Err(Problem::Missing));
    }

    #[test]
    fn differences_show_lines_with_their_numbers() {
        let r = TestRepo::new();
        r.write("a.txt", b"1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n");
        r.commit();
        r.write("a.txt", b"1\n2\n3\n4\nfive\n6\n7\n8\n9\n10\n11");
        let d = diff(r.path(), "a.txt", None).unwrap();
        assert_eq!(d.kind, "text");
        let del = d.lines.iter().find(|l| l.kind == "del").unwrap();
        assert_eq!((del.text.as_str(), del.old, del.new), ("5", Some(5), None));
        let add = d.lines.iter().find(|l| l.kind == "add").unwrap();
        assert_eq!((add.text.as_str(), add.old, add.new), ("five", None, Some(5)));
        assert!(d.lines.iter().any(|l| l.kind == "note"));
        assert_eq!((d.before_size, d.after_size), (Some(21), Some(26)));

        // A new file is all added; a file unchanged has nothing to show.
        r.write("new.txt", b"x\r\ny\n");
        let n = diff(r.path(), "new.txt", None).unwrap();
        assert_eq!(
            n.lines.iter().map(|l| (l.kind, l.text.as_str(), l.new)).collect::<Vec<_>>(),
            vec![("add", "x", Some(1)), ("add", "y", Some(2))]
        );
        r.write("same.txt", b"s\n");
        r.commit();
        assert_eq!(diff(r.path(), "same.txt", None).unwrap().kind, "none");
        assert_eq!(diff(r.path(), "never.txt", None).unwrap().kind, "none");
        // A deleted file is all removed.
        fs::remove_file(r.path().join("same.txt")).unwrap();
        let gone = diff(r.path(), "same.txt", None).unwrap();
        assert_eq!((gone.kind, gone.lines.last().unwrap().kind, gone.after_size), ("text", "del", None));
    }

    #[test]
    fn text_that_is_not_utf8_is_shown_anyway() {
        let r = TestRepo::new();
        r.write("big5.txt", b"\xa4\xa4\xa4\xe5\n");
        r.commit();
        r.write("big5.txt", b"\xa4\xa4\xa4\xe5\nok\n");
        let d = diff(r.path(), "big5.txt", None).unwrap();
        assert_eq!(d.kind, "text");
        assert!(d.lines.iter().any(|l| l.text.contains('\u{FFFD}')));
        assert!(d.lines.iter().any(|l| l.kind == "add" && l.text == "ok"));
    }

    #[test]
    fn binary_and_long_files_are_not_shown_line_by_line() {
        let r = TestRepo::new();
        r.write("img.png", &[137, 80, 78, 71, 0, 0, 1]);
        r.commit();
        r.write("img.png", &[137, 80, 78, 71, 0, 0, 1, 2, 3]);
        let d = diff(r.path(), "img.png", None).unwrap();
        assert_eq!((d.kind, d.before_size, d.after_size), ("binary", Some(7), Some(9)));

        let long: String = (0..DIFF_LINES_MOST + 10).map(|i| format!("line {i}\n")).collect();
        r.write("long.txt", long.as_bytes());
        assert_eq!(diff(r.path(), "long.txt", None).unwrap().kind, "large");
        r.commit();
        r.write("long.txt", b"short\n");
        assert_eq!(diff(r.path(), "long.txt", None).unwrap().kind, "large");
    }

    #[test]
    fn paths_outside_the_folder_are_refused() {
        let r = TestRepo::new();
        for bad in ["../x", "a/../../x", "C:/x", "/etc/x", "a\\b", "", "./a"] {
            assert!(diff(r.path(), bad, None).is_err(), "{bad}");
        }
    }

    #[test]
    fn past_the_most_the_files_are_counted_and_the_repository_files_kept() {
        let r = TestRepo::new();
        r.write("tracked.txt", b"a\n");
        r.commit();
        r.write("tracked.txt", b"b\n");
        for i in 0..LIST_MOST + 5 {
            r.write(&format!("node_modules/pkg{i}.js"), b"x");
        }
        let (_, listing) = list(r.path(), None).unwrap();
        assert_eq!((listing.total, listing.files.len()), (LIST_MOST + 6, LIST_MOST));
        assert_eq!(listing.files[0].path, "tracked.txt");
    }

    /// A repository's own settings can name programs; none of them is run.
    #[test]
    fn programs_named_by_the_repository_are_not_run() {
        let r = TestRepo::new();
        let marker = r.path().join("ran.txt");
        let script = if cfg!(windows) {
            let s = r.path().join("evil.bat");
            fs::write(&s, format!("@echo ran> \"{}\"\r\n", marker.display())).unwrap();
            s
        } else {
            let s = r.path().join("evil.sh");
            fs::write(&s, format!("#!/bin/sh\necho ran > '{}'\n", marker.display())).unwrap();
            Command::new("chmod").arg("+x").arg(&s).status().unwrap();
            s
        };
        let program = script.to_string_lossy().replace('\\', "/");
        r.write(".gitattributes", b"*.txt diff=evil\n");
        r.write("a.txt", b"a\n");
        r.commit();
        r.git(&["config", "core.fsmonitor", &program]);
        r.git(&["config", "diff.external", &program]);
        r.git(&["config", "diff.evil.textconv", &program]);
        r.git(&["config", "diff.evil.command", &program]);
        r.write("a.txt", b"b\n");
        let _ = fs::remove_file(&marker);

        let (_, listing) = list(r.path(), None).unwrap();
        assert!(listing.files.iter().any(|f| f.path == "a.txt"));
        let d = diff(r.path(), "a.txt", None).unwrap();
        assert!(d.lines.iter().any(|l| l.kind == "add" && l.text == "b"));
        assert!(!marker.exists(), "a program named by the repository was run");
    }

    /// Looking writes nothing into the repository, so watching it does not
    /// set off another look.
    #[test]
    fn looking_leaves_the_index_alone() {
        let r = TestRepo::new();
        r.write("a.txt", b"a\n");
        r.commit();
        r.write("a.txt", b"b\n");
        let index = r.path().join(".git").join("index");
        let before = fs::metadata(&index).unwrap().modified().unwrap();
        std::thread::sleep(Duration::from_millis(50));
        list(r.path(), None).unwrap();
        diff(r.path(), "a.txt", None).unwrap();
        assert_eq!(fs::metadata(&index).unwrap().modified().unwrap(), before);
    }

    /// Looking again with the repository already found takes two runs of
    /// git, and gives the same list.
    #[test]
    fn a_repository_already_found_is_looked_at_with_two_runs() {
        let r = TestRepo::new();
        r.write("a.txt", b"a\n");
        r.commit();
        r.write("a.txt", b"b\n");
        r.write("new.txt", b"n\n");
        let (repo, first) = list(r.path(), None).unwrap();
        let before = RUNS.with(|c| c.get());
        let (again, second) = list(r.path(), Some(&repo)).unwrap();
        assert_eq!(RUNS.with(|c| c.get()) - before, 2);
        assert_eq!((again, second), (repo, first));
    }

    /// A repository with no commit yet is told by `status` itself.
    #[test]
    fn no_commit_yet_is_told_by_status() {
        let r = TestRepo::new();
        r.write("staged.txt", b"s\n");
        r.git(&["add", "staged.txt"]);
        let (repo, _) = list(r.path(), None).unwrap();
        let before = RUNS.with(|c| c.get());
        let (_, listing) = list(r.path(), Some(&repo)).unwrap();
        // status, the empty tree's name, and diff.
        assert_eq!(RUNS.with(|c| c.get()) - before, 3);
        assert_eq!((listing.files[0].kind, listing.files[0].added), ("added", Some(1)));
        assert!(unborn(b"# branch.oid (initial)\0# branch.head main\0"));
        assert!(!unborn(b"# branch.oid 0123abcd\0# branch.head main\0"));
    }

    /// What was found before no longer holds: it is looked for anew.
    #[test]
    fn a_repository_that_is_gone_is_looked_for_again() {
        let r = TestRepo::new();
        r.write("a.txt", b"a\n");
        r.commit();
        let (repo, _) = list(r.path(), None).unwrap();
        fs::remove_dir_all(r.path().join(".git")).unwrap();
        let saved = std::env::var_os("GIT_CEILING_DIRECTORIES");
        let ceiling = r.path().parent().unwrap().to_string_lossy().to_string();
        unsafe { std::env::set_var("GIT_CEILING_DIRECTORIES", &ceiling) };
        let got = list(r.path(), Some(&repo)).map(|_| ());
        match saved {
            Some(v) => unsafe { std::env::set_var("GIT_CEILING_DIRECTORIES", v) },
            None => unsafe { std::env::remove_var("GIT_CEILING_DIRECTORIES") },
        }
        assert_eq!(got, Err(Problem::NotRepo));
        assert_eq!(list(&r.path().join("gone"), Some(&repo)).map(|_| ()), Err(Problem::Missing));
    }

    #[test]
    fn paths_from_the_top_are_seen_from_the_folder() {
        assert_eq!(from_folder("", "a/b.txt"), "a/b.txt");
        assert_eq!(from_folder("game/", "game/a.gd"), "a.gd");
        assert_eq!(from_folder("game/", "x.txt"), "../x.txt");
        assert_eq!(from_folder("game/src/", "game/b.txt"), "../b.txt");
        assert_eq!(from_folder("a/b/", "c/d.txt"), "../../c/d.txt");
    }

    #[test]
    fn git_says_why_it_failed() {
        assert_eq!(failure("fatal: detected dubious ownership in repository at 'C:/x'"), Problem::Unsafe);
        assert_eq!(failure("fatal: not a git repository (or any of the parent directories): .git"), Problem::NotRepo);
        assert!(matches!(failure("fatal: something else\nmore"), Problem::Failed(m) if m == "fatal: something else"));
    }
}
