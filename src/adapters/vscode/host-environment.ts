/**
 * Read-only view of the environment this window's extension host inherited (ADR-0010: the extension
 * never mutates `process.env`). The snapshot is taken once, at construction: string values only, in a
 * frozen null-prototype object (any variable name, `__proto__` included, is plain data). Names are
 * looked up case-insensitively on Windows, like the OS does.
 */
import type { ExtensionHostEnvironmentPort } from './ports';

export class ProcessHostEnvironment implements ExtensionHostEnvironmentPort {
  private readonly vars: Readonly<Record<string, string>>;
  private readonly caseInsensitive: boolean;

  constructor(
    source: Readonly<Record<string, string | undefined>> = process.env,
    platform: NodeJS.Platform = process.platform,
  ) {
    const copy = Object.create(null) as Record<string, string>;
    for (const [name, value] of Object.entries(source)) {
      if (typeof value === 'string') copy[name] = value;
    }
    this.vars = Object.freeze(copy);
    this.caseInsensitive = platform === 'win32';
  }

  get(name: string): string | undefined {
    if (Object.hasOwn(this.vars, name)) return this.vars[name];
    if (!this.caseInsensitive) return undefined;
    const wanted = name.toUpperCase();
    const match = Object.keys(this.vars).find((candidate) => candidate.toUpperCase() === wanted);
    return match === undefined ? undefined : this.vars[match];
  }

  snapshot(): Readonly<Record<string, string | undefined>> {
    return this.vars;
  }
}
