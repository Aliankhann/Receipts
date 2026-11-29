import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { adminController } from "../container.server";
import { FIELD_LABELS, cap, formatTimeExact as formatTime, shortGid } from "../ui/format";
import { variantLabel } from "../ui/present";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const page = await adminController.evidencePage(session.shop, params.id);
  if (!page) throw new Response("Change not found", { status: 404 });
  return page;
};

export default function Evidence() {
  const { change: c, view, history, payload, shopifySays } = useLoaderData<typeof loader>();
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
        ["Status", cap(d.status)],
      ]
    : run
      ? [
          ["Source", "Reconcile run"],
          ["Run", `#${run.id}${run.baseline ? " (baseline)" : ""}`],
          ["Window", `${run.windowFrom ? formatTime(run.windowFrom) : "start"} → ${formatTime(run.windowTo)}`],
          ["Items checked", String(run.checked)],
          ["Changes recovered", String(run.recovered)],
          ["Status", cap(run.status)],
        ]
      : [["Source", c.source]];

  return (
    <s-page heading={`${view.label}: ${c.productTitle ?? "Untitled product"}`}>
      <s-link slot="breadcrumb-actions" href="/app">Changes</s-link>

      <s-section heading="What changed">
        <s-stack gap="small">
          <s-text>
            {c.field === "created"
              ? `Product created as "${c.newValue}".`
              : c.field === "deleted"
                ? `Product "${c.oldValue ?? c.productTitle}" was deleted.`
                : view.label === "Variant added"
                  ? `A new variant was added at ${view.after}.`
                  : `${view.before} → ${view.after}`}
          </s-text>
          {variantLabel(c) && <s-text color="subdued">Variant: {variantLabel(c)}</s-text>}
          <s-text color="subdued">
            {shortGid(c.gid)} · observed {formatTime(c.observedAt)}
          </s-text>
          {c.field === "tags" && (
            <s-text color="subdued">
              Full lists: {c.oldValue || "(no tags)"} → {c.newValue || "(no tags)"}
            </s-text>
          )}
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
            <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-all", maxHeight: 400, overflow: "auto" }}>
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
