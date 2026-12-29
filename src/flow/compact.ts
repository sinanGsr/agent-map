// The facts of all files stay in memory between scans. Cut out of a file with a regex, even a short string can keep
// the whole text of that file alive, and "context" or "return" would be stored once per function.

/** Replaces every string in plain data by one shared copy that holds on to nothing else. */
export class StringPool {
  private readonly known = new Map<string, string>();

  compact<T>(value: T): T {
    return this.walk(value) as T;
  }

  private walk(value: unknown): unknown {
    if (typeof value === 'string') return this.share(value);
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) value[i] = this.walk(value[i]);
    } else if (typeof value === 'object' && value !== null) {
      const o = value as Record<string, unknown>;
      for (const k of Object.keys(o)) o[k] = this.walk(o[k]);
    }
    return value;
  }

  private share(s: string): string {
    let own = this.known.get(s);
    if (own === undefined) {
      own = s.length < 13 ? s : (JSON.parse(JSON.stringify(s)) as string); // shorter ones are always copies (V8)
      this.known.set(own, own);
    }
    return own;
  }

  /** Strings of files that are gone stay here, so start over when there is a reason to. */
  clear(): void {
    this.known.clear();
  }
}
