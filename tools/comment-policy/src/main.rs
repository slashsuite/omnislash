use comment_policy::{UNSUPPORTED, check, fix, supported};
use std::{
    env,
    ffi::OsStr,
    fs::{Metadata, OpenOptions},
    io::{self, Read, Write},
    os::unix::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
    process::{Command, ExitCode},
};

fn tracked() -> Option<Vec<PathBuf>> {
    let files = Command::new("git").args(["ls-files", "-z"]).output().ok()?;
    if !files.status.success() {
        return None;
    }
    Some(
        files
            .stdout
            .split(|&b| b == 0)
            .filter(|p| !p.is_empty())
            .map(|p| PathBuf::from(OsStr::from_bytes(p)))
            .filter(|p| supported(p))
            .collect(),
    )
}

fn display(path: &Path) -> String {
    let mut name = String::new();
    for chunk in path.as_os_str().as_bytes().utf8_chunks() {
        for c in chunk.valid().chars() {
            if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\\') {
                name.extend(c.escape_default());
            } else {
                name.push(c);
            }
        }
        for byte in chunk.invalid() {
            name.push_str(&format!("\\x{byte:02x}"));
        }
    }
    name
}

enum Access {
    Scan,
    Plan,
    Replace,
}

fn read_source(path: &Path, access: Access) -> Option<(String, Metadata)> {
    let fixing = !matches!(access, Access::Scan);
    if fixing && path.ancestors().any(Path::is_symlink) {
        return None;
    }
    let flags = if fixing { libc::O_NOFOLLOW } else { 0 };
    let mut file = OpenOptions::new()
        .read(true)
        .write(matches!(access, Access::Replace))
        .custom_flags(libc::O_NONBLOCK | libc::O_NOCTTY | flags)
        .open(path)
        .ok()?;
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() {
        return None;
    }
    let mut source = String::new();
    file.read_to_string(&mut source).ok()?;
    Some((source, metadata))
}

fn replace(path: &Path, original: &Metadata, source: &str, output: &str) -> io::Result<()> {
    if original.nlink() != 1 || original.permissions().readonly() || original.mode() & 0o7000 != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))?;
    temp.write_all(output.as_bytes())?;
    temp.as_file().set_permissions(original.permissions())?;
    temp.as_file().sync_all()?;
    let (contents, current) =
        read_source(path, Access::Replace).ok_or(io::ErrorKind::InvalidData)?;
    if contents != source
        || current.dev() != original.dev()
        || current.ino() != original.ino()
        || current.ctime() != original.ctime()
        || current.ctime_nsec() != original.ctime_nsec()
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    temp.persist(path)?;
    Ok(())
}

fn main() -> ExitCode {
    std::panic::set_hook(Box::new(|_| {}));
    let mut args = env::args_os().skip(1).peekable();
    let fixing = args.next_if_eq("--fix").is_some();
    let mut paths: Vec<_> = args.map(PathBuf::from).collect();
    if paths.is_empty() {
        let Some(files) = tracked() else {
            eprintln!(".:1:1: git ls-files failed");
            return ExitCode::FAILURE;
        };
        paths = files;
    }
    let mut result = ExitCode::SUCCESS;
    for path in paths {
        let name = display(&path);
        if !supported(&path) {
            eprintln!("{name}:1:1: {UNSUPPORTED}");
            result = ExitCode::FAILURE;
            continue;
        }
        let Some((source, metadata)) =
            read_source(&path, if fixing { Access::Plan } else { Access::Scan })
        else {
            eprintln!("{name}:1:1: cannot read file");
            result = ExitCode::FAILURE;
            continue;
        };
        let findings = if fixing {
            match fix(&path, &source) {
                Ok(None) => continue,
                Ok(Some(output)) => {
                    if replace(&path, &metadata, &source, &output).is_err() {
                        eprintln!("{name}:1:1: cannot safely replace file");
                        result = ExitCode::FAILURE;
                    }
                    continue;
                }
                Err(findings) => findings,
            }
        } else {
            check(&path, &source)
        };
        for finding in findings {
            eprintln!(
                "{name}:{}:{}: {}",
                finding.line, finding.column, finding.reason
            );
            result = ExitCode::FAILURE;
        }
    }
    result
}

#[test]
fn stale_edits_do_not_replace_newer_contents() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("source.ts");
    std::fs::write(&path, "// old").unwrap();
    let (source, meta) = read_source(&path, Access::Plan).unwrap();
    std::fs::write(&path, "// new").unwrap();
    assert!(replace(&path, &meta, &source, "").is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "// new");
    assert_eq!(dir.path().read_dir().unwrap().count(), 1);
}
