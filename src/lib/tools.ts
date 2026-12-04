import { api } from "./api";
import type { Source } from "./db";

export interface ToolDef {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export const WEB_TOOLS: ToolDef[] = [
  {
    type: "function",
    function: {
      name: "web_search",
      description: "Search the web (DuckDuckGo). Use for current events, facts you are unsure of, prices, news, docs. Returns titles, URLs and snippets.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "Search query" } },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "fetch_url",
      description: "Open a web page and return its readable text. Use after web_search to read a promising result in detail.",
      parameters: {
        type: "object",
        properties: { url: { type: "string", description: "Full http(s) URL" } },
        required: ["url"],
      },
    },
  },
];

export const BASIC_TOOLS: ToolDef[] = [
  {
    type: "function",
    function: {
      name: "calculator",
      description: "Evaluate a math expression exactly (e.g. '17.5*3/(2+1)', 'sqrt(2)', '2^10'). Use for any arithmetic.",
      parameters: {
        type: "object",
        properties: { expression: { type: "string" } },
        required: ["expression"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "current_time",
      description: "Get the current local date and time.",
      parameters: { type: "object", properties: {} },
    },
  },
];

function calc(expr: string): string {
  const cleaned = expr.replace(/\^/g, "**").replace(/×/g, "*").replace(/÷/g, "/");
  if (!/^[\d\s+\-*/().,%a-zA-Z_*]*$/.test(cleaned)) throw new Error("invalid characters");
  const names = cleaned.match(/[a-zA-Z_]+/g) ?? [];
  const allowed = new Set(Object.getOwnPropertyNames(Math).concat(["pi", "e"]));
  for (const n of names) if (!allowed.has(n)) throw new Error(`unknown name ${n}`);
  const body = cleaned.replace(/\bpi\b/g, "PI").replace(/\be\b/g, "E");
  // eslint-disable-next-line no-new-func
  const fn = new Function("Math", `with (Math) { return (${body}); }`);
  const v = fn(Math);
  return String(v);
}

export async function runTool(name: string, argsJson: string, sources: Source[], maxResults: number): Promise<string> {
  let args: Record<string, string> = {};
  try {
    args = argsJson ? JSON.parse(argsJson) : {};
  } catch {
    return `Error: arguments are not valid JSON: ${argsJson}`;
  }
  switch (name) {
    case "web_search": {
      const res = await api.webSearch(args.query ?? "", maxResults);
      if (!res.length) return "No results.";
      return res
        .map((r) => {
          const n = sources.length + 1;
          sources.push({ n, title: r.title, url: r.url, snippet: r.snippet });
          return `[${n}] ${r.title}\n${r.url}\n${r.snippet}`;
        })
        .join("\n\n");
    }
    case "fetch_url": {
      const p = await api.fetchPage(args.url ?? "", 10000);
      let n = sources.find((s) => s.url === p.url)?.n;
      if (!n) {
        n = sources.length + 1;
        sources.push({ n, title: p.title || p.url, url: p.url, snippet: p.text.slice(0, 200) });
      }
      return `[${n}] ${p.title}\n${p.url}\n\n${p.text}`;
    }
    case "calculator":
      return calc(args.expression ?? "");
    case "current_time":
      return new Date().toString();
    default:
      return `Unknown tool ${name}`;
  }
}
