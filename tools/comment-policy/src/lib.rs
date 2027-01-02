use oxc_allocator::Allocator;
use oxc_ast::{
    AstKind, AstType, Comment, CommentContent,
    ast::{
        Expression, FormalParameters, JSXMemberExpression, Program, TSImportTypeQualifier, TSType,
        TSTypeName,
    },
};
use oxc_ast_visit::{Visit, utf8_to_utf16::Utf8ToUtf16, walk};
use oxc_parser::{Parser, ParserReturn};
use oxc_span::{ContentEq, GetSpan, SourceType, Span};
use regex::Regex;
use std::{collections::HashSet, path::Path, sync::LazyLock};

/// Half-open UTF-16 offsets and one-based UTF-16 source locations.
#[derive(Debug, PartialEq, Eq)]
pub struct Finding {
    pub start: u32,
    pub end: u32,
    pub line: usize,
    pub column: u32,
    pub reason: &'static str,
}

impl Finding {
    fn at_start(reason: &'static str) -> Self {
        Self {
            start: 0,
            end: 0,
            line: 1,
            column: 1,
            reason,
        }
    }
}

pub const UNSUPPORTED: &str = "unsupported file type";

fn source_type(path: &Path) -> Option<SourceType> {
    let filename = path.file_name()?.to_string_lossy();
    let (stem, ext) = filename.rsplit_once('.')?;
    let ext = ext.to_ascii_lowercase();
    if stem.is_empty() {
        // The reference treats extension-only dotfiles as JavaScript modules.
        return oxc_span::VALID_EXTENSIONS
            .contains(&ext.as_str())
            .then(SourceType::mjs);
    }
    SourceType::from_path(format!("{stem}.{ext}")).ok()
}

pub fn supported(path: &Path) -> bool {
    source_type(path).is_some()
}

fn whitespace(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

static LETTER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\p{L}").unwrap());
static ENVIRONMENT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"@(?:vitest|jest)-environment(?-u:\b)").unwrap());

const COMMENT: &str = "comment is not documentation, an issue URL or an allowed directive";
const ENV: &str = "// @vitest-environment happy-dom";
const A11Y: &str = "/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */";
const PREFIXES: &str = "OS|PS|OB|FL|SS|TK|UI|ST|FS|HK|JH|AC|FC|OMS|TH|BL";

fn reference_pattern(prefixes: &str) -> Regex {
    Regex::new(&format!(
        r"(?-u:\b(?:(?:{prefixes})-[0-9]+|ob [0-9]{{3,}})\b)"
    ))
    .unwrap()
}

static REFERENCE: LazyLock<Regex> = LazyLock::new(|| reference_pattern(PREFIXES));
static DOC_REF: LazyLock<Regex> =
    LazyLock::new(|| reference_pattern(&format!("{PREFIXES}|APP|XX")));
static VITEST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\.vitest\.[jt]sx?\z").unwrap());
static TODO: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(?:TODO(?-u:\b)|todo(?-u:\b)|(?i:@todo(?-u:\b)|todo[\s\uFEFF&&[^\u0085]]*(?::|$)))",
    )
    .unwrap()
});
static SUPPRESSION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i:@ts-(?:ignore|expect-error|nocheck|check)|oxlint-disable)").unwrap()
});
static ISSUE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"^https://(?:github\.com/[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*/[a-zA-Z0-9_.-]+/issues",
        r"|gitlab\.com/(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*/){2,}-/issues)/[1-9][0-9]*$"
    ))
    .unwrap()
});
static NEWLINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\r\n|[\r\n\u2028\u2029]").unwrap());

fn issue(text: &str) -> bool {
    let url = text.trim_matches(whitespace);
    ISSUE.is_match(url)
        && !url.contains("/./")
        && !url.contains("/../")
        && url
            .strip_prefix("https://github.com/")
            .is_none_or(|path| path.split('/').next().unwrap().len() <= 39)
}

fn eslint_directive(text: &str) -> bool {
    static ESLINT: LazyLock<Regex> = LazyLock::new(|| {
        let ws = r"[\s\uFEFF&&[^\u0085]]";
        let rule = r"[-a-z0-9@/._]+";
        let severity = r"(?:[012]|off|warn|error)";
        Regex::new(&format!(
            r#"(?i)^eslint(?:-(?:disable(?:-next-line|-line)?|enable|env)(?:$|{ws})|{ws}+\{{?{ws}*(?:{rule}|'{rule}'|"{rule}"){ws}*:{ws}*\[?{ws}*(?:{severity}|'{severity}'|"{severity}")(?:$|{ws}|[,\]}}]))"#
        )).unwrap()
    });
    let body = text.trim_start_matches(|c| whitespace(c) || c == '*');
    if !body
        .get(..6)
        .is_some_and(|s| s.eq_ignore_ascii_case("eslint"))
    {
        return false;
    }
    let normalized = NEWLINE
        .split(body)
        .map(|line| line.trim_start_matches(whitespace).trim_start_matches('*'))
        .collect::<Vec<_>>()
        .join(" ");
    ESLINT.is_match(&normalized)
}

fn documented(text: &str) -> bool {
    if text.starts_with("**") || SUPPRESSION.is_match(text) || eslint_directive(text) {
        return false;
    }
    let lines = NEWLINE
        .split(text.strip_prefix('*').unwrap_or(text))
        .map(|line| {
            let line = line.trim_matches(whitespace);
            line.strip_prefix('*')
                .map_or(line, |rest| rest.strip_prefix(whitespace).unwrap_or(rest))
        })
        .collect::<Vec<_>>()
        .join("\n");
    let words = DOC_REF.replace_all(lines.trim_matches(whitespace), "");
    static DECORATION: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[^\p{L}@]+").unwrap());
    let start = DECORATION.replace(&words, "");
    LETTER.is_match(&start) && !TODO.is_match(&start)
}

fn directive(raw: &str, prefix: &str, header: bool, path: &Path) -> bool {
    if raw == "// refs-allowed" {
        return REFERENCE.is_match(prefix);
    }
    if !prefix.trim_matches(whitespace).is_empty() {
        return false;
    }
    if raw == ENV {
        return header && VITEST.is_match(&path.to_string_lossy());
    }
    if raw == r#"/// <reference lib="dom.asynciterable" />"# {
        return header;
    }
    if let Some(reason) = raw.strip_prefix("// @ts-expect-error ") {
        return !reason.starts_with(whitespace) && LETTER.is_match(reason);
    }
    let Some(rule) = raw.strip_prefix("// oxlint-disable-next-line ") else {
        return false;
    };
    let rule = match rule.split_once(" -- ") {
        None => rule,
        Some((name, reason)) if !reason.is_empty() && !reason.starts_with(whitespace) => name,
        _ => return false,
    };
    matches!(rule, "no-control-regex" | "react/purity")
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Context {
    List,
    Generic,
    GenericMembers,
    Inline,
    Assertion,
    Other,
}

enum Pending<'a> {
    Expression(&'a Expression<'a>),
    Type(&'a TSType<'a>),
}

#[derive(Default)]
struct Positions<'a> {
    pending: Vec<(Pending<'a>, Context)>,
    parents: Vec<Context>,
    docs: HashSet<u32>,
    jsx: HashSet<Span>,
}

impl Positions<'_> {
    fn parent(&self) -> Context {
        self.parents.last().copied().unwrap_or(Context::Other)
    }

    fn parameters(&mut self, params: &FormalParameters<'_>) {
        for param in &params.items {
            let start = if param.has_modifier() || param.initializer.is_some() {
                param.span.start
            } else {
                param.pattern.span().start
            };
            if start != params.span.start {
                self.docs.insert(start);
            }
        }
        if let Some(rest) = &params.rest {
            self.docs.insert(rest.span.start);
        }
    }

    fn link_comments(&mut self, comments: &[Comment], source: &str) {
        // A linked comment can itself be the target of an earlier comment.
        for c in comments.iter().rev() {
            let next = source[c.span.end as usize..].trim_start_matches(whitespace);
            let member = next
                .strip_prefix(['|', '&'])
                .unwrap_or(next)
                .trim_start_matches(whitespace);
            let linked = |tail: &str| self.docs.contains(&((source.len() - tail.len()) as u32));
            if linked(next) || linked(member) {
                self.docs.insert(c.span.start);
            }
        }
    }

    fn allows(&self, c: &Comment, raw: &str, source: &str) -> bool {
        if raw == A11Y {
            return self.jsx.contains(&c.span);
        }
        c.is_jsdoc()
            && c.preceded_by_newline()
            && c.followed_by_newline()
            && self.docs.contains(&c.span.start)
            && documented(c.content_span().source_text(source))
    }
}

impl<'a> Visit<'a> for Positions<'a> {
    fn visit_program(&mut self, program: &Program<'a>) {
        walk::walk_program(self, program);
        while let Some((node, parent)) = self.pending.pop() {
            self.parents.push(parent);
            match node {
                Pending::Expression(expr) => walk::walk_expression(self, expr),
                Pending::Type(ty) => walk::walk_ts_type(self, ty),
            }
            self.parents.pop();
        }
    }

    fn visit_expression(&mut self, expr: &Expression<'a>) {
        // Long expression chains can exceed the native call stack.
        // In an assertion only the type is inline. Its value keeps normal list positions.
        let parent = match self.parent() {
            Context::Assertion => Context::Other,
            context => context,
        };
        self.pending
            .push((Pending::Expression(self.alloc(expr)), parent));
    }

    fn visit_ts_type(&mut self, ty: &TSType<'a>) {
        self.pending
            .push((Pending::Type(self.alloc(ty)), self.parent()));
    }

    // Qualified names contain only identifiers and cannot own documentation or JSX.
    fn visit_ts_type_name(&mut self, _: &TSTypeName<'a>) {}
    fn visit_ts_import_type_qualifier(&mut self, _: &TSImportTypeQualifier<'a>) {}
    fn visit_jsx_member_expression(&mut self, _: &JSXMemberExpression<'a>) {}

    fn enter_node(&mut self, node: AstKind<'a>) {
        use AstType::*;
        let kind = node.ty();
        if kind == JSXEmptyExpression {
            self.jsx.insert(node.span());
        }
        let parent = self.parent();
        if matches!(parent, Context::Inline | Context::Assertion) {
            self.parents.push(Context::Inline);
            return;
        }
        // Generic arguments admit member docs, without reopening other list positions.
        if matches!(parent, Context::Generic | Context::GenericMembers) {
            if parent == Context::GenericMembers {
                self.docs.insert(node.span().start);
            }
            self.parents.push(match kind {
                TSTypeLiteral => Context::GenericMembers,
                TSTemplateLiteralType
                | TemplateLiteral
                | JSXElement
                | JSXFragment
                | TSAsExpression
                | TSTypeAssertion
                | TSSatisfiesExpression => Context::Inline,
                _ => Context::Generic,
            });
            return;
        }
        if (parent == Context::List && kind != Elision) || kind == TSThisParameter {
            self.docs.insert(node.span().start);
        }
        match node {
            AstKind::SwitchCase(case) => self
                .docs
                .extend(case.consequent.iter().map(|s| s.span().start)),
            AstKind::FormalParameters(params) => self.parameters(params),
            _ => {}
        }
        self.parents.push(match kind {
            Program
            | BlockStatement
            | FunctionBody
            | StaticBlock
            | ClassBody
            | TSInterfaceBody
            | TSTypeLiteral
            | TSModuleBlock
            | TSEnumBody
            | ObjectExpression
            | ObjectPattern
            | ArrayExpression
            | ArrayPattern
            | ArrayAssignmentTarget
            | ObjectAssignmentTarget
            | TSTupleType
            | TSUnionType
            | TSIntersectionType
            | TSTypeParameterDeclaration => Context::List,
            JSXElement | JSXFragment | TemplateLiteral | TSTemplateLiteralType => Context::Inline,
            TSTypeParameterInstantiation => Context::Generic,
            TSAsExpression | TSTypeAssertion | TSSatisfiesExpression => Context::Assertion,
            _ => Context::Other,
        });
    }

    fn leave_node(&mut self, _: AstKind<'a>) {
        self.parents.pop();
    }
}

/// Check a source buffer without reading files or applying fixes.
pub fn check(path: &Path, source: &str) -> Vec<Finding> {
    guard_parser(|| {
        let Some(language) = source_type(path) else {
            return vec![Finding::at_start(UNSUPPORTED)];
        };
        let allocator = Allocator::default();
        let parsed = Parser::new(&allocator, source, language).parse();
        diagnostics(path, source, &parsed, |_| {})
    })
}

fn guard_parser(parse: impl FnOnce() -> Vec<Finding> + std::panic::UnwindSafe) -> Vec<Finding> {
    std::panic::catch_unwind(parse).unwrap_or_else(|_| vec![Finding::at_start("parser failed")])
}

fn diagnostics(
    path: &Path,
    source: &str,
    parsed: &ParserReturn<'_>,
    mut reject: impl FnMut(&Comment),
) -> Vec<Finding> {
    let lines: Vec<_> = std::iter::once(0)
        .chain(NEWLINE.find_iter(source).map(|m| m.end() as u32))
        .collect();
    let line_of = |offset| lines.partition_point(|&start| start <= offset);
    let utf16 = Utf8ToUtf16::new(source);
    let mut converter = utf16.converter();
    let mut findings = Vec::new();
    let mut report = |mut span: Span, reason| {
        let line = line_of(span.start);
        let mut start = lines[line - 1];
        if let Some(conv) = &mut converter {
            conv.convert_offset(&mut start);
            conv.convert_span(&mut span);
        }
        findings.push(Finding {
            start: span.start,
            end: span.end,
            line,
            column: span.start - start + 1,
            reason,
        });
    };
    if !parsed.diagnostics.is_empty() {
        for error in &parsed.diagnostics {
            let span = error
                .labels
                .first()
                .map_or(Span::default(), |l| Span::sized(l.offset(), l.len()));
            report(span, "syntax error");
        }
        return findings;
    }

    if parsed.fatal_error {
        return vec![Finding::at_start("parser failed")];
    }

    let mut positions = Positions::default();
    let comments = &parsed.program.comments;
    if comments
        .iter()
        .any(|c| c.is_jsdoc() || c.span.source_text(source) == A11Y)
    {
        positions.visit_program(&parsed.program);
        positions.link_comments(comments, source);
    }
    let mut header = true;
    let mut previous = 0;
    for c in comments {
        let start = c.span.start as usize;
        header &= source[previous..start].trim_matches(whitespace).is_empty();
        previous = c.span.end as usize;
        let raw = c.span.source_text(source);
        let prefix = &source[lines[line_of(c.span.start) - 1] as usize..start];
        if issue(c.content_span().source_text(source)) {
            continue;
        }
        if raw != ENV && ENVIRONMENT.is_match(raw) {
            reject(c);
            report(c.span, "invalid test environment directive");
            continue;
        }
        let allowed = if c.is_block() {
            positions.allows(c, raw, source)
        } else {
            directive(raw, prefix, header, path)
        };
        if !allowed {
            reject(c);
            report(c.span, COMMENT);
        }
    }
    findings
}

#[test]
fn panic_becomes_a_fixed_diagnostic() {
    assert_eq!(
        guard_parser(|| panic!("private")),
        [Finding {
            start: 0,
            end: 0,
            line: 1,
            column: 1,
            reason: "parser failed"
        }]
    );
}

/// Return a verified replacement, no change for clean input, or diagnostics for an unsafe edit.
pub fn fix(path: &Path, source: &str) -> Result<Option<String>, Vec<Finding>> {
    std::panic::catch_unwind(|| plan_fix(path, source))
        .unwrap_or_else(|_| Err(vec![Finding::at_start("parser failed")]))
}

fn plan_fix(path: &Path, source: &str) -> Result<Option<String>, Vec<Finding>> {
    let language = source_type(path).ok_or_else(|| vec![Finding::at_start(UNSUPPORTED)])?;
    let arena = Allocator::default();
    let before = Parser::new(&arena, source, language).parse();
    let mut remove = Vec::new();
    let findings = diagnostics(path, source, &before, |c| {
        remove.push(c.span);
    });
    if findings.is_empty() {
        return Ok(None);
    }
    if remove.is_empty() {
        return Err(findings);
    }

    let mut rejected = remove.into_iter().zip(findings).peekable();
    let mut output = String::with_capacity(source.len());
    let mut kept = Vec::new();
    let mut previous = 0;
    for c in &before.program.comments {
        let raw = c.span.source_text(source);
        let Some((_, finding)) = rejected.next_if(|(span, _)| *span == c.span) else {
            kept.push(raw);
            continue;
        };
        if c.is_annotation()
            || matches!(
                c.content,
                CommentContent::Legal | CommentContent::JsdocLegal
            )
            || SUPPRESSION.is_match(raw)
            || eslint_directive(c.content_span().source_text(source))
            || PRAGMA.is_match(raw)
        {
            return Err(vec![Finding {
                reason: "cannot safely remove a tool directive or legal notice",
                ..finding
            }]);
        }
        output.push_str(&source[previous..c.span.start as usize]);
        previous = c.span.end as usize;
        let rest = &source[previous..];
        // Keep line terminators for restricted productions and automatic semicolon insertion.
        if rest.is_empty()
            || rest.starts_with(['\r', '\n', '\u{2028}', '\u{2029}'])
            || NEWLINE.is_match(raw)
        {
            output.truncate(output.trim_end_matches([' ', '\t']).len());
        } else if !output.is_empty()
            && !output.ends_with(whitespace)
            && !rest.starts_with(whitespace)
        {
            output.push(' ');
        }
        for newline in NEWLINE.find_iter(raw) {
            output.push_str(newline.as_str());
        }
    }
    output.push_str(&source[previous..]);
    let after = Parser::new(&arena, &output, language).parse();
    // Removing a comment between CR and LF can collapse two line breaks into one.
    if !NEWLINE
        .find_iter(source)
        .map(|m| m.as_str())
        .eq(NEWLINE.find_iter(&output).map(|m| m.as_str()))
        || !diagnostics(path, &output, &after, |_| {}).is_empty()
        || !after
            .program
            .comments
            .iter()
            .map(|c| c.span.source_text(&output))
            .eq(kept)
        || !equivalent(&before.program, &after.program)
    {
        return Err(vec![Finding::at_start("cannot verify a safe fix")]);
    }
    Ok(Some(output))
}

static PRAGMA: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m:(?://|#|<!--|/\*)\s*refs-allowed\s*(?:-->|\*/)?\s*$)|(?i)eslint-disable|@jsx\w*\b|@(?:jest|vitest)-environment\b|[#@]\s*source(?:Mapping)?URL=|^///\s*<reference\b").unwrap()
});

// Oxc's structural equality recurses through expressions and types.
fn equivalent(before: &Program<'_>, after: &Program<'_>) -> bool {
    #[derive(Default)]
    struct Depth {
        depth: usize,
        exceeded: bool,
    }

    macro_rules! bounded {
        ($visit:ident, $ty:ident, $walk:ident) => {
            fn $visit(&mut self, node: &$ty<'a>) {
                if self.depth >= 128 {
                    self.exceeded = true;
                } else {
                    walk::$walk(self, node);
                }
            }
        };
    }

    impl<'a> Visit<'a> for Depth {
        fn enter_node(&mut self, _: AstKind<'a>) {
            self.depth += 1;
        }
        fn leave_node(&mut self, _: AstKind<'a>) {
            self.depth -= 1;
        }
        bounded!(visit_expression, Expression, walk_expression);
        bounded!(visit_ts_type, TSType, walk_ts_type);
        bounded!(visit_ts_type_name, TSTypeName, walk_ts_type_name);
        bounded!(
            visit_ts_import_type_qualifier,
            TSImportTypeQualifier,
            walk_ts_import_type_qualifier
        );
        bounded!(
            visit_jsx_member_expression,
            JSXMemberExpression,
            walk_jsx_member_expression
        );
    }
    let mut visitor = Depth::default();
    visitor.visit_program(before);
    visitor.visit_program(after);
    !visitor.exceeded && before.content_eq(after)
}

#[test]
fn equality_ignores_comment_offsets_but_detects_code_changes() {
    let arena = Allocator::default();
    let parse = |text| Parser::new(&arena, text, SourceType::mjs()).parse().program;
    let before = parse("returnValue(/* remove */1)");
    assert!(equivalent(&before, &parse("returnValue(1)")));
    assert!(!equivalent(&before, &parse("returnValue(2)")));
}
