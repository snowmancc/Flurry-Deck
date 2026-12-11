//! The file of a whiteboard block: a drawing the user keeps wherever they
//! chose. It is read whole, written whole, and never written over a version
//! the view has not seen.

use crate::config::atomic_write;
use crate::files::valid_name;
use crate::models::{AppError, AppResult};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub const EXTENSION: &str = "excalidraw";

/// What a new drawing's file holds: an empty scene in the Excalidraw format.
pub const EMPTY: &str = r##"{
  "type": "excalidraw",
  "version": 2,
  "source": "flurry",
  "elements": [],
  "appState": { "viewBackgroundColor": "#ffffff" },
  "files": {}
}
"##;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BoardFile {
    pub content: String,
    /// When the file was last changed, to notice other programs' changes.
    pub mtime: u64,
}

/// The file name for a drawing: the name as typed, with the drawing's
/// extension added unless it is already there.
pub fn file_name(name: &str) -> AppResult<String> {
    let name = valid_name(name)?;
    let has = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case(EXTENSION));
    let stem_only = name.eq_ignore_ascii_case(&format!(".{EXTENSION}"));
    if has && !stem_only {
        Ok(name.to_string())
    } else {
        Ok(format!("{name}.{EXTENSION}"))
    }
}

pub fn path(folder: &str, file: &str) -> PathBuf {
    Path::new(folder).join(file)
}

fn mtime_ms(path: &Path) -> std::io::Result<u64> {
    let modified = std::fs::metadata(path)?.modified()?;
    Ok(modified
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0))
}

fn missing(e: std::io::Error) -> AppError {
    if e.kind() == std::io::ErrorKind::NotFound {
        AppError::not_found("找不到白板的檔案")
    } else {
        AppError::io(e)
    }
}

/// Make the drawing's file if there is none. One that is already there is
/// left exactly as it is: the block then shows that drawing.
pub fn ensure(path: &Path) -> AppResult<()> {
    if path.is_dir() {
        return Err(AppError::invalid("這個名稱已經是一個資料夾"));
    }
    match std::fs::OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(mut f) => std::io::Write::write_all(&mut f, EMPTY.as_bytes()).map_err(AppError::io),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(AppError::io(e)),
    }
}

pub fn read(path: &Path) -> AppResult<BoardFile> {
    let bytes = std::fs::read(path).map_err(missing)?;
    let content =
        String::from_utf8(bytes).map_err(|_| AppError::invalid("這個檔案不是白板檔，無法開啟"))?;
    let mtime = mtime_ms(path).map_err(missing)?;
    Ok(BoardFile { content, mtime })
}

/// When the file was last changed; `None` when it is not there.
pub fn stat(path: &Path) -> Option<u64> {
    mtime_ms(path).ok()
}

/// Save the drawing. `expected` is the change time the view last saw: if the
/// file on disk has another, some other program changed it, and the write is
/// refused. `None` writes regardless (the user chose their own version). A
/// file that is no longer there is made again.
pub fn write(path: &Path, content: &str, expected: Option<u64>) -> AppResult<u64> {
    if let Some(expected) = expected {
        if let Ok(current) = mtime_ms(path) {
            if current != expected {
                return Err(AppError::new("conflict", "白板的檔案已被其他程式修改"));
            }
        }
    }
    atomic_write(path, content.as_bytes())?;
    mtime_ms(path).map_err(AppError::io)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_names_get_the_extension_and_are_checked() {
        assert_eq!(file_name("  點子 ").unwrap(), "點子.excalidraw");
        assert_eq!(file_name("plan.excalidraw").unwrap(), "plan.excalidraw");
        assert_eq!(file_name("plan.EXCALIDRAW").unwrap(), "plan.EXCALIDRAW");
        assert_eq!(file_name("v1.2").unwrap(), "v1.2.excalidraw");
        assert_eq!(file_name(".excalidraw").unwrap(), ".excalidraw.excalidraw");
        for bad in ["", "  ", "a/b", r"..\x", "a:b", "x."] {
            assert_eq!(file_name(bad).unwrap_err().kind, "invalid", "{bad:?}");
        }
    }

    #[test]
    fn a_new_drawing_is_made_but_an_existing_one_is_never_touched() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.excalidraw");
        ensure(&p).unwrap();
        let made = read(&p).unwrap();
        assert_eq!(made.content, EMPTY);
        let scene: serde_json::Value = serde_json::from_str(&made.content).unwrap();
        assert_eq!(scene["type"], "excalidraw");

        std::fs::write(&p, "my drawing").unwrap();
        ensure(&p).unwrap();
        assert_eq!(read(&p).unwrap().content, "my drawing");

        std::fs::create_dir(dir.path().join("folder.excalidraw")).unwrap();
        assert_eq!(ensure(&dir.path().join("folder.excalidraw")).unwrap_err().kind, "invalid");
        assert!(ensure(&dir.path().join("gone").join("x.excalidraw")).is_err());
    }

    #[test]
    fn saving_round_trips_and_leaves_no_temporary_file() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.excalidraw");
        let mtime = write(&p, "one", None).unwrap();
        let got = read(&p).unwrap();
        assert_eq!((got.content.as_str(), got.mtime), ("one", mtime));
        assert_eq!(stat(&p), Some(mtime));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn another_programs_change_is_not_written_over() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.excalidraw");
        let mtime = write(&p, "one", None).unwrap();
        let err = write(&p, "mine", Some(mtime + 1)).unwrap_err();
        assert_eq!(err.kind, "conflict");
        assert_eq!(read(&p).unwrap().content, "one");
        // With the time the view saw, or when the user insists, it is saved.
        let next = write(&p, "two", Some(mtime)).unwrap();
        assert_eq!(read(&p).unwrap().content, "two");
        write(&p, "three", None).unwrap();
        assert_eq!(read(&p).unwrap().content, "three");
        let _ = next;
    }

    #[test]
    fn a_file_that_went_away_is_reported_and_can_be_saved_again() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.excalidraw");
        assert_eq!(read(&p).unwrap_err().kind, "not_found");
        assert_eq!(stat(&p), None);
        let mtime = write(&p, "one", None).unwrap();
        std::fs::remove_file(&p).unwrap();
        write(&p, "again", Some(mtime)).unwrap();
        assert_eq!(read(&p).unwrap().content, "again");

        std::fs::write(&p, [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(read(&p).unwrap_err().kind, "invalid");
    }
}
