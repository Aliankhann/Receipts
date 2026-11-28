import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useNavigation, useSearchParams } from "react-router";
import { useEffect } from "react";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { getHealth, pageChanges } from "../core/queries.server";
import { reconcile } from "../core/reconcile.server";
import { graphqlFromAdmin } from "../core/admin.server";
import { FIELD_FILTERS, FIELD_LABELS, SOURCE_FILTERS, adminProductUrl, formatTime, formatValue } from "../core/format";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const field = url.searchParams.get("field");
  const source = url.searchParams.get("source");
  const before = Number(url.searchParams.get("before")) || null;
  const [health, page] = await Promise.all([
    getHealth(prisma, session.shop),
    pageChanges(prisma, session.shop, { field, source, before }),
  ]);
  return { health, changes: page.rows, nextBefore: page.nextBefore, paged: Boolean(before), field, source };
};

// "Run reconcile" button: read-only queries through the same applyState as the worker.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  return reconcile(prisma, session.shop, graphqlFromAdmin(admin));
};

export default function Changes() {
  const { health, changes, nextBefore, paged, field, source } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const nav = useNavigation();
  const [params] = useSearchParams();
  const shopify = useAppBridge();
  const reconciling = fetcher.state !== "idle";

  useEffect(() => {
    const r = fetcher.data;
    if (!r) return;
    if (r.status === "failed") shopify.toast.show(`Reconcile failed: ${r.error}`, { isError: true });
    else if (r.baseline) shopify.toast.show(`Baseline taken: ${r.checked} items stored`);
    else shopify.toast.show(`Reconcile checked ${r.checked}, recovered ${r.recovered}`);
  }, [fetcher.data, shopify]);

  const filterHref = (key: "field" | "source" | "before", value: string | null) => {
    const p = new URLSearchParams(params);
    if (key !== "before") p.delete("before"); // a new filter starts from the newest page
    if (value) p.set(key, value);
    else p.delete(key);
    const qs = p.toString();
    return qs ? `/app?${qs}` : "/app";
  };

  const last = health.lastReconcile;
  const stats: Array<[string, string | number, string, string | null]> = [
    ["Deliveries", health.deliveries, "Events deliveries received and verified", "/app/deliveries"],
    ["Duplicates dropped", health.duplicatesDropped, "Repeat deliveries of the same delivery ID", "/app/deliveries"],
    ["Stale skipped", health.stale, "Deliveries older than the state we already had", "/app/deliveries?status=stale"],
    ["Failed", health.failed, "Deliveries we couldn't apply; reconcile covers them", "/app/deliveries?status=failed"],
    ["Recovered", health.recovered, "Changes found by reconcile that Events didn't give us", "/app?source=reconcile"],
    ["Last reconcile", last ? `${formatTime(last.at)}${last.status === "failed" ? " (failed)" : ""}` : "Never", "When the store was last checked directly", null],
  ];

  return (
    <s-page heading="Catalog changes">
      <s-button
        slot="primary-action"
        onClick={() => fetcher.submit({}, { method: "POST" })}
        {...(reconciling ? { loading: true } : {})}
      >
        {last ? "Run reconcile" : "Take baseline"}
      </s-button>

      {!last && (
        <s-banner tone="info" heading="Take a baseline first">
          Receipts needs to know your catalog as it is now, so later edits have a &quot;before&quot;.
          Take a baseline once. It reads your products and writes no change rows.
        </s-banner>
      )}

      <s-section heading="Health">
        <s-grid gridTemplateColumns="repeat(auto-fit, minmax(140px, 1fr))" gap="base">
          {stats.map(([label, value, help, href]) => (
            <s-box key={label} padding="base" borderWidth="base" borderRadius="base">
              <s-stack gap="small-200">
                <s-text color="subdued">{label}</s-text>
                <s-heading>{href ? <s-link href={href}>{String(value)}</s-link> : String(value)}</s-heading>
                <s-text color="subdued">{help}</s-text>
              </s-stack>
            </s-box>
          ))}
        </s-grid>
        {health.pending > 0 && (
          <s-paragraph>
            <s-text color="subdued">{health.pending} deliveries waiting for the worker. Is `npm run worker` running?</s-text>
          </s-paragraph>
        )}
      </s-section>

      <s-section heading="Changes" padding="none">
        <s-box padding="base">
          <s-stack direction="inline" gap="small" alignItems="center">
            <s-text color="subdued">Field:</s-text>
            <s-link href={filterHref("field", null)}>{field ? "All" : <strong>All</strong>}</s-link>
            {FIELD_FILTERS.map((f) => (
              <s-link key={f} href={filterHref("field", f)}>
                {field === f ? <strong>{FIELD_LABELS[f]}</strong> : FIELD_LABELS[f]}
              </s-link>
            ))}
          </s-stack>
          <s-stack direction="inline" gap="small" alignItems="center">
            <s-text color="subdued">Source:</s-text>
            <s-link href={filterHref("source", null)}>{source ? "All" : <strong>All</strong>}</s-link>
            {SOURCE_FILTERS.map((s) => (
              <s-link key={s} href={filterHref("source", s)}>
                {source === s ? <strong>{sourceLabel(s)}</strong> : sourceLabel(s)}
              </s-link>
            ))}
          </s-stack>
        </s-box>

        {nav.state === "loading" ? (
          <s-box padding="large"><s-spinner accessibilityLabel="Loading changes" /></s-box>
        ) : changes.length === 0 ? (
          <s-box padding="large">
            <s-stack gap="small" alignItems="center">
              <s-heading>{field || source ? "No changes match these filters" : "No changes yet"}</s-heading>
              <s-text color="subdued">
                {field || source
                  ? "Try another filter, or clear them."
                  : "Edit a product's title, status, tags or price in Shopify admin. The change shows up here within a few seconds, with the evidence behind it."}
              </s-text>
            </s-stack>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Product</s-table-header>
              <s-table-header>Field</s-table-header>
              <s-table-header>Before</s-table-header>
              <s-table-header>After</s-table-header>
              <s-table-header>Observed</s-table-header>
              <s-table-header>Source</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {changes.map((c) => (
                <s-table-row key={c.id}>
                  <s-table-cell>
                    <s-stack gap="small-300">
                      <s-link href={`/app/changes/${c.id}`}>{c.productTitle ?? "Untitled product"}</s-link>
                      {c.field !== "deleted" && (
                        <s-link href={adminProductUrl(c.productGid)} target="_top">
                          <s-text color="subdued">Open in admin</s-text>
                        </s-link>
                      )}
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell>{FIELD_LABELS[c.field] ?? c.field}</s-table-cell>
                  <s-table-cell>{c.field === "created" ? "—" : formatValue(c.field, c.oldValue)}</s-table-cell>
                  <s-table-cell>{c.field === "deleted" ? "—" : formatValue(c.field, c.newValue)}</s-table-cell>
                  <s-table-cell>{formatTime(c.observedAt)}</s-table-cell>
                  <s-table-cell>
                    <s-badge tone={c.source === "events" ? "info" : "caution"}>{sourceLabel(c.source)}</s-badge>
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
        {(nextBefore || paged) && (
          <s-box padding="base">
            <s-stack direction="inline" gap="base">
              {paged && <s-link href={filterHref("before", null)}>Newest changes</s-link>}
              {nextBefore && <s-link href={filterHref("before", String(nextBefore))}>Older changes</s-link>}
            </s-stack>
          </s-box>
        )}
      </s-section>
    </s-page>
  );
}

function sourceLabel(s: string) {
  return s === "events" ? "Events" : "Reconcile";
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
