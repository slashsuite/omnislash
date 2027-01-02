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

#[test]
fn fix_is_explicit_scoped_and_idempotent() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    git(dir, &["init", "-q"]);
    fs::write(dir.join(".gitignore"), "ignored/\n").unwrap();
    fs::create_dir(dir.join("ignored")).unwrap();
    let input = "const x = 1; // hidden\r\n";
    for path in ["ignored/.a b.ts", "--target.js", "other.mts"] {
        fs::write(dir.join(path), input).unwrap();
    }
    let tracked = dir.join("ignored/.a b.ts");
    fs::set_permissions(&tracked, fs::Permissions::from_mode(0o755)).unwrap();
    git(dir, &["add", "-f", "ignored"]);
    assert!(failed(run(dir, &["./--fix"])).contains("unsupported file type"));
    assert!(failed(run(dir, &["other.mts", "--fix"])).contains("unsupported file type"));
    assert_eq!(fs::read_to_string(&tracked).unwrap(), input);
    let first = run(dir, &["--fix", "--target.js"]);
    assert!(first.status.success() && first.stderr.is_empty());
    assert_eq!(
        fs::read_to_string(dir.join("--target.js")).unwrap(),
        "const x = 1;\r\n"
    );
    assert_eq!(fs::read_to_string(&tracked).unwrap(), input);
    let all = run(dir, &["--fix"]);
    assert!(all.status.success() && all.stderr.is_empty());
    assert_eq!(fs::read_to_string(&tracked).unwrap(), "const x = 1;\r\n");
    assert_eq!(fs::read_to_string(dir.join("other.mts")).unwrap(), input);
    let meta = fs::metadata(&tracked).unwrap();
    assert_eq!(meta.mode() & 0o777, 0o755);
    assert!(run(dir, &["--fix"]).status.success());
    assert_eq!(fs::metadata(&tracked).unwrap().ino(), meta.ino());
    assert!(run(dir, &[]).status.success());
}

#[test]
fn unsafe_fixes_leave_the_file_alone_and_continue() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let cases = [
        ("mixed.js", "a();\r/* private */\nb();", "cannot verify"),
        ("broken.ts", "const x = ; // private", "syntax error"),
        (
            "pragma.ts",
            "// private\n/** @jsxImportSource preact */ const x = 1;",
            "cannot safely remove",
        ),
        (
            "license.ts",
            "/*! @license private */\nfoo();",
            "cannot safely remove",
        ),
        (
            "ignore.ts",
            "// @ts-ignore\nconst n: number = 'x';",
            "cannot safely remove",
        ),
        ("lint.js", "/* eslint-disable */", "cannot safely remove"),
        ("disable.js", "// oxlint-disable", "cannot safely remove"),
        (
            "vite.ts",
            "export const load = (url) => import(/* @vite-ignore */ url);",
            "cannot safely remove",
        ),
        (
            "block.ts",
            concat!("const id = 'O", "B-1'; /* refs-allowed */"),
            "cannot safely remove",
        ),
        (
            "line.ts",
            concat!("const id = 'O", "B-1'; //refs-allowed"),
            "cannot safely remove",
        ),
        ("pure.js", "/* @__PURE__ */ foo();", "cannot safely remove"),
        (
            "marker.ts",
            concat!("/* O", "B-1 */ // refs-allowed"),
            "cannot verify",
        ),
    ];
    for (path, source, reason) in cases {
        fs::write(dir.join(path), source).unwrap();
        fs::write(dir.join("next.js"), "// private").unwrap();
        let stderr = failed(run(dir, &["--fix", path, "next.js"]));
        assert!(
            stderr.contains(reason) && !stderr.contains("private"),
            "{stderr}"
        );
        assert_eq!(fs::read_to_string(dir.join(path)).unwrap(), source);
        assert_eq!(fs::read(dir.join("next.js")).unwrap(), b"");
    }
}

#[test]
fn fix_refuses_links_and_read_only_files() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let path = dir.join("file.ts");
    fs::write(&path, "// ordinary").unwrap();
    symlink(&path, dir.join("link.ts")).unwrap();
    symlink(dir, dir.join("indirect")).unwrap();
    for name in ["link.ts", "indirect/file.ts"] {
        assert!(failed(run(dir, &["--fix", name])).contains("cannot read file"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "// ordinary");
    }
    fs::hard_link(&path, dir.join("hard.ts")).unwrap();
    assert!(failed(run(dir, &["--fix", "hard.ts"])).contains("cannot safely replace"));
    fs::remove_file(dir.join("hard.ts")).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o464)).unwrap();
    if fs::OpenOptions::new().write(true).open(&path).is_err() {
        assert!(failed(run(dir, &["--fix", "file.ts"])).contains("cannot safely replace"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "// ordinary");
    }
    fs::set_permissions(&path, fs::Permissions::from_mode(0o444)).unwrap();
    assert!(failed(run(dir, &["--fix", "file.ts"])).contains("cannot safely replace"));
    assert_eq!(fs::read_to_string(&path).unwrap(), "// ordinary");
}

#[test]
fn fix_refuses_excessive_depth_and_continues() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    // Debug Oxc also traverses these types recursively in its internal pointer checks.
    let depth = if cfg!(debug_assertions) {
        1024
    } else {
        100_000
    };
    let cases = [
        format!(
            "/** Docs */\nconst x = <a{} />; // hidden",
            ".a".repeat(depth)
        ),
        format!(
            "/** Docs */\ntype T = import('x'){}; // hidden",
            ".a".repeat(depth)
        ),
        format!("/** Docs */\ntype T = a{}; // hidden", ".a".repeat(depth)),
        format!("const x = {}1; // hidden", "1+".repeat(100_000)),
        format!(
            "/** Docs */\ntype T = string{}; // hidden",
            "[]".repeat(depth)
        ),
    ];
    for source in cases {
        fs::write(dir.join("deep.tsx"), &source).unwrap();
        fs::write(dir.join("next.js"), "// hidden").unwrap();
        let error = failed(run(dir, &["--fix", "deep.tsx", "next.js"]));
        assert_eq!(error, "deep.tsx:1:1: cannot verify a safe fix\n");
        assert_eq!(fs::read_to_string(dir.join("deep.tsx")).unwrap(), source);
        assert!(fs::read(dir.join("next.js")).unwrap().is_empty());
    }
}

#[test]
fn directives_block_writes_while_generic_member_docs_survive() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let member = "type T = Array<{\n/** Payload */\nx: number\n}>;\n";
    fs::write(dir.join("member.ts"), format!("// remove\n{member}")).unwrap();
    for directive in [
        "/** eslint-disable */",
        "// eslint-env browser",
        "/* eslint no-console: 0 */",
        "/* eslint\u{feff}no-console: 0 */",
    ] {
        let text = format!("// remove\n{directive}\nconst x = 1;");
        fs::write(dir.join("unsafe.ts"), &text).unwrap();
        let scan = failed(run(dir, &["unsafe.ts", "member.ts"]));
        assert!(scan.contains("unsafe.ts:2:1:"));
        assert!(!scan.contains("member.ts:3:"));
        let fix = failed(run(dir, &["--fix", "unsafe.ts", "member.ts"]));
        assert!(fix.contains("cannot safely remove"));
        assert_eq!(fs::read_to_string(dir.join("unsafe.ts")).unwrap(), text);
        assert_eq!(
            fs::read_to_string(dir.join("member.ts")).unwrap(),
            format!("\n{member}")
        );
    }
}
