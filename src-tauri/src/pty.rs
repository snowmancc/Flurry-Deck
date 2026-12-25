//! Terminal sessions: one pseudo-terminal per CLI block, any number at once.

use crate::models::{AppError, AppResult, SessionInfo};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// Receives terminal output. Returns false once nobody is listening.
pub type Sink = Box<dyn Fn(&[u8]) -> bool + Send>;
/// Told the session's id and, when the system reported one, its exit code.
pub type OnExit = Box<dyn FnOnce(String, Option<u32>) + Send>;

/// Output kept so a re-attached view can show what it missed.
const SCROLLBACK: usize = 512 * 1024;
/// What is kept may grow this much past `SCROLLBACK` before it is cut back:
/// cutting moves everything kept, and doing it for every read of a busy
/// program costs more than the room.
const SLACK: usize = SCROLLBACK / 2;

/// Keep `bytes` after what is kept.
fn keep(scrollback: &mut Vec<u8>, bytes: &[u8]) {
    scrollback.extend_from_slice(bytes);
    if scrollback.len() > SCROLLBACK + SLACK {
        let cut = scrollback.len() - SCROLLBACK;
        scrollback.drain(..cut);
    }
}

/// What a re-attached view is shown: the last `SCROLLBACK` bytes, as before.
fn replay(scrollback: &[u8]) -> &[u8] {
    &scrollback[scrollback.len().saturating_sub(SCROLLBACK)..]
}

#[derive(Default)]
struct Output {
    sink: Option<Sink>,
    scrollback: Vec<u8>,
}

struct Session {
    info: SessionInfo,
    writer: Box<dyn Write + Send>,
    master: Option<Box<dyn MasterPty + Send>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    output: Arc<Mutex<Output>>,
}

pub struct Spawn {
    pub block_id: String,
    /// The block's start command, as the user wrote it.
    pub command: String,
    /// The mark of the system prompt the program is given; empty for none.
    pub prompt_mark: String,
    pub program: String,
    pub args: Vec<String>,
    /// Set for the program besides what it gets anyway.
    pub env: Vec<(String, String)>,
    pub cwd: PathBuf,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Default, Clone)]
pub struct Sessions {
    inner: Arc<Mutex<HashMap<String, Session>>>,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.max(2),
        rows: rows.max(2),
        pixel_width: 0,
        pixel_height: 0,
    }
}

impl Sessions {
    pub fn list(&self) -> Vec<SessionInfo> {
        let map = self.inner.lock().unwrap();
        map.values().map(|s| s.info.clone()).collect()
    }

    pub fn running_for(&self, block_id: &str) -> Option<SessionInfo> {
        let map = self.inner.lock().unwrap();
        map.values()
            .find(|s| s.info.block_id == block_id && s.info.running)
            .map(|s| s.info.clone())
    }

    /// Point a running session at a new view and replay what it has shown.
    pub fn attach(&self, id: &str, sink: Sink, cols: u16, rows: u16) -> AppResult<SessionInfo> {
        let map = self.inner.lock().unwrap();
        let s = map
            .get(id)
            .ok_or_else(|| AppError::not_found("工作階段不存在"))?;
        {
            let mut out = s.output.lock().unwrap();
            if !out.scrollback.is_empty() {
                sink(replay(&out.scrollback));
            }
            out.sink = Some(sink);
        }
        if let Some(master) = &s.master {
            let _ = master.resize(size(cols, rows));
        }
        Ok(s.info.clone())
    }

    pub fn start(&self, spec: Spawn, sink: Sink, on_exit: OnExit) -> AppResult<SessionInfo> {
        let pair = native_pty_system()
            .openpty(size(spec.cols, spec.rows))
            .map_err(AppError::io)?;

        let mut cmd = CommandBuilder::new(&spec.program);
        cmd.args(&spec.args);
        cmd.cwd(&spec.cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        let id = uuid::Uuid::new_v4().to_string();
        cmd.env(crate::agent::ENV_SESSION, &id);
        for (key, value) in &spec.env {
            cmd.env(key, value);
        }
        // The library takes the search path from the system's settings, so
        // programs installed since Flurry opened are found. The path Flurry
        // itself was given comes first: it is where the block's program was
        // looked up, and the two must agree.
        if let Some(own) = std::env::var_os("PATH") {
            let mut dirs: Vec<std::path::PathBuf> = std::env::split_paths(&own).collect();
            if let Some(fresh) = cmd.get_env("PATH") {
                for dir in std::env::split_paths(fresh) {
                    if !dirs.contains(&dir) {
                        dirs.push(dir);
                    }
                }
            }
            if let Ok(joined) = std::env::join_paths(dirs) {
                cmd.env("PATH", joined);
            }
        }

        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| AppError::io(format!("無法啟動程式：{e}")))?;
        drop(pair.slave);

        let mut reader = pair.master.try_clone_reader().map_err(AppError::io)?;
        let writer = pair.master.take_writer().map_err(AppError::io)?;
        let killer = child.clone_killer();
        let output = Arc::new(Mutex::new(Output {
            sink: Some(sink),
            scrollback: Vec::new(),
        }));

        let info = SessionInfo {
            id,
            block_id: spec.block_id,
            cwd: spec.cwd.to_string_lossy().to_string(),
            command: spec.command,
            running: true,
            exit_code: None,
            prompt_mark: spec.prompt_mark,
        };

        {
            let mut map = self.inner.lock().unwrap();
            // A finished session of this block makes room for the new one.
            map.retain(|_, s| s.info.block_id != info.block_id || s.info.running);
            map.insert(
                info.id.clone(),
                Session {
                    info: info.clone(),
                    writer,
                    master: Some(pair.master),
                    killer,
                    output: output.clone(),
                },
            );
        }

        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let mut out = output.lock().unwrap();
                        keep(&mut out.scrollback, &buf[..n]);
                        let alive = out.sink.as_ref().map(|s| s(&buf[..n])).unwrap_or(false);
                        if !alive {
                            out.sink = None;
                        }
                    }
                }
            }
        });

        let inner = self.inner.clone();
        let id = info.id.clone();
        std::thread::spawn(move || {
            let code = child.wait().ok().map(|s| s.exit_code());
            // Let the last output through before the terminal is torn down;
            // on Windows the reader only finishes once the master is closed.
            std::thread::sleep(std::time::Duration::from_millis(150));
            let master = {
                let mut map = inner.lock().unwrap();
                map.get_mut(&id).and_then(|s| {
                    s.info.running = false;
                    s.info.exit_code = code;
                    s.master.take()
                })
            };
            drop(master);
            on_exit(id, code);
        });

        Ok(info)
    }

    pub fn write(&self, id: &str, data: &[u8]) -> AppResult<()> {
        let mut map = self.inner.lock().unwrap();
        let s = map
            .get_mut(id)
            .ok_or_else(|| AppError::not_found("工作階段不存在"))?;
        if !s.info.running {
            return Ok(());
        }
        s.writer.write_all(data).map_err(AppError::io)?;
        s.writer.flush().map_err(AppError::io)
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> AppResult<()> {
        let map = self.inner.lock().unwrap();
        if let Some(master) = map.get(id).and_then(|s| s.master.as_ref()) {
            master.resize(size(cols, rows)).map_err(AppError::io)?;
        }
        Ok(())
    }

    pub fn kill(&self, id: &str) {
        let mut map = self.inner.lock().unwrap();
        if let Some(s) = map.get_mut(id) {
            let _ = s.killer.kill();
        }
    }

    /// End and forget the sessions of these blocks.
    pub fn drop_blocks(&self, block_ids: &[String]) {
        let mut map = self.inner.lock().unwrap();
        map.retain(|_, s| {
            if block_ids.contains(&s.info.block_id) {
                let _ = s.killer.kill();
                false
            } else {
                true
            }
        });
    }

    pub fn kill_all(&self) {
        let mut map = self.inner.lock().unwrap();
        for s in map.values_mut() {
            let _ = s.killer.kill();
            s.master.take();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    /// A re-attached view is shown the last of the output, as much as before,
    /// though what is kept is cut back only now and then.
    #[test]
    fn what_is_replayed_is_the_last_of_the_output() {
        let mut kept = Vec::new();
        let mut all = Vec::new();
        let mut cuts = 0;
        for i in 0..400u32 {
            let chunk: Vec<u8> = (0..8192u32).map(|j| ((i * 31 + j) % 251) as u8).collect();
            let before = kept.len();
            keep(&mut kept, &chunk);
            if kept.len() < before + chunk.len() {
                cuts += 1;
            }
            all.extend_from_slice(&chunk);
            assert!(kept.len() <= SCROLLBACK + SLACK);
            assert_eq!(replay(&kept), &all[all.len().saturating_sub(SCROLLBACK)..]);
        }
        // 3.2 MB through a 512 KB window: one cut per 256 KB that comes,
        // not one for each of the 400 reads.
        assert!(cuts > 0 && cuts <= all.len() / SLACK, "{cuts}");
        assert_eq!(replay(b"short"), b"short");
    }

    fn spawn(block: &str, program: &str, args: &[&str]) -> Spawn {
        Spawn {
            block_id: block.into(),
            command: String::new(),
            prompt_mark: String::new(),
            program: program.into(),
            args: args.iter().map(|s| s.to_string()).collect(),
            env: Vec::new(),
            cwd: std::env::temp_dir(),
            cols: 80,
            rows: 24,
        }
    }

    fn echo(block: &str, text: &str) -> Spawn {
        if cfg!(windows) {
            spawn(block, "cmd.exe", &["/c", &format!("echo {text}")])
        } else {
            spawn(block, "sh", &["-c", &format!("echo {text}")])
        }
    }

    fn waiting(block: &str) -> Spawn {
        spawn(block, if cfg!(windows) { "cmd.exe" } else { "sh" }, &[])
    }

    /// The Windows pseudo-terminal asks where the cursor is and waits for the
    /// answer before the program runs; a real terminal view replies by itself.
    fn answer_cursor_query(sessions: &Sessions, id: &str) {
        sessions.write(id, b"\x1b[1;1R").unwrap();
    }

    fn collector() -> (Sink, Arc<Mutex<Vec<u8>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let s = seen.clone();
        (
            Box::new(move |b: &[u8]| {
                s.lock().unwrap().extend_from_slice(b);
                true
            }),
            seen,
        )
    }

    fn shows(seen: &Arc<Mutex<Vec<u8>>>, text: &str) -> bool {
        for _ in 0..100 {
            if String::from_utf8_lossy(&seen.lock().unwrap()).contains(text) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        false
    }

    #[test]
    fn output_arrives_and_exit_is_reported() {
        let sessions = Sessions::default();
        let (sink, seen) = collector();
        let (tx, rx) = mpsc::channel();
        let info = sessions
            .start(
                echo("b1", "hello-pty"),
                sink,
                Box::new(move |id, code| tx.send((id, code)).unwrap()),
            )
            .unwrap();
        assert!(info.running);
        assert_eq!(info.exit_code, None);
        answer_cursor_query(&sessions, &info.id);

        let (id, code) = rx.recv_timeout(Duration::from_secs(20)).unwrap();
        assert_eq!(id, info.id);
        assert_eq!(code, Some(0));
        assert!(shows(&seen, "hello-pty"));
        assert!(sessions.running_for("b1").is_none());
        // The finished session is still listed, with how it ended.
        let listed = sessions.list();
        assert_eq!(listed.len(), 1);
        assert_eq!((listed[0].running, listed[0].exit_code), (false, Some(0)));
    }

    #[test]
    fn input_reaches_the_program_and_kill_ends_it() {
        let sessions = Sessions::default();
        let (sink, seen) = collector();
        let (tx, rx) = mpsc::channel();
        let info = sessions
            .start(waiting("b2"), sink, Box::new(move |_, _| tx.send(()).unwrap()))
            .unwrap();
        answer_cursor_query(&sessions, &info.id);
        assert_eq!(sessions.running_for("b2").unwrap().id, info.id);

        sessions.write(&info.id, b"echo typed-marker\r\n").unwrap();
        assert!(shows(&seen, "typed-marker"));
        sessions.resize(&info.id, 100, 30).unwrap();

        // A second view gets what was shown so far.
        let (sink2, seen2) = collector();
        sessions.attach(&info.id, sink2, 90, 20).unwrap();
        assert!(String::from_utf8_lossy(&seen2.lock().unwrap()).contains("typed-marker"));

        sessions.kill(&info.id);
        rx.recv_timeout(Duration::from_secs(20)).unwrap();
        assert!(sessions.running_for("b2").is_none());
        sessions.drop_blocks(&["b2".to_string()]);
        assert!(sessions.list().is_empty());
    }

    #[test]
    fn blocks_run_side_by_side_and_end_separately() {
        let sessions = Sessions::default();
        let mut ids = Vec::new();
        let mut views = Vec::new();
        let (tx, rx) = mpsc::channel();
        for block in ["x", "y", "z"] {
            let (sink, seen) = collector();
            let tx = tx.clone();
            let info = sessions
                .start(waiting(block), sink, Box::new(move |id, _| tx.send(id).unwrap()))
                .unwrap();
            answer_cursor_query(&sessions, &info.id);
            ids.push(info.id);
            views.push(seen);
        }
        assert_eq!(sessions.list().iter().filter(|s| s.running).count(), 3);

        // What is typed into one block shows up only there.
        sessions.write(&ids[1], b"echo only-in-y\r\n").unwrap();
        assert!(shows(&views[1], "only-in-y"));
        assert!(!String::from_utf8_lossy(&views[0].lock().unwrap()).contains("only-in-y"));
        assert!(!String::from_utf8_lossy(&views[2].lock().unwrap()).contains("only-in-y"));

        // Dropping two blocks ends them and leaves the third running.
        sessions.drop_blocks(&["x".to_string(), "z".to_string()]);
        let mut ended = vec![
            rx.recv_timeout(Duration::from_secs(20)).unwrap(),
            rx.recv_timeout(Duration::from_secs(20)).unwrap(),
        ];
        ended.sort();
        let mut expected = vec![ids[0].clone(), ids[2].clone()];
        expected.sort();
        assert_eq!(ended, expected);
        assert_eq!(sessions.running_for("y").unwrap().id, ids[1]);
        assert_eq!(sessions.list().len(), 1);

        sessions.kill_all();
        assert_eq!(rx.recv_timeout(Duration::from_secs(20)).unwrap(), ids[1]);
    }

    #[test]
    fn a_new_session_replaces_the_blocks_finished_one() {
        let sessions = Sessions::default();
        let (tx, rx) = mpsc::channel();
        let (sink, _seen) = collector();
        let first = sessions
            .start(echo("b", "one"), sink, Box::new(move |id, _| tx.send(id).unwrap()))
            .unwrap();
        answer_cursor_query(&sessions, &first.id);
        rx.recv_timeout(Duration::from_secs(20)).unwrap();

        let (sink, _seen) = collector();
        let second = sessions.start(waiting("b"), sink, Box::new(|_, _| {})).unwrap();
        answer_cursor_query(&sessions, &second.id);
        let listed = sessions.list();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, second.id);
        sessions.kill_all();
    }

    #[test]
    fn a_program_that_does_not_exist_is_an_error() {
        let sessions = Sessions::default();
        let (sink, _seen) = collector();
        let result = sessions.start(
            spawn("b", "flurry-no-such-program-here", &[]),
            sink,
            Box::new(|_, _| {}),
        );
        assert!(result.is_err());
        assert!(sessions.list().is_empty());
    }
}
