import { describe, expect, it } from 'vitest';
import { Highlighter, languageOf, tokenize, type Open } from '../webview/flow/highlight';

/** The coloured parts of a text: "keyword:const". */
function parts(name: string, text: string): string[] {
  const lines = text.split('\n');
  const code = new Highlighter(lines, name);
  return lines.flatMap((_, i) => code.tokens(i)).filter((t) => t.kind !== 'plain').map((t) => `${t.kind}:${t.text}`);
}

describe('highlight', () => {
  it('colours the usual things', () => {
    expect(parts('a.ts', "const n = 12; // it's")).toEqual(['keyword:const', 'number:12', "comment:// it's"]);
    expect(parts('a.py', 'def f(x):  # "no"\n  return None')).toEqual(['keyword:def', 'comment:# "no"', 'keyword:return', 'keyword:None']);
    expect(parts('a.sql', "select 'a--b' from t -- c")).toEqual(['keyword:select', "string:'a--b'", 'keyword:from', 'comment:-- c']);
    expect(parts('a.json', '{ "a": [1.5, true] }')).toEqual(['string:"a"', 'number:1.5', 'keyword:true']);
    expect(parts('a.css', 'a { color: #fff; width: 10px } /* x */')).toEqual(['number:#fff', 'number:10px', 'comment:/* x */']);
    expect(parts('a.yaml', "name: don't # x\nport: 80")).toEqual(['keyword:name', 'comment:# x', 'keyword:port', 'number:80']);
    expect(parts('a.unknown', 'const "x" // y')).toEqual([]);
  });

  it('carries open comments and strings over lines', () => {
    expect(parts('a.go', 'x /* a\nif b\n*/ if')).toEqual(['comment:/* a', 'comment:if b', 'comment:*/', 'keyword:if']);
    expect(parts('a.kt', '/* a /* b */ if\n*/ if')).toEqual(['comment:/* a /* b */ if', 'comment:*/', 'keyword:if']);
    expect(parts('a.py', '"""\nif "x"\n""" if')).toEqual(['string:"""', 'string:if "x"', 'string:"""', 'keyword:if']);
  });

  it('knows code inside strings, also with quotes of its own', () => {
    expect(parts('a.js', '`a ${b ? `x` : {c: 1}.c} d` + 2')).toEqual(['string:`a ${', 'string:`x`', 'number:1', 'string:} d`', 'number:2']);
    expect(parts('a.dart', "'Hi ${m['a']} you' if")).toEqual(["string:'Hi ${", "string:'a'", "string:} you'", 'keyword:if']);
    expect(parts('a.swift', '"n \\(f(1)) m" if')).toEqual(['string:"n \\(', 'number:1', 'string:) m"', 'keyword:if']);
  });

  it('does not let a stray quote colour the rest of the file', () => {
    expect(parts('a.tsx', "<p>don't</p>\nconst x")).toContain('keyword:const');
    expect(parts('a.dart', "'open ${a\nconst x")).toContain('keyword:const');
    expect(parts('a.js', 'a.replace(/[`/*"]/g, 1)\nconst x')).toEqual(['string:/[`/*"]/g', 'number:1', 'keyword:const']);
    expect(parts('a.js', 'x = a / b / 2; return /`/')).toEqual(['number:2', 'keyword:return', 'string:/`/']);
    expect(parts('a.tsx', '<b></b><i></i>')).toEqual([]);
  });

  it('reads the code of a page', () => {
    expect(parts('a.vue', '<div class="a\nb">if</div>\n<script setup>\nconst a = 1 < 2\n</script>\nif')).toEqual([
      'keyword:<div', 'string:"a', 'string:b"', 'keyword:>', 'keyword:</div>', 'keyword:<script', 'keyword:>', 'keyword:const', 'number:1', 'number:2', 'keyword:</script>',
    ]);
  });

  it('never loses or changes a character', () => {
    const bits = ['`', '${', '}', '{', "'", '"', '"""', '/*', '*/', '//', '#', '--', '<!--', '-->', '<a', '>', '</script', '<script', '\\', '\\(', ')', '(', '/', '[', 'if', ' ', '12', 'é', '😀', '\t', '@', '\r', 'x: '];
    let seed = 1;
    const roll = (n: number) => Math.floor(((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * n);
    for (const name of ['a.ts', 'a.dart', 'a.py', 'a.go', 'a.java', 'a.kt', 'a.swift', 'a.php', 'a.sql', 'a.json', 'a.css', 'a.html', 'a.yaml', 'a.prisma', 'a']) {
      let open: Open | null = null;
      for (let n = 0; n < 400; n++) {
        const line = Array.from({ length: roll(14) }, () => bits[roll(bits.length)]).join('');
        const result = tokenize(line, languageOf(name), open);
        expect(result.tokens.map((t) => t.text).join('')).toBe(line);
        open = n % 40 ? result.open : null;
      }
    }
  });

  it('takes linear time', () => {
    for (const piece of ['a/b;', '/[', '`${', '/*', "'", '{', '((', 'x '])
      for (const name of ['a.js', 'a.kt', 'a.html']) {
        const line = piece.repeat(400_000 / piece.length);
        const start = performance.now();
        const { tokens } = tokenize(line, languageOf(name), null);
        expect(performance.now() - start, `${name} ${piece}`).toBeLessThan(1500);
        expect(tokens.reduce((sum, t) => sum + t.text.length, 0)).toBe(line.length);
      }
  });
});
