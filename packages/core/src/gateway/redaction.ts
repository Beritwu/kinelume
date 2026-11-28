// FP47-external-model-gateway-core — credential redaction (I-14a / node §6.7).
//
// Credentials are injected at call time from the FP31 app-side store and must
// never appear in a log line, a failure message or any gateway record. Every
// message the gateway logs or surfaces passes through a redactor built for that
// call: it removes the exact resolved secret values first, then scrubs common
// secret-bearing shapes (Authorization / Bearer / api-key) so a value that leaks
// through a transport error is still removed even if the exact secret was not
// registered with this redactor.
/** The replacement token; never a partial secret. */
export const REDACTED = "[REDACTED]";

/** A redactor bound to one set of secret values. */
export interface Redactor {
  redact(text: string): string;
}

const BEARER_PATTERN = /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const AUTHORIZATION_PATTERN = /authorization\s*[:=]\s*[^\r\n]*/gi;
const KEY_PATTERN = /\b(?:api[_-]?key|x-api-key|access[_-]?token|secret|password)\s*[:=]\s*[^\r\n]*/gi;

/** Creates a redactor for `secrets` (empty strings ignored; longest first). */
export function createRedactor(secrets: readonly string[]): Redactor {
  const values = [...new Set(secrets.filter((s) => typeof s === "string" && s.length > 0))].sort(
    (left, right) => right.length - left.length,
  );
  return {
    redact(text: string): string {
      let out = text;
      for (const value of values) {
        out = out.split(value).join(REDACTED);
      }
      out = out.replace(BEARER_PATTERN, (match) => `${match.slice(0, match.indexOf(" ") + 1)}${REDACTED}`);
      out = out.replace(AUTHORIZATION_PATTERN, `authorization: ${REDACTED}`);
      out = out.replace(KEY_PATTERN, (match) => {
        const separator = match.indexOf("=") >= 0 ? "=" : ":";
        return `${match.slice(0, match.indexOf(separator) + 1)} ${REDACTED}`;
      });
      return out;
    },
  };
}

/** Convenience wrapper: redact `text` against `secrets` in one call. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  return createRedactor(secrets).redact(text);
}
