use oxc_allocator::Allocator;
use oxc_ast::{
    AstKind, AstType, Comment,
    ast::{Expression, FormalParameters, Program},
};
use oxc_ast_visit::{Visit, utf8_to_utf16::Utf8ToUtf16, walk};
use oxc_parser::Parser;
use oxc_span::{GetSpan, SourceType, Span};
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

fn documented(text: &str) -> bool {
    if text.starts_with("**") || SUPPRESSION.is_match(text) {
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
    Inline,
    Assertion,
    Other,
}

#[derive(Default)]
struct Positions<'a> {
    pending: Vec<(&'a Expression<'a>, Context)>,
    parents: Vec<Context>,
    docs: HashSet<u32>,
    jsx: HashSet<usize>,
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
            return c
                .node_id
                .get()
                .is_some_and(|id| self.jsx.contains(&usize::from(id)))
                && source[..c.span.start as usize].ends_with('{')
                && source[c.span.end as usize..].starts_with('}');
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
        while let Some((expr, parent)) = self.pending.pop() {
            self.parents.push(parent);
            walk::walk_expression(self, expr);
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
        self.pending.push((self.alloc(expr), parent));
    }

    fn enter_node(&mut self, node: AstKind<'a>) {
        use AstType::*;
        let kind = node.ty();
        if kind == JSXEmptyExpression {
            self.jsx.insert(node.node_id().index());
        }
        let parent = self.parent();
        if matches!(parent, Context::Inline | Context::Assertion) {
            self.parents.push(Context::Inline);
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
            JSXElement
            | JSXFragment
            | TemplateLiteral
            | TSTemplateLiteralType
            | TSTypeParameterInstantiation => Context::Inline,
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
    guard_parser(|| parse(path, source))
}

fn guard_parser(parse: impl FnOnce() -> Vec<Finding> + std::panic::UnwindSafe) -> Vec<Finding> {
    std::panic::catch_unwind(parse).unwrap_or_else(|_| vec![Finding::at_start("parser failed")])
}

fn parse(path: &Path, source: &str) -> Vec<Finding> {
    let allocator = Allocator::default();
    let Some(language) = source_type(path) else {
        return vec![Finding::at_start(UNSUPPORTED)];
    };
    let parsed = Parser::new(&allocator, source, language).parse();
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
        for error in parsed.diagnostics {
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
            report(c.span, "invalid test environment directive");
            continue;
        }
        let allowed = if c.is_block() {
            positions.allows(c, raw, source)
        } else {
            directive(raw, prefix, header, path)
        };
        if !allowed {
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
