import {
  GatewayError,
  type GatewayTransport,
  type ProviderRegistryInput,
} from "@motion/core/gateway";

export const FAL_MODELS = {
  "fal-ai/flux/schnell": "image",
  "fal-ai/ltx-2.3/text-to-video": "video",
  "fal-ai/wan/v2.2-5b/text-to-image": "image",
  "fal-ai/wan/v2.2-5b/text-to-video": "video",
} as const;
export type FalModel = keyof typeof FAL_MODELS;
export const FAL_ALIAS = "fal-api-key";
const QUEUE = "queue.fal.run";
export const providerFor = (model: FalModel) => "fal-" + model.split("/").slice(1).join("-");

export const falRegistry: ProviderRegistryInput = {
  egressAllowlist: [QUEUE],
  providers: (Object.keys(FAL_MODELS) as FalModel[]).map((model) => ({
    providerId: providerFor(model),
    enabled: true,
    scheme: "https",
    host: QUEUE,
    path: "/" + model,
    providerClass: "standard",
    billing: "paid",
    credentialAlias: FAL_ALIAS,
    terms: "https://fal.ai/terms",
    auth: { header: "authorization", scheme: "Key" },
    models: [{ modelId: model }],
  })),
};

export function queueId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

/** A transport failure or ambiguous POST reply must leave the FP31 reservation unresolved. */
export function submitTransport(transport: GatewayTransport): GatewayTransport {
  return {
    async send(input) {
      let response;
      try {
        response = await transport.send({
          ...input,
          headers: { ...input.headers, "x-fal-no-retry": "1" },
        });
        if (response.status === 408 || response.status >= 500) throw new Error();
        if (
          response.status >= 200 &&
          response.status < 300 &&
          !queueId(JSON.parse(Buffer.from(response.body).toString("utf8")).request_id)
        )
          throw new Error();
      } catch {
        throw new GatewayError("transport_network", "fal submission outcome is unknown");
      }
      return response;
    },
  };
}

function queueResultPath(model: FalModel, id: string): string {
  if (!queueId(id)) throw new Error("Invalid fal request ID");
  const app = model.split("/").slice(0, 2).join("/");
  return "https://" + QUEUE + "/" + app + "/requests/" + id;
}

function boundedMediaUrl(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 8192) throw new Error("Invalid fal output URL");
  const u = new URL(raw);
  const safeHost =
    u.hostname === "fal.media" ||
    u.hostname.endsWith(".fal.media") ||
    (u.hostname === "storage.googleapis.com" && u.pathname.startsWith("/falserverless/"));
  if (!safeHost || u.protocol !== "https:" || u.port || u.username || u.password || u.hash) {
    throw new Error("fal media URL is outside the approved CDN");
  }
  return u.href;
}

export class FalQueueHttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("fal queue GET returned HTTP " + status);
    this.status = status;
  }
}

export async function getQueueJson(
  transport: GatewayTransport,
  model: FalModel,
  id: string,
  phase: "status" | "result",
  key: string,
) {
  const path = queueResultPath(model, id);
  const url = phase === "status" ? path + "/status" : path;
  const response = await transport.send({
    url,
    method: "GET",
    headers: { authorization: "Key " + key },
    body: new Uint8Array(),
    timeoutMs: 30_000,
    maxResponseBytes: 1_000_000,
  });
  if (response.status < 200 || response.status >= 300) throw new FalQueueHttpError(response.status);
  const parsed: unknown = JSON.parse(Buffer.from(response.body).toString("utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("Invalid fal response object");
  return parsed as Record<string, unknown>;
}

export async function fetchOutput(
  transport: GatewayTransport,
  model: FalModel,
  result: Record<string, unknown>,
) {
  const media =
    model === "fal-ai/flux/schnell" && Array.isArray(result.images)
      ? result.images[0]
      : result[FAL_MODELS[model]];
  if (!media || typeof media !== "object" || !("url" in media))
    throw new Error("Missing fal result media");
  const response = await transport.send({
    url: boundedMediaUrl(media.url),
    method: "GET",
    headers: {},
    body: new Uint8Array(),
    timeoutMs: 120_000,
    maxResponseBytes: 128 * 1024 * 1024,
  });
  if (response.status !== 200) throw new Error("fal media GET returned HTTP " + response.status);
  return response.body;
}
