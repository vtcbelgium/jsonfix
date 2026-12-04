export interface RepairResult {
  valid: boolean;
  repairedText: string;
  originalText: string;
  error?: string;
  line?: number;
  column?: number;
}

export interface JsonStats {
  keyCount: number;
  maxDepth: number;
  arrayItemCount: number;
  byteSize: number;
}

export function repairJsonString(raw: string): string {
  if (!raw || !raw.trim()) return "";

  let s = raw.trim();

  // Strip trailing semicolon if present
  s = s.replace(/;\s*$/, "");

  // Normalize Python literals only outside quotes so string data is left intact
  s = replacePythonLiteralsOutsideStrings(s);

  // Replace single-quoted string values/keys with double-quoted ones
  // Handles strings with escaped single quotes
  s = s.replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, (_m, content) => {
    return '"' + content.replace(/"/g, '\\"').replace(/\\'/g, "'") + '"';
  });

  // Quote unquoted object keys (e.g. { foo: "bar" } -> { "foo": "bar" })
  s = s.replace(/([{,]\s*)([a-zA-Z0-9_$]+)\s*:/g, '$1"$2":');

  // Remove trailing commas before closing braces/brackets
  s = s.replace(/,\s*([}\]])/g, "$1");

  return s;
}

const PYTHON_LITERALS: Record<string, string> = {
  True: "true",
  False: "false",
  None: "null",
};

function pythonLiteralAt(input: string, index: number): string | undefined {
  for (const word of ["True", "False", "None"]) {
    if (!input.startsWith(word, index)) continue;
    const next = input[index + word.length];
    if (next === undefined || !/[A-Za-z0-9_]/.test(next)) return word;
  }
  return undefined;
}

function replacePythonLiteralsOutsideStrings(input: string): string {
  let out = "";
  let i = 0;
  while (i < input.length) {
    const quote = input[i];
    if (quote === '"' || quote === "'") {
      let j = i + 1;
      while (j < input.length) {
        if (input[j] === "\\") {
          j += 2;
          continue;
        }
        if (input[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      out += input.slice(i, j);
      i = j;
      continue;
    }

    const word = pythonLiteralAt(input, i);
    const atBoundary = i === 0 || !/[A-Za-z0-9_]/.test(input[i - 1]);
    if (word && atBoundary) {
      out += PYTHON_LITERALS[word];
      i += word.length;
      continue;
    }

    out += input[i];
    i += 1;
  }
  return out;
}

export function parseAndRepairJson(input: string): RepairResult {
  if (!input || !input.trim()) {
    return {
      valid: false,
      repairedText: "",
      originalText: input,
      error: "Input is empty",
    };
  }

  // First check if already valid
  try {
    const parsed = JSON.parse(input);
    return {
      valid: true,
      repairedText: JSON.stringify(parsed, null, 2),
      originalText: input,
    };
  } catch {
    // Attempt automated repair
    const repaired = repairJsonString(input);
    try {
      const parsed = JSON.parse(repaired);
      return {
        valid: true,
        repairedText: JSON.stringify(parsed, null, 2),
        originalText: input,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        valid: false,
        repairedText: repaired,
        originalText: input,
        error: msg,
      };
    }
  }
}

export function describeResult(result: RepairResult): string {
  if (result.valid) return "JSON is valid or repaired. The output is ready.";
  return `Could not repair JSON: ${result.error || "Unable to repair JSON"}`;
}

// byteSize measures `text`, so pass the output as displayed when it isn't the default pretty-print
export function getJsonStats(
  parsed: unknown,
  text: string = JSON.stringify(parsed, null, 2),
): JsonStats {
  let keyCount = 0;
  let maxDepth = 0;
  let arrayItemCount = 0;

  // Explicit stack: JSON.parse accepts nesting deeper than recursion could walk
  const pending: Array<{ value: unknown; depth: number }> = [{ value: parsed, depth: 0 }];

  while (pending.length > 0) {
    const { value, depth } = pending.pop()!;
    if (typeof value !== "object" || value === null) continue;

    maxDepth = Math.max(maxDepth, depth + 1);
    const children = Array.isArray(value) ? value : Object.values(value);
    if (Array.isArray(value)) {
      arrayItemCount += children.length;
    } else {
      keyCount += children.length;
    }
    for (const child of children) {
      pending.push({ value: child, depth: depth + 1 });
    }
  }

  return {
    keyCount,
    maxDepth,
    arrayItemCount,
    byteSize: new TextEncoder().encode(text).length,
  };
}
