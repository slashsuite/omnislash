use comment_policy::{UNSUPPORTED, check, supported};
use std::{
    env,
    ffi::OsStr,
    fs,
    os::unix::ffi::OsStrExt,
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

fn read_source(path: &Path) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    fs::read_to_string(path).ok()
}

fn main() -> ExitCode {
    std::panic::set_hook(Box::new(|_| {}));
    let mut paths: Vec<_> = env::args_os().skip(1).map(PathBuf::from).collect();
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
        let Some(source) = read_source(&path) else {
            eprintln!("{name}:1:1: cannot read file");
            result = ExitCode::FAILURE;
            continue;
        };
        for finding in check(&path, &source) {
            eprintln!(
                "{name}:{}:{}: {}",
                finding.line, finding.column, finding.reason
            );
            result = ExitCode::FAILURE;
        }
    }
    result
}
