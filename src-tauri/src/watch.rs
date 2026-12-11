//! Watches the folders of the directory blocks on screen and tells the view
//! what changed, so the tree and the preview follow other programs' work.

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Changes are gathered until nothing has happened for this long…
const QUIET: Duration = Duration::from_millis(300);
/// …but are passed on at least this often while they keep coming.
const LONGEST: Duration = Duration::from_millis(1500);
/// Past this many paths the view is simply told to look at everything again.
const MOST_PATHS: usize = 300;

/// The folders being watched, by block: those on screen, of which a windows
/// block can show several.
#[derive(Default)]
pub struct WatchState(Mutex<HashMap<String, RecommendedWatcher>>);

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    pub block_id: String,
    /// Too much changed to list: everything shown should be read again.
    pub all: bool,
    pub paths: Vec<String>,
}

/// One batch of changed paths, as the view is told about it.
pub fn summarize(block_id: &str, paths: BTreeSet<String>) -> Changes {
    if paths.len() > MOST_PATHS {
        return Changes {
            block_id: block_id.to_string(),
            all: true,
            paths: Vec::new(),
        };
    }
    Changes {
        block_id: block_id.to_string(),
        all: false,
        paths: paths.into_iter().collect(),
    }
}

impl WatchState {
    /// Watch `folder` for the block, in place of what was watched for it before.
    /// `emit` is called with each batch of changes, from another thread.
    pub fn watch(
        &self,
        block_id: &str,
        folder: &Path,
        emit: impl Fn(Changes) + Send + 'static,
    ) -> Result<(), String> {
        let mut guard = self.0.lock().unwrap();
        guard.remove(block_id); // dropping the old watcher ends its thread

        let (tx, rx) = mpsc::channel::<Event>();
        let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            if let Ok(event) = res {
                // Reading a file is not a change.
                if !event.kind.is_access() {
                    let _ = tx.send(event);
                }
            }
        })
        .map_err(|e| e.to_string())?;
        watcher
            .watch(folder, RecursiveMode::Recursive)
            .map_err(|e| e.to_string())?;
        guard.insert(block_id.to_string(), watcher);

        let block_id = block_id.to_string();
        std::thread::spawn(move || {
            // Ends when the watcher, which holds the sender, is dropped.
            while let Ok(first) = rx.recv() {
                let started = Instant::now();
                let mut paths = BTreeSet::new();
                let mut add = |event: Event| {
                    for path in event.paths {
                        if paths.len() <= MOST_PATHS {
                            paths.insert(path.to_string_lossy().to_string());
                        }
                    }
                };
                add(first);
                while started.elapsed() < LONGEST {
                    match rx.recv_timeout(QUIET) {
                        Ok(next) => add(next),
                        Err(RecvTimeoutError::Timeout) => break,
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
                emit(summarize(&block_id, paths));
            }
        });
        Ok(())
    }

    /// Stop watching this block's folder.
    pub fn unwatch(&self, block_id: &str) {
        self.0.lock().unwrap().remove(block_id);
    }

    /// Stop watching the folder of any of these blocks (they were removed).
    pub fn drop_blocks(&self, block_ids: &[String]) {
        self.0.lock().unwrap().retain(|id, _| !block_ids.contains(id));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex as StdMutex};

    #[test]
    fn a_long_list_becomes_look_at_everything() {
        let few: BTreeSet<String> = ["b", "a"].iter().map(|s| s.to_string()).collect();
        let c = summarize("blk", few);
        assert_eq!((c.all, c.paths, c.block_id.as_str()), (false, vec!["a".to_string(), "b".to_string()], "blk"));

        let many: BTreeSet<String> = (0..=MOST_PATHS).map(|i| format!("f{i}")).collect();
        let c = summarize("blk", many);
        assert!(c.all && c.paths.is_empty());
    }

    fn wait_for(seen: &Arc<StdMutex<Vec<Changes>>>, want: impl Fn(&[Changes]) -> bool) -> bool {
        let end = Instant::now() + Duration::from_secs(10);
        while Instant::now() < end {
            if want(&seen.lock().unwrap()) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    }

    #[test]
    fn changes_in_the_watched_folder_are_reported_until_it_is_let_go() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("sub");
        std::fs::create_dir(&sub).unwrap();
        let seen = Arc::new(StdMutex::new(Vec::<Changes>::new()));
        let sink = seen.clone();
        let state = WatchState::default();
        state
            .watch("blk", dir.path(), move |c| sink.lock().unwrap().push(c))
            .unwrap();

        std::fs::write(sub.join("new.txt"), "x").unwrap();
        let reported = wait_for(&seen, |all| {
            all.iter()
                .any(|c| c.block_id == "blk" && c.paths.iter().any(|p| p.ends_with("new.txt")))
        });
        assert!(reported, "{:?}", seen.lock().unwrap());

        // Another block's name does not stop it; its own does.
        state.unwatch("other");
        state.drop_blocks(&["other".to_string()]);
        assert!(state.0.lock().unwrap().contains_key("blk"));

        // A second block's folder is watched beside it.
        let two = tempfile::tempdir().unwrap();
        let sink = seen.clone();
        state.watch("two", two.path(), move |c| sink.lock().unwrap().push(c)).unwrap();
        std::fs::write(two.path().join("b.txt"), "x").unwrap();
        std::fs::write(sub.join("again.txt"), "x").unwrap();
        let both = wait_for(&seen, |all| {
            all.iter().any(|c| c.block_id == "two" && c.paths.iter().any(|p| p.ends_with("b.txt")))
                && all.iter().any(|c| c.block_id == "blk" && c.paths.iter().any(|p| p.ends_with("again.txt")))
        });
        assert!(both, "{:?}", seen.lock().unwrap());
        state.drop_blocks(&["two".to_string()]);

        state.unwatch("blk");
        assert!(state.0.lock().unwrap().is_empty());
        std::thread::sleep(Duration::from_millis(400));
        let before = seen.lock().unwrap().len();
        std::fs::write(sub.join("later.txt"), "x").unwrap();
        std::thread::sleep(Duration::from_millis(900));
        assert_eq!(seen.lock().unwrap().len(), before);
    }

    #[test]
    fn a_folder_that_is_not_there_cannot_be_watched() {
        let dir = tempfile::tempdir().unwrap();
        let state = WatchState::default();
        assert!(state.watch("blk", &dir.path().join("gone"), |_| {}).is_err());
        assert!(state.0.lock().unwrap().is_empty());
    }
}
