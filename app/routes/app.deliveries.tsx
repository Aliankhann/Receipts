import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useSearchParams } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { adminController } from "../container.server";
import { DELIVERY_STATUSES, STATUS_TONE, SUBSCRIPTION_NAMES, formatTime, plainReason, statusLabel } from "../ui/format";

const MONO = { fontSize: 12 };
const NOWRAP = { whiteSpace: "nowrap" } as const;

// Every Shopify update we received, including the ones that never became a change row:
// skipped (older than what we held) and couldn't process (with the reason).
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  return adminController.deliveriesPage(session.shop, new URL(request.url));
};

const EXPLAIN: Record<string, string> = {
  applied: "Recorded: we saved this update. Its changes (if any) are in the log.",
  stale: "Skipped (older): we already had a newer version of this product, or the product was deleted.",
  failed: "Couldn't process: we couldn't read this update. The store check covers it.",
  pending: "Waiting: we'll process this update shortly.",
};

const EMPTY_HEADING: Record<string, string> = {
  applied: "No recorded updates",
  stale: "No skipped updates",
  failed: "Nothing couldn't be processed",
  pending: "Nothing is waiting",
};

export default function Deliveries() {
  const { deliveries, status } = useLoaderData<typeof loader>();
  const statuses = DELIVERY_STATUSES;
  const [params] = useSearchParams();
  const href = (s: string | null) => {
    const p = new URLSearchParams(params);
    if (s) p.set("status", s);
    else p.delete("status");
    const qs = p.toString();
    return qs ? `/app/deliveries?${qs}` : "/app/deliveries";
  };

  return (
    <s-page heading="Updates from Shopify">
      <s-link slot="breadcrumb-actions" href="/app">Changes</s-link>
      <s-section padding="none">
        <s-box padding="base">
          <s-stack direction="inline" gap="small" alignItems="center">
            <s-text color="subdued">Status:</s-text>
            <s-link href={href(null)}>{status ? "All" : <strong>All</strong>}</s-link>
            {statuses.map((s) => (
              <s-link key={s} href={href(s)}>
                {status === s ? <strong>{statusLabel(s)}</strong> : statusLabel(s)}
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
              <s-heading>{status ? (EMPTY_HEADING[status] ?? "No updates") : "No updates yet"}</s-heading>
              <s-text color="subdued">
                {status ? "Nothing in this state. That's usually good news." : "Edit a product in Shopify admin and the update appears here."}
              </s-text>
            </s-stack>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Type</s-table-header>
              <s-table-header>Status</s-table-header>
              <s-table-header>Received</s-table-header>
              <s-table-header>Attempts</s-table-header>
              <s-table-header>Repeats ignored</s-table-header>
              <s-table-header>Changes</s-table-header>
              <s-table-header>Note</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {deliveries.map((d) => {
                const reason = plainReason(d.lastError);
                return (
                  <s-table-row key={d.id}>
                    <s-table-cell>
                      <s-stack gap="small-300">
                        <s-text>{SUBSCRIPTION_NAMES[d.handle] ?? "Other update"}</s-text>
                        <details>
                          <summary style={{ cursor: "pointer" }}><s-text color="subdued">Technical details</s-text></summary>
                          <s-text color="subdued"><code style={MONO}>{d.handle}</code></s-text>
                          <s-text color="subdued"><code style={MONO}>{d.webhookId}</code></s-text>
                        </details>
                      </s-stack>
                    </s-table-cell>
                    <s-table-cell><s-badge tone={STATUS_TONE[d.status] ?? "info"}>{statusLabel(d.status)}</s-badge></s-table-cell>
                    <s-table-cell><span style={NOWRAP}>{formatTime(d.receivedAt)}</span></s-table-cell>
                    <s-table-cell>{d.attempts}</s-table-cell>
                    <s-table-cell>{d.duplicateCount}</s-table-cell>
                    <s-table-cell>{d.changeCount}</s-table-cell>
                    <s-table-cell>
                      {reason ? (
                        <span title={d.lastError ?? undefined}><s-text color="subdued">{reason}</s-text></span>
                      ) : (
                        "—"
                      )}
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
