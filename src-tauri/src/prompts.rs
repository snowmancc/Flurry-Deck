//! System prompts: what the user wants an agent told at every start, written
//! once and chosen for any block. Each is a Markdown file of its own in a
//! folder beside Flurry's settings, named as the user named it, so that it
//! can be read, copied and changed without Flurry.

use crate::config::atomic_write;
use crate::files;
use crate::models::{AppError, AppResult};
use serde::Serialize;
use std::path::{Path, PathBuf};

/// The most a prompt holds, in bytes: far more than anyone writes, and still
/// something an agent can be given.
const MOST: usize = 100_000;

/// A block's prompt that cannot be given to its agent: the start is refused,
/// for the user to choose another or go without.
pub const GONE: &str = "prompt_gone";

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Prompt {
    pub name: String,
    pub text: String,
    /// Tells one text from another; see `mark`.
    pub mark: String,
    /// Why it cannot be used as it is; its text is then empty.
    pub problem: Option<String>,
}

/// A short stand-in for a text, the same for the same text in any version of
/// Flurry: it is kept with the settings (FNV-1a).
pub fn mark(text: &str) -> String {
    let hash = text.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3));
    format!("{hash:016x}")
}

/// Names the system keeps for itself, whatever follows the first dot.
fn reserved(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default().trim().to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.ends_with(|c: char| c.is_ascii_digit()))
}

/// A prompt is named as a file is.
pub fn check_name(name: &str) -> AppResult<String> {
    let name = files::valid_name(name)?;
    if name.chars().count() > 80 {
        return Err(AppError::invalid("名稱必須在 80 字以內"));
    }
    if reserved(name) {
        return Err(AppError::invalid("這個名稱是系統保留的，請換一個"));
    }
    Ok(name.to_string())
}

fn file(dir: &Path, name: &str) -> AppResult<PathBuf> {
    Ok(dir.join(format!("{}.md", files::valid_name(name)?)))
}

/// The text as every program here sees it: no byte order mark, plain line ends.
fn plain(text: &str) -> String {
    text.trim_start_matches('\u{feff}').replace("\r\n", "\n")
}

fn read_file(path: &Path) -> Result<String, String> {
    let size = std::fs::metadata(path).map_err(|e| e.to_string())?.len();
    if size > MOST as u64 {
        return Err("內容太長".to_string());
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let text = plain(&String::from_utf8(bytes).map_err(|_| "不是 UTF-8 的文字檔".to_string())?);
    if text.trim().is_empty() {
        return Err("沒有內容".to_string());
    }
    Ok(text)
}

/// Every prompt there is, by name. A folder that is not there holds none.
pub fn list(dir: &Path) -> Vec<Prompt> {
    let mut found: Vec<Prompt> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.extension().is_some_and(|e| e.eq_ignore_ascii_case("md")))
        .filter_map(|p| {
            let name = p.file_stem()?.to_str()?.to_string();
            // What is on its way to being saved is not a prompt.
            if name.starts_with('.') {
                return None;
            }
            Some(match read_file(&p) {
                Ok(text) => Prompt { name, mark: mark(&text), text, problem: None },
                Err(why) => Prompt { name, mark: String::new(), text: String::new(), problem: Some(why) },
            })
        })
        .collect();
    found.sort_by(|a, b| files::by_name(&a.name, &b.name));
    found
}

/// The text of one prompt, to be given to an agent.
pub fn text(dir: &Path, name: &str) -> AppResult<String> {
    let path = file(dir, name)?;
    if !path.is_file() {
        return Err(AppError::new(GONE, format!("找不到系統提示詞「{name}」，它可能已經被刪除或改名。")));
    }
    read_file(&path).map_err(|why| AppError::new(GONE, format!("無法使用系統提示詞「{name}」：{why}。")))
}

/// Keep a prompt: a new one, or `original` changed and perhaps renamed.
/// `expected` is the mark of the text the user started from: when the file
/// has since been changed elsewhere nothing is written, unless it is None.
/// Returns the name it was kept under.
pub fn save(dir: &Path, original: Option<&str>, name: &str, text: &str, expected: Option<&str>) -> AppResult<String> {
    let name = check_name(name)?;
    let text = plain(text);
    if text.trim().is_empty() {
        return Err(AppError::invalid("請輸入內容"));
    }
    if text.len() > MOST {
        return Err(AppError::invalid("內容太長"));
    }
    std::fs::create_dir_all(dir).map_err(AppError::io)?;
    let path = file(dir, &name)?;
    let old = original.map(|o| file(dir, o)).transpose()?.filter(|p| p.is_file());
    // On Windows a name that differs only in its capitals is the same file.
    let same = original.is_some_and(|o| o.to_lowercase() == name.to_lowercase());
    if path.exists() && !same {
        return Err(AppError::invalid(format!("已經有一份叫「{name}」的系統提示詞")));
    }
    if let (Some(old), Some(expected)) = (&old, expected) {
        if read_file(old).map(|t| mark(&t)).unwrap_or_default() != expected {
            return Err(AppError::new("conflict", "這份在別的地方被改過了。再按一次儲存，就以這裡的內容為準。"));
        }
    }
    let moved = old.filter(|o| *o != path);
    if let Some(old) = &moved {
        std::fs::rename(old, &path).map_err(AppError::io)?;
    }
    atomic_write(&path, text.as_bytes()).inspect_err(|_| {
        if let Some(old) = &moved {
            let _ = std::fs::rename(&path, old);
        }
    })?;
    Ok(name)
}

/// To the system's recycle bin. One that is not there is already gone.
pub fn delete(dir: &Path, name: &str) -> AppResult<()> {
    let path = file(dir, name)?;
    if !path.is_file() {
        return Ok(());
    }
    trash::delete(path).map_err(|e| AppError::new("io", format!("無法刪除：{e}")))
}

/// Where the text a block's program was last started with is kept.
pub fn in_use(dir: &Path, block_id: &str) -> PathBuf {
    dir.join(format!("{block_id}.md"))
}

/// Set the text aside for one block's program and say where. The program is
/// given this copy and not the prompt's own file: what it goes by stays the
/// same for as long as it runs, and no name of the user's choosing ends up on
/// a command line that may pass through the command interpreter.
pub fn hand_over(dir: &Path, block_id: &str, text: &str) -> AppResult<PathBuf> {
    std::fs::create_dir_all(dir).map_err(AppError::io)?;
    let path = in_use(dir, block_id);
    atomic_write(&path, text.as_bytes())?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(dir: &Path) -> Vec<String> {
        list(dir).into_iter().map(|p| p.name).collect()
    }

    #[test]
    fn a_prompt_is_a_file_named_as_the_user_named_it() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join("prompts");
        assert!(list(&dir).is_empty());
        assert_eq!(save(&dir, None, " 小步 提交 ", "一次改一件事\r\n先測試\n", None).unwrap(), "小步 提交");
        assert_eq!(std::fs::read_to_string(dir.join("小步 提交.md")).unwrap(), "一次改一件事\n先測試\n");
        save(&dir, None, "A&B 100%", "x", None).unwrap();
        // What other programs leave there: a prompt, and things that are not.
        std::fs::write(dir.join("外面寫的.md"), "\u{feff}one\r\ntwo").unwrap();
        std::fs::write(dir.join("notes.txt"), "no").unwrap();
        std::fs::write(dir.join(".x.md"), "no").unwrap();
        assert_eq!(names(&dir).len(), 3);
        assert_eq!(text(&dir, "外面寫的").unwrap(), "one\ntwo");
        assert_eq!(list(&dir).iter().find(|p| p.name == "外面寫的").unwrap().mark, mark("one\ntwo"));
    }

    #[test]
    fn names_and_texts_are_checked() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        for bad in ["", "  ", "a/b", r"..\x", "a:b", "x.", "NUL", "com1", "con.txt", &"長".repeat(81)] {
            assert_eq!(save(d, None, bad, "x", None).unwrap_err().kind, "invalid", "{bad}");
        }
        assert_eq!(save(d, None, "a", " \n ", None).unwrap_err().kind, "invalid");
        assert_eq!(save(d, None, "a", &"x".repeat(MOST + 1), None).unwrap_err().kind, "invalid");
        assert!(names(d).is_empty());
        assert!(check_name("console").is_ok() && check_name("common").is_ok());
        // Nothing outside the folder is reached by a name.
        assert_eq!(text(d, r"..\flurry").unwrap_err().kind, "invalid");
        assert_eq!(delete(d, "../flurry").unwrap_err().kind, "invalid");
    }

    #[test]
    fn a_prompt_is_changed_and_renamed_without_touching_another() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        save(d, None, "one", "1", None).unwrap();
        save(d, None, "two", "2", None).unwrap();
        assert_eq!(save(d, None, "one", "x", None).unwrap_err().kind, "invalid");
        assert_eq!(save(d, Some("one"), "two", "x", None).unwrap_err().kind, "invalid");
        assert_eq!((text(d, "one").unwrap(), text(d, "two").unwrap()), ("1".to_string(), "2".to_string()));
        save(d, Some("one"), "three", "3", Some(&mark("1"))).unwrap();
        assert_eq!(names(d), vec!["three", "two"]);
        save(d, Some("two"), "Two", "2b", Some(&mark("2"))).unwrap();
        assert_eq!(names(d), vec!["three", "Two"]);
        assert_eq!(text(d, "Two").unwrap(), "2b");
    }

    #[test]
    fn what_was_changed_elsewhere_is_not_written_over_unasked() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        save(d, None, "one", "1", None).unwrap();
        std::fs::write(d.join("one.md"), "changed outside").unwrap();
        assert_eq!(save(d, Some("one"), "uno", "mine", Some(&mark("1"))).unwrap_err().kind, "conflict");
        assert_eq!(text(d, "one").unwrap(), "changed outside");
        save(d, Some("one"), "one", "mine", None).unwrap();
        assert_eq!(text(d, "one").unwrap(), "mine");
        // One deleted meanwhile is made again: the user's text is not lost.
        std::fs::remove_file(d.join("one.md")).unwrap();
        save(d, Some("one"), "one", "mine", Some(&mark("mine"))).unwrap();
        assert_eq!(names(d), vec!["one"]);
    }

    #[test]
    fn one_that_cannot_be_used_says_why_and_is_not_given_to_an_agent() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        std::fs::write(d.join("empty.md"), "\n").unwrap();
        std::fs::write(d.join("binary.md"), [0xff, 0xfe, 0x00]).unwrap();
        assert!(list(d).iter().all(|p| p.problem.is_some() && p.mark.is_empty()));
        for name in ["empty", "binary", "not there"] {
            assert_eq!(text(d, name).unwrap_err().kind, GONE);
        }
    }

    #[test]
    fn a_program_keeps_the_text_it_was_started_with() {
        let dir = tempfile::tempdir().unwrap();
        let (kept, used) = (dir.path().join("prompts"), dir.path().join("in use"));
        save(&kept, None, "one", "1", None).unwrap();
        let path = hand_over(&used, "block-1", &text(&kept, "one").unwrap()).unwrap();
        save(&kept, Some("one"), "one", "2", None).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "1");
        assert_eq!(hand_over(&used, "block-1", "2").unwrap(), path);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "2");
    }

    #[test]
    fn a_mark_stays_the_same_for_the_same_text() {
        assert_eq!(mark(""), "cbf29ce484222325");
        assert_eq!(mark("a"), "af63dc4c8601ec8c");
    }
}
