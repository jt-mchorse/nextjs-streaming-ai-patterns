import { NextRequest } from "next/server";

import { decide, type Decision } from "@/lib/optimistic-decision";
import { waitBeforeAnswering } from "@/lib/optimistic-pacing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RequestBody {
  id?: unknown;
  click_count?: unknown;
  current_name?: unknown;
}

/**
 * POST /api/optimistic
 *
 * Body: `{ id: string, click_count: number, current_name?: string }` —
 * the item the user clicked "improve" on, how many times they've clicked
 * it, and optionally the name it shows now, which a success never returns
 * (#154).
 *
 * Returns the deterministic `decide()` Decision as JSON:
 *
 *   200  { ok: true,  improved_name: string }     — commit the optimistic update
 *   200  { ok: false, reason: string }            — roll back with the reason
 *   400  { ok: false, reason: "bad request: ..." }
 *
 * The 50/50 split is purposely *deterministic* per (id, click_count) so
 * tests can exercise both branches by construction (D-010, mirroring
 * D-003 / D-008's "deterministic demo, real source visible" posture).
 *
 * The first click on each id always succeeds — a casual visitor sees
 * the happy path first. A rollback can come from click 2 on, but click 2
 * rolls back on only 2 of the 5 demo items (`untitled-2.txt`,
 * `untitled-4.txt`); the other three commit again and roll back first on
 * click 3. This said every item rolls back on click 2 until #175.
 *
 * A valid request is answered after `OPTIMISTIC_RESPONSE_DELAY_MS`
 * (`lib/optimistic-pacing.ts`), a fixed wait standing in for the model call,
 * so the optimistic state stays on screen long enough to be seen (#250). A
 * 400 is not delayed. The wait ends early if the client goes away (D-007).
 */
export async function POST(req: NextRequest): Promise<Response> {
  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    return jsonResponse(
      400,
      { ok: false, reason: "bad request: body was not valid JSON" },
    );
  }
  // Valid JSON is not necessarily an object (#140). `null` was the one value
  // whose property access throws, so `body.id` below raised a TypeError and
  // Next.js answered 500; a string, number, boolean or array reached the `id`
  // check only by accident (`"x".id` is undefined) and was refused for the
  // wrong reason.
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return jsonResponse(400, {
      ok: false,
      reason: "bad request: body must be a JSON object",
    });
  }
  const body = parsed as RequestBody;

  if (typeof body.id !== "string" || body.id.length === 0) {
    return jsonResponse(
      400,
      { ok: false, reason: "bad request: `id` must be a non-empty string" },
    );
  }
  if (
    typeof body.click_count !== "number" ||
    !Number.isInteger(body.click_count) ||
    body.click_count < 1
  ) {
    return jsonResponse(400, {
      ok: false,
      reason: "bad request: `click_count` must be a positive integer",
    });
  }

  if (body.current_name !== undefined && typeof body.current_name !== "string") {
    return jsonResponse(400, {
      ok: false,
      reason: "bad request: `current_name` must be a string when given",
    });
  }

  const decision = decide({
    id: body.id,
    click_count: body.click_count,
    ...(body.current_name !== undefined ? { current_name: body.current_name } : {}),
  });
  // Only a request that validated reaches this line, so no 400 waits. The
  // answer is already computed: the wait changes when it is sent, not what it
  // is (D-010). On an abort the wait resolves early and the reply below goes
  // to nobody.
  await waitBeforeAnswering(req.signal);
  return jsonResponse(200, decision);
}

function jsonResponse(status: number, body: Decision): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
