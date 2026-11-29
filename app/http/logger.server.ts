/**
 * Structured JSON logger. One line per event, easy to grep or ship to a log service.
 * Keys that look secret (secret, token, hmac, authorization, password) are redacted.
 */
export type LogFields = Record<string, unknown>;

export interface Logger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
}

const SECRET_KEY = /secret|token|hmac|authorization|password/i;
const LEVELS = { info: 20, warn: 30, error: 40, silent: 100 } as const;
type Level = keyof typeof LEVELS;

export function redact(fields: LogFields): LogFields {
  const out: LogFields = {};
  for (const [k, v] of Object.entries(fields)) out[k] = SECRET_KEY.test(k) ? "[redacted]" : v;
  return out;
}

export function createLogger(
  base: LogFields = {},
  opts: { level?: Level; write?: (line: string) => void } = {},
): Logger {
  const level = opts.level ?? ((process.env.LOG_LEVEL as Level) || "info");
  const write = opts.write ?? ((line: string) => process.stdout.write(line + "\n"));
  const log = (lvl: Exclude<Level, "silent">) => (event: string, fields: LogFields = {}) => {
    if (LEVELS[lvl] < LEVELS[level]) return;
    write(JSON.stringify({ t: new Date().toISOString(), level: lvl, event, ...redact({ ...base, ...fields }) }));
  };
  return {
    info: log("info"),
    warn: log("warn"),
    error: log("error"),
    child: (fields) => createLogger({ ...base, ...fields }, { level, write }),
  };
}

/** For tests and scripts that print their own output. */
export const silentLogger: Logger = createLogger({}, { level: "silent" });
