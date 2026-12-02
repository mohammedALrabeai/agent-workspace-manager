/**
 * Minimal reader for git's configuration file syntax: sections, quoted and legacy dotted subsections,
 * comments, quoted values, escapes and line continuations. It only serves lookups such as
 * `remote.origin.url` and `core.worktree`; `[include]` / `[includeIf]` files are deliberately never
 * followed. Like git itself, a file with any malformed line is rejected as a whole (undefined).
 */

export interface GitConfigEntry {
  /** Lower-case section name, e.g. "remote". */
  readonly section: string;
  /** Exact quoted subsection ("origin"); lower-cased for the legacy `[section.sub]` form. */
  readonly subsection?: string;
  /** Lower-case variable name, e.g. "url". */
  readonly name: string;
  /** Unquoted, unescaped value; "true" for a bare variable name. */
  readonly value: string;
}

/** Current section header (spread into every entry it contains). */
interface Section {
  readonly section: string;
  readonly subsection?: string;
}

const SECTION_CHARACTER = /[A-Za-z0-9.-]/;
const NAME_CHARACTER = /[A-Za-z0-9-]/;
const VALID_NAME = /^[A-Za-z][A-Za-z0-9-]*$/;
const VALUE_ESCAPES: Readonly<Record<string, string>> = {
  n: '\n',
  t: '\t',
  b: '\b',
  '"': '"',
  '\\': '\\',
};

/** Single pass over the text; `pos` always points at the next unread character. */
class ConfigParser {
  private pos = 0;
  private section: Section | undefined;
  private readonly entries: GitConfigEntry[] = [];

  constructor(private readonly text: string) {}

  parse(): readonly GitConfigEntry[] | undefined {
    while (this.pos < this.text.length) {
      const c = this.peek();
      if (c === '\n' || c === ' ' || c === '\t') {
        this.pos += 1;
      } else if (c === '#' || c === ';') {
        this.skipLine();
      } else if (!(c === '[' ? this.parseSectionHeader() : this.parseVariable())) {
        return undefined;
      }
    }
    return this.entries;
  }

  private peek(): string {
    return this.text.charAt(this.pos);
  }

  /** Next character ('' at the end of the text). */
  private next(): string {
    const c = this.text.charAt(this.pos);
    if (this.pos < this.text.length) this.pos += 1;
    return c;
  }

  private take(pattern: RegExp): string {
    const start = this.pos;
    while (this.pos < this.text.length && pattern.test(this.peek())) this.pos += 1;
    return this.text.slice(start, this.pos);
  }

  private skipSpaces(): void {
    while (this.peek() === ' ' || this.peek() === '\t') this.pos += 1;
  }

  private skipLine(): void {
    while (this.pos < this.text.length && this.peek() !== '\n') this.pos += 1;
  }

  /** `[name]`, `[name "subsection"]` or the legacy `[name.subsection]`. */
  private parseSectionHeader(): boolean {
    this.pos += 1;
    const name = this.take(SECTION_CHARACTER).toLowerCase();
    let subsection: string | undefined;
    if (this.peek() === ' ' || this.peek() === '\t') {
      this.skipSpaces();
      subsection = this.parseQuotedSubsection();
      if (subsection === undefined) return false;
    }
    if (this.next() !== ']') return false;
    this.section = sectionOf(name, subsection);
    return this.section !== undefined;
  }

  private parseQuotedSubsection(): string | undefined {
    if (this.next() !== '"') return undefined;
    let out = '';
    for (;;) {
      const c = this.next();
      if (c === '' || c === '\n') return undefined;
      if (c === '"') return out;
      if (c === '\\') {
        const escaped = this.next();
        if (escaped === '' || escaped === '\n') return undefined;
        out += escaped;
      } else {
        out += c;
      }
    }
  }

  /** `name = value` or a bare `name` (boolean true) inside the current section. */
  private parseVariable(): boolean {
    const section = this.section;
    const name = this.take(NAME_CHARACTER);
    if (section === undefined || !VALID_NAME.test(name)) return false;
    this.skipSpaces();
    const c = this.peek();
    let value: string | undefined;
    if (c === '=') {
      this.pos += 1;
      value = this.parseValue();
    } else if (c === '' || c === '\n' || c === '#' || c === ';') {
      this.skipLine();
      value = 'true';
    }
    if (value === undefined) return false;
    this.entries.push({ ...section, name: name.toLowerCase(), value });
    return true;
  }

  /**
   * Git's value rules: whitespace outside quotes is trimmed at both ends and kept verbatim inside;
   * `#`/`;` outside quotes start a comment; `\` + newline continues the line; only \n \t \b \" \\ escapes
   * are valid; an unterminated quote is an error.
   */
  private parseValue(): string | undefined {
    this.skipSpaces();
    let out = '';
    let whitespace = '';
    let quoted = false;
    for (;;) {
      const c = this.next();
      if (c === '' || c === '\n') return quoted ? undefined : out;
      if (!quoted && (c === ' ' || c === '\t')) {
        if (out.length > 0) whitespace += c;
        continue;
      }
      if (!quoted && (c === '#' || c === ';')) {
        this.skipLine();
        return out;
      }
      out += whitespace;
      whitespace = '';
      if (c === '"') {
        quoted = !quoted;
      } else if (c === '\\') {
        const escaped = this.next();
        if (escaped === '\n') continue;
        const mapped = VALUE_ESCAPES[escaped];
        if (mapped === undefined) return undefined;
        out += mapped;
      } else {
        out += c;
      }
    }
  }
}

function sectionOf(name: string, subsection: string | undefined): Section | undefined {
  if (name.length === 0) return undefined;
  if (subsection !== undefined)
    return name.includes('.') ? undefined : { section: name, subsection };
  const dot = name.indexOf('.');
  if (dot < 0) return { section: name };
  const base = name.slice(0, dot);
  const legacy = name.slice(dot + 1);
  return base.length > 0 && legacy.length > 0 ? { section: base, subsection: legacy } : undefined;
}

/** Parses git config text; undefined when any line is malformed. */
export function parseGitConfig(text: string): readonly GitConfigEntry[] | undefined {
  return new ConfigParser(text.replace(/\r\n/g, '\n')).parse();
}

/**
 * Values of `<section>[.<subsection>].<name>` in file order. Section and name are matched
 * case-insensitively; the subsection exactly (undefined = no subsection).
 */
export function configValues(
  entries: readonly GitConfigEntry[],
  section: string,
  subsection: string | undefined,
  name: string,
): readonly string[] {
  const sectionName = section.toLowerCase();
  const variable = name.toLowerCase();
  return entries
    .filter(
      (entry) =>
        entry.section === sectionName && entry.subsection === subsection && entry.name === variable,
    )
    .map((entry) => entry.value);
}
