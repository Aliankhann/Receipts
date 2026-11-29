// npm run doctor: checks your machine and project are ready, step by step, and names the next fix.
// Read-only. Never opens .env (it only checks the file exists).
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

type Check = [ok: boolean, label: string, fix: string];
const checks: Check[] = [];

const sh = (cmd: string) => {
  try {
    return execSync(cmd, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "";
  }
};
const ver = (v: string) => (v.match(/\d+\.\d+(\.\d+)?/)?.[0] ?? "0.0").split(".").map(Number);
const atLeast = (v: number[], min: number[]) => {
  for (let i = 0; i < min.length; i++) {
    if ((v[i] ?? 0) !== min[i]) return (v[i] ?? 0) > min[i];
  }
  return true;
};

async function main() {
  checks.push([atLeast(ver(process.version), [22, 12]), `Node ${process.version} (need 22.12+)`, "Install Node 22 LTS"]);

  const cli = sh("shopify version");
  checks.push([!!cli && atLeast(ver(cli), [3, 92]), `Shopify CLI ${cli || "not found"} (need 3.92+ for Events)`, "npm install -g @shopify/cli@latest"]);

  const toml = readFileSync("shopify.app.toml", "utf8");
  checks.push([/client_id = "[^"]+"/.test(toml), "App linked (client_id set in shopify.app.toml)", "shopify app config link"]);
  checks.push([/^scopes = "read_products"$/m.test(toml), "Scope is read_products only", 'Restore scopes = "read_products"']);
  checks.push([existsSync(".env"), ".env exists (needed for chaos only)", "shopify app env pull"]);

  const db = new PrismaClient();
  try {
    const notChaos = { NOT: { shop: { startsWith: "chaos-" } } };
    const [sessions, deliveries, runs] = await Promise.all([
      db.session.findMany({ where: { isOnline: false }, select: { shop: true, refreshToken: true, expires: true } }),
      db.delivery.count({ where: notChaos }),
      db.reconcileRun.count({ where: { status: "succeeded", ...notChaos } }),
    ]);
    checks.push([true, "Database migrated", ""]);
    checks.push([sessions.length > 0, `App installed (${sessions.map((s) => s.shop).join(", ") || "no store yet"})`, "shopify app dev, then approve the install"]);
    checks.push([sessions.some((s) => !!s.refreshToken && !!s.expires), "Offline token is the expiring kind", "Reinstall the app (expiringOfflineAccessTokens is on in app/shopify.server.ts)"]);
    checks.push([runs > 0, "Baseline taken", "Click Take baseline in the app"]);
    checks.push([deliveries > 0, `Real Events deliveries received: ${deliveries}`, "Edit a product in admin with the app and worker running"]);
  } catch {
    checks.push([false, "Database migrated", "npx prisma migrate deploy"]);
  } finally {
    await db.$disconnect();
  }

  for (const [ok, label, fix] of checks) console.log(`${ok ? "✔" : "✘"} ${label}${ok ? "" : `\n    → ${fix}`}`);
  const next = checks.find(([ok]) => !ok);
  console.log(next ? `\nNext: ${next[2]}` : "\nAll set.");
}
main();
