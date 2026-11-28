import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { getEvidence } from "../core/queries.server";
import { fieldsChanged } from "../core/payload.server";
import { FIELD_LABELS, formatTime, formatValue, shortGid } from "../core/format";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const evidence = await getEvidence(prisma, session.shop, Number(params.id));
  if (!evidence) throw new Response("Change not found", { status: 404 });
  const body = evidence.change.delivery?.rawBody;
  let pretty = body ?? null;
  try {
    if (body) pretty = JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    /* show raw */
  }
  const fc = body ? fieldsChanged(body) : null;
  const shopifySays = fc ? [...fc.added.map((p) => `added ${p}`), ...fc.updated.map((p) => `updated ${p}`), ...fc.removed.map((p) => `removed ${p}`)] : [];
  return { ...evidence, payload: pretty, shopifySays };
};

export default function Evidence() {
  const { change: c, history, payload, shopifySays } = useLoaderData<typeof loader>();
  const d = c.delivery;
  const run = c.reconcileRun;
  const rows: Array<[string, string]> = d
    ? [
        ["Source", "Events delivery"],
        ["Delivery ID", d.webhookId],
        ["Subscription", d.handle],
        ["Action", d.action ?? "—"],
        ["Triggered at (Shopify)", d.triggeredAt ? formatTime(d.triggeredAt) : "—"],
        ["Received at", formatTime(d.receivedAt)],
        ["Applied at", formatTime(d.processedAt)],
        ["Attempts", String(d.attempts)],
        ["Duplicates dropped", String(d.duplicateCount)],
        ["Status", d.status],
      ]
    : run
      ? [
          ["Source", "Reconcile run"],
          ["Run", `#${run.id}${run.baseline ? " (baseline)" : ""}`],
          ["Window", `${run.windowFrom ? formatTime(run.windowFrom) : "start"} → ${formatTime(run.windowTo)}`],
          ["Items checked", String(run.checked)],
          ["Changes recovered", String(run.recovered)],
          ["Status", run.status],
        ]
      : [["Source", c.source]];

  return (
    <s-page heading={`${FIELD_LABELS[c.field] ?? c.field}: ${c.productTitle ?? "Untitled product"}`}>
      <s-link slot="breadcrumb-actions" href="/app">Changes</s-link>

      <s-section heading="What changed">
        <s-stack gap="small">
          <s-text>
            {c.field === "created"
              ? `Product created as "${c.newValue}".`
              : c.field === "deleted"
                ? `Product "${c.oldValue ?? c.productTitle}" was deleted.`
                : `${formatValue(c.field, c.oldValue)} → ${formatValue(c.field, c.newValue)}`}
          </s-text>
          <s-text color="subdued">
            {shortGid(c.gid)} · observed {formatTime(c.observedAt)}
          </s-text>
        </s-stack>
      </s-section>

      <s-section heading="Evidence">
        <s-table>
          <s-table-body>
            {rows.map(([k, v]) => (
              <s-table-row key={k}>
                <s-table-cell><s-text color="subdued">{k}</s-text></s-table-cell>
                <s-table-cell>{v}</s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
        {run && !d && (
          <s-paragraph>
            <s-text color="subdued">
              Reconcile found this by reading the store directly. No Events delivery gave it to us, so
              either a delivery was missed, failed, or hasn&apos;t arrived yet.
            </s-text>
          </s-paragraph>
        )}
      </s-section>

      {shopifySays.length > 0 && (
        <s-section heading="What Shopify says changed">
          <s-unordered-list>
            {shopifySays.map((line) => (
              <s-list-item key={line}><code>{line}</code></s-list-item>
            ))}
          </s-unordered-list>
          <s-paragraph>
            <s-text color="subdued">
              From the delivery&apos;s <code>fields_changed</code>. The before and after above come from our own stored state.
            </s-text>
          </s-paragraph>
        </s-section>
      )}

      {payload && (
        <s-section heading="Stored payload">
          <s-box padding="base" borderWidth="base" borderRadius="base" background="subdued">
            <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
              <code>{payload}</code>
            </pre>
          </s-box>
          <s-paragraph>
            <s-text color="subdued">
              Events runs your subscription&apos;s query when it delivers, so this is the state at delivery
              time. Fast edits in a row (10 → 12 → 15) may only show the last value.
            </s-text>
          </s-paragraph>
        </s-section>
      )}

      {history.length > 0 && (
        <s-section slot="aside" heading="Other changes to this item">
          <s-unordered-list>
            {history.map((h) => (
              <s-list-item key={h.id}>
                <s-link href={`/app/changes/${h.id}`}>
                  {FIELD_LABELS[h.field] ?? h.field}
                </s-link>{" "}
                <s-text color="subdued">{formatTime(h.observedAt)}</s-text>
              </s-list-item>
            ))}
          </s-unordered-list>
        </s-section>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
