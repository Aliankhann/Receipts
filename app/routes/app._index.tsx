import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useNavigation, useSearchParams } from "react-router";
import { useEffect } from "react";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { adminController } from "../container.server";
import { graphqlFromAdmin } from "../clients/shopify-catalog.server";
import { FIELD_FILTERS, FIELD_LABELS, SOURCE_FILTERS, adminProductUrl, formatTime, sourceLabel } from "../ui/format";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  return adminController.changesPage(session.shop, new URL(request.url));
};

const NOWRAP = { whiteSpace: "nowrap" } as const;

// "Run reconcile" button: read-only queries through the same recordSnapshot as the worker.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  return adminController.runReconcile(session.shop, graphqlFromAdmin(admin));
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
    if (r.status === "failed") shopify.toast.show(`Store check failed: ${r.error}`, { isError: true });
    else if (r.baseline) shopify.toast.show(`Tracking started: ${r.checked} products and variants saved`);
    else {
      const note = r.sweepNote ? ` Note: ${r.sweepNote}.` : ""; // the check worked, but the look for deleted products didn't
      shopify.toast.show(
        r.recovered === 0
          ? `Store checked: nothing missed.${note}`
          : `Store checked: found ${r.recovered} ${r.recovered === 1 ? "change" : "changes"} we'd missed.${note}`,
      );
    }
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
    ["Updates received", health.deliveries, "Updates Shopify sent us that we checked", "/app/deliveries"],
    ["Repeats ignored", health.duplicatesDropped, "Copies of an update we already had", "/app/deliveries"],
    ["Out-of-date updates skipped", health.stale, "Updates older than what we already show", "/app/deliveries?status=stale"],
    ["Couldn't process", health.failed, "Updates we couldn't read. The store check covers them", "/app/deliveries?status=failed"],
    ["Caught by store check", health.recovered, "Changes we only found by comparing your store", "/app?source=reconcile"],
    ["Last store check", last ? `${formatTime(last.at)}${last.status === "failed" ? " (failed)" : ""}` : "Never", "When we last compared your whole store with our records", null],
  ];

  return (
    <s-page heading="Catalog changes">
      <s-button
        slot="primary-action"
        onClick={() => fetcher.submit({}, { method: "POST" })}
        {...(reconciling ? { loading: true } : {})}
      >
        {last ? "Check store now" : "Start tracking"}
      </s-button>

      {!last && (
        <s-banner tone="info" heading="Start tracking your catalog">
          We&apos;ll save how your products look right now. From then on, every change shows up here.
        </s-banner>
      )}

      <s-section heading="At a glance">
        <s-grid gridTemplateColumns="repeat(auto-fit, minmax(140px, 1fr))" gap="base">
          {stats.map(([label, value, help, href]) => (
            <s-box key={label} padding="base" borderWidth="base" borderRadius="base">
              <s-stack gap="small-200">
                <s-text color="subdued">{href ? <s-link href={href}>{label}</s-link> : label}</s-text>
                <span style={{ fontSize: typeof value === "number" ? 26 : 16, fontWeight: 600, lineHeight: 1.2 }}>{String(value)}</span>
                <s-text color="subdued">{help}</s-text>
              </s-stack>
            </s-box>
          ))}
        </s-grid>
        {health.pending > 0 && (
          <s-paragraph>
            <s-text color="subdued">{health.pending} {health.pending === 1 ? "update is" : "updates are"} waiting to be processed.</s-text>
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
              <s-table-header>Noticed</s-table-header>
              <s-table-header>Source</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {changes.map((c) => (
                <s-table-row key={c.id}>
                  <s-table-cell>
                    <s-stack gap="small-300">
                      <s-link href={`/app/changes/${c.id}`}>{c.productTitle ?? "Untitled product"}</s-link>
                      {c.variantLabel && <s-text color="subdued">{c.variantLabel}</s-text>}
                      {c.label !== "Product deleted" && (
                        <s-link href={adminProductUrl(c.productGid)} target="_top">
                          <s-text color="subdued">Open in admin</s-text>
                        </s-link>
                      )}
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell>{c.label}</s-table-cell>
                  <s-table-cell>{c.before}</s-table-cell>
                  <s-table-cell>
                    {c.note ? (
                      <s-stack gap="small-300">
                        <s-text>{c.after}</s-text>
                        <s-text color="subdued">{c.note}</s-text>
                      </s-stack>
                    ) : (
                      c.after
                    )}
                  </s-table-cell>
                  <s-table-cell><span style={NOWRAP}>{formatTime(c.observedAt)}</span></s-table-cell>
                  <s-table-cell>
                    <s-badge tone={c.source === "events" ? "neutral" : "info"}>{sourceLabel(c.source)}</s-badge>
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

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
