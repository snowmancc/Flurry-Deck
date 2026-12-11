//! The files of a directory block: listing, previews and the few changes the
//! block can make. Every path is checked to lie inside the block's folder.

use crate::models::{AppError, AppResult};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// Text files larger than this are not read for a preview.
pub const TEXT_MAX: u64 = 1024 * 1024;
/// Images larger than this are not handed to the view.
pub const IMAGE_MAX: u64 = 30 * 1024 * 1024;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    /// Milliseconds since 1970; 0 when the system does not say.
    pub modified: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    /// "text", "image", "binary" (not text) or "large" (too big to show).
    pub kind: &'static str,
    pub text: Option<String>,
    pub mime: Option<&'static str>,
    pub size: u64,
    pub modified: u64,
}

fn modified_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn not_found(e: std::io::Error, what: &str) -> AppError {
    if e.kind() == std::io::ErrorKind::NotFound {
        AppError::not_found(format!("找不到{what}"))
    } else {
        AppError::io(e)
    }
}

/// `path` must exist and be the block's folder or something inside it, after
/// links and `..` are resolved. Returns the resolved form.
pub fn inside(root: &Path, path: &Path) -> AppResult<PathBuf> {
    let root = root
        .canonicalize()
        .map_err(|_| AppError::not_found("找不到這個工作區塊的資料夾"))?;
    let canon = path.canonicalize().map_err(|e| not_found(e, "這個項目"))?;
    if canon.starts_with(&root) {
        Ok(canon)
    } else {
        Err(AppError::forbidden("這個位置不在工作區塊的資料夾內"))
    }
}

/// Like `inside`, but the block's folder itself is refused: it is not the
/// block's to rename, move or delete.
fn inside_not_root(root: &Path, path: &Path) -> AppResult<PathBuf> {
    let canon = inside(root, path)?;
    if root.canonicalize().is_ok_and(|r| r == canon) {
        return Err(AppError::invalid("工作區塊的資料夾本身不能在這裡變更"));
    }
    Ok(canon)
}

/// What a folder holds: folders first, then by name without regard to case.
pub fn list(root: &Path, dir: &Path) -> AppResult<Vec<Entry>> {
    inside(root, dir)?;
    let read = std::fs::read_dir(dir).map_err(|e| not_found(e, "資料夾"))?;
    let mut entries = Vec::new();
    for item in read.flatten() {
        let path = item.path();
        // Follows links, so a link to a folder opens like one.
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        entries.push(Entry {
            name: item.file_name().to_string_lossy().to_string(),
            path: path.to_string_lossy().to_string(),
            is_dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            modified: modified_ms(&meta),
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| by_name(&a.name, &b.name))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(entries)
}

/// Names in the order a person expects: without regard to case, and with a
/// run of digits taken as the number it is, so that "story2" comes before
/// "story10".
pub fn by_name(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let a: Vec<char> = a.to_lowercase().chars().collect();
    let b: Vec<char> = b.to_lowercase().chars().collect();
    let (mut i, mut j) = (0, 0);
    while i < a.len() && j < b.len() {
        if a[i].is_ascii_digit() && b[j].is_ascii_digit() {
            let run = |s: &[char], from: usize| (from..s.len()).find(|&k| !s[k].is_ascii_digit()).unwrap_or(s.len());
            let (ea, eb) = (run(&a, i), run(&b, j));
            // Without the zeros in front, the longer number is the larger; the same length is told digit by digit.
            let lead = |s: &[char], from: usize, to: usize| (from..to).find(|&k| s[k] != '0').unwrap_or(to);
            let (na, nb) = (&a[lead(&a, i, ea)..ea], &b[lead(&b, j, eb)..eb]);
            let order = na.len().cmp(&nb.len()).then_with(|| na.cmp(nb));
            if order != Ordering::Equal {
                return order;
            }
            (i, j) = (ea, eb);
        } else {
            if a[i] != b[j] {
                return a[i].cmp(&b[j]);
            }
            i += 1;
            j += 1;
        }
    }
    (a.len() - i).cmp(&(b.len() - j)).then_with(|| a.len().cmp(&b.len()))
}

/// The type a browser needs to show the image, by the file's extension.
pub fn image_mime(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        _ => return None,
    })
}

/// What can be shown of a file without changing it.
pub fn preview(root: &Path, path: &Path) -> AppResult<Preview> {
    inside(root, path)?;
    let meta = std::fs::metadata(path).map_err(|e| not_found(e, "檔案"))?;
    if !meta.is_file() {
        return Err(AppError::invalid("這不是檔案"));
    }
    let (size, modified) = (meta.len(), modified_ms(&meta));
    let result = |kind, text, mime| Preview { kind, text, mime, size, modified };
    if let Some(mime) = image_mime(path) {
        let kind = if size > IMAGE_MAX { "large" } else { "image" };
        return Ok(result(kind, None, Some(mime)));
    }
    if size > TEXT_MAX {
        return Ok(result("large", None, None));
    }
    let bytes = std::fs::read(path).map_err(|e| not_found(e, "檔案"))?;
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
    match std::str::from_utf8(bytes) {
        Ok(text) if !text.contains('\0') => Ok(result("text", Some(text.to_string()), None)),
        _ => Ok(result("binary", None, None)),
    }
}

/// The whole of an image file.
pub fn image_bytes(root: &Path, path: &Path) -> AppResult<Vec<u8>> {
    inside(root, path)?;
    if image_mime(path).is_none() {
        return Err(AppError::invalid("這不是圖片檔"));
    }
    let meta = std::fs::metadata(path).map_err(|e| not_found(e, "檔案"))?;
    if meta.len() > IMAGE_MAX {
        return Err(AppError::invalid("圖片太大，無法在這裡顯示"));
    }
    std::fs::read(path).map_err(|e| not_found(e, "檔案"))
}

/// A name for a file or folder: one that Windows can store and that cannot
/// lead out of the folder it is made in.
pub fn valid_name(name: &str) -> AppResult<&str> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::invalid("請輸入名稱"));
    }
    if name.chars().any(|c| c.is_control() || r#"\/:*?"<>|"#.contains(c)) {
        return Err(AppError::invalid(r#"名稱不可包含 \ / : * ? " < > |"#));
    }
    if name == "." || name == ".." || name.ends_with('.') {
        return Err(AppError::invalid("名稱不可以「.」結尾"));
    }
    if name.chars().count() > 255 {
        return Err(AppError::invalid("名稱太長"));
    }
    Ok(name)
}

/// The folder something is made in or moved to: it must be a folder inside
/// the block's folder (or that folder itself).
fn target_dir(root: &Path, dir: &Path) -> AppResult<()> {
    let canon = inside(root, dir)?;
    if canon.is_dir() {
        Ok(())
    } else {
        Err(AppError::invalid("這不是資料夾"))
    }
}

fn taken(name: &str) -> AppError {
    AppError::invalid(format!("「{name}」已經存在"))
}

/// Make an empty file. An existing file or folder is never replaced.
pub fn create_file(root: &Path, dir: &Path, name: &str) -> AppResult<PathBuf> {
    let name = valid_name(name)?;
    target_dir(root, dir)?;
    let path = dir.join(name);
    // A folder of that name is reported by Windows as "access denied".
    if path.symlink_metadata().is_ok() {
        return Err(taken(name));
    }
    match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
        Ok(_) => Ok(path),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(taken(name)),
        Err(e) => Err(AppError::io(e)),
    }
}

/// Make an empty folder. An existing file or folder is left alone.
pub fn create_folder(root: &Path, dir: &Path, name: &str) -> AppResult<PathBuf> {
    let name = valid_name(name)?;
    target_dir(root, dir)?;
    let path = dir.join(name);
    match std::fs::create_dir(&path) {
        Ok(()) => Ok(path),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(taken(name)),
        Err(e) => Err(AppError::io(e)),
    }
}

/// Rename a file or folder where it is; returns its new path. Nothing is
/// replaced (changing only the letter case of the name is allowed).
pub fn rename(root: &Path, path: &Path, name: &str) -> AppResult<PathBuf> {
    let name = valid_name(name)?;
    inside_not_root(root, path)?;
    let old = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .ok_or_else(|| AppError::invalid("無效的路徑"))?;
    let target = path.with_file_name(name);
    if name == old {
        return Ok(target);
    }
    let case_only = name.to_lowercase() == old.to_lowercase();
    if !case_only && target.exists() {
        return Err(taken(name));
    }
    std::fs::rename(path, &target).map_err(AppError::io)?;
    Ok(target)
}

/// Move a file or folder into another folder of the block, keeping its name;
/// returns its new path. Nothing is replaced.
pub fn move_into(root: &Path, path: &Path, dir: &Path) -> AppResult<PathBuf> {
    let from = inside_not_root(root, path)?;
    target_dir(root, dir)?;
    let to_dir = inside(root, dir)?;
    if to_dir.starts_with(&from) {
        return Err(AppError::invalid("不能把資料夾搬進它自己裡面"));
    }
    let name = path
        .file_name()
        .ok_or_else(|| AppError::invalid("無效的路徑"))?;
    let target = dir.join(name);
    if from.parent() == Some(to_dir.as_path()) {
        return Ok(target);
    }
    if target.exists() {
        return Err(taken(&name.to_string_lossy()));
    }
    std::fs::rename(path, &target).map_err(AppError::io)?;
    Ok(target)
}

/// Check that a file or folder may be removed; the caller then sends it to
/// the system's recycle bin.
pub fn removable(root: &Path, path: &Path) -> AppResult<()> {
    inside_not_root(root, path).map(|_| ())
}

/// Move a file or folder (with all it holds) to the system's recycle bin.
pub fn delete(root: &Path, path: &Path) -> AppResult<()> {
    removable(root, path)?;
    trash::delete(path).map_err(|e| AppError::new("io", format!("無法刪除：{e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_with_numbers_are_in_the_order_of_the_numbers() {
        let mut names = vec!["story10.md", "story2.md", "Story1.md", "story15.md", "story9.md", "a.txt", "story.md", "10.txt", "9.txt", "v1.10", "v1.9", "file007", "file7", "file08"];
        names.sort_by(|a, b| by_name(a, b));
        assert_eq!(
            names,
            vec!["9.txt", "10.txt", "a.txt", "file7", "file007", "file08", "story.md", "Story1.md", "story2.md", "story9.md", "story10.md", "story15.md", "v1.9", "v1.10"]
        );
        // Numbers too long to count are still told apart.
        assert_eq!(by_name("n99999999999999999999999999", "n100000000000000000000000000"), std::cmp::Ordering::Less);
        assert_eq!(by_name("same", "SAME"), std::cmp::Ordering::Equal);
    }
    use std::fs;

    /// A block's folder with a few things in it, and a folder beside it.
    fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("proj");
        let outside = dir.path().join("outside");
        fs::create_dir_all(root.join("src").join("deep")).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(root.join("README.md"), "# hi\n").unwrap();
        fs::write(root.join("b.txt"), "bee").unwrap();
        fs::write(root.join("src").join("main.rs"), "fn main() {}\n").unwrap();
        fs::write(outside.join("secret.txt"), "no").unwrap();
        (dir, root, outside)
    }

    fn names(entries: &[Entry]) -> Vec<&str> {
        entries.iter().map(|e| e.name.as_str()).collect()
    }

    #[test]
    fn listing_puts_folders_first_and_hides_nothing() {
        let (_dir, root, _) = setup();
        fs::create_dir(root.join(".git")).unwrap();
        fs::create_dir(root.join("node_modules")).unwrap();
        fs::write(root.join(".env"), "x").unwrap();
        fs::write(root.join("Apple.txt"), "12345").unwrap();

        let entries = list(&root, &root).unwrap();
        assert_eq!(
            names(&entries),
            [".git", "node_modules", "src", ".env", "Apple.txt", "b.txt", "README.md"]
        );
        assert!(entries[0].is_dir && !entries[3].is_dir);
        let apple = &entries[4];
        assert_eq!(apple.size, 5);
        assert!(apple.modified > 0);
        assert_eq!(PathBuf::from(&apple.path), root.join("Apple.txt"));

        // One level at a time.
        assert_eq!(names(&list(&root, &root.join("src")).unwrap()), ["deep", "main.rs"]);
        assert!(list(&root, &root.join("src").join("deep")).unwrap().is_empty());
    }

    #[test]
    fn nothing_outside_the_folder_is_listed_or_read() {
        let (dir, root, outside) = setup();
        assert_eq!(list(&root, &outside).unwrap_err().kind, "forbidden");
        assert_eq!(list(&root, dir.path()).unwrap_err().kind, "forbidden");
        let sneaky = root.join("src").join("..").join("..").join("outside");
        assert_eq!(list(&root, &sneaky).unwrap_err().kind, "forbidden");
        assert_eq!(preview(&root, &sneaky.join("secret.txt")).unwrap_err().kind, "forbidden");
        assert_eq!(list(&root, &root.join("gone")).unwrap_err().kind, "not_found");
        assert_eq!(list(&dir.path().join("nope"), &root).unwrap_err().kind, "not_found");
        // A folder whose name merely starts like the block's is not inside it.
        let sibling = dir.path().join("proj-2");
        fs::create_dir(&sibling).unwrap();
        assert_eq!(list(&root, &sibling).unwrap_err().kind, "forbidden");
    }

    #[test]
    fn previews_say_what_can_be_shown() {
        let (_dir, root, _) = setup();
        let p = preview(&root, &root.join("README.md")).unwrap();
        assert_eq!((p.kind, p.text.as_deref(), p.size), ("text", Some("# hi\n"), 5));

        fs::write(root.join("bom.txt"), b"\xEF\xBB\xBFhello").unwrap();
        assert_eq!(preview(&root, &root.join("bom.txt")).unwrap().text.as_deref(), Some("hello"));

        fs::write(root.join("data.bin"), [0xff, 0xfe, 0x00, 0x01]).unwrap();
        assert_eq!(preview(&root, &root.join("data.bin")).unwrap().kind, "binary");
        fs::write(root.join("nul.txt"), b"a\0b").unwrap();
        assert_eq!(preview(&root, &root.join("nul.txt")).unwrap().kind, "binary");

        fs::write(root.join("big.log"), vec![b'a'; TEXT_MAX as usize + 1]).unwrap();
        let big = preview(&root, &root.join("big.log")).unwrap();
        assert_eq!((big.kind, big.text), ("large", None));

        fs::write(root.join("pic.PNG"), [1, 2, 3]).unwrap();
        let pic = preview(&root, &root.join("pic.PNG")).unwrap();
        assert_eq!((pic.kind, pic.mime, pic.text), ("image", Some("image/png"), None));
        assert_eq!(image_bytes(&root, &root.join("pic.PNG")).unwrap(), [1, 2, 3]);
        assert_eq!(image_bytes(&root, &root.join("b.txt")).unwrap_err().kind, "invalid");

        assert_eq!(preview(&root, &root.join("src")).unwrap_err().kind, "invalid");
        assert_eq!(preview(&root, &root.join("gone.txt")).unwrap_err().kind, "not_found");
    }

    #[test]
    fn names_are_checked() {
        assert_eq!(valid_name("  筆記.md ").unwrap(), "筆記.md");
        assert_eq!(valid_name(".gitignore").unwrap(), ".gitignore");
        for bad in ["", "   ", "a/b", r"..\x", "a:b", "what?", ".", "..", "x."] {
            assert_eq!(valid_name(bad).unwrap_err().kind, "invalid", "{bad:?}");
        }
    }

    #[test]
    fn creating_never_replaces_and_stays_inside() {
        let (dir, root, outside) = setup();
        let made = create_file(&root, &root.join("src"), " new.ts ").unwrap();
        assert_eq!(made, root.join("src").join("new.ts"));
        assert_eq!(fs::read_to_string(&made).unwrap(), "");
        assert_eq!(create_file(&root, &root, "b.txt").unwrap_err().kind, "invalid");
        assert_eq!(create_file(&root, &root, "src").unwrap_err().kind, "invalid");
        assert_eq!(fs::read_to_string(root.join("b.txt")).unwrap(), "bee");

        let folder = create_folder(&root, &root, "docs").unwrap();
        assert!(folder.is_dir());
        assert_eq!(create_folder(&root, &root, "docs").unwrap_err().kind, "invalid");
        assert_eq!(create_folder(&root, &root, "b.txt").unwrap_err().kind, "invalid");

        assert_eq!(create_file(&root, &outside, "x.txt").unwrap_err().kind, "forbidden");
        assert_eq!(create_folder(&root, dir.path(), "x").unwrap_err().kind, "forbidden");
        assert_eq!(create_file(&root, &root.join("b.txt"), "x").unwrap_err().kind, "invalid");
        assert_eq!(create_file(&root, &root, "a/b").unwrap_err().kind, "invalid");
        assert!(!outside.join("x.txt").exists() && !dir.path().join("x").exists());
    }

    #[test]
    fn renaming_never_replaces() {
        let (_dir, root, outside) = setup();
        assert_eq!(rename(&root, &root.join("b.txt"), "README.md").unwrap_err().kind, "invalid");
        assert_eq!(rename(&root, &root.join("b.txt"), "x/y").unwrap_err().kind, "invalid");
        assert_eq!(fs::read_to_string(root.join("b.txt")).unwrap(), "bee");

        let c = rename(&root, &root.join("b.txt"), " c.txt ").unwrap();
        assert_eq!(c, root.join("c.txt"));
        assert!(!root.join("b.txt").exists());
        assert_eq!(fs::read_to_string(&c).unwrap(), "bee");

        // Same name: nothing to do. Letter case only: allowed.
        assert_eq!(rename(&root, &c, "c.txt").unwrap(), c);
        let upper = rename(&root, &c, "C.TXT").unwrap();
        let listed = list(&root, &root).unwrap();
        assert!(names(&listed).contains(&"C.TXT"), "{listed:?}");
        assert_eq!(fs::read_to_string(&upper).unwrap(), "bee");

        // A folder keeps what it holds.
        let lib = rename(&root, &root.join("src"), "lib").unwrap();
        assert!(lib.join("main.rs").is_file() && lib.join("deep").is_dir());

        assert_eq!(rename(&root, &root, "other").unwrap_err().kind, "invalid");
        assert_eq!(rename(&root, &outside.join("secret.txt"), "x").unwrap_err().kind, "forbidden");
        assert_eq!(rename(&root, &root.join("gone"), "x").unwrap_err().kind, "not_found");
    }

    #[test]
    fn moving_never_replaces_and_stays_inside() {
        let (_dir, root, outside) = setup();
        let moved = move_into(&root, &root.join("b.txt"), &root.join("src")).unwrap();
        assert_eq!(moved, root.join("src").join("b.txt"));
        assert!(!root.join("b.txt").exists());
        assert_eq!(fs::read_to_string(&moved).unwrap(), "bee");

        // Where it already is: nothing to do.
        assert_eq!(move_into(&root, &moved, &root.join("src")).unwrap(), moved);

        fs::write(root.join("main.rs"), "other").unwrap();
        assert_eq!(move_into(&root, &root.join("main.rs"), &root.join("src")).unwrap_err().kind, "invalid");
        assert_eq!(fs::read_to_string(root.join("src").join("main.rs")).unwrap(), "fn main() {}\n");
        assert_eq!(fs::read_to_string(root.join("main.rs")).unwrap(), "other");

        // A folder goes with what it holds, but not into itself.
        assert_eq!(move_into(&root, &root.join("src"), &root.join("src").join("deep")).unwrap_err().kind, "invalid");
        assert_eq!(move_into(&root, &root.join("src"), &root.join("src")).unwrap_err().kind, "invalid");
        fs::create_dir(root.join("pkg")).unwrap();
        let src = move_into(&root, &root.join("src"), &root.join("pkg")).unwrap();
        assert!(src.join("deep").is_dir() && src.join("b.txt").is_file());

        assert_eq!(move_into(&root, &root.join("README.md"), &outside).unwrap_err().kind, "forbidden");
        assert_eq!(move_into(&root, &outside.join("secret.txt"), &root).unwrap_err().kind, "forbidden");
        assert_eq!(move_into(&root, &root, &root.join("pkg")).unwrap_err().kind, "invalid");
        assert_eq!(move_into(&root, &root.join("README.md"), &root.join("main.rs")).unwrap_err().kind, "invalid");
        assert!(root.join("README.md").is_file() && outside.join("secret.txt").is_file());
    }

    #[test]
    fn only_things_inside_the_folder_may_be_removed() {
        let (_dir, root, outside) = setup();
        assert!(removable(&root, &root.join("b.txt")).is_ok());
        assert!(removable(&root, &root.join("src")).is_ok());
        assert_eq!(removable(&root, &root).unwrap_err().kind, "invalid");
        assert_eq!(removable(&root, &outside.join("secret.txt")).unwrap_err().kind, "forbidden");
        assert_eq!(removable(&root, &root.join("gone")).unwrap_err().kind, "not_found");
        // Refused before anything reaches the recycle bin.
        assert_eq!(delete(&root, &root).unwrap_err().kind, "invalid");
        assert_eq!(delete(&root, &outside.join("secret.txt")).unwrap_err().kind, "forbidden");
        assert!(outside.join("secret.txt").is_file());
    }
}
