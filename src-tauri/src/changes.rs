//! Keeps the list of every changes block up to date, on screen or not, so
//! the side list can say how many files each has changed.
//!
//! Each block has one worker that looks with git, one look at a time: what
//! happens while it looks is gathered for the next look. It is woken by the
//! block's folder and by the repository's own folder, which is where a commit
//! shows (a commit changes nothing in the working folder, and a subfolder's
//! watching does not see `.git`).

use crate::git::{self, Listing, Problem};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Changes are gathered until nothing has happened for this long…
const QUIET: Duration = Duration::from_millis(300);
/// …but looked at at least this often while they keep coming.
const LONGEST: Duration = Duration::from_millis(1500);
/// How long where a folder's repository is, once found, is taken as known.
const FIND_AGAIN: Duration = Duration::from_secs(30);

/// The list as the view is told it.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Listed {
    pub block_id: String,
    /// The folder it is of.
    pub folder: String,
    /// "ok", or why there is no list: "no-git", "not-repo", "unsafe",
    /// "missing", "timeout", "error".
    pub state: &'static str,
    /// Why, in words; empty when "ok".
    pub message: String,
    #[serde(flatten)]
    pub listing: Listing,
}

pub fn listed(block_id: &str, folder: &Path, result: &Result<(git::Repo, Listing), Problem>) -> Listed {
    let (state, message, listing) = match result {
        Ok((_, listing)) => ("ok", String::new(), listing.clone()),
        Err(problem) => (problem.state(), problem.message(), Listing::default()),
    };
    Listed {
        block_id: block_id.to_string(),
        folder: folder.to_string_lossy().to_string(),
        state,
        message,
        listing,
    }
}

enum Wake {
    Look,
    Stop,
}

/// Whether a change at `path` is one worth looking again for. The objects
/// and logs a repository keeps change with every commit, together with what
/// does matter (the index, HEAD, the branches).
fn worth_it(path: &Path) -> bool {
    let parts: Vec<String> = path
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase())
        .collect();
    !parts.windows(2).any(|w| w[0] == ".git" && (w[1] == "objects" || w[1] == "logs"))
}

fn watch(path: &Path, base: Option<PathBuf>, wake: Sender<Wake>) -> Option<RecommendedWatcher> {
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
        let Ok(event) = res else { return };
        if event.kind.is_access() {
            return;
        }
        let matters = event.paths.iter().any(|p| match &base {
            // Inside the repository's own folder: not its objects or logs.
            Some(base) => p
                .strip_prefix(base)
                .map(|rest| !rest.starts_with("objects") && !rest.starts_with("logs"))
                .unwrap_or(true),
            None => worth_it(p),
        });
        if matters {
            let _ = wake.send(Wake::Look);
        }
    })
    .ok()?;
    watcher.watch(path, RecursiveMode::Recursive).ok()?;
    Some(watcher)
}

struct Watched {
    folder: PathBuf,
    wake: Sender<Wake>,
    /// The last list, for a view that comes to it later.
    last: Arc<Mutex<Option<Listed>>>,
    _folder_watcher: Option<RecommendedWatcher>,
}

impl Drop for Watched {
    fn drop(&mut self) {
        let _ = self.wake.send(Wake::Stop);
    }
}

#[derive(Default)]
pub struct ChangesState(Mutex<HashMap<String, Watched>>);

impl ChangesState {
    /// Keep the block's list up to date, for `folder`; a block already kept
    /// for that folder is looked at again instead. `emit` gets each list that
    /// differs from the one before, from another thread. Returns the last
    /// list known, if any.
    pub fn watch(
        &self,
        block_id: &str,
        folder: &Path,
        emit: impl Fn(Listed) + Send + 'static,
    ) -> Option<Listed> {
        let mut guard = self.0.lock().unwrap();
        if let Some(w) = guard.get(block_id) {
            if w.folder == folder {
                let _ = w.wake.send(Wake::Look);
                return w.last.lock().unwrap().clone();
            }
        }
        guard.remove(block_id);

        let (tx, rx) = mpsc::channel::<Wake>();
        let last = Arc::new(Mutex::new(None));
        let folder_watcher = watch(folder, None, tx.clone());
        let worker = Worker {
            block_id: block_id.to_string(),
            folder: folder.to_path_buf(),
            wake: tx.clone(),
            last: last.clone(),
            git_watchers: Vec::new(),
            watching_folder: folder_watcher.is_some(),
            repo: None,
            found_at: None,
        };
        std::thread::spawn(move || worker.run(rx, emit));
        let _ = tx.send(Wake::Look);
        guard.insert(
            block_id.to_string(),
            Watched { folder: folder.to_path_buf(), wake: tx, last, _folder_watcher: folder_watcher },
        );
        None
    }

    /// Look again now (the window was come back to).
    pub fn look(&self, block_id: &str) {
        if let Some(w) = self.0.lock().unwrap().get(block_id) {
            let _ = w.wake.send(Wake::Look);
        }
    }

    #[cfg(test)]
    pub fn last(&self, block_id: &str) -> Option<Listed> {
        self.0.lock().unwrap().get(block_id).and_then(|w| w.last.lock().unwrap().clone())
    }

    /// Stop keeping these blocks' lists (they were removed).
    pub fn drop_blocks(&self, block_ids: &[String]) {
        self.0.lock().unwrap().retain(|id, _| !block_ids.contains(id));
    }
}

struct Worker {
    block_id: String,
    folder: PathBuf,
    wake: Sender<Wake>,
    last: Arc<Mutex<Option<Listed>>>,
    /// The repository's own folders being watched, and their watchers.
    git_watchers: Vec<(PathBuf, RecommendedWatcher)>,
    /// Whether the folder itself is watched; if it was not there at first,
    /// it is tried again on each look.
    watching_folder: bool,
    /// Where the folder's repository was found, and when.
    repo: Option<git::Repo>,
    found_at: Option<Instant>,
}

impl Worker {
    fn run(mut self, rx: Receiver<Wake>, emit: impl Fn(Listed)) {
        let mut retry_folder: Option<RecommendedWatcher> = None;
        while let Ok(first) = rx.recv() {
            if matches!(first, Wake::Stop) {
                return;
            }
            let started = Instant::now();
            while started.elapsed() < LONGEST {
                match rx.recv_timeout(QUIET) {
                    Ok(Wake::Look) => {}
                    Ok(Wake::Stop) | Err(RecvTimeoutError::Disconnected) => return,
                    Err(RecvTimeoutError::Timeout) => break,
                }
            }
            // Where the repository is was found before; it is looked for
            // anew now and then, in case a repository was made or moved.
            if self.found_at.is_some_and(|at| at.elapsed() > FIND_AGAIN) {
                self.repo = None;
            }
            let result = git::list(&self.folder, self.repo.as_ref());
            match &result {
                Ok((repo, _)) => {
                    if self.repo.is_none() {
                        self.found_at = Some(Instant::now());
                    }
                    self.repo = Some(repo.clone());
                    self.follow(repo);
                }
                Err(_) => self.repo = None,
            }
            if !self.watching_folder && retry_folder.is_none() {
                retry_folder = watch(&self.folder, None, self.wake.clone());
            }
            let listed = listed(&self.block_id, &self.folder, &result);
            let mut last = self.last.lock().unwrap();
            if last.as_ref() != Some(&listed) {
                *last = Some(listed.clone());
                drop(last);
                emit(listed);
            }
        }
    }

    /// Watch the repository's own folders that are not inside the block's.
    fn follow(&mut self, repo: &git::Repo) {
        let mut wanted: Vec<PathBuf> = Vec::new();
        for dir in [&repo.git_dir, &repo.common_dir] {
            let dir = dir.canonicalize().unwrap_or_else(|_| dir.clone());
            let inside = self.folder.canonicalize().is_ok_and(|f| dir.starts_with(f));
            if !inside && !wanted.contains(&dir) {
                wanted.push(dir);
            }
        }
        if self.git_watchers.iter().map(|(p, _)| p).eq(wanted.iter()) {
            return;
        }
        self.git_watchers = wanted
            .into_iter()
            .filter_map(|dir| watch(&dir, Some(dir.clone()), self.wake.clone()).map(|w| (dir, w)))
            .collect();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};
    use std::sync::Mutex as StdMutex;

    fn git(dir: &Path, args: &[&str]) {
        let ok = Command::new("git")
            .current_dir(dir)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", if cfg!(windows) { "NUL" } else { "/dev/null" })
            .args(["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "core.autocrlf=false"])
            .args(args)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success();
        assert!(ok, "git {args:?}");
    }

    fn wait_for(seen: &Arc<StdMutex<Vec<Listed>>>, want: impl Fn(&Listed) -> bool) -> bool {
        let end = Instant::now() + Duration::from_secs(15);
        while Instant::now() < end {
            if seen.lock().unwrap().last().is_some_and(&want) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    }

    #[test]
    fn objects_and_logs_of_a_repository_do_not_wake_it() {
        assert!(worth_it(Path::new("C:/p/src/a.rs")));
        assert!(worth_it(Path::new("C:/p/.git/index")));
        assert!(worth_it(Path::new("C:/p/.git/refs/heads/main")));
        assert!(!worth_it(Path::new("C:/p/.git/objects/ab/cdef")));
        assert!(!worth_it(Path::new("C:/p/.git/logs/HEAD")));
    }

    /// A subfolder's list empties when the repository commits, though the
    /// commit changes nothing in that folder.
    #[test]
    fn a_subfolder_follows_a_commit_and_new_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git(root, &["init", "-q"]);
        let sub = root.join("game");
        std::fs::create_dir(&sub).unwrap();
        std::fs::write(sub.join("a.gd"), "a\n").unwrap();
        git(root, &["add", "-A"]);
        git(root, &["commit", "-q", "-m", "c"]);

        let seen = Arc::new(StdMutex::new(Vec::<Listed>::new()));
        let sink = seen.clone();
        let state = ChangesState::default();
        assert_eq!(state.watch("blk", &sub, move |l| sink.lock().unwrap().push(l)), None);
        assert!(wait_for(&seen, |l| l.state == "ok" && l.listing.total == 0), "{:?}", seen.lock().unwrap());

        std::fs::write(sub.join("a.gd"), "b\n").unwrap();
        std::fs::write(sub.join("new.gd"), "n\n").unwrap();
        assert!(wait_for(&seen, |l| l.listing.total == 2), "{:?}", seen.lock().unwrap());

        git(root, &["add", "-A"]);
        git(root, &["commit", "-q", "-m", "d"]);
        assert!(wait_for(&seen, |l| l.listing.total == 0), "{:?}", seen.lock().unwrap());

        // Asked again for the same folder: the last list, and no second worker.
        assert!(state.watch("blk", &sub, |_| {}).is_some_and(|l| l.listing.total == 0));
        assert!(state.last("blk").is_some());

        state.drop_blocks(&["blk".to_string()]);
        assert!(state.last("blk").is_none());
        std::thread::sleep(Duration::from_millis(400));
        let before = seen.lock().unwrap().len();
        std::fs::write(sub.join("later.gd"), "l\n").unwrap();
        std::thread::sleep(Duration::from_millis(2000));
        assert_eq!(seen.lock().unwrap().len(), before);
    }

    #[test]
    fn a_folder_with_no_repository_is_told_why() {
        let dir = tempfile::tempdir().unwrap();
        let state = ChangesState::default();
        let seen = Arc::new(StdMutex::new(Vec::<Listed>::new()));
        let sink = seen.clone();
        state.watch("blk", &dir.path().join("gone"), move |l| sink.lock().unwrap().push(l));
        assert!(wait_for(&seen, |l| l.state == "missing" && !l.message.is_empty()));
    }
}
