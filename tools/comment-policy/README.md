# Comment policy

This standalone Rust command checks JavaScript and TypeScript source without editing it. It uses Oxc directly, so a linter suppression cannot hide comments. It is optional and is outside the repository gate.

## Build and run

On Linux, install Git, GNU coreutils, a C linker and the Rust 1.99.1 toolchain with Cargo via rustup. The first build can download crates. Run these commands from the repository root.

```sh
cargo +1.99.1 build --release --locked --manifest-path tools/comment-policy/Cargo.toml --target-dir out/comment-policy
./out/comment-policy/release/comment-policy scripts/check-refs.ts
./out/comment-policy/release/comment-policy
```

The binary works offline. With no arguments it checks tracked JS, JSX, TS, TSX, MJS, CJS, MTS and CTS files, including hidden and ignored paths in the index. Run this mode at the repository root. Every argument is a literal file path, even one beginning with a dash. Explicit paths can be untracked. Extensions are case-insensitive.

A clean scan exits 0. Violations and errors exit 1 with path, one-based line, UTF-16 column and reason on stderr. Existing source may produce violations. The library returns half-open UTF-16 ranges for each finding. Syntax errors take precedence over comment findings in that file. The parser does no type checking.

## Rules

Write meaningful JSDoc on separate lines before the code it documents. Ordinary prose, commented-out code, bare references, TODO-only blocks and suppression directives in documentation are rejected. A standalone HTTPS issue URL on github.com or gitlab.com is allowed. The checker recognizes only the specific compiler, test, reference and next-line lint directives covered by the tests.

## Verify

Install the rustfmt and clippy components for the same toolchain. Add `--offline` to Cargo builds once all dependencies are cached.

```sh
cargo +1.99.1 test --locked --manifest-path tools/comment-policy/Cargo.toml --target-dir out/comment-policy
cargo +1.99.1 fmt --manifest-path tools/comment-policy/Cargo.toml -- --check
cargo +1.99.1 clippy --locked --all-targets --manifest-path tools/comment-policy/Cargo.toml --target-dir out/comment-policy -- -D warnings
```

When the reference matcher in `scripts/check-refs.ts` changes, rerun the marker tests and compare with `textRefs`. Generate synthetic lines with a quoted identifier followed by the exact trailing marker. Compare acceptance against whether `textRefs` finds a hit before the marker, including every prefix, adjacent ASCII and Unicode characters, case changes and short numbers.
