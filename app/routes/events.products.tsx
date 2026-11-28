import type { ActionFunctionArgs } from "react-router";
import prisma from "../db.server";
import { ingestDelivery } from "../core/inbox.server";

// POST /events/products: every Product Events subscription delivers here.
// Verify, store once, answer 200. The worker does the rest.
export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const rawBody = await request.text(); // raw bytes are what the HMAC covers
  const result = await ingestDelivery(prisma, {
    headers: request.headers,
    rawBody,
    secret: process.env.SHOPIFY_API_SECRET || "",
  });
  if (result.status !== 200) console.warn(`[events] rejected: ${result.reason}`);
  return new Response(null, { status: result.status });
};
