// What the /tool-use tool card stores and draws for a call's arguments and
// result (#251).
//
// The client used to do this inline: `JSON.parse` of the accumulated argument
// text with `null` on any throw, and `result !== null` for "has the result
// arrived". So a tool called with no arguments showed `null` (the text is ""
// and `JSON.parse("")` throws), arguments that never became valid JSON showed
// `null` (a value nobody sent), and a tool whose result is JSON `null` showed
// no result at all. Inline logic in a client component can't be reached from
// the node/vitest suite, so -- as with `plural.ts` and `recovery-phase.ts` --
// it lives here as pure functions.

/** Shown above arguments that are drawn as received because they did not parse. */
export const ARGS_UNPARSED_MARKER = "arguments did not parse as JSON; shown as received";

/** The streaming caret drawn after arguments that are still arriving. */
export const ARGS_CARET = "▍";

export interface FinishedToolArgs {
  /** The parsed arguments; `null` when `args_unparsed` (and then never drawn). */
  parsed_args: unknown;
  /** True when the accumulated text was not valid JSON. */
  args_unparsed: boolean;
}

/**
 * Settle a tool call's arguments when `tool_use_stop` arrives.
 *
 * `raw` is every `tool_use_delta.partial_json` chunk concatenated. An empty
 * string is a call with no arguments: Anthropic streams that as a single
 * delta with `partial_json: ""`, and the SDK leaves the input as `{}` for it.
 * Anything else that does not parse is reported as unparsed, so the card can
 * show the text that was received rather than a value that was not.
 */
export function finishToolArgs(raw: string): FinishedToolArgs {
  if (raw === "") return { parsed_args: {}, args_unparsed: false };
  try {
    return { parsed_args: JSON.parse(raw) as unknown, args_unparsed: false };
  } catch {
    return { parsed_args: null, args_unparsed: true };
  }
}

/** The fields of a tool-call timeline node that decide the arguments text. */
export interface ToolArgsState {
  partial_args: string;
  parsed_args: unknown;
  args_complete: boolean;
  args_unparsed?: boolean;
}

/**
 * The text of the card's arguments block. While the arguments stream in it is
 * the raw text plus a caret (no caret once the run is `terminal`, #205); once
 * complete it is the parsed value pretty-printed, or the raw text unchanged
 * when it did not parse.
 */
export function toolArgsText(node: ToolArgsState, terminal: boolean): string {
  if (!node.args_complete) return node.partial_args + (terminal ? "" : ARGS_CARET);
  if (node.args_unparsed) return node.partial_args;
  return JSON.stringify(node.parsed_args, null, 2);
}
