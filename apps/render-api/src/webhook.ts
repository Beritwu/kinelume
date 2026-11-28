// M2-01 Headless Render API — signed, retrying completion webhooks.
//
// A job's optional `webhookUrl` receives one JSON POST when the job reaches a
// terminal state. Every delivery is signed with
// `X-VM-Signature-256: sha256=<hmac-sha256(secret, raw body)>` and retried with
// bounded exponential backoff. `notify()` never blocks the worker that
// archived the job: delivery runs in the background and failures are swallowed
// after the retry budget, so a dead receiver can never stall the queue.

import { createHmac } from "node:crypto";

import type { RenderJobRecord, RenderJobStatus } from "./contracts.js";

/** Webhook event names. */
export const WEBHOOK_EVENTS = ["job.succeeded", "job.failed", "job.cancelled"] as const;

/** Compile-time union of {@link WEBHOOK_EVENTS}. */
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Header carrying the HMAC-SHA256 signature. */
export const WEBHOOK_SIGNATURE_HEADER = "X-VM-Signature-256";

/** Header carrying the event name. */
export const WEBHOOK_EVENT_HEADER = "X-VM-Event";

/** Header carrying the job id. */
export const WEBHOOK_JOB_ID_HEADER = "X-VM-Job-Id";

/** Map a job status to its webhook event, or `null` when not terminal. */
export function webhookEventFor(status: RenderJobStatus): WebhookEvent | null {
  switch (status) {
    case "succeeded":
      return "job.succeeded";
    case "failed":
      return "job.failed";
    case "cancelled":
      return "job.cancelled";
    default:
      return null;
  }
}

/** Compute the `sha256=<hex>` signature over the exact bytes that are sent. */
export function signWebhookPayload(secret: string, body: string | Uint8Array): string {
  const digest = createHmac("sha256", secret)
    .update(typeof body === "string" ? Buffer.from(body, "utf8") : body)
    .digest("hex");
  return `sha256=${digest}`;
}

/** The JSON body delivered to a webhook receiver. */
export interface WebhookPayload {
  readonly event: WebhookEvent;
  readonly jobId: string;
  readonly status: RenderJobStatus;
  readonly job: RenderJobRecord;
  readonly sentAt: string;
}

/** Options for {@link createWebhookNotifier}. */
export interface WebhookNotifierOptions {
  /** HMAC signing secret (an empty string still produces a valid signature). */
  readonly secret: string;
  /** Total delivery attempts, including the first; defaults to 3. */
  readonly maxAttempts?: number;
  /** First retry delay; doubles per attempt; defaults to 250 ms. */
  readonly baseDelayMs?: number;
  /** Per-request timeout; defaults to 5 s. */
  readonly timeoutMs?: number;
  /** Test seam; defaults to the global `fetch`. */
  readonly fetchImpl?: typeof fetch;
  /** Clock seam for deterministic payloads. */
  readonly now?: () => number;
}

/** Asynchronous, non-blocking webhook delivery. */
export interface WebhookNotifier {
  /** Schedule a delivery (no-op when the job has no `webhookUrl`). */
  notify(event: WebhookEvent, job: RenderJobRecord): void;
  /** Await every in-flight delivery (including retries). */
  drain(): Promise<void>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Build a notifier. Delivery attempts are bounded; the returned promise from
 * `notify` is intentionally discarded, but failures are never thrown into the
 * caller's stack.
 */
export function createWebhookNotifier(options: WebhookNotifierOptions): WebhookNotifier {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 250);
  const timeoutMs = Math.max(1, options.timeoutMs ?? 5_000);
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const pending = new Set<Promise<void>>();

  async function deliver(
    event: WebhookEvent,
    job: RenderJobRecord,
    url: string,
    body: string,
  ): Promise<void> {
    const signature = signWebhookPayload(options.secret, body);
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "User-Agent": "motion-render-api/0.0.0",
            [WEBHOOK_SIGNATURE_HEADER]: signature,
            [WEBHOOK_EVENT_HEADER]: event,
            [WEBHOOK_JOB_ID_HEADER]: job.jobId,
          },
          body,
          signal: controller.signal,
        });
        // Drain the response body so the connection can be reused.
        await response.arrayBuffer().catch(() => undefined);
        if (response.ok) return;
      } catch {
        // Network error / timeout: retried below.
      } finally {
        clearTimeout(timer);
      }
      if (attempt < maxAttempts) {
        await sleep(baseDelayMs * 2 ** (attempt - 1));
      }
    }
  }

  function notify(event: WebhookEvent, job: RenderJobRecord): void {
    const url = job.spec.webhookUrl;
    if (url === null) return;
    const payload: WebhookPayload = {
      event,
      jobId: job.jobId,
      status: job.status,
      job,
      sentAt: new Date(now()).toISOString(),
    };
    const body = JSON.stringify(payload);
    const promise = deliver(event, job, url, body).catch(() => undefined);
    pending.add(promise);
    void promise.finally(() => {
      pending.delete(promise);
    });
  }

  async function drain(): Promise<void> {
    while (pending.size > 0) {
      await Promise.all([...pending]);
    }
  }

  return { notify, drain };
}
