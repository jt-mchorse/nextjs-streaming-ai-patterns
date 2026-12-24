/**
 * What the /tool-use card shows for a call's arguments and result (#251).
 *
 * Measured on main in headless Chromium, answering `/api/tool-use` with
 * hand-built SSE bodies:
 *
 *   no-argument tool (partial_json "")  -> args drawn as `null`
 *   args cut off before tool_use_stop   -> args drawn as `null`
 *   tool_result with result null        -> no result section at all
 *
 * The client parsed the accumulated argument text with `null` on any throw
 * (`JSON.parse("")` throws), and used `result !== null` for "has arrived".
 *
 * The first block drives the real client with the same bodies: React's hooks
 * are mocked so `useState` keeps real state (updater functions are applied),
 * the run callback is invoked directly against a stubbed `fetch`, and the
 * client is then rendered with React's server renderer. `ToolCard` uses no
 * hooks. The second block pins the pure functions the client calls; the module
 * is imported inside each test so that a tree without it fails test by test.
 */
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

let state: unknown[] = [];
let slot = 0;
let callbacks: Array<() => Promise<void>> = [];

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const mine = slot++;
      if (mine >= state.length) state[mine] = initial;
      return [
        state[mine],
        (v: unknown) => {
          state[mine] = typeof v === "function" ? (v as (p: unknown) => unknown)(state[mine]) : v;
        },
      ];
    },
    useCallback: (fn: () => Promise<void>) => {
      callbacks.push(fn);
      return fn;
    },
    useRef: (initial: unknown) => ({ current: initial }),
    useEffect: () => {},
  };
});

import { ToolUseClient } from "../components/tool-use-client";

beforeAll(() => {
  // The test transform compiles JSX to a bare `React.createElement`.
  vi.stubGlobal("React", { createElement, Fragment });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal("React", { createElement, Fragment });
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const ev = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const STOP = ev("message_stop", { stop_reason: "end_turn" });

/** One tool call: start, the given `partial_json` chunks, stop. */
const call = (name: string, chunks: string[]) =>
  ev("tool_use_start", { tool_use_id: "A", tool_name: name }) +
  chunks.map((c) => ev("tool_use_delta", { partial_json: c })).join("") +
  ev("tool_use_stop", {});
const result = (value: unknown) => ev("tool_result", { tool_use_id: "A", result: value });

interface Drawn {
  phase: unknown;
  html: string;
  /** Text of the card's arguments `<pre>`, entities decoded. */
  args: string;
  /** Text of the result `<pre>`, or null when the card has no result section. */
  result: string | null;
  /** Whether the "did not parse" marker is drawn. */
  marked: boolean;
}

const decode = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

// ToolUseClient: state slots are 0 phase, 1 timeline, 2 error; `run` is the
// third useCallback.
async function drive(body: string): Promise<Drawn> {
  state = [];
  slot = 0;
  callbacks = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(body, { status: 200 })),
  );
  ToolUseClient();
  await callbacks[2]();
  slot = 0;
  const html = renderToStaticMarkup(ToolUseClient());
  const pres = [...html.matchAll(/<pre[^>]*>([\s\S]*?)<\/pre>/g)].map((m) => decode(m[1]));
  const hasResult = />result<\/div>/.test(html);
  return {
    phase: state[0],
    html,
    args: pres[0],
    result: hasResult ? pres[1] : null,
    marked: html.includes('data-testid="args-unparsed"'),
  };
}

const MARKER = "arguments did not parse as JSON; shown as received";

describe("/tool-use card, driven by SSE bodies (#251)", () => {
  it("a tool called with no arguments shows {} and not null", async () => {
    const d = await drive(call("get_time", [""]) + result("12:00") + STOP);
    expect(d.phase).toBe("done");
    expect(d.args).toBe("{}");
    expect(d.marked).toBe(false);
    expect(d.result).toBe('"12:00"');
  });

  it("a tool call with no tool_use_delta at all shows {} too", async () => {
    const d = await drive(call("get_time", []) + result("12:00") + STOP);
    expect(d.args).toBe("{}");
    expect(d.marked).toBe(false);
  });

  it("arguments that never became valid JSON are shown as received, with a marker", async () => {
    const d = await drive(call("get_weather", ['{"city":', '"Aus']) + STOP);
    expect(d.phase).toBe("done");
    expect(d.args).toBe('{"city":"Aus');
    expect(d.marked).toBe(true);
    expect(d.html).toContain(MARKER);
    expect(d.result).toBeNull();
  });

  it("a null result is shown as null", async () => {
    const d = await drive(call("delete_file", ['{"path":"x"}']) + result(null) + STOP);
    expect(d.phase).toBe("done");
    expect(d.result).toBe("null");
    expect(d.args).toBe('{\n  "path": "x"\n}');
  });

  // Controls: green before and after the fix.
  it("control: the mock's own shape draws parsed args and the result", async () => {
    const d = await drive(call("get_weather", ['{"city":', '"Austin"}']) + result({ ok: true }) + STOP);
    expect(d.phase).toBe("done");
    expect(d.args).toBe('{\n  "city": "Austin"\n}');
    expect(d.result).toBe('{\n  "ok": true\n}');
    expect(d.marked).toBe(false);
    expect(d.html).not.toContain(MARKER);
  });

  it("control: a false result is shown as false", async () => {
    const d = await drive(call("exists", ['{"path":"x"}']) + result(false) + STOP);
    expect(d.result).toBe("false");
  });

  it("control: before tool_result arrives there is no result section", async () => {
    const d = await drive(call("get_weather", ['{"city":"Austin"}']) + STOP);
    expect(d.args).toBe('{\n  "city": "Austin"\n}');
    expect(d.result).toBeNull();
  });

  it("control: args still streaming when the run ends stay raw, without the marker", async () => {
    const d = await drive(
      ev("tool_use_start", { tool_use_id: "A", tool_name: "get_weather" }) +
        ev("tool_use_delta", { partial_json: '{"city":"Aus' }) +
        STOP,
    );
    expect(d.args).toBe('{"city":"Aus');
    expect(d.marked).toBe(false);
  });
});

describe("lib/tool-call-view (#251)", () => {
  const lib = () => import("../lib/tool-call-view");

  it("finishToolArgs: empty text is a call with no arguments", async () => {
    const { finishToolArgs } = await lib();
    expect(finishToolArgs("")).toEqual({ parsed_args: {}, args_unparsed: false });
  });

  it.each([
    ['{"city":"Austin"}', { city: "Austin" }],
    ["{}", {}],
    ["null", null],
    ["[1,2]", [1, 2]],
    [' {"a":1}\n', { a: 1 }],
  ])("finishToolArgs: valid JSON %j parses to itself", async (raw, value) => {
    const { finishToolArgs } = await lib();
    expect(finishToolArgs(raw)).toEqual({ parsed_args: value, args_unparsed: false });
  });

  it.each(['{"city":"Aus', "{", " ", '{"a":1}}', "undefined"])(
    "finishToolArgs: %j is reported as unparsed, not as a value",
    async (raw) => {
      const { finishToolArgs } = await lib();
      expect(finishToolArgs(raw)).toEqual({ parsed_args: null, args_unparsed: true });
    },
  );

  it("toolArgsText: unparsed args are the received text, byte for byte", async () => {
    const { finishToolArgs, toolArgsText } = await lib();
    const raw = '{"city":\n  "Aus';
    const node = { partial_args: raw, args_complete: true, ...finishToolArgs(raw) };
    expect(toolArgsText(node, false)).toBe(raw);
    expect(toolArgsText(node, true)).toBe(raw);
  });

  it("toolArgsText: a parsed JSON null is drawn as null, and is not marked unparsed", async () => {
    const { finishToolArgs, toolArgsText } = await lib();
    const node = { partial_args: "null", args_complete: true, ...finishToolArgs("null") };
    expect(node.args_unparsed).toBe(false);
    expect(toolArgsText(node, true)).toBe("null");
  });

  it("toolArgsText: streaming args carry the caret until the run is terminal", async () => {
    const { toolArgsText, ARGS_CARET } = await lib();
    const node = { partial_args: '{"ci', parsed_args: null, args_complete: false };
    expect(toolArgsText(node, false)).toBe('{"ci' + ARGS_CARET);
    expect(toolArgsText(node, true)).toBe('{"ci');
  });

  it("the marker the card draws is the exported one", async () => {
    const { ARGS_UNPARSED_MARKER } = await lib();
    expect(ARGS_UNPARSED_MARKER).toBe(MARKER);
  });
});
