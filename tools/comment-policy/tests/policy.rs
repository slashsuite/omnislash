use comment_policy::check;
use std::path::Path;

fn cases(path: &str, sources: &[&str], expected: usize) {
    for source in sources {
        let findings = check(Path::new(path), source);
        assert_eq!(findings.len(), expected, "{source:?}: {findings:?}");
        assert!(
            findings.iter().all(|f| f.reason
                == "comment is not documentation, an issue URL or an allowed directive"),
            "{source:?}"
        );
    }
}

#[test]
fn documentation_targets() {
    for text in [
        "UTF-8",
        "Todo list shown in the sidebar.",
        "Summary with TODO later",
        "See APP-12 for details",
        "\n * @returns A value\n ",
        "概要",
    ] {
        cases("x.ts", &[&format!("/** {text} */\nfunction f() {{}}")], 0);
    }
    cases(
        "x.ts",
        &[
            "const a = [\n/** First code */\n'x',\n] as const",
            "declare function f(\n/** Input */\npath: string): void",
            "const f = () => {\n/** Inner */\nconst x = 1; return x }",
            "function f(\n/** Input file */\npath: string) {}",
            "type A =\n/** First */\n| 'a'\n/** Second */\n| 'b'",
            "interface Options {\n/** Display name */\nname: string\n}",
            "/** Module docs */\n/** Export docs */\nexport const x = 1",
        ],
        0,
    );
    for raw in [
        "/**\n * Todo\n *\n */",
        "/**/",
        "/**   */",
        "/************/",
        "/*** Banner ***/",
        "/** * * */",
        "/** TODO: fix */",
        "/** APP-12 */",
        "/** (APP-12) */",
        "/** todo fix this */",
        "/** APP-12: TODO fix */",
        "/** @TODO fix */",
        "/** - TODO: fix */",
        "/** @ts-ignore */",
        "/** @ts-ignoreThis */",
        "/** @ts-expect-errorToo */",
        "/** @ts-expect-error invalid */",
        "/**\n * oxlint-disable\n */",
        "/** oxlint-disable-next-line react/purity */",
        "/* prose */",
        "// TODO",
        "// foo()",
        "// APP-12",
    ] {
        cases("x.ts", &[&format!("{raw}\nlet x = 1")], 1);
    }
}

#[test]
fn inline_jsdoc_is_not_documentation() {
    for context in [
        "f(value as @ string | number)",
        "value satisfies @ A & B",
        "const v = < @ A | B>value",
        "type T = Array< @ string | number>",
        "type T = Array< @ string>",
        "type T = `x${ @ string | number}`",
        "type T = `x${ @ string}`",
        "const y = a @ ()",
        "const y = `x${ @ a}`",
        "const y = ! @ b",
        "const y = ( @ b)",
        "export const y = await @ b",
        "const y = a + @ b",
        "const y = a @ .b",
        "const y = a && @ b",
        "const y = a ? b : @ c",
        "f( @ 1)",
        "f( @ x => x)",
        "const f = () => @ x",
        "new C( @ x)",
    ] {
        cases("x.ts", &[&context.replace('@', "\n/** inline */\n")], 1);
    }
    cases(
        "x.tsx",
        &[
            "/** Docs */ const x = 1",
            "f(); /** trailing */\ng()",
            "f(/** inline */ 1)",
            "const x = <div>{...\n/** inside */\nitems}</div>",
            "const x = <div>{\n/** inside */\nx}</div>",
            "const x = <div>{/* prose */}</div>",
            "f();\n/** dangling */",
            "const x = <div\n/** attr */\nid='x' />",
        ],
        1,
    );
}

#[test]
fn issue_urls() {
    for url in [
        "https://github.com/team/project/issues/42",
        "https://gitlab.com/a/b/-/issues/1",
        "https://gitlab.com/a/b/c/-/issues/123",
    ] {
        cases("x.ts", &[&format!("// {url}\n/*\n {url} \n*/")], 0);
    }
    for url in [
        "http://github.com/a/b/issues/1",
        "https://github.com.example/a/b/issues/1",
        "https://user@github.com/a/b/issues/1",
        "https://github.com/a/b/issues/0",
        "https://github.com/a/b/issues/-1",
        "https://github.com/a/b/pull/1",
        "https://github.com/---/b/issues/1",
        "https://github.com/a/b/docs",
        "https://github.com/a/b/?next=/issues/1",
        "see https://github.com/a/b/issues/1",
        "https://github.com/a/b/issues/1 text",
        "https://github.com/a/b/issues/1?x",
        "https://gitlab.com/---/project/-/issues/1",
        "https://gitlab.com/a/-/-/issues/1",
        "https://gitlab.com/a/b/-/merge_requests/1/-/issues/2",
        "https://gitlab.com/a/-/issues/1",
        "https://gitlab.com/a/b/issues/1",
    ] {
        cases("x.ts", &[&format!("// {url}")], 1);
    }
}

#[test]
fn suppressions_are_not_a_bypass() {
    let pair = "/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */";
    for template in [
        "const x = <div>{@}<div /></div>",
        "x as {[<div>{@}</div>]: string}",
        "x satisfies {[<div>{@}</div>]: string}",
        "<div>{x as {[<div>{@}</div>]: string}}</div>",
        "`${x as {[<div>{@}</div>]: string}}`",
    ] {
        cases("x.tsx", &[&template.replace('@', pair)], 0);
        cases(
            "x.tsx",
            &[
                &template.replace('@', &format!(" {pair}")),
                &template.replace('@', &format!("{pair} ")),
            ],
            1,
        );
        cases("x.tsx", &[&template.replace('@', "/* ordinary */")], 1);
    }
    cases(
        "x.ts",
        &[
            "/// <reference lib=\"dom.asynciterable\" />\n// @ts-expect-error Validate runtime input.\nf(1)\n// oxlint-disable-next-line no-control-regex -- intentional controls\n// oxlint-disable-next-line react/purity -- read clock",
        ],
        0,
    );
    cases("x.ts", &["// oxlint-disable\n// hidden"], 2);
    cases(
        "x.ts",
        &[
            "f(); // @ts-expect-error explanation",
            "f();\n/// <reference lib=\"dom.asynciterable\" />",
            pair,
            "// @ts-expect-error",
            "// @ts-expect-error ---",
            "// @ts-ignore why",
            "// @ts-nocheck",
            "/// <reference path=\"file.ts\" />",
            "/// <reference lib=\"dom.asynciterable\" /> prose",
            "// oxlint-disable-next-line ",
            "// oxlint-disable-next-line react/purity -- ",
            "// oxlint-disable-next-line no-control-regex other",
            "// oxlint-disable-next-line react/purity, other",
            "// oxlint-disable-next-line comment-policy",
            "// oxlint-disable-next-line jsx-a11y/no-static-element-interactions",
            "/* oxlint-disable */",
        ],
        1,
    );
}

#[test]
fn environment_and_tracker_markers() {
    let header = "// @vitest-environment happy-dom";
    cases(
        "x.vitest.tsx",
        &[&format!("/** File docs */\n{header}\nf()")],
        0,
    );
    cases("x.ts", &[header, "f() // refs-allowed"], 1);
    cases("x.vitest.ts", &[&format!("f()\n{header}")], 1);
    for source in [
        "/** @vitest-environment node */\nf()",
        &format!("{header} extra"),
        "// @vitest-environment node",
    ] {
        let findings = check(Path::new("x.vitest.ts"), source);
        assert_eq!(findings.len(), 1);
        assert_eq!(findings[0].reason, "invalid test environment directive");
    }
    let code = concat!("const id = 'O", "B-1'; ");
    cases("x.ts", &[&format!("{code}// refs-allowed")], 0);
    for marker in [
        "/* refs-allowed */",
        "//refs-allowed",
        "// refs-allowed extra",
    ] {
        cases("x.ts", &[&format!("{code}{marker}")], 1);
    }
}

#[test]
fn utf16_ranges_and_lines() {
    let source = "#!/usr/bin/env bun\r\nconst t = `/* template */`; const re = /\\/\\//;\r\n'😀//'; /* a */ // b";
    let results = check(Path::new("x.ts"), source);
    let units: Vec<_> = source.encode_utf16().collect();
    assert_eq!(results.len(), 2);
    for (f, (text, column)) in results.iter().zip([("/* a */", 9), ("// b", 17)]) {
        assert_eq!((f.line, f.column), (3, column));
        assert_eq!(
            String::from_utf16(&units[f.start as usize..f.end as usize]).unwrap(),
            text
        );
    }
}

#[test]
fn line_terminators_and_unicode_whitespace() {
    for newline in ["\r\n", "\r", "\n", "\u{2028}", "\u{2029}"] {
        let text = format!("'😀';{newline}'😀'; // hidden");
        let f = &check(Path::new("x.js"), &text)[0];
        assert_eq!((f.line, f.column), (2, 7));
        assert_eq!(
            (f.start, f.end),
            (
                11 + newline.encode_utf16().count() as u32,
                text.encode_utf16().count() as u32
            )
        );
    }
    cases(
        "x.ts",
        &[
            "// \u{feff}https://github.com/a/b/issues/1\u{feff}",
            "// @ts-expect-error 文",
        ],
        0,
    );
    cases(
        "x.ts",
        &[
            "// \u{85}https://github.com/a/b/issues/1",
            "// @ts-expect-error \u{feff}why",
        ],
        1,
    );
    cases("x.vitest.TS", &["// @vitest-environment happy-dom"], 1);
    for source in [
        "// @vitest-environment bad",
        "/** @jest-environment node */\nf()",
    ] {
        assert_eq!(
            check(Path::new("x.ts"), source)[0].reason,
            "invalid test environment directive"
        );
    }
    cases("x.cjs", &["<!-- ordinary", "--> ordinary"], 1);
}

#[test]
fn marker_boundaries() {
    for (prefix, ok) in [
        ("OB", true),
        ("ob", false),
        ("xOB", false),
        ("éOB", true),
        ("_OB", false),
        ("APP", false),
    ] {
        let s = format!("let id = '{prefix}-1'; // refs-allowed");
        cases("x.ts", &[&s], usize::from(!ok));
    }
    for n in ["12", "123", "1234", "１２３", "123x"] {
        let s = format!("let id = 'ob {n}'; // refs-allowed");
        cases("x.ts", &[&s], usize::from(!matches!(n, "123" | "1234")));
    }
}

#[test]
fn html_delimiters_only_allow_issue_links() {
    for delimiter in ["<!--", "-->"] {
        let url = "https://github.com/a/b/issues/1";
        cases("x.cjs", &[&format!("{delimiter} {url}")], 0);
        cases("x.cjs", &[&format!("{delimiter} see {url}")], 1);
    }
}

#[test]
fn diagnostics_follow_native_label_order() {
    let findings = check(Path::new("x.ts"), "const x; const y; // private");
    assert_eq!(
        findings
            .iter()
            .map(|f| (f.line, f.column, f.reason))
            .collect::<Vec<_>>(),
        [(1, 7, "syntax error"), (1, 16, "syntax error")]
    );
}

#[test]
fn filename_and_module_syntax() {
    cases("x.d.TS", &["const x;"], 0);
    for (file, source, column) in [
        ("x.D.ts", "const x;", 7),
        ("dir/.ts", "let x: string", 6),
        ("x.mjs", "<!-- prose", 1),
        ("x.mjs", "--> prose", 3),
    ] {
        let found = check(Path::new(file), source);
        assert_eq!(found.len(), 1);
        assert_eq!(
            (found[0].line, found[0].column, found[0].reason),
            (1, column, "syntax error")
        );
    }
}

#[test]
fn list_items() {
    cases(
        "x.ts",
        &["const a = [\n/** First query */\n`select 1`,\n]"],
        0,
    );
    cases("x.tsx", &["const a = [\n/** First icon */\n<div />,\n]"], 0);
    cases(
        "x.ts",
        &["function f(\n/** Receiver */\nthis: Foo, a: string) {}"],
        0,
    );
    cases("x.js", &["({\n/** Display name */\na: b } = c)"], 0);
    cases("x.js", &["[\n/** First */\na] = c"], 0);
    cases("x.ts", &["type A =\n/** First */\n'a' | 'b'"], 0);
    cases(
        "x.ts",
        &["switch (x) { case 1:\n/** Helper */\nfunction y() {} }"],
        0,
    );
}

#[test]
fn documentation_chains_and_elisions() {
    cases(
        "x.ts",
        &["type A =\n/** First */\n|\n/** More */\n'a'\n| 'b'\n"],
        0,
    );
    cases("x.ts", &["const a = [\n/** Nothing here */\n, 1]\n"], 1);
    cases(
        "x.ts",
        &[
            "/** @__NO_SIDE_EFFECTS__ */\nexport function f() {}\n/** @license MIT */\nexport const x = 1\n",
        ],
        0,
    );
    for marker in ["<!--", "-->"] {
        let found = check(
            Path::new("x.cjs"),
            &format!("{marker} @vitest-environment node"),
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].reason, "invalid test environment directive");
    }
}

#[test]
fn decorated_parameters_and_adjacent_comments() {
    for (param, before) in [
        ("x: Foo", 1),
        ("...x: Foo[]", 0),
        ("{x}: Foo", 1),
        ("private x: Foo", 0),
        ("readonly x: Foo", 0),
        ("x: Foo = f()", 0),
    ] {
        cases(
            "x.ts",
            &[&format!(
                "class A {{ constructor(\n/** Service */\n@Inject() {param}) {{}} }}"
            )],
            before,
        );
        cases(
            "x.ts",
            &[&format!(
                "class A {{ constructor(\n@Inject()\n/** Service */\n{param}) {{}} }}"
            )],
            1 - before,
        );
    }
    for (first, second) in [("/* a */", (1, 9)), ("/* a\n */", (2, 5))] {
        let findings = check(
            Path::new("x.ts"),
            &format!("{first} /** Docs */\nconst x = 1"),
        );
        assert_eq!(
            findings
                .iter()
                .map(|f| (f.line, f.column))
                .collect::<Vec<_>>(),
            [(1, 1), second]
        );
    }
}

#[test]
fn fixes_only_rejected_comments_and_keeps_line_terminators() {
    let path = Path::new("sample.vitest.tsx");
    for nl in ["\n", "\r\n", "\r", "\u{2028}", "\u{2029}"] {
        let prefix = [
            "// @vitest-environment happy-dom",
            "/// <reference lib=\"dom.asynciterable\" />",
            "/** Adds a value. */",
            "function add() {",
        ]
        .join(nl);
        let suffix = [
            "1; }",
            "// @ts-expect-error invalid type",
            "add(1);",
            "// oxlint-disable-next-line react/purity -- clock",
            "Date.now();",
            "const el = <div>{/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}<div /></div>;",
            "// https://github.com/example/project/issues/1",
            "/* https://gitlab.com/one/two/-/issues/2 */",
            concat!("const id = 'O", "B-1'; // refs-allowed"),
        ].join(nl);
        let source = format!("{prefix}{nl}return/* hidden{nl}text */{suffix}{nl}// discard{nl}");
        let expected = format!("{prefix}{nl}return{nl}{suffix}{nl}{nl}");
        let fixed = comment_policy::fix(path, &source).unwrap().unwrap();
        assert_eq!(fixed, expected);
        assert!(check(path, &fixed).is_empty());
        assert_eq!(comment_policy::fix(path, &fixed), Ok(None));
    }
}

#[test]
fn fixes_byte_ranges_without_merging_tokens() {
    let source = "#!/usr/bin/env bun\r\nconst s='😀//'; const t=`/* text */`; const re=/\\/\\//; // mentions refs-allowed in prose\r\nlet/**/x=1+/* gap */+2;/*a*//*b*/\r\nconst el=<div>{/* ordinary */}</div>;";
    let fixed = comment_policy::fix(Path::new("sample.tsx"), source)
        .unwrap()
        .unwrap();
    assert_eq!(
        fixed,
        "#!/usr/bin/env bun\r\nconst s='😀//'; const t=`/* text */`; const re=/\\/\\//;\r\nlet x=1+ +2;\r\nconst el=<div>{ }</div>;"
    );
}

#[test]
fn generic_arguments_only_admit_object_member_docs() {
    for context in [
        "type T = Array<{ @ x: string }>",
        "useState<Array<{ @ value: number }>>()",
        "new Map<string, { nested: { @ x: string } }>()",
        "type T = Box<null | { @ run(): void }>",
    ] {
        cases("x.ts", &[&context.replace('@', "\n/** Payload */\n")], 0);
    }
    for context in [
        "type T = Box<[ @ string]>",
        "type T = Box<string & @ U>",
        "type T = Box<( @ x: string) => void>",
        "type T = Box<{ x: string | @ number }>",
        "type T = Box<{ run( @ x: string): void }>",
        "type T = Box< @ { x: string }>",
        "v as Box<{ @ x: string }>",
        "v satisfies Box<{ @ x: string }>",
        "type T = Box<`x${{ @ x: string }}`>",
        "const t = `x${f<Box<{ @ x: string }>>()}`",
        "const el = <div>{f<Box<{ @ x: string }>>()}</div>",
    ] {
        cases("x.tsx", &[&context.replace('@', "\n/** Inline */\n")], 1);
    }
    cases("x.ts", &["type T = Box<{ /** Inline */ x: string }>"], 1);
}

#[test]
fn eslint_directive_boundaries() {
    for text in [
        "eslint-disable",
        "eslint-disable-line",
        "ESLint-disable-next-line no-alert",
        "\n *\n * ESLINT-enable",
        "eslint-env browser",
        "eslint no-console: 0",
        "eslint\u{feff}no-console\u{feff}:\u{feff}0\u{feff}additional",
        "eslint {\n * no-console: [\n * 0] }",
        "eslint { '@scope/plugin.rule_2': [\"WaRn\", {}] }",
        "eslint \"a/b\": 'error'",
        "eslint a:off",
        "eslint a:1",
        "eslint a: 2",
    ] {
        let source = format!("/** {text} */\nconst x = 1;");
        cases("x.ts", &[&source], 1);
        let errors = comment_policy::fix(Path::new("x.ts"), &source).unwrap_err();
        assert!(errors[0].reason.contains("tool directive"));
    }
    for text in [
        "ESLint rule: explains the shared config.",
        "eslint a: 20",
        "eslint a: warnings",
        "eslint-enabled tooling",
        "eslint-disable-comments explains our shared lint plugin.",
        "Example:\n * eslint-disable",
        "Run eslint no-console: 0",
    ] {
        cases("x.ts", &[&format!("/** {text} */\nconst x = 1;")], 0);
    }
}
