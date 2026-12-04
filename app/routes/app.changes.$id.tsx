import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { adminController } from "../container.server";
import { FIELD_LABELS, cap, formatTimeExact as formatTime, shortGid, sourceLabel, statusLabel } from "../ui/format";
import { variantLabel } from "../ui/present";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const page = await adminController.evidencePage(session.shop, params.id);
  if (!page) throw new Response("Change not found", { status: 404 });
  return page;
};

// Headings that already read as a sentence. Every other field gets "<field> changed".
const NAMED_HEADINGS = ["Product created", "Product deleted", "Variant added"];

export default function Evidence() {
  const { change: c, view, history, payload, shopifySays } = useLoaderData<typeof loader>();
  const d = c.delivery;
  const run = c.reconcileRun;
  const variant = variantLabel(c);
  const heading = NAMED_HEADINGS.includes(view.label) ? view.label : `${view.label} changed`;
  const sent = d ? d.duplicateCount + 1 : 0;

  // Technical fields. Labels are kept as they were so the evidence reads the same for anyone checking it.
  const rows: Array<[string, string]> = [
    ["Shopify ID", shortGid(c.gid)],
    ["Noticed", formatTime(c.observedAt)],
  ];
  if (d) {
    rows.push(
      ["Source", sourceLabel(c.source)],
      ["Delivery ID", d.webhookId],
      ["Subscription", d.handle],
      ["Action", d.action ?? "—"],
      ["Triggered at (Shopify)", d.triggeredAt ? formatTime(d.triggeredAt) : "—"],
      ["Received at", formatTime(d.receivedAt)],
      ["Applied at", formatTime(d.processedAt)],
      ["Attempts", String(d.attempts)],
      ["Duplicates dropped", String(d.duplicateCount)],
      ["Status", statusLabel(d.status)],
    );
  } else if (run) {
    rows.push(
      ["Source", sourceLabel(c.source)],
      ["Run", `#${run.id}${run.baseline ? " (baseline)" : ""}`],
      ["Window", `${run.windowFrom ? formatTime(run.windowFrom) : "start"} → ${formatTime(run.windowTo)}`],
      ["Items checked", String(run.checked)],
      ["Changes recovered", String(run.recovered)],
      ["Status", cap(run.status)],
    );
  } else {
    rows.push(["Source", sourceLabel(c.source)]);
  }

  return (
    <s-page heading={`${heading}: ${c.productTitle ?? "Untitled product"}${variant ? ` · ${variant}` : ""}`}>
      <s-link slot="breadcrumb-actions" href="/app">Changes</s-link>

      <s-section heading="What changed">
        <s-stack gap="small">
          {c.field === "created" ? (
            <s-text>Product created as &quot;{c.newValue}&quot;.</s-text>
          ) : c.field === "deleted" ? (
            <s-text>Product &quot;{c.oldValue ?? c.productTitle}&quot; was deleted.</s-text>
          ) : view.label === "Variant added" ? (
            <s-text>A new variant was added at {view.after}.</s-text>
          ) : (
            <>
              <s-text>Before: {view.before}</s-text>
              <s-text>After: {view.after}</s-text>
            </>
          )}
          <s-text color="subdued">Noticed {formatTime(c.observedAt)}</s-text>
        </s-stack>
      </s-section>

      <s-section heading="How we know">
        <s-stack gap="small">
          {d && <s-text>Shopify told us about this change at {formatTime(d.triggeredAt ?? d.receivedAt)}.</s-text>}
          {d && d.duplicateCount > 0 && (
            <s-text color="subdued">
              Shopify sent this update {sent} {sent === 1 ? "time" : "times"}; we kept one.
            </s-text>
          )}
          {run && !d && c.field === "deleted" && (
            <s-text>
              Found during a store check at {formatTime(run.windowTo)}. Shopify didn&apos;t send us a delete update
              (for example, if the app was offline). When we compared your store&apos;s product list with our records, this
              product wasn&apos;t there, and a direct look-up confirmed it&apos;s gone.
            </s-text>
          )}
          {run && !d && c.field !== "deleted" && (
            <s-text>
              Found during a store check at {formatTime(run.windowTo)}. Shopify didn&apos;t send us an update for this
              change (for example, if the app was offline), so when we checked your store we saw it no longer matched
              our records and logged it.
            </s-text>
          )}
        </s-stack>
      </s-section>

      <s-section>
        <details>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>Technical details</summary>
          <div style={{ marginTop: 12 }}>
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
                  The store check read the store directly. No live update gave us this change, so either an update was
                  missed, failed, or hasn&apos;t arrived yet.
                </s-text>
              </s-paragraph>
            )}

            {shopifySays.length > 0 && (
              <>
                <s-heading>What Shopify says changed</s-heading>
                <s-unordered-list>
                  {shopifySays.map((line) => (
                    <s-list-item key={line}><code>{line}</code></s-list-item>
                  ))}
                </s-unordered-list>
                <s-paragraph>
                  <s-text color="subdued">
                    From the update&apos;s <code>fields_changed</code>. Before and After above come from our own stored records.
                  </s-text>
                </s-paragraph>
              </>
            )}

            {payload && (
              <>
                <s-heading>Stored payload</s-heading>
                <s-box padding="base" borderWidth="base" borderRadius="base" background="subdued">
                  <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-all", maxHeight: 400, overflow: "auto" }}>
                    <code>{payload}</code>
                  </pre>
                </s-box>
                <s-paragraph>
                  <s-text color="subdued">
                    Shopify runs the subscription&apos;s query when it sends the update, so this is the product&apos;s state at
                    that moment. Quick edits in a row (10 → 12 → 15) may only show the last value.
                  </s-text>
                </s-paragraph>
              </>
            )}
          </div>
        </details>
      </s-section>

      {history.length > 0 && (
        <s-section slot="aside" heading="More changes to this product">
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
