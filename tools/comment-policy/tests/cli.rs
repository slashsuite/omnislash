use std::{
    ffi::OsStr,
    fs,
    os::unix::ffi::OsStrExt,
    path::Path,
    process::{Command, Output},
};

const REASON: &str = "comment is not documentation, an issue URL or an allowed directive";

fn run(dir: &Path, args: &[&str]) -> Output {
    let result = Command::new(env!("CARGO_BIN_EXE_comment-policy"))
        .current_dir(dir)
        .args(args)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env("GIT_CEILING_DIRECTORIES", dir.parent().unwrap())
        .output()
        .unwrap();
    assert!(result.stdout.is_empty());
    result
}

fn failed(result: Output) -> String {
    assert_eq!(result.status.code(), Some(1));
    String::from_utf8(result.stderr).unwrap()
}

fn git(dir: &Path, args: &[&str]) {
    assert!(
        Command::new("git")
            .current_dir(dir)
            .args(args)
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_INDEX_FILE")
            .status()
            .unwrap()
            .success()
    );
}

#[test]
fn tracked_and_explicit() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    assert_eq!(failed(run(dir, &[])), ".:1:1: git ls-files failed\n");
    git(dir, &["init", "-q"]);
    fs::create_dir(dir.join(".hidden")).unwrap();
    fs::write(dir.join(".gitignore"), ".hidden/\n").unwrap();
    fs::write(dir.join("other.ts"), "// confidential").unwrap();
    fs::write(dir.join("notes.md"), "// confidential").unwrap();
    let mut paths = Vec::new();
    for ext in ["js", "JsX", "ts", "TsX", "MJS", "cjs", "mts", "cts"] {
        let file = format!(".hidden/a b.{ext}");
        let code = match ext {
            "JsX" | "TsX" => "const v = <div />",
            "ts" | "mts" | "cts" => "let v: string",
            _ => "let v",
        };
        fs::write(dir.join(&file), format!("{code}\r\n  // confidential")).unwrap();
        paths.push(file);
    }
    for file in [".js", ".hidden/.ts"] {
        fs::write(dir.join(file), "let v\r\n  // confidential").unwrap();
        paths.push(file.to_owned());
    }
    git(dir, &["add", "-f", ".hidden", ".js", "notes.md"]);
    paths.sort();
    let args: Vec<_> = paths.iter().map(String::as_str).collect();
    let expected: String = args
        .iter()
        .map(|p| format!("{p}:2:3: {REASON}\n"))
        .collect();
    assert_eq!(failed(run(dir, &[])), expected);
    assert_eq!(failed(run(dir, &args)), expected);
    assert_eq!(
        failed(run(dir, &["other.ts"])),
        format!("other.ts:1:1: {REASON}\n")
    );
    assert_eq!(
        fs::read(dir.join(".hidden/a b.js")).unwrap(),
        b"let v\r\n  // confidential"
    );
    fs::write(dir.join("--clean.js"), "const s = '// string'").unwrap();
    let clean = run(dir, &["--clean.js"]);
    assert!(clean.status.success() && clean.stderr.is_empty());
}

#[test]
fn errors_are_sanitized_and_do_not_stop_the_scan() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    fs::write(dir.join("bad.ts"), "const x = ; // confidential").unwrap();
    fs::write(dir.join("bytes.js"), [0xff]).unwrap();
    fs::write(dir.join("line\nbreak.ts"), "// confidential").unwrap();
    let output = failed(run(
        dir,
        &[
            "bad.ts",
            "missing.ts",
            "bytes.js",
            "--",
            "--help",
            "line\nbreak.ts",
        ],
    ));
    assert_eq!(
        output,
        format!(
            "bad.ts:1:11: syntax error\nmissing.ts:1:1: cannot read file\nbytes.js:1:1: cannot read file\n--:1:1: unsupported file type\n--help:1:1: unsupported file type\nline\\nbreak.ts:1:1: {REASON}\n"
        )
    );
    git(dir, &["init", "-q"]);
    fs::write(
        dir.join(OsStr::from_bytes(b"bad\xff.ts")),
        "// confidential",
    )
    .unwrap();
    git(dir, &["add", "-A"]);
    assert!(failed(run(dir, &[])).contains(&format!("bad\\xff.ts:1:1: {REASON}\n")));
}

#[test]
fn nonregular_inputs_do_not_block() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    assert!(
        Command::new("mkfifo")
            .current_dir(dir)
            .arg("pipe.ts")
            .status()
            .unwrap()
            .success()
    );
    let output = Command::new("timeout")
        .current_dir(dir)
        .arg("5")
        .arg(env!("CARGO_BIN_EXE_comment-policy"))
        .args(["pipe.ts", "missing.ts"])
        .output()
        .unwrap();
    assert!(output.stdout.is_empty());
    assert_eq!(
        failed(output),
        "pipe.ts:1:1: cannot read file\nmissing.ts:1:1: cannot read file\n"
    );
}

#[test]
fn deep_expression_continues_to_next_file() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let source = format!(
        "/** Docs */\nconst x = {}1; /* ordinary */\n",
        "1+".repeat(100_000)
    );
    fs::write(dir.join("deep.ts"), source).unwrap();
    fs::write(dir.join("next.js"), "// ordinary").unwrap();
    assert_eq!(
        failed(run(dir, &["deep.ts", "next.js"])),
        format!("deep.ts:2:200014: {REASON}\nnext.js:1:1: {REASON}\n")
    );
}
