import { OptimisticRollbackClient } from "@/components/optimistic-rollback-client";
import { SourcePane } from "@/components/source-pane";
import { OPTIMISTIC_RESPONSE_DELAY_MS } from "@/lib/optimistic-pacing";

export const dynamic = "force-dynamic";

/**
 * /optimistic-rollback — React 19 useOptimistic + deterministic decision
 * oracle on the server. The demo lets a visitor reproducibly trigger both
 * the commit and the rollback paths; the source pane shows the actual
 * client + server + decision code read at request time (D-004).
 */
export default function OptimisticRollbackPage() {
  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          Optimistic updates with rollback
        </h1>
        <p className="max-w-2xl text-sm text-[var(--muted)]">
          React 19&apos;s <code>useOptimistic</code> renders the assumed next
          state immediately; the server route returns a decision from a
          deterministic oracle standing in for a model, after a fixed{" "}
          {OPTIMISTIC_RESPONSE_DELAY_MS} ms wait standing in for the model
          call; the optimistic overlay drops when the transition resolves.
          On a rollback the overlay reverts naturally — the demo adds a
          one-second border flash + a rendered reason so the rollback is
          observable, not silent.
        </p>
        {/* `/api/optimistic` calls no model: `decide()` hashes (id, click
            count), and its refusal reasons are canned strings. The header used
            to say "the LLM's real decision" and showed no mode, so with a key
            set nothing told a visitor the "model" reasons were not a model's
            (#171). Same line as the other mock-only pages (#169). */}
        <p className="text-xs text-[var(--muted)]">
          Mode: <code data-stream-mode="mock">mock</code> · this pattern&apos;s
          decisions and refusal reasons are canned whether or not{" "}
          <code>ANTHROPIC_API_KEY</code> is set
        </p>
        <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--panel)] px-3 py-1 text-xs text-[var(--muted)]">
          <span className="inline-flex h-2 w-2 rounded-full bg-[var(--accent)]" />
          <span>deterministic oracle — first click succeeds, then 50/50; both branches reproducible</span>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-8 md:grid-cols-2">
        <section>
          <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-[var(--muted)]">
            Live demo
          </h2>
          <OptimisticRollbackClient />
        </section>
        <section>
          <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-[var(--muted)]">
            Source
          </h2>
          <SourcePane
            files={[
              {
                label: "Client — useOptimistic + commit/rollback dispatch",
                path: "components/optimistic-rollback-client.tsx",
                lang: "tsx",
              },
              {
                label: "Server route — POST → deterministic Decision JSON",
                path: "app/api/optimistic/route.ts",
                lang: "typescript",
              },
              {
                label: "Decision oracle — deterministic 50/50, first click biased to success",
                path: "lib/optimistic-decision.ts",
                lang: "typescript",
              },
              {
                label: "Response delay — fixed wait before the route answers",
                path: "lib/optimistic-pacing.ts",
                lang: "typescript",
              },
            ]}
          />
        </section>
      </div>
    </div>
  );
}
