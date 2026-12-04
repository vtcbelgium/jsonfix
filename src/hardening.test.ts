/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import indexHtml from "../index.html?raw";
import repairSource from "./repair.ts?raw";
import { getJsonStats, parseAndRepairJson, repairJsonString } from "./repair";

function parsed(input: string): unknown {
  const result = parseAndRepairJson(input);
  expect(result.valid, result.error).toBe(true);
  return JSON.parse(result.repairedText);
}

function nested(depth: number, leaf: string, wrap: (inner: string) => string): string {
  let value = leaf;
  for (let i = 0; i < depth; i++) value = wrap(value);
  return value;
}

describe("trailing commas", () => {
  it("removes nested trailing commas in objects and arrays", () => {
    expect(parsed("{a: [1, 2,], b: {c: 3, d: [4,],},}")).toEqual({
      a: [1, 2],
      b: { c: 3, d: [4] },
    });
  });

  it("repairs a trailing comma on its own inside empty containers", () => {
    expect(parsed("[,]")).toEqual([]);
    expect(parsed("{,}")).toEqual({});
  });

  it("keeps a comma that sits between values", () => {
    const result = parseAndRepairJson("[1,,2]");
    expect(result.valid).toBe(false);
    expect(result.error).toBeTruthy();
    expect(result.repairedText).toBe("[1,,2]");
  });

  it("repairs a few thousand trailing-comma items without hanging", () => {
    const input = `[${Array.from({ length: 2000 }, (_, i) => `${i},`).join("")}]`;
    const started = Date.now();
    const result = parseAndRepairJson(input);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(result.valid).toBe(true);
    expect(JSON.parse(result.repairedText)).toHaveLength(2000);
  });
});

describe("single quotes", () => {
  it("converts escaped single quotes and embedded double quotes", () => {
    expect(parsed("{'a': 'it\\'s', 'b': 'say \"hi\"'}")).toEqual({
      a: "it's",
      b: 'say "hi"',
    });
  });

  it("preserves Unicode inside single-quoted strings", () => {
    expect(parsed("{'city': '서울', 'wave': '👋'}")).toEqual({
      city: "서울",
      wave: "👋",
    });
  });

  it("finishes a long even run of backslashes and keeps them as data", () => {
    const input = `'${"\\".repeat(4000)}'`;
    const started = Date.now();
    const value = parsed(input);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(value).toBe("\\".repeat(2000));
  });
});

describe("comments", () => {
  it.each([
    ["line comment", '{"a": 1} // comment'],
    ["block comment", '{"a": 1, /* hidden */ "b": 2}'],
    ["hash comment", "{a: 1} # note"],
  ])("rejects a %s instead of deleting it", (_label, input) => {
    const result = parseAndRepairJson(input);
    expect(result.valid).toBe(false);
    expect(result.error).toBeTruthy();
    expect(result.repairedText).toContain(input.includes("#") ? "#" : "/");
  });

  it("keeps comment-like text that is actually string data", () => {
    expect(parsed("{note: 'use // or /* not */ a comment', n: 1,}")).toEqual({
      note: "use // or /* not */ a comment",
      n: 1,
    });
  });
});

describe("unescaped newlines", () => {
  it("rejects a raw newline inside a string", () => {
    const result = parseAndRepairJson('{"a": "hello\nworld"}');
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/control character/i);
    expect(result.repairedText).toContain("\n");
  });

  it("rejects a raw newline inside a single-quoted string", () => {
    const result = parseAndRepairJson("{'a': 'hello\nworld'}");
    expect(result.valid).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("round-trips an escaped newline and allows newlines between tokens", () => {
    expect(parsed('{"a": "hello\\nworld"}')).toEqual({ a: "hello\nworld" });
    expect(parsed("{\n  name: 'JSON',\n  tags: ['a',],\n}")).toEqual({
      name: "JSON",
      tags: ["a"],
    });
  });
});

describe("__proto__ and constructor keys", () => {
  const marker = "jsonfixHardeningProbe";

  it("stores __proto__ as an own property and does not pollute Object.prototype", () => {
    expect(Object.prototype).not.toHaveProperty(marker);

    const result = parseAndRepairJson(
      `{__proto__: {"${marker}": true}, "constructor": {"prototype": {"${marker}": true}}}`,
    );
    expect(result.valid).toBe(true);

    const value = JSON.parse(result.repairedText) as {
      constructor: { prototype: Record<string, boolean> };
    };
    const proto = Object.getOwnPropertyDescriptor(value, "__proto__")?.value as Record<string, boolean>;

    expect(Object.hasOwn(value, "__proto__")).toBe(true);
    expect(proto[marker]).toBe(true);
    expect(value.constructor.prototype[marker]).toBe(true);
    expect((value as Record<string, unknown>)[marker]).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty(marker);
    expect(({} as Record<string, unknown>)[marker]).toBeUndefined();
  });

  it("counts a quoted __proto__ key as data", () => {
    const value = parsed('{"__proto__": {"admin": false}, "ok": 1}') as Record<string, unknown>;
    expect(Object.hasOwn(value, "__proto__")).toBe(true);
    expect(value.ok).toBe(1);
    expect(value.admin).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty("admin");
  });
});

describe("deep nesting", () => {
  it("repairs and measures a 64-level object", () => {
    const depth = 64;
    const input = nested(depth, "0", (inner) => `{k: ${inner},}`);
    const result = parseAndRepairJson(input);
    expect(result.valid).toBe(true);
    const value = JSON.parse(result.repairedText);
    expect(getJsonStats(value, result.repairedText).maxDepth).toBe(depth);
    expect(getJsonStats(value, result.repairedText).keyCount).toBe(depth);
  });

  it("repairs a 100-level array with trailing commas", () => {
    const depth = 100;
    const input = nested(depth, "1", (inner) => `[${inner},]`);
    const value = parsed(input);
    const stats = getJsonStats(value, "[]");
    expect(stats.maxDepth).toBe(depth);
    expect(stats.arrayItemCount).toBe(depth);
  });
});

describe("malformed input recovery", () => {
  it("repairs mixed trailing commas, quotes, bare keys, and Python literals", () => {
    expect(
      parsed("{title: 'Alpha', items: [1, 2,], active: True, missing: None, off: False,};"),
    ).toEqual({
      title: "Alpha",
      items: [1, 2],
      active: true,
      missing: null,
      off: false,
    });
  });

  it("rewrites bare Python literals and leaves the same words inside strings", () => {
    expect(
      parsed(`{label: "True", note: 'False alarm', empty: "None", ok: True, off: False, missing: None,}`),
    ).toEqual({
      label: "True",
      note: "False alarm",
      empty: "None",
      ok: true,
      off: false,
      missing: null,
    });
  });

  it("does not rewrite Python words that are part of a longer token", () => {
    expect(parsed("{TrueValue: 1, isFalse: 2, NoneSuch: 3}")).toEqual({
      TrueValue: 1,
      isFalse: 2,
      NoneSuch: 3,
    });
  });

  it("preserves an escaped apostrophe in a single-quoted Python-looking string", () => {
    expect(parsed("{'msg': 'it\\'s True', flag: True}")).toEqual({
      msg: "it's True",
      flag: true,
    });
  });

  it("strips a leading BOM and a trailing semicolon", () => {
    expect(parsed('\uFEFF{"a": 1,};  \n')).toEqual({ a: 1 });
  });

  it("quotes dollar and underscore keys", () => {
    expect(repairJsonString("{ $id: 1, _x: 2 }")).toBe('{ "$id": 1, "_x": 2 }');
    expect(parsed("{ $id: 1, _x: 2 }")).toEqual({ $id: 1, _x: 2 });
  });

  it("keeps markup as data", () => {
    expect(parsed('{"x": "<script>alert(1)</script>"}')).toEqual({
      x: "<script>alert(1)</script>",
    });
  });

  it.each([
    ["truncated object", "{a: "],
    ["lone comma", ","],
    ["double comma", "{'a': 1,, 'b': [2,],}"],
    ["leading zero", "{a: 01}"],
    ["bare NaN", "{a: NaN}"],
    ["unquoted non-latin key", "{café: 1}"],
    ["empty", ""],
    ["whitespace", " \n\t "],
  ])("fails closed on %s", (_label, input) => {
    const result = parseAndRepairJson(input);
    expect(result.valid).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("treats a missing value as empty", () => {
    expect(parseAndRepairJson(undefined as unknown as string).error).toContain("empty");
    expect(parseAndRepairJson(null as unknown as string).error).toContain("empty");
  });

  it("turns a non-finite magnitude into JSON null without throwing", () => {
    expect(parsed("1e309")).toBeNull();
    expect(parsed("-1e309")).toBeNull();
  });
});

describe("Unicode boundaries", () => {
  it("round-trips emoji, CJK, RTL, and a zero-width joiner as distinct data", () => {
    const input = '{"emoji":"😀","cjk":"修复","rtl":"مرحبا","zw":"a\\u200Bb","combo":"e\\u0301"}';
    expect(parsed(input)).toEqual({
      emoji: "😀",
      cjk: "修复",
      rtl: "مرحبا",
      zw: "a\u200Bb",
      combo: "e\u0301",
    });
  });

  it("measures UTF-8 bytes of a repaired Unicode string", () => {
    const result = parseAndRepairJson('{"s": "é😀"}');
    expect(result.valid).toBe(true);
    const value = JSON.parse(result.repairedText);
    expect(getJsonStats(value, result.repairedText).byteSize).toBe(
      new TextEncoder().encode(result.repairedText).length,
    );
  });
});

describe("repair implementation boundary", () => {
  it("does not evaluate input", () => {
    expect(repairSource).not.toMatch(/\beval\s*\(/);
    expect(repairSource).not.toMatch(/\bnew\s+Function\b/);
    expect(repairSource).not.toMatch(/\binnerHTML\b/);
  });
});

describe("static HTML metadata", () => {
  function metaContent(attribute: "name" | "property", key: string): string {
    const tag = indexHtml.match(new RegExp(`<meta\\s+${attribute}="${key}"\\s+content="([^"]*)"`));
    return tag?.[1] ?? "";
  }

  function decode(value: string): string {
    return value
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">");
  }

  it("sets the document language", () => {
    expect(indexHtml).toMatch(/<html[^>]*\slang="en"/);
  });

  it("has one title that names the tool", () => {
    const titles = [...indexHtml.matchAll(/<title>([^<]*)<\/title>/g)].map((match) => decode(match[1]).trim());
    expect(titles).toHaveLength(1);
    expect(titles[0]).toContain("JSONFix");
    expect(titles[0].length).toBeGreaterThanOrEqual(15);
    expect(titles[0].length).toBeLessThanOrEqual(70);
  });

  it("has charset, viewport, canonical, and a description in the snippet range", () => {
    expect(indexHtml).toMatch(/<meta\s+charset="UTF-8"\s*\/>/);
    expect(indexHtml).toMatch(/<meta\s+name="viewport"\s+content="width=device-width, initial-scale=1.0"\s*\/>/);
    expect(indexHtml).toContain('<link rel="canonical" href="https://jsonfix.othrys.be/" />');
    const description = metaContent("name", "description");
    expect(description.length).toBeGreaterThanOrEqual(50);
    expect(description.length).toBeLessThanOrEqual(160);
    expect(metaContent("property", "og:title")).toContain("JSONFix");
  });

  it("exposes one main landmark, one h1, and labelled dialogs", () => {
    expect(indexHtml.match(/<main\b/g)).toHaveLength(1);
    expect(indexHtml.match(/<h1[ >]/g)).toHaveLength(1);
    const dialogs = indexHtml.match(/<dialog\b[^>]*>/g) ?? [];
    expect(dialogs.length).toBeGreaterThanOrEqual(2);
    for (const dialog of dialogs) {
      const label = dialog.match(/aria-labelledby="([^"]+)"/)?.[1];
      expect(label).toBeTruthy();
      expect(indexHtml).toContain(`id="${label}"`);
    }
  });

  it("makes no forbidden advertising claim (Rule 9)", () => {
    const forbidden = [
      /\bzero ads\b/i,
      /\bnever ads\b/i,
      /\bno ads\b/i,
      /\bad-free\b/i,
      /\bad free\b/i,
      /\bfree forever\b/i,
      /\b(?:without|no|never|zero|free of)\b[^.]{0,80}\b(?:ads?|advertising|advertisements?)\b/i,
    ];
    const hits = forbidden
      .map((pattern) => indexHtml.match(pattern)?.[0])
      .filter((hit): hit is string => Boolean(hit));
    expect(hits).toEqual([]);
  });
});
