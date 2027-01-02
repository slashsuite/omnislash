# Comment policy

This standalone Rust command checks JavaScript and TypeScript source and is read-only by default. It uses Oxc directly, so a linter suppression cannot hide comments. The repository gate runs its Rust tests and checks all tracked JavaScript and TypeScript sources after Moon. Use `bun run lint` for the comment check and Moon lint.

## Build and run

On Linux, install Git, GNU coreutils, a C linker and the Rust 1.99.1 toolchain with Cargo via rustup. The first build can download crates. Run these commands from the repository root.

```sh
cargo +1.99.1 build --release --locked --manifest-path tools/comment-policy/Cargo.toml --target-dir out/comment-policy
./out/comment-policy/release/comment-policy scripts/check-refs.ts
./out/comment-policy/release/comment-policy
```

The binary works offline. With no arguments it checks tracked JS, JSX, TS, TSX, MJS, CJS, MTS and CTS files, including hidden and ignored paths in the index. Run this mode at the repository root. Only a leading `--fix` selects editing. All other arguments are literal paths, including `--` and `--help`. Use `./--fix` to pass that literal name. It has no supported extension. Explicit paths can be untracked. Extensions are case-insensitive.

A clean scan exits 0. Violations and errors exit 1 with path, one-based line, UTF-16 column and reason on stderr. Existing source may produce violations. The library returns half-open UTF-16 ranges for each finding. Syntax errors take precedence over comment findings in that file. The parser does no type checking.

## Remove prohibited comments

Review the scan first. Run `bun run lint:fix` for all tracked sources, or pass literal paths to fix only those files. It runs the full read-only lint check after fixing. When invoking the standalone binary, put `--fix` first to edit. **With no paths, `--fix` edits all affected tracked files in the checkout.** It reads the working copy, including uncommitted changes. Review the resulting diff.

```sh
bun run lint:fix path/to/file.ts
git diff -- path/to/file.ts
```

The fixer removes rejected comments, retains line breaks and separates adjacent tokens. Comment-only lines can become blank. It reparses each proposed file with Oxc, checks structural AST equality, verifies the retained comments and requires a clean policy scan. It leaves clean files alone. The library function `fix` returns proposed text without writing it.

Syntax errors, failed verification, excessively deep expressions or types, and recognized legal notices or tool annotations that would be removed require manual review. AST comparison cannot verify every external tool that reads comments. Run the relevant tests before committing.

Each edit uses a temporary file in the same directory and an atomic rename. The command checks for changes before replacement and refuses symlinks, multiple hard links, read-only files and special permission bits. Avoid concurrent edits. It preserves regular permission bits, but replacement creates a new inode and can lose extended metadata. A failed file stays unchanged, other files continue, and the command exits 1. Successful fixes exit 0.

## Rules

Write meaningful JSDoc on separate lines before the code it documents. Ordinary prose, commented-out code, bare references, TODO-only blocks and suppression directives in documentation are rejected. A standalone HTTPS issue URL on github.com or gitlab.com is allowed. The checker recognizes only the specific compiler, test, reference and next-line lint directives covered by the tests.

Inside generic type arguments, documentation can precede members of object type literals, including nested members. It cannot document a type argument itself, a tuple element, a union or intersection constituent, or a function parameter there. Inline comments inside assertions, JSX and templates remain restricted.

The checker refuses to remove ESLint disable, enable, environment and rule directives. It looks for a leading directive after whitespace and documentation stars. For rule settings it recognizes a rule name followed by a colon and a severity (including the first value in an array). Documentation may mention ESLint later or describe a rule in prose.

Deep nesting can exceed parser or comparison limits. The CLI was checked with nested parentheses at depth 32 in both builds, 256 in debug and 1,024 in release on Linux. These examples do not guarantee arbitrary input depth.

## Verify

Install the rustfmt and clippy components for the same toolchain. Add `--offline` to Cargo builds once all dependencies are cached.

```sh
cargo +1.99.1 test --locked --manifest-path tools/comment-policy/Cargo.toml --target-dir out/comment-policy
cargo +1.99.1 fmt --manifest-path tools/comment-policy/Cargo.toml -- --check
cargo +1.99.1 clippy --locked --all-targets --manifest-path tools/comment-policy/Cargo.toml --target-dir out/comment-policy -- -D warnings
```

When the reference matcher in `scripts/check-refs.ts` changes, rerun the marker tests and compare with `textRefs`. Generate synthetic lines with a quoted identifier followed by the exact trailing marker. Compare acceptance against whether `textRefs` finds a hit before the marker, including every prefix, adjacent ASCII and Unicode characters, case changes and short numbers.
