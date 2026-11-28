import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useSearchParams } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { DELIVERY_STATUSES, listDeliveries } from "../core/queries.server";
import { STATUS_TONE, formatTime } from "../core/format";

// Every Events delivery, including the ones that never became a change row:
// stale (older than what we held) and failed (with the reason).
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const status = new URL(request.url).searchParams.get("status");
  const deliveries = await listDeliveries(prisma, session.shop, { status });
  return { deliveries, statuses: DELIVERY_STATUSES, status };
};

const EXPLAIN: Record<string, string> = {
  applied: "Applied. Its changes (if any) are in the log.",
  stale: "Skipped: older than the state we already had, or about a deleted product.",
  failed: "Couldn't be applied. Reconcile reads the store directly and covers it.",
  pending: "Waiting for the worker.",
};

export default function Deliveries() {
  const { deliveries, statuses, status } = useLoaderData<typeof loader>();
  const [params] = useSearchParams();
  const href = (s: string | null) => {
    const p = new URLSearchParams(params);
    if (s) p.set("status", s);
    else p.delete("status");
    const qs = p.toString();
    return qs ? `/app/deliveries?${qs}` : "/app/deliveries";
  };

  return (
    <s-page heading="Deliveries">
      <s-link slot="breadcrumb-actions" href="/app">Changes</s-link>
      <s-section padding="none">
        <s-box padding="base">
          <s-stack direction="inline" gap="small" alignItems="center">
            <s-text color="subdued">Status:</s-text>
            <s-link href={href(null)}>{status ? "All" : <strong>All</strong>}</s-link>
            {statuses.map((s) => (
              <s-link key={s} href={href(s)}>
                {status === s ? <strong>{cap(s)}</strong> : cap(s)}
              </s-link>
            ))}
          </s-stack>
          {status && EXPLAIN[status] && (
            <s-paragraph><s-text color="subdued">{EXPLAIN[status]}</s-text></s-paragraph>
          )}
        </s-box>
        {deliveries.length === 0 ? (
          <s-box padding="large">
            <s-stack gap="small" alignItems="center">
              <s-heading>{status ? `No ${status} deliveries` : "No deliveries yet"}</s-heading>
              <s-text color="subdued">
                {status ? "Nothing in this state. That's usually good news." : "Edit a product in Shopify admin and its delivery appears here."}
              </s-text>
            </s-stack>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Subscription</s-table-header>
              <s-table-header>Status</s-table-header>
              <s-table-header>Received</s-table-header>
              <s-table-header>Attempts</s-table-header>
              <s-table-header>Duplicates</s-table-header>
              <s-table-header>Changes</s-table-header>
              <s-table-header>Reason</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {deliveries.map((d) => (
                <s-table-row key={d.id}>
                  <s-table-cell>
                    <s-stack gap="small-300">
                      <s-text>{d.handle}</s-text>
                      <s-text color="subdued"><code>{d.webhookId}</code></s-text>
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell><s-badge tone={STATUS_TONE[d.status] ?? "info"}>{cap(d.status)}</s-badge></s-table-cell>
                  <s-table-cell>{formatTime(d.receivedAt)}</s-table-cell>
                  <s-table-cell>{d.attempts}</s-table-cell>
                  <s-table-cell>{d.duplicateCount}</s-table-cell>
                  <s-table-cell>{d._count.changes}</s-table-cell>
                  <s-table-cell>{d.lastError ? <s-text color="subdued">{d.lastError}</s-text> : "—"}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
