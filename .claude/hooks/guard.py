#!/usr/bin/env python3
"""PreToolUse guard: keeps secrets out of context and stops subagents shipping.
A guardrail against mistakes, not a security boundary."""
import json, os, re, sys

def block(why):
    print(why, file=sys.stderr)
    sys.exit(2)

try:
    d = json.load(sys.stdin)
    tool, inp = d["tool_name"], d.get("tool_input", {})
except Exception:
    block("guard: unreadable hook input")

agent = d.get("agent_type", "")
SECRET = re.compile(r"(^|[\s/'\"=<])(\.env(?!\.example)(\.[\w-]+)*|docs/private)(?=$|[\s/'\";|&>)*])")

if tool == "Bash":
    cmd = inp.get("command", "")
    if SECRET.search(cmd):
        block("Blocked: command touches .env or docs/private.")
    # Printing or exporting the environment, or expanding the app secret. Setting a value inline
    # (SHOPIFY_API_SECRET=dummy npm run chaos) and searching the code for the name stay allowed.
    if re.search(r"\bshopify\s+app\s+env\b|\bprintenv\b|(^|[;&|]\s*)(env|set|export -p)\s*($|[;&|>])|\$\{?SHOPIFY_API_SECRET", cmd):
        block("Blocked: command can print secrets. Ask the user to run it themselves.")
    if agent and re.search(r"\bgit\b.*\b(push|commit|reset|checkout|restore)\b|ship\.sh", cmd):
        block("Blocked: only the lead session changes git history or ships.")
else:
    path = inp.get("file_path") or inp.get("path") or ""
    if SECRET.search(path):
        block("Blocked: .env and docs/private are off limits.")
sys.exit(0)
