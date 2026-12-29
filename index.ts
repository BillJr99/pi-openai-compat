/**
 * @billjr99/pi-openai-compat — pi-coding-agent extension
 *
 * Registers OpenAI-compatible LLM endpoints as first-class pi providers so
 * their models appear in pi's native /model list and Ctrl+L picker.
 *
 * Design:
 *   - Every provider saved in config.json is registered automatically at
 *     startup.  The factory is async so pi waits for registration to complete
 *     before showing the model list — no session_start delay.
 *   - /compat-login   adds a provider (fetches fresh model list, registers).
 *   - /compat-refresh re-fetches the model list for a registered provider.
 *   - /compat-logout  removes a provider (unregisters, restores previous model).
 *   - No activeProviders list — presence in config.providers means registered.
 *
 * Config: ~/.config/pi-openai-compat/config.json
 */

import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "@mariozechner/pi-ai";
import type { Static } from "@mariozechner/pi-ai";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

/** Input modalities pi understands; anything else is dropped at fetch time. */
type ModelInput = "text" | "image";

interface CachedModel {
  id: string;
  contextWindow?: number;
  maxTokens?: number;
  // Optional capability metadata. Rarely present in a /models payload, but a
  // user may hand-edit them into cachedModels for providers whose catalog
  // omits them (see README "Config file"); /compat-refresh preserves them.
  reasoning?: boolean;
  input?: ModelInput[];
  // Optional provider-model passthrough (mirrors pi's ProviderModelConfig):
  // thinking-level remap, verbatim sampling params, and OpenAI compat flags.
  thinkingLevelMap?: Record<string, string | null>;
  samplingParams?: Record<string, unknown>;
  compat?: Record<string, unknown>;
  // Optional hand-written prompt-cache lifetimes (seconds) for pi's short and
  // long retention tiers. Wins over the lifetimes promptCaching derives.
  promptCache?: PromptCacheLifetimes;
}

/** pi's per-model prompt cache lifetimes, in seconds. */
export interface PromptCacheLifetimes {
  short?: number;
  long?: number;
}

/**
 * Prompt-caching opt-in, at the top of config.json (every provider) or on one
 * provider (overrides the top-level value). `true`/`false` toggles `enabled`.
 *
 *   retention      "none" (no caching flags), "short" (default: the
 *                  5-minute tier) or "long" (also allow the 1-hour tier:
 *                  Anthropic ttl "1h"; OpenAI prompt_cache_retention "24h",
 *                  on api.openai.com only)
 *   enabled        the same switch as a bool, kept for compatibility:
 *                  false is retention "none" (default true)
 *   warming        "off" (default) or "on": whether the models declare cache
 *                  lifetimes, which is what makes pi willing to warm them
 *   format         "auto" (default): Anthropic-style cache_control markers for
 *                  Claude models, OpenAI-style prompt_cache_key for the rest;
 *                  "anthropic" / "openai" force one style; "none" adds nothing
 *   promptCacheKey pi's promptCacheKeyMode for OpenAI-style models:
 *                  "auto" (default), "enabled" or "disabled"
 */
export type PromptCachingSetting =
  | boolean
  | {
    enabled?: boolean;
    format?: "auto" | "anthropic" | "openai" | "none";
    retention?: "none" | "short" | "long";
    warming?: "off" | "on";
    promptCacheKey?: "auto" | "enabled" | "disabled";
  };

export interface ResolvedPromptCaching {
  enabled: boolean;
  format: "auto" | "anthropic" | "openai" | "none";
  retention: "none" | "short" | "long";
  warming: "off" | "on";
  promptCacheKey: "auto" | "enabled" | "disabled";
}

/**
 * The subset of a built-in pi model this extension needs for capability
 * inference. Kept structural so the code works with both pi's legacy
 * `@mariozechner/pi-ai` catalog and current pi's compatibility entrypoint.
 */
export interface NativeCatalogModel {
  id: string;
  api?: string;
  baseUrl?: string;
  provider?: string;
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
  compat?: Record<string, unknown>;
}

interface ProviderConfig {
  displayName: string;
  baseUrl: string;
  apiKey: string | null;
  cachedModels: CachedModel[];
  // Optional model-discovery overrides for providers whose /models endpoint
  // lives at a non-standard path / shape (e.g. Cloudflare Workers AI's
  // /ai/models/search). Persisted on the provider so
  // session_start re-fetches (when cachedModels is empty) use the override
  // rather than the broken default <baseUrl>/models path.
  modelsUrl?: string;
  modelsIdField?: string;
  modelsKeepTask?: string;
  /**
   * Non-chat protocol (see the TEMPLATES entry). A provider saved with
   * protocol "typesafe" is a TypeSafe decision-model login: it is never
   * registered as a chat provider, and its login registers the
   * typesafe_decide tool instead.
   */
  protocol?: string;
  // Set once we've warned the user that this provider's saved baseUrl no longer
  // matches its template and can't be auto-migrated, so the notice is shown
  // only once rather than on every session_start while the config stays stale.
  staleNotified?: boolean;
  /** Prompt-caching opt-in for this provider; overrides the top-level value. */
  promptCaching?: PromptCachingSetting;
}

interface ExtensionConfig {
  /** Last non-compat model; restored when the last compat provider is removed. */
  previousModel: { provider: string; id: string } | null;
  /** Every key here is a registered provider. Presence = registered. */
  providers: Record<string, ProviderConfig>;
  /** Prompt-caching opt-in for every provider (each may override it). */
  promptCaching?: PromptCachingSetting;
}

/** Loose shape for a single entry in any /models response. */
type RawModel = {
  /** Model type where a catalog mixes them (DropRouter: chat, image, video). */
  type?: unknown;
  status?: unknown;
  id?: string;
  name?: string;
  context_window?: unknown;
  context_length?: unknown;
  max_input_tokens?: unknown;
  max_model_len?: unknown;
  max_context_length?: unknown;
  max_tokens?: unknown;
  max_output_tokens?: unknown;
  max_completion_tokens?: unknown;
  // OpenRouter-style metadata, also served by Magnitude:
  // top_provider.{context_length,max_completion_tokens} and
  // architecture.input_modalities.
  top_provider?: unknown;
  architecture?: unknown;
  reasoning?: unknown;
  // Bambooed: {supported: boolean, default, efforts: [...]}.
  thinking?: unknown;
  input?: unknown;
  task?: { name?: string };
  // Capability metadata used by different OpenAI-compatible catalogs.
  capabilities?: unknown;
  supported_endpoints?: unknown;
  input_modalities?: unknown;
  supported_parameters?: unknown;
  available?: unknown;
  supports_tools?: unknown;
  supportedParameters?: unknown;
  // TrustedRouter's own block: {supports_chat, ...}.
  trustedrouter?: unknown;
  reasoning_efforts?: unknown;
  reasoningEfforts?: unknown;
  thinking_level_map?: unknown;
  thinkingLevelMap?: unknown;
};

/**
 * Coerce an upstream `input` value into pi's modality list. Unknown or
 * malformed values yield undefined so buildProviderModels falls back to the
 * default, rather than caching something pi would choke on (it calls
 * `model.input.includes("image")` at tool time).
 */
export function normalizeInput(value: unknown): ModelInput[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kept = value.filter(
    (v): v is ModelInput => v === "text" || v === "image",
  );
  return kept.length > 0 ? kept : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** pi's thinking levels, in the order pi presents them. */
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** True when a value is a usable provider effort string. */
function isUsableEffort(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** True when a thinking map advertises at least one selectable positive effort. */
function hasPositiveThinkingLevel(map: Record<string, string | null> | undefined): boolean {
  if (!map) return false;
  return THINKING_LEVELS.some((level) => level !== "off" && isUsableEffort(map[level]));
}

/**
 * Keep only a structurally valid thinking-level map. Catalog data and a
 * hand-edited config are both untrusted inputs here, so every key and value
 * is checked before it can reach pi.
 */
export function normalizeThinkingLevelMap(value: unknown): Record<string, string | null> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string | null> = {};
  for (const [level, mapped] of Object.entries(value)) {
    if (!THINKING_LEVELS.includes(level as (typeof THINKING_LEVELS)[number])) continue;
    if (mapped === null) {
      out[level] = null;
      continue;
    }
    if (typeof mapped !== "string") continue;
    const trimmed = mapped.trim();
    // An empty effort string is not a level. Treating it as unsupported
    // avoids sending `reasoning_effort: ""` to a provider.
    out[level] = trimmed.length > 0 ? trimmed : null;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Convert a catalog's advertised reasoning-effort levels into pi's map form.
 *
 * Catalogs use either `{ levels: [...] }` or a bare array. We only recognize
 * pi's own level names; an unfamiliar provider-specific vocabulary is left
 * alone rather than guessed at.
 */
export function normalizeReasoningEffortMap(value: unknown): Record<string, string | null> | undefined {
  let levels: unknown;
  if (Array.isArray(value)) {
    levels = value;
  } else if (isRecord(value)) {
    levels = value.levels ?? value.supported;
  }
  if (!Array.isArray(levels)) return undefined;

  const advertised = new Set(
    levels
      .filter((level): level is string => typeof level === "string")
      .map((level) => level.toLowerCase()),
  );
  const recognized = new Set<string>([...THINKING_LEVELS, "none"]);
  if (![...advertised].some((level) => recognized.has(level))) return undefined;

  const map: Record<string, string | null> = {};
  if (advertised.has("none")) map.off = "none";
  else if (advertised.has("off")) map.off = "off";

  for (const level of THINKING_LEVELS) {
    if (level === "off") continue;
    map[level] = advertised.has(level) ? level : null;
  }
  // "off"/"none" on its own advertises no positive effort. Keeping that map
  // would mask every positive level as soon as reasoning is enabled from
  // another source (an explicit `reasoning: true` or the native catalog), so
  // it is dropped instead.
  if (!hasPositiveThinkingLevel(map)) return undefined;
  return map;
}

/**
 * Read reasoning capability metadata from the several shapes used by
 * OpenAI-compatible model catalogs.
 *
 * A direct boolean is authoritative (including `false`). Otherwise we accept
 * `capabilities.reasoning`, `thinking.supported`, a reasoning entry in `supported_parameters`, or
 * an advertised `reasoning_efforts` list. These signals only add capability;
 * they never turn an explicitly non-reasoning model into a reasoning model.
 */
export function normalizeRawCapabilities(raw: RawModel): Pick<CachedModel, "reasoning" | "thinkingLevelMap"> {
  let reasoning: boolean | undefined;
  if (typeof raw.reasoning === "boolean") {
    reasoning = raw.reasoning;
  } else if (isRecord(raw.reasoning)) {
    // An object such as Magnitude's {supported_efforts, default_effort, ...}
    // describes a reasoning model.
    reasoning = true;
  } else if (isRecord(raw.capabilities) && typeof raw.capabilities.reasoning === "boolean") {
    reasoning = raw.capabilities.reasoning;
  } else if (isRecord(raw.thinking) && typeof raw.thinking.supported === "boolean") {
    reasoning = raw.thinking.supported;
  }

  const parameters = raw.supported_parameters ?? raw.supportedParameters;
  const parametersIncludeReasoning = Array.isArray(parameters) && parameters.some((parameter) => {
    if (typeof parameter !== "string") return false;
    const normalized = parameter.toLowerCase();
    return normalized === "reasoning" ||
      normalized === "reasoning_effort" ||
      normalized === "reasoning.effort" ||
      normalized === "thinking";
  });

  const efforts = raw.reasoning_efforts ?? raw.reasoningEfforts ??
    (isRecord(raw.reasoning) ? (raw.reasoning.supported_efforts ?? raw.reasoning.efforts) : undefined) ??
    (isRecord(raw.thinking) ? raw.thinking.efforts : undefined);
  const effortMap = normalizeReasoningEffortMap(efforts);
  if (reasoning === undefined && (parametersIncludeReasoning || hasPositiveThinkingLevel(effortMap))) {
    reasoning = true;
  }

  const explicitMap = normalizeThinkingLevelMap(raw.thinking_level_map ?? raw.thinkingLevelMap);
  const thinkingLevelMap = explicitMap ?? effortMap;
  if (reasoning === undefined && hasPositiveThinkingLevel(explicitMap)) reasoning = true;

  return {
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
  };
}

// Upper bounds for token counts accepted from a provider catalog or a
// hand-edited config. pi drives context accounting off these numbers, so an
// absurd value inflates every request this extension sends; clamping keeps a
// misreporting or hostile catalog from turning into runaway token spend.
export const MAX_CONTEXT_WINDOW = 10_000_000;
export const MAX_OUTPUT_TOKENS = 1_000_000;

/**
 * Coerce an untrusted token count into a sane positive integer. A `/models`
 * payload is attacker-controlled for the purposes of this extension (it exists
 * to connect to arbitrary third-party endpoints), and `??` only rejects null
 * and undefined — a string or NaN would flow straight through into pi. Anything
 * that is not a finite positive number yields undefined so the caller's default
 * applies; anything larger than `max` is clamped rather than discarded.
 */
export function normalizeTokenCount(value: unknown, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.min(Math.floor(value), max);
}

// ─────────────────────────────────────────────────────────────────────────────
// Provider templates
// ─────────────────────────────────────────────────────────────────────────────

export const TEMPLATES: Record<string, {
  displayName: string;
  baseUrl: string;
  /**
   * True only for endpoints that cannot accept a key at all. Do not set it
   * merely because a provider is usually run locally: a self-hosted server
   * reachable over the LAN is commonly put behind a key, and skipping the
   * prompt leaves the user no way to supply one.
   */
  keyless: boolean;
  /** If set, only models whose id appears in this list are kept after fetching. */
  modelFilter?: string[];
  /** If true, prompt the user to confirm/edit the base URL (like ollama/custom). */
  promptUrl?: boolean;
  /** Used when the provider does not support GET /v1/models (e.g. returns 405). */
  fallbackModels?: string[];
  /** Where to obtain the API key; presence implies the key is required. */
  keyHint?: string;
  /**
   * Non-chat protocol for this template. Only "typesafe" exists: TypeSafe's
   * Jev decision model, which has no chat endpoint. A saved provider with
   * this protocol is never passed to pi.registerProvider; its login
   * registers the typesafe_decide tool instead.
   */
  protocol?: string;
  /**
   * Optional model-discovery overrides for providers whose /models endpoint
   * lives at a non-standard path / shape. May contain the same placeholders
   * as baseUrl (YOUR_ACCOUNT_ID, YOUR_GATEWAY_SLUG, YOUR_PROVIDER); they are
   * substituted alongside the baseUrl substitution in /compat-login.
   */
  modelsUrl?: string;
  /** Field on each model entry that carries the upstream id (default "id"). */
  modelsIdField?: string;
  /** Keep only models whose task.name matches this string (case-insensitive). */
  modelsKeepTask?: string;
}> = {
  openrouter: {
    displayName: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    keyless: false,
    keyHint: "openrouter.ai/keys",
  },
  demonroute: {
    displayName: "Demon Route",
    baseUrl: "https://api.demonroute.com/v1",
    keyless: false,
    keyHint: "demonroute.com (Console → Keys)",
  },
  meta_muse: {
    displayName: "Meta Muse",
    baseUrl: "https://api.meta.ai/v1",
    keyless: false,
    // Meta Model API. Per dev.meta.ai/docs/models (November 2026) the Muse
    // Wonder, Spark and Ember chat models serve Chat Completions (as well as
    // Responses and Messages), so the default openai-completions api works.
    // GET /v1/models also lists non-chat ids (muse-image-1.0,
    // muse-voice-transcribe-1.0, sam-3.1), which modelFilter keeps out of the
    // /model picker. The gateway authenticates before it routes (a made-up
    // path answers the same 401 invalid_api_key without a key), so the
    // catalog route could not be confirmed; fallbackModels covers a failed
    // discovery, and isAuthFailure still refuses to save a rejected key.
    modelFilter: ["muse-wonder-1.0", "muse-spark-1.3", "muse-spark-1.2", "muse-spark-1.1", "muse-ember-1.0"],
    fallbackModels: ["muse-wonder-1.0", "muse-spark-1.3", "muse-spark-1.2", "muse-spark-1.1", "muse-ember-1.0"],
    keyHint: "dev.meta.ai (Meta developer console; Bearer API key)",
  },
  nvidia_nim: {
    displayName: "NVIDIA NIM",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    keyless: false,
    keyHint: "build.nvidia.com",
  },
  nous: {
    displayName: "Nous Research Portal",
    baseUrl: "https://inference-api.nousresearch.com/v1",
    keyless: false,
    keyHint: "nousresearch.com",
  },
  longcat: {
    displayName: "LongCat API Platform",
    baseUrl: "https://api.longcat.chat/openai/v1",
    keyless: false,
    keyHint: "longcat.chat/platform (API Keys)",
  },
  junie: {
    displayName: "JetBrains Junie (Ingrazzio)",
    // Ingrazzio is JetBrains' gateway. Docs give the host and Bearer auth but
    // not the request schema, so the OpenAI-style path below is unverified;
    // promptUrl lets the user correct it (host root, /v1, /llm/openai/v1).
    baseUrl: "https://ingrazzio-cloud-prod.labs.jb.gg/llm/openai/v1",
    keyless: false,
    promptUrl: true,
    keyHint: "your Junie API token (JUNIE_API_KEY), sent as a Bearer token",
  },
  google: {
    displayName: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyless: false,
    keyHint: "aistudio.google.com/apikey",
  },
  cerebras: {
    displayName: "Cerebras",
    baseUrl: "https://api.cerebras.ai/v1",
    keyless: false,
    keyHint: "cloud.cerebras.ai",
  },
  sambanova: {
    displayName: "SambaNova",
    baseUrl: "https://api.sambanova.ai/v1",
    keyless: false,
    keyHint: "cloud.sambanova.ai",
  },
  mistral: {
    displayName: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    keyless: false,
    keyHint: "console.mistral.ai/api-keys",
  },
  groq: {
    displayName: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    keyless: false,
    keyHint: "console.groq.com/keys",
  },
  cloudflare_workers: {
    displayName: "Cloudflare Workers AI",
    baseUrl: "https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1",
    keyless: false,
    promptUrl: true,
    keyHint: "dash.cloudflare.com → My Profile → API Tokens (`Workers AI: Read`)",
    // The OpenAI-compat base /ai/v1 returns 405 for GET /models. The real
    // catalog lives at /ai/models/search, keys ids in "name" (reserving "id"
    // for an internal UUID), and mixes Text Generation with embeddings and
    // image tasks — so we filter by task.name.
    modelsUrl: "https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/models/search?per_page=100",
    modelsIdField: "name",
    modelsKeepTask: "Text Generation",
    fallbackModels: [
      "@cf/meta/llama-4-scout-17b-16e-instruct",
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      "@cf/meta/llama-3.1-8b-instruct",
    ],
  },
  cloudflare_ai_gateway: {
    displayName: "Cloudflare AI Gateway",
    // YOUR_PROVIDER is the upstream slug (e.g. "workers-ai", "openai"). /v1 is
    // appended so that fetchModels and chat completions hit the correct path.
    // Common failure modes:
    //   - 401 "Unauthorized": the token lacks `AI Gateway: Run` permission,
    //     or the gateway has Authenticated Gateway enabled (requires a
    //     separate cf-aig-authorization header, not yet supported here).
    //   - 400 "Please configure AI Gateway": the gateway slug doesn't exist
    //     under this account, or the upstream provider isn't configured on it.
    baseUrl: "https://gateway.ai.cloudflare.com/v1/YOUR_ACCOUNT_ID/YOUR_GATEWAY_SLUG/YOUR_PROVIDER/v1",
    keyless: false,
    promptUrl: true,
    keyHint: "dash.cloudflare.com → My Profile → API Tokens (`AI Gateway: Run` + `Workers AI: Read`)",
    fallbackModels: [
      "@cf/meta/llama-4-scout-17b-16e-instruct",
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      "@cf/meta/llama-3.1-8b-instruct",
    ],
  },
  zhipu: {
    displayName: "Zhipu (Z.ai / BigModel)",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    keyless: false,
    keyHint: "open.bigmodel.cn/usercenter/apikeys",
  },
  zai: {
    displayName: "Z.ai",
    baseUrl: "https://api.z.ai/api/paas/v4",
    keyless: false,
    keyHint: "platform.z.ai",
  },
  cohere: {
    displayName: "Cohere",
    baseUrl: "https://api.cohere.com/compatibility/v1",
    keyless: false,
    keyHint: "dashboard.cohere.com/api-keys",
  },
  deepseek: {
    displayName: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    keyless: false,
    keyHint: "platform.deepseek.com/api_keys",
  },
  xai: {
    displayName: "xAI (Grok)",
    baseUrl: "https://api.x.ai/v1",
    keyless: false,
    keyHint: "console.x.ai",
  },
  huggingface: {
    displayName: "Hugging Face",
    baseUrl: "https://router.huggingface.co/v1",
    keyless: false,
    keyHint: "huggingface.co/settings/tokens",
    fallbackModels: [
      "meta-llama/Llama-3.3-70B-Instruct",
      "meta-llama/Meta-Llama-3-8B-Instruct",
      "mistralai/Mistral-7B-Instruct-v0.3",
      "Qwen/Qwen2.5-72B-Instruct",
    ],
  },
  moonshot: {
    displayName: "Moonshot (Kimi)",
    baseUrl: "https://api.moonshot.ai/v1",
    keyless: false,
    keyHint: "platform.moonshot.ai/console/api-key",
  },
  minimax: {
    displayName: "MiniMax",
    baseUrl: "https://api.minimax.io/v1",
    keyless: false,
    keyHint: "platform.minimax.io",
  },
  venice: {
    displayName: "Venice AI",
    baseUrl: "https://api.venice.ai/api/v1",
    keyless: false,
    keyHint: "venice.ai/settings/api",
  },
  fireworks: {
    displayName: "Fireworks AI",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    keyless: false,
    keyHint: "fireworks.ai/account/api-keys",
  },
  together: {
    displayName: "Together AI",
    baseUrl: "https://api.together.xyz/v1",
    keyless: false,
    keyHint: "api.together.ai/settings/api-keys",
  },
  ollama: {
    displayName: "Ollama (local)",
    baseUrl: "http://localhost:11434/v1",
    // Not keyless: Ollama is frequently exposed beyond loopback (a LAN or
    // .local hostname) behind a reverse proxy that does require a key. The
    // prompt says the key is optional, so a plain local install just presses
    // Enter.
    keyless: false,
    promptUrl: true,
  },
  docker_model_runner: {
    displayName: "Docker Model Runner (local)",
    // Docker Desktop / Docker Engine's built-in runner. The host port only
    // answers once TCP is enabled (`docker desktop enable model-runner --tcp
    // 12434`); from inside a container use
    // http://model-runner.docker.internal/engines/v1 instead. Not keyless, for
    // the same reason as ollama: the prompt says the key is optional.
    baseUrl: "http://localhost:12434/engines/v1",
    keyless: false,
    promptUrl: true,
  },
  magnitude: {
    displayName: "Magnitude (local)",
    // Magnitude's local OpenAI-compatible server. Keyless on the machine it
    // runs on; any other device (WSL, a container, the LAN) must send the key
    // from Magnitude → Settings → Network access as a Bearer token. Not
    // keyless, so the wizard offers the optional key prompt.
    baseUrl: "http://localhost:10100/inference/v1",
    keyless: false,
    promptUrl: true,
  },
  ollama_cloud: {
    displayName: "Ollama Cloud",
    baseUrl: "https://ollama.com/v1",
    keyless: false,
    keyHint: "ollama.com/settings/api-keys",
  },
  llmproxy: {
    displayName: "llmproxy (local)",
    baseUrl: "http://localhost:8080/v1",
    // See the note on the ollama template: local by default, but reachable
    // (and key-protected) off-host often enough that the prompt must appear.
    keyless: false,
    promptUrl: true,
  },
  vercel: {
    displayName: "Vercel AI Gateway",
    baseUrl: "https://ai-gateway.vercel.sh/v1",
    keyless: false,
    keyHint: "vercel.com/account/tokens",
  },
  opencode_console: {
    // Formerly OpenCode Zen (https://opencode.ai/zen/v1). Console inference
    // serves the OpenAI-compatible API under /inference/openai/v1, but the
    // model list lives at /inference/v1/models (no /openai segment).
    // Free chat models answer 403 to clients other than OpenCode itself, even
    // with a key, so no free-model filter is applied.
    displayName: "OpenCode Console",
    baseUrl: "https://opencode.ai/inference/openai/v1",
    modelsUrl: "https://opencode.ai/inference/v1/models",
    keyless: false,
    keyHint: "opencode.ai/console (personal API key or service account key)",
  },
  bai: {
    displayName: "B.AI",
    baseUrl: "https://api.b.ai/v1",
    keyless: false,
    keyHint: "b.ai console (docs at docs.b.ai/llmservice/api/)",
  },
  xkiro: {
    displayName: "xKiro",
    baseUrl: "https://api.xkiro.com/v1",
    keyless: false,
    keyHint: "xkiro.com console — keys look like sk-xt-... (docs at docs.xkiro.com)",
  },
  aihubmix: {
    displayName: "AIHubMix",
    baseUrl: "https://aihubmix.com/v1",
    keyless: false,
    // AIHubMix multi-vendor gateway. The OpenAI-compatible API lives at
    // aihubmix.com/v1: GET /v1/models returns the standard {id, object,
    // owned_by} list and POST /v1/chat/completions answers 401 without a key
    // (checked November 2026). aihubmix.com/api/v1 is a catalog-only API
    // (entries carry model_id, not id, and /api/v1/chat/completions is a
    // 404), so it cannot serve as baseUrl.
    keyHint: "console.aihubmix.com (docs at docs.aihubmix.com)",
  },
  lunomi: {
    displayName: "Lunomi",
    baseUrl: "https://api.lunomi.io/v1",
    keyless: false,
    keyHint: "Get an API key at lunomi.io/keys. Model discovery requires a key.",
    modelFilter: [
      "deepseek-v4.1-flash-uncensored",
      "deepseek-v4.1-flash-uncensored-nothink",
      "qwen4-35b-a3b-uncensored",
      "qwen4-35b-a3b-uncensored-nothink",
    ],
  },
  "cheaper-inference": {
    displayName: "Cheaper Inference",
    baseUrl: "https://api.cheaperinference.com/v1",
    keyless: false,
    keyHint: "Create a key with Run inference access at cheaperinference.com/dashboard/keys.",
    modelsUrl: "https://api.cheaperinference.com/v1/models?type=text&streaming=true&feature=tool-use",
  },
  bambooed: {
    displayName: "Bambooed",
    baseUrl: "https://bambooed.ai/v1",
    keyless: false,
    // The catalog lists ids and thinking levels but no token limits; see
    // BAMBOOED_LIMITS.
    keyHint: "Create a key in your account at bambooed.ai (docs at bambooed.ai/llms.txt). Needs a paid plan or prepaid credits.",
  },
  atlara: {
    displayName: "Atlara",
    baseUrl: "https://api.atlara.ai/v1",
    keyless: false,
    // GET /v1/models also lists image, embedding and transcription models;
    // ?type=chat returns only chat models. Each entry carries context_length
    // and architecture.input_modalities, which fetchModels already reads.
    keyHint: "Get an API key at cloud.atlara.ai (docs at cloud.atlara.ai/docs). Model discovery requires a key.",
    modelsUrl: "https://api.atlara.ai/v1/models?type=chat",
  },
  hopscotch: {
    displayName: "Hopscotch",
    baseUrl: "https://api.hopscotchlabs.ai/v1",
    keyless: false,
    // GET /v1/models needs the key and lists 800+ ids, including image,
    // video and audio models. Ids are always provider/model; a bare id is
    // refused with 400 model_id_not_pinned. modelFilter keeps chat models
    // that handle pi's tool schemas.
    keyHint: "Get an API key at https://platform.hopscotchlabs.ai/keys (docs at docs.hopscotchlabs.ai). Model discovery requires a key.",
    modelFilter: [
      "z-ai/glm-5.3",
      "anthropic/claude-sonnet-5-5",
      "moonshot-kimi/kimi-k3.1-pro",
    ],
  },
  martllm: {
    displayName: "MartLLM",
    baseUrl: "https://api.martllm.com/v1",
    keyless: false,
    // GET /v1/models lists chat models only (image, video and speech models
    // sit behind ?type=), each with context_length and
    // architecture.input_modalities. Ids are maker/model. modelFilter keeps
    // chat models that handle pi's tool schemas.
    keyHint: "Get an API key at martllm.com/dashboard/keys (docs at martllm.com/docs). Prepaid credit.",
    modelFilter: [
      "deepseek/deepseek-v4-flash",
      "google/gemini-3.1-flash-lite",
      "z-ai/glm-5.3",
    ],
  },
  trustedrouter: {
    displayName: "TrustedRouter",
    baseUrl: "https://api.trustedrouter.com/v1",
    keyless: false,
    // GET /v1/models answers without a key in the OpenRouter-style
    // {"data": [...]} shape and also lists embedding, image, video and other
    // non-chat models. Each entry carries trustedrouter.supports_chat, which
    // fetchModels uses to keep the chat models.
    keyHint: "Create an API key at https://trustedrouter.com/console/api-keys (docs at https://trustedrouter.com/docs).",
  },
  droprouter: {
    displayName: "DropRouter",
    baseUrl: "https://droprouter.com/v1",
    keyless: false,
    // GET /v1/models is public and also lists image, video and embedding
    // models. Require live chat with tools on the OpenAI endpoint.
    keyHint: "Create a key at https://droprouter.com/#api-keys (docs at droprouter.com/docs). Prepaid credits.",
  },
  teamorouter: {
    displayName: "TeamoRouter",
    baseUrl: "https://api.teamorouter.com/v1",
    keyless: false,
    keyHint: "teamorouter.com — keys look like sk-teamo-... (docs at teamorouter.com/docs/api-integration)",
  },
  gmi: {
    displayName: "GMI Cloud",
    baseUrl: "https://api.gmi-serving.com/v1",
    keyless: false,
    // Inference is served from api.gmi-serving.com; console.gmicloud.ai is the
    // control plane (containers, clusters, sandboxes) and has no /chat/completions.
    keyHint: "console.gmicloud.ai → Organization Settings → API Keys (docs at docs.gmicloud.ai/inference-engine)",
  },
  tokenharbor: {
    displayName: "Token Harbor",
    baseUrl: "https://tokenharbor.ai/v1",
    keyless: false,
    // One "Universal Key" reaches every model; free models carry a ":free" id suffix.
    keyHint: "tokenharbor.ai/dashboard/api-keys (Universal Key, format thk_live_...; docs at tokenharbor.ai/docs)",
  },
  tokenrouter: {
    displayName: "TokenRouter",
    baseUrl: "https://api.tokenrouter.com/v1",
    keyless: false,
    // Multi-vendor gateway (a new-api deployment). GET /v1/models is key-gated
    // (it answers 401 "Invalid token" JSON without a key, where an unknown /v1
    // path answers 404 "Invalid URL" JSON), which is exactly what fetchModels
    // already sends, so no modelsUrl or fallbackModels override is needed.
    // Per-model prices are listed at tokenrouter.com/models.
    keyHint: "tokenrouter.com console (model prices at tokenrouter.com/models)",
  },
  atria_asi: {
    displayName: "Atria ASI",
    baseUrl: "https://discovery-api.intern-ai.org.cn/v1",
    keyless: false,
    // Atria moved here from api.atria-asi.ai, which now answers "410 Service
    // retired" (README of github.com/atria-asi/Atria-Dawn, October 2026). The
    // new address timed out when tried, so it has not been seen to answer.
    // Its model is Atria-Dawn: 512K context, text-only input.
    keyHint: "discovery.intern-ai.org.cn/token-plan (setup guide at github.com/atria-asi/Atria-Dawn)",
  },
  kilo: {
    displayName: "Kilo AI",
    baseUrl: "https://api.kilo.ai/api/gateway",
    keyless: false,
    // Multi-vendor gateway; the base path is /api/gateway, not /v1. GET
    // /api/gateway/models answers 200 without a key and returns an
    // OpenRouter-shaped {"data": [...]} catalog (~380 models, ids like
    // anthropic/claude-sonnet-5), so no modelsUrl or fallbackModels override
    // is needed. Inference itself needs a key and account credits.
    keyHint: "app.kilo.ai → Your Profile on your personal account (not an organization), at the bottom of the page; needs account credits (docs at kilo.ai/docs/gateway)",
  },
  modelscope: {
    displayName: "ModelScope",
    baseUrl: "https://api-inference.modelscope.cn/v1",
    keyless: false,
    // Alibaba's API-Inference service. GET /v1/models answers 200 without a
    // key in the plain OpenAI {"data": [...]} shape, so the default discovery
    // path works as is. Free tier is an account-wide 2,000 requests/day.
    keyHint: "modelscope.cn/my/myaccesstoken (SDK token, format ms-...; docs at modelscope.cn/docs/model-service/API-Inference/intro)",
  },
  aion_labs: {
    displayName: "Aion Labs",
    baseUrl: "https://api.aionlabs.ai/v1",
    keyless: false,
    // Aion's own API reference documents GET /v1/models as needing no
    // authentication and returning its array under a top-level "models" key
    // rather than "data". fetchModels normalizes that shape, so no modelsUrl
    // or fallbackModels override is needed. Four models as of
    // September 2026 (aion-2.0, aion-3.0, aion-3.0-mini, aion-rp-llama-3.1-8b).
    keyHint: "aionlabs.ai/app/api-keys (docs at aionlabs.ai/docs/api-reference)",
  },
  agnes_ai: {
    displayName: "Agnes AI",
    baseUrl: "https://apihub.agnes-ai.com/v1",
    keyless: false,
    // Multimodal gateway. GET /v1/models is key-gated (it answers 401 "Token
    // not provided", where an unknown /v1 path answers 404), which is exactly
    // what fetchModels already sends, so no override is needed. The catalog
    // also carries image and video model ids (agnes-image-*, agnes-video-*);
    // they are registered too and will show up in /model, but only the text
    // models serve chat/completions: the free flash tier (agnes-3.0-flash,
    // agnes-2.5-flash, agnes-2.0-flash) and the paid agnes-2.5-pro pair. No
    // modelFilter is set because the live id list could not be confirmed
    // without a key, and a filter that misses would register nothing.
    keyHint: "platform.agnes-ai.com → API Key management (keys look like sk-...; docs at wiki.agnes-ai.com)",
  },
  xiaomi_mimo: {
    displayName: "Xiaomi MiMo",
    baseUrl: "https://api.xiaomimimo.com/v1",
    keyless: false,
    // Xiaomi MiMo API Open Platform. GET /v1/models is key-gated (it answers
    // 401 "invalid_key" JSON without a key, where an unknown /v1 path answers
    // a 404 HTML page), which is exactly what fetchModels already sends, so no
    // modelsUrl or fallbackModels override is needed. The catalog may also
    // carry non-chat ids (e.g. mimo-v2-tts); no modelFilter is set because the
    // live id list could not be confirmed without a key, and a filter that
    // misses would register nothing.
    keyHint: "platform.xiaomimimo.com → API Keys (docs at mimo.mi.com/docs)",
  },
  openai: {
    displayName: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    keyless: false,
    // pi also ships OpenAI as a built-in provider; this template exists so an
    // OpenAI key can sit alongside the other compat providers. GET /v1/models
    // takes the same Bearer key and returns the plain {"data": [...]} shape.
    // The catalog also lists embedding, audio and image models that cannot
    // serve chat/completions; no modelFilter is set, because a curated list
    // would go stale faster than OpenAI renames its chat models.
    keyHint: "platform.openai.com/api-keys (paid; keys look like sk-...)",
  },
  anthropic: {
    displayName: "Anthropic (Claude)",
    baseUrl: "https://api.anthropic.com/v1",
    keyless: false,
    // Anthropic's OpenAI SDK compatibility layer: chat/completions accepts the
    // API key as a Bearer token, but GET /v1/models authenticates only with
    // x-api-key + anthropic-version, so fetchModels switches headers for this
    // host (see catalogHeaders). The catalog is {"data": [{id, ...}]}.
    // pi's built-in Anthropic provider speaks the native Messages API and
    // supports more (prompt caching, extended thinking); prefer it when you
    // do not need Claude registered as a compat provider.
    keyHint: "console.anthropic.com/settings/keys (paid; keys look like sk-ant-...)",
    fallbackModels: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-1"],
  },
  jetstream2: {
    displayName: "Jetstream2 (IU / ACCESS)",
    baseUrl: "https://llm.jetstream-cloud.org/api",
    keyless: false,
    // The Open WebUI proxy in front of Jetstream2's hosted models, the only
    // route reachable from the open internet: chat at /api/chat/completions,
    // catalog at /api/models in the {"data": [...]} shape, Bearer auth with an
    // Open WebUI key. The per-model vLLM routes (/<model>/v1) answer 401
    // outside Jetstream2/IU networks. fallbackModels holds the four models
    // documented at docs.jetstream-cloud.org/inference-service (October 2026)
    // and is used only if the catalog endpoint is missing, never on a 401.
    keyHint: "llm.jetstream-cloud.org → sign in with ACCESS → your name (lower left) → Settings → Account → API keys",
    fallbackModels: ["gpt-oss-120b", "muse-glimmer", "qwen-3.8-27b", "gemma-4-31b-it"],
  },
  openmathmodel: {
    displayName: "Open Math Model (Open Math OS)",
    baseUrl: "https://os.openmathmodel.org/v1",
    keyless: false,
    // Open Math OS, the SAIR Foundation's math-research platform. Keys are
    // per-team (teams are granted by application at openmathmodel.org) and
    // look like nuc_ak_ followed by 43 URL-safe characters. GET /v1/models is
    // key-gated (401 JSON "unauthenticated" without a key), which is exactly
    // what fetchModels already sends, so no modelsUrl or fallbackModels
    // override is needed. No modelFilter is set because the live id list could
    // not be confirmed without a key (verified November 2026).
    keyHint: "team API key from Open Math OS at os.openmathmodel.org (keys look like nuc_ak_...; teams by application at openmathmodel.org)",
  },
  // Below: providers llmproxy already offered, added here so both lists match.
  // Base URLs checked in December 2026.
  chutes: {
    displayName: "Chutes AI",
    baseUrl: "https://llm.chutes.ai/v1",
    keyless: false,
    keyHint: "chutes.ai → Get API key (prepaid credits; docs at chutes.ai/docs)",
  },
  deepinfra: {
    displayName: "DeepInfra",
    // The OpenAI-compatible API lives under /v1/openai. Its catalog also lists
    // embedding and media models.
    baseUrl: "https://api.deepinfra.com/v1/openai",
    keyless: false,
    keyHint: "deepinfra.com/dash/api_keys (docs at docs.deepinfra.com)",
  },
  hyperbolic: {
    displayName: "Hyperbolic",
    // The old api.hyperbolic.xyz/v1 API was decommissioned in 2026 (it answers
    // "This inference endpoint has been decommissioned"). This is its successor.
    baseUrl: "https://api.hyperbolic.ai/inference/v1",
    keyless: false,
    keyHint: "app.hyperbolic.ai/settings/api-keys (keys look like sk_live_...; needs a balance of at least $5)",
  },
  llm7: {
    displayName: "LLM7",
    baseUrl: "https://api.llm7.io/v1",
    keyless: false,
    keyHint: "dash.llm7.io (usage-based prices; docs at docs.llm7.io)",
  },
  nebius: {
    displayName: "Nebius Token Factory",
    // Formerly Nebius AI Studio (api.studio.nebius.com).
    baseUrl: "https://api.tokenfactory.nebius.com/v1",
    keyless: false,
    keyHint: "tokenfactory.nebius.com → API keys (docs at docs.tokenfactory.nebius.com)",
  },
  novita: {
    displayName: "Novita AI",
    baseUrl: "https://api.novita.ai/openai/v1",
    keyless: false,
    keyHint: "novita.ai → API Keys (docs at docs.novita.ai)",
  },
  ovhcloud: {
    displayName: "OVHcloud AI Endpoints",
    baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    // No keyHint: a hint makes the key required, and OVHcloud also allows
    // anonymous calls (2 requests per minute per IP and model).
    keyless: false,
  },
  pollinations: {
    displayName: "Pollinations",
    // The keyed API. The older anonymous text.pollinations.ai is not used here.
    baseUrl: "https://gen.pollinations.ai/v1",
    keyless: false,
    keyHint: "enter.pollinations.ai/keys (use a secret sk_... key, not pk_...; docs at gen.pollinations.ai/docs)",
    // /v1/models also lists image, audio and video models; this list is text only.
    modelsUrl: "https://gen.pollinations.ai/text/models",
    modelsIdField: "name",
  },
  requesty: {
    displayName: "Requesty",
    baseUrl: "https://router.requesty.ai/v1",
    keyless: false,
    keyHint: "app.requesty.ai → API Keys (docs at docs.requesty.ai)",
  },
  scaleway: {
    displayName: "Scaleway Generative APIs",
    baseUrl: "https://api.scaleway.ai/v1",
    keyless: false,
    keyHint: "Scaleway console → IAM → API keys (secret key; docs at scaleway.com/en/docs/generative-apis)",
  },
  custom: {
    displayName: "Custom Endpoint",
    baseUrl: "",
    keyless: false,
    promptUrl: true,
  },
  typesafe: {
    displayName: "TypeSafe",
    baseUrl: "https://api.typesafe.ai/v1",
    keyless: false,
    // Not a chat provider: the API serves no chat endpoint (chat/completions
    // and responses are 404). A saved login registers the typesafe_decide
    // tool instead of chat models; see the TypeSafe section in README.md.
    protocol: "typesafe",
    keyHint: "console.typesafe.ai/keys",
  },
};

/** Filter provider choices by their visible name or internal template key. */
export function filterProviderEntries<T extends { key: string; label: string }>(
  entries: T[],
  query: string,
): T[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return entries;
  return entries.filter(({ key, label }) => `${label} ${key}`.toLowerCase().includes(normalized));
}

// ─────────────────────────────────────────────────────────────────────────────
// Config
// ─────────────────────────────────────────────────────────────────────────────

const CONFIG_DIR = path.join(os.homedir(), ".config", "pi-openai-compat");
const CONFIG_PATH = path.join(CONFIG_DIR, "config.json");

// config.json holds every provider's API key in cleartext, so neither it nor
// its directory may be group- or world-readable. scripts/add-provider.sh already writes
// 0600; these constants keep the extension's own writes consistent with it.
export const CONFIG_DIR_MODE = 0o700;
export const CONFIG_FILE_MODE = 0o600;

/**
 * Tighten a path's permissions when they are broader than `mode`. Needed
 * because the `mode` option of writeFileSync/mkdirSync applies only at
 * creation time: a config.json written at 0644 by an earlier version keeps
 * that mode forever otherwise. A no-op on platforms without POSIX modes.
 */
export function restrictPermissions(target: string, mode: number): void {
  try {
    const current = fs.statSync(target).mode & 0o777;
    if ((current & ~mode) !== 0) fs.chmodSync(target, mode);
  } catch (e) {
    console.error(`[openai-compat:restrictPermissions] ${target}`, e);
  }
}

/** Create the config directory if absent, and keep it owner-only either way. */
function ensureConfigDir(): void {
  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: CONFIG_DIR_MODE });
    return;
  }
  restrictPermissions(CONFIG_DIR, CONFIG_DIR_MODE);
}

/**
 * Make sure the directory holding `file` exists and is owner-only, mirroring
 * ensureConfigDir for a redirected (test) file so production protection is
 * preserved and no real path is touched.
 */
function ensureParentDir(file: string): void {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: CONFIG_DIR_MODE });
    return;
  }
  restrictPermissions(dir, CONFIG_DIR_MODE);
}

function loadConfig(): ExtensionConfig {
  const empty: ExtensionConfig = { previousModel: null, providers: {} };
  try {
    const file = testConfigFilePath ?? CONFIG_PATH;
    if (testConfigFilePath) ensureParentDir(file);
    else ensureConfigDir();
    if (!fs.existsSync(file)) return empty;
    // Repair a config written before the extension enforced 0600.
    restrictPermissions(file, CONFIG_FILE_MODE);

    const raw = JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, unknown>;
    const config: ExtensionConfig = {
      previousModel: (raw.previousModel as any) ?? null,
      providers: (raw.providers as Record<string, ProviderConfig>) ?? {},
    };
    // Kept only when present, so saving never adds the key to a config that
    // did not have it.
    if (raw.promptCaching !== undefined) {
      config.promptCaching = raw.promptCaching as PromptCachingSetting;
    }

    // Migrate: cachedModels missing on older records.
    for (const key of Object.keys(config.providers)) {
      if (!Array.isArray(config.providers[key].cachedModels)) {
        config.providers[key].cachedModels = [];
      }
    }

    return config;
  } catch (e) {
    console.error("[openai-compat:loadConfig]", e);
    return empty;
  }
}

/** Test seam: when set, loadConfig/saveConfig use this file instead. */
let testConfigFilePath: string | null = null;

/**
 * Point loadConfig/saveConfig at a throwaway file (tests only). Pass null to
 * restore the real config path. Tests must restore when done.
 */
export function __setTestConfigFile(file: string | null): void {
  testConfigFilePath = file;
}

function saveConfig(config: ExtensionConfig): void {
  try {
    const file = testConfigFilePath ?? CONFIG_PATH;
    if (testConfigFilePath) ensureParentDir(file);
    else ensureConfigDir();
    fs.writeFileSync(file, JSON.stringify(config, null, 2), {
      encoding: "utf-8",
      mode: CONFIG_FILE_MODE,
    });
    restrictPermissions(file, CONFIG_FILE_MODE);
  } catch (e) {
    console.error("[openai-compat:saveConfig]", e);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Discovery-field auto-heal
//
// Providers saved before model-discovery overrides existed (modelsUrl/
// modelsIdField/modelsKeepTask) have none on their config, so /compat-refresh
// and the session_start rehydrate hit the broken default <baseUrl>/models path
// (e.g. Cloudflare Workers AI's 405). When a provider's saved baseUrl still
// matches its template — so we can recover any account-id/slug placeholders —
// we backfill the discovery fields from the template. Providers whose baseUrl
// no longer matches the template (e.g. after the provider changed hosts) can't
// be healed safely and are reported so the user can re-run /compat-login.
// ─────────────────────────────────────────────────────────────────────────────

/** Placeholders that may appear in a template's baseUrl / modelsUrl. */
const URL_PLACEHOLDERS = ["YOUR_ACCOUNT_ID", "YOUR_GATEWAY_SLUG", "YOUR_PROVIDER"];

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Recover placeholder values by matching a saved URL against a template URL.
 * Returns a map (possibly empty when the template has no placeholders) when the
 * saved URL is consistent with the template, or null when it isn't — which we
 * treat as "this provider can't be healed automatically".
 */
function recoverPlaceholders(templateUrl: string, savedUrl: string): Record<string, string> | null {
  // Tolerate trailing-slash differences the same way the rest of the code does
  // (e.g. baseUrl.replace(/\/+$/, "")), so a saved URL that differs only by a
  // trailing slash still heals instead of being marked stale.
  const tpl = templateUrl.replace(/\/+$/, "");
  const saved = savedUrl.replace(/\/+$/, "");
  const order: string[] = [];
  const placeholderRe = new RegExp(URL_PLACEHOLDERS.join("|"), "g");
  let source = "^";
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = placeholderRe.exec(tpl)) !== null) {
    source += escapeRegex(tpl.slice(lastIndex, m.index)) + "([^/]+)";
    order.push(m[0]);
    lastIndex = m.index + m[0].length;
  }
  source += escapeRegex(tpl.slice(lastIndex)) + "$";

  const match = new RegExp(source).exec(saved);
  if (!match) return null;
  const out: Record<string, string> = {};
  order.forEach((name, i) => { out[name] = match[i + 1]; });
  return out;
}

function applyPlaceholders(url: string, values: Record<string, string>): string {
  let out = url;
  for (const [name, value] of Object.entries(values)) out = out.split(name).join(value);
  return out;
}

/**
 * Backfill missing discovery fields on saved providers from their template.
 * Mutates `config` in place; the caller is responsible for persisting when
 * `healed` is non-empty. `stale` lists the provider *keys* that need a manual
 * re-login (the caller resolves display names and dedupes notifications).
 */
export function migrateDiscoveryFields(config: ExtensionConfig): { healed: string[]; stale: string[] } {
  const healed: string[] = [];
  const stale: string[] = [];

  for (const [key, p] of Object.entries(config.providers)) {
    const tpl = TEMPLATES[key];
    if (!tpl?.modelsUrl) continue;   // no matching template, or template needs no overrides
    if (p.modelsUrl) continue;       // already set (fresh login or manual edit) — never clobber

    const values = recoverPlaceholders(tpl.baseUrl, p.baseUrl);
    if (!values) { stale.push(key); continue; }

    p.modelsUrl = applyPlaceholders(tpl.modelsUrl, values);
    p.modelsIdField = tpl.modelsIdField;
    p.modelsKeepTask = tpl.modelsKeepTask;
    healed.push(p.displayName);
  }

  return { healed, stale };
}

// ─────────────────────────────────────────────────────────────────────────────
// Networking
// ─────────────────────────────────────────────────────────────────────────────

export function isLocalUrl(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname.endsWith(".local") ||
      hostname.endsWith(".localhost")
    );
  } catch {
    return false;
  }
}

/** Cap on how much of an upstream error body is surfaced to the user. */
export const MAX_ERROR_BODY = 500;

/** An Error from fetchModels carrying the upstream HTTP status, when it had one. */
export type CatalogError = Error & { status?: number };

/**
 * True when a catalog fetch failed because the credential was rejected.
 *
 * This is the distinction that makes fallbackModels safe to use. A fallback
 * list exists for endpoints that publish no catalog, so it should stand in for
 * a missing endpoint and never for a bad key: falling back on a 401 would save
 * a provider that looks healthy in /model and fails on every completion, which
 * is worse than refusing the login. A network error (no status) is treated as
 * non-auth, so an offline or unreachable host still gets the fallback.
 */
export function isAuthFailure(err: unknown): boolean {
  const status = (err as CatalogError | null)?.status;
  return status === 401 || status === 403;
}

/** Optional per-provider overrides controlling how /models is fetched. */
interface FetchOverrides {
  /** Full URL to fetch instead of `<baseUrl>/models`. */
  url?: string;
  /** Field on each entry that holds the upstream id (default `id`). */
  idField?: string;
  /** Keep only entries whose `task.name` matches (case-insensitive). */
  keepTask?: string;
}

/** Version header Anthropic requires on its native endpoints, /v1/models included. */
export const ANTHROPIC_VERSION = "2023-06-01";

/**
 * Request headers for a model-catalog fetch.
 *
 * Every OpenAI-compatible catalog takes the key as a Bearer token. Anthropic
 * is the exception: its OpenAI compatibility layer accepts Bearer on
 * chat/completions, but GET /v1/models authenticates only with x-api-key plus
 * anthropic-version, and answers 401 to a Bearer API key. The host check keeps
 * this to api.anthropic.com, so no other provider ever sees these headers.
 */
export function catalogHeaders(url: string, apiKey: string | null): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (!apiKey) return headers;
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    // An unparsable URL fails in fetch() itself; Bearer is the safe default here.
  }
  if (host === "api.anthropic.com") {
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = ANTHROPIC_VERSION;
  } else {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }
  return headers;
}

// A stale Cloudflare catalog must not put retired Workers AI IDs back.
const RETIRED_WORKERS_AI_MODELS = new Set([
  "@cf/qwen/qwen3-30b-a3b-fp8",
  "@cf/deepseek-ai/deepseek-r1-distill-qwen-32b",
]);

function isCloudflareCatalog(baseUrl: string): boolean {
  try {
    const { protocol, hostname, pathname } = new URL(baseUrl);
    return protocol === "https:" && (
      (hostname === "api.cloudflare.com" && /^\/client\/v4\/accounts\/[^/]+\/ai\//.test(pathname)) ||
      hostname === "gateway.ai.cloudflare.com"
    );
  } catch {
    return false;
  }
}

export async function fetchModels(
  baseUrl: string,
  apiKey: string | null,
  overrides: FetchOverrides = {},
): Promise<CachedModel[]> {
  // Honor a per-provider override (e.g. Cloudflare Workers AI's
  // catalog is at /ai/models/search). Fall back to <baseUrl>/models otherwise.
  const url = overrides.url ?? `${baseUrl.replace(/\/+$/, "")}/models`;
  const idField = overrides.idField ?? "id";
  const keepTask = overrides.keepTask;

  const options = { headers: catalogHeaders(url, apiKey), signal: AbortSignal.timeout(30_000) };
  const request = () => fetch(url, options).catch(() => {
    throw new Error(options.signal.aborted ? "Catalog request timed out." : "Could not reach the model catalog.");
  });
  let resp = await request();
  // Retry only a read-only catalog GET. Leave explicit wait instructions to the caller.
  if ([502, 503, 504].includes(resp.status) && !resp.headers?.has("retry-after") &&
      resp.headers?.get("cf-mitigated") !== "challenge") {
    await resp.body?.cancel().catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 500));
    resp = await request();
  }
  if (!resp.ok) {
    // Gateways can reflect credentials in the request URL or the response body.
    await resp.body?.cancel().catch(() => {});
    // Carry the status on the error. Callers need to tell "this endpoint is
    // not there" from "your key is wrong", and parsing it back out of the
    // message would break the moment the wording changes.
    // A Cloudflare browser check is about the network, not the key, and its
    // body is an HTML page that says neither.
    const detail = resp.headers?.get("cf-mitigated") === "challenge"
      ? "Cloudflare asked for a browser check, so the request never reached the provider. The key was not tested; try another network or ask the provider to allow yours."
      : "Model catalog request failed.";
    const err = new Error(`HTTP ${resp.status}: ${detail}`) as CatalogError;
    err.status = resp.status;
    throw err;
  }

  // Normalize the various shapes /models can return:
  //   - OpenAI style:                  {"data": [...]}
  //   - Cloudflare / some gateways:    {"result": [...]}
  //   - Aion Labs:                     {"models": [...]}
  //   - Together (and a few others):   [...]   (bare JSON array)
  const json: unknown = await resp.json().catch(() => {
    throw new Error(options.signal.aborted ? "Catalog request timed out." : "Invalid model catalog JSON.");
  });
  let raw: RawModel[] | undefined;
  if (Array.isArray(json)) {
    raw = json as RawModel[];
  } else if (json && typeof json === "object") {
    const obj = json as { data?: unknown; result?: unknown; models?: unknown };
    if (Array.isArray(obj.data)) raw = obj.data as RawModel[];
    else if (Array.isArray(obj.result)) raw = obj.result as RawModel[];
    else if (Array.isArray(obj.models)) raw = obj.models as RawModel[];
  }
  if (!raw) {
    // `url` may be an override (e.g. /catalog/models, /ai/models/search), so
    // keep the wording generic rather than referring specifically to /models.
    throw new Error(
      `Unexpected model catalog payload shape ` +
      `(expected an array or an object with a "data", "result" or "models" array).`
    );
  }

  const cloudflare = isCloudflareCatalog(baseUrl);
  // Refresh and startup also use this path, without the login template.
  const hopscotch = baseUrl.replace(/\/+$/, "") === TEMPLATES.hopscotch.baseUrl;
  return raw
    .filter((m) => {
      // Some catalogs (Cheaper Inference, NVIDIA) publish each model's endpoints.
      // One that lists endpoints but not Chat Completions cannot serve pi.
      if (Array.isArray(m.supported_endpoints) && !m.supported_endpoints.includes("/v1/chat/completions")) {
        return false;
      }
      if (normalizeEndpoint(baseUrl) === TEMPLATES.martllm.baseUrl &&
          !(m.available === true && m.supports_tools === true && Array.isArray(m.supported_parameters) &&
            m.supported_parameters.includes("tools") && typeof m.id === "string" &&
            TEMPLATES.martllm.modelFilter?.includes(m.id))) return false;
      if (normalizeEndpoint(baseUrl) === TEMPLATES.trustedrouter.baseUrl &&
          !(typeof m.id === "string" && !m.id.startsWith("trustedrouter/") &&
            isRecord(m.trustedrouter) && m.trustedrouter.supports_chat === true &&
            Array.isArray(m.supported_parameters) && m.supported_parameters.includes("tools"))) return false;
      if (normalizeEndpoint(baseUrl) === TEMPLATES.droprouter.baseUrl) {
        const endpoints = isRecord(m.capabilities) && m.capabilities.endpoints;
        const chat = isRecord(endpoints) && endpoints["/v1/chat/completions"];
        return m.type === "chat" && m.status === "live" && isRecord(chat) && chat.tools === true;
      }
      if (keepTask === undefined) return true;
      const taskName = m.task?.name ?? "";
      return taskName.toLowerCase() === keepTask.toLowerCase();
    })
    .map((m) => {
      // Coerce the id field defensively: some upstreams expose a numeric id,
      // and storing a non-string would break the localeCompare sort below.
      const rawId = (m as Record<string, unknown>)[idField];
      const id =
        typeof rawId === "string" ? rawId :
        typeof rawId === "number" ? String(rawId) :
        "";
      const top = isRecord(m.top_provider) ? m.top_provider : {};
      const arch = isRecord(m.architecture) ? m.architecture : {};
      return {
        id,
        contextWindow:
          normalizeTokenCount(m.context_window, MAX_CONTEXT_WINDOW) ??
          normalizeTokenCount(m.context_length, MAX_CONTEXT_WINDOW) ??
          normalizeTokenCount(m.max_input_tokens, MAX_CONTEXT_WINDOW) ??
          normalizeTokenCount(m.max_model_len, MAX_CONTEXT_WINDOW) ??
          normalizeTokenCount(m.max_context_length, MAX_CONTEXT_WINDOW) ??
          normalizeTokenCount(top.context_length, MAX_CONTEXT_WINDOW),
        maxTokens:
          normalizeTokenCount(m.max_tokens, MAX_OUTPUT_TOKENS) ??
          normalizeTokenCount(m.max_output_tokens, MAX_OUTPUT_TOKENS) ??
          normalizeTokenCount(m.max_completion_tokens, MAX_OUTPUT_TOKENS) ??
          normalizeTokenCount(top.max_completion_tokens, MAX_OUTPUT_TOKENS),
        ...normalizeRawCapabilities(m),
        input: normalizeInput(m.input) ?? normalizeInput(m.input_modalities) ??
          normalizeInput(arch.input_modalities) ??
          (isRecord(m.capabilities) && typeof m.capabilities.vision === "boolean"
            ? (m.capabilities.vision ? ["text", "image"] : ["text"])
            : undefined),
      };
    })
    .filter((m) => !hopscotch || TEMPLATES.hopscotch.modelFilter?.includes(m.id))
    .filter((m) => Boolean(m.id) && !(cloudflare && RETIRED_WORKERS_AI_MODELS.has(m.id)))
    .sort((a, b) => a.id.localeCompare(b.id));
}

// ─────────────────────────────────────────────────────────────────────────────
// Provider registration helpers
// ─────────────────────────────────────────────────────────────────────────────

/** The two pi-ai catalog functions this extension reads. */
export interface PiAiCatalog {
  getProviders: () => unknown;
  getModels: (provider: string) => unknown;
}

/**
 * Where pi's built-in catalog may live, in the order tried. Pi maps all of
 * these to its own host copy of pi-ai, so pi-ai stays a dev dependency only.
 * `getProviders`/`getModels` moved from the pi-ai root to `/compat`; pi still
 * aliases the root to `/compat` for extensions, but has said that alias will
 * be removed, and older pi only has the legacy `@mariozechner` root.
 */
export const PI_AI_CATALOG_SPECIFIERS = [
  "@earendil-works/pi-ai/compat",
  "@mariozechner/pi-ai/compat",
  "@earendil-works/pi-ai",
  "@mariozechner/pi-ai",
] as const;

/**
 * Find pi's built-in catalog without a static import. A static import of a
 * module pi no longer provides would stop the whole extension from loading;
 * here a missing or changed module only costs the native-catalog inference,
 * and every provider still registers.
 */
export async function importPiAiCatalog(
  specifiers: readonly string[] = PI_AI_CATALOG_SPECIFIERS,
  importer: (specifier: string) => Promise<unknown> = (specifier) => import(specifier),
): Promise<PiAiCatalog | undefined> {
  for (const specifier of specifiers) {
    try {
      const mod = await importer(specifier);
      if (isRecord(mod) && typeof mod.getProviders === "function" && typeof mod.getModels === "function") {
        return mod as unknown as PiAiCatalog;
      }
    } catch {
      // Not provided by this pi; try the next name.
    }
  }
  return undefined;
}

/** Read every model from pi's built-in catalog, or nothing if it is unavailable. */
export function loadNativeCatalogModels(catalog: PiAiCatalog | undefined): NativeCatalogModel[] {
  const models: NativeCatalogModel[] = [];
  if (!catalog) return models;
  try {
    const providerIds = catalog.getProviders();
    if (!Array.isArray(providerIds)) return models;
    const getModelsForProvider = catalog.getModels;
    for (const provider of providerIds) {
      if (typeof provider !== "string") continue;
      try {
        const providerModels = getModelsForProvider(provider);
        if (!Array.isArray(providerModels)) continue;
        for (const model of providerModels) {
          if (isRecord(model) && typeof model.id === "string") models.push(model as unknown as NativeCatalogModel);
        }
      } catch {
        // One unavailable provider must not prevent inference for the rest.
      }
    }
  } catch {
    // Capability inference is an enhancement; a missing catalog must never
    // prevent the extension from registering providers.
  }
  return models;
}

/** Model IDs can carry a routing suffix such as `:free`. */
function withoutFreeSuffix(id: string): string {
  // Only strip the known gateway suffix. Ollama-style tags (`:8b`,
  // `:latest`) are part of the model identity and must not match a different
  // bare model id.
  return id.endsWith(":free") ? id.slice(0, -":free".length) : id;
}

/** The final path segment of a namespaced model id (`vendor/model` -> `model`). */
function bareModelId(id: string): string {
  const slashIndex = id.lastIndexOf("/");
  return slashIndex >= 0 ? id.slice(slashIndex + 1) : id;
}

/**
 * True when two ids may name the same model despite a namespace difference.
 *
 * Only a *bare* id on one side may be bridged to a namespaced id on the other:
 * two explicit namespaces (`other-vendor/x` vs `vendor/x`) belong to different
 * vendors and must never be matched through their shared basename.
 */
function idsMayAlias(compatId: string, nativeId: string): boolean {
  if (compatId === nativeId) return true;
  const compatBare = bareModelId(withoutFreeSuffix(compatId)).trim();
  const nativeBare = bareModelId(withoutFreeSuffix(nativeId)).trim();
  if (!compatBare || !nativeBare) return false;
  const compatNamespaced = compatId.includes("/");
  const nativeNamespaced = nativeId.includes("/");
  if (compatNamespaced && nativeNamespaced) return false;
  return compatBare === nativeBare;
}

/** Endpoint normalization is hot; cache it so a catalog is parsed once. */
const endpointCache = new Map<string, string>();

function normalizeEndpoint(url: string | undefined): string {
  if (!url) return "";
  const cached = endpointCache.get(url);
  if (cached !== undefined) return cached;
  let normalized: string;
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    // URL normalizes the hostname case. Keep the path and query
    // case-sensitive: different tenants or routes are not interchangeable.
    normalized = parsed.toString().replace(/\/+$/, "");
  } catch {
    normalized = url.replace(/\/+$/, "");
  }
  endpointCache.set(url, normalized);
  return normalized;
}

interface NativeModelIndex {
  byId: Map<string, NativeCatalogModel[]>;
  byStrippedId: Map<string, NativeCatalogModel[]>;
  byEndpoint: Map<string, NativeCatalogModel[]>;
}

/**
 * Index of pi's built-in catalog, built once per catalog array so that
 * inference is a lookup instead of a scan over every model for every model.
 */
const nativeIndexCache = new WeakMap<object, NativeModelIndex>();

function indexNativeModels(nativeModels: readonly NativeCatalogModel[]): NativeModelIndex {
  const cached = nativeIndexCache.get(nativeModels as object);
  if (cached) return cached;
  const index: NativeModelIndex = {
    byId: new Map(),
    byStrippedId: new Map(),
    byEndpoint: new Map(),
  };
  const push = (map: Map<string, NativeCatalogModel[]>, key: string, model: NativeCatalogModel) => {
    const bucket = map.get(key);
    if (bucket) bucket.push(model);
    else map.set(key, [model]);
  };
  for (const model of nativeModels) {
    push(index.byId, model.id, model);
    const stripped = withoutFreeSuffix(model.id);
    if (stripped !== model.id) push(index.byStrippedId, stripped, model);
    const endpoint = normalizeEndpoint(model.baseUrl);
    if (endpoint) push(index.byEndpoint, endpoint, model);
  }
  nativeIndexCache.set(nativeModels as object, index);
  return index;
}

/**
 * Infer a compat model's reasoning capability from pi's built-in catalog.
 *
 * Matching is deliberately conservative:
 *   - exact IDs win over namespaced/bare IDs;
 *   - a `:free` routing suffix is ignored when looking for the underlying ID;
 *   - cross-provider matches must all agree on reasoning;
 *   - thinking maps and transport flags are copied only for an exact
 *     same-endpoint, same-API match.
 *
 * An explicit `reasoning` value in config or in the provider catalog always
 * wins over inference; callers apply that rule before using this result.
 */
export function inferNativeModelMetadata(
  modelId: string,
  nativeModels: readonly NativeCatalogModel[],
  compatBaseUrl?: string,
): Pick<NativeCatalogModel, "reasoning" | "thinkingLevelMap" | "compat"> | undefined {
  const index = indexNativeModels(nativeModels);

  // Exact IDs are safe to match across providers. The known `:free` routing
  // alias is stripped on both sides, so `x` matches `x:free` in either
  // direction.
  const exact = new Set<NativeCatalogModel>();
  for (const id of new Set([modelId, withoutFreeSuffix(modelId)])) {
    for (const model of index.byId.get(id) ?? []) exact.add(model);
    for (const model of index.byStrippedId.get(id) ?? []) exact.add(model);
  }

  let candidates = [...exact];
  const endpoint = normalizeEndpoint(compatBaseUrl);

  if (candidates.length === 0 && endpoint) {
    // A namespace difference is only safe to bridge within the same endpoint,
    // and only when one of the two ids is bare.
    candidates = (index.byEndpoint.get(endpoint) ?? []).filter((model) =>
      model.api === "openai-completions" && idsMayAlias(modelId, model.id));
  }
  if (candidates.length === 0) return undefined;

  const sameEndpoint = endpoint
    ? candidates.filter((model) =>
      model.api === "openai-completions" && normalizeEndpoint(model.baseUrl) === endpoint,
    )
    : [];
  const source = sameEndpoint.length > 0 ? sameEndpoint : candidates;

  const reasoningValues = new Set(
    source
      .map((model) => model.reasoning)
      .filter((reasoning): reasoning is boolean => typeof reasoning === "boolean"),
  );
  if (reasoningValues.size !== 1) return undefined;

  const inferred: Pick<NativeCatalogModel, "reasoning" | "thinkingLevelMap" | "compat"> = {
    reasoning: reasoningValues.values().next().value as boolean,
  };

  // A same-endpoint model is the same model behind the same OpenAI transport,
  // so pi's per-model thinking map and compatibility flags are authoritative.
  if (sameEndpoint.length === 1) {
    const native = sameEndpoint[0];
    if (native.thinkingLevelMap) inferred.thinkingLevelMap = native.thinkingLevelMap;
    if (isRecord(native.compat)) inferred.compat = native.compat;
  }

  return inferred;
}

// ─────────────────────────────────────────────────────────────────────────────
// Prompt caching
//
// pi decides when to cache (its cacheRetention setting or PI_CACHE_RETENTION);
// a model's compat flags decide how the request asks for it. A compat model is
// registered as plain openai-completions, so pi cannot tell that an id like
// anthropic/claude-sonnet-5 behind OpenRouter or llmproxy needs Anthropic
// cache_control markers to be cached at all. promptCaching supplies those flags.
// ─────────────────────────────────────────────────────────────────────────────

const CACHE_FORMATS = new Set(["auto", "anthropic", "openai", "none"]);
const CACHE_KEY_MODES = new Set(["auto", "enabled", "disabled"]);

/** Published lifetimes: Anthropic 5 minutes / 1 hour, OpenAI in-memory / 24 hours. */
const ANTHROPIC_CACHE_LIFETIMES = { short: 300, long: 3_600 };
const OPENAI_CACHE_LIFETIMES = { short: 300, long: 86_400 };

/**
 * Apply one settings layer. `retention` and `enabled` are two spellings of one
 * switch, reconciled per layer: a layer that sets retention "short" or "long"
 * turns caching on (unless the same layer says enabled: false), retention
 * "none" turns it off, and turning caching on over an inherited "none"
 * restores "short".
 */
function overlayCaching(base: ResolvedPromptCaching, raw: unknown): ResolvedPromptCaching {
  if (typeof raw === "boolean") raw = { enabled: raw };
  if (!isRecord(raw)) return base;
  const out = { ...base };
  const hasEnabled = typeof raw.enabled === "boolean";
  if (hasEnabled) out.enabled = raw.enabled as boolean;
  if (typeof raw.format === "string" && CACHE_FORMATS.has(raw.format)) {
    out.format = raw.format as ResolvedPromptCaching["format"];
  }
  if (raw.retention === "none") {
    out.retention = "none";
    out.enabled = false;
  } else if (raw.retention === "short" || raw.retention === "long") {
    out.retention = raw.retention;
    if (!hasEnabled) out.enabled = true;
  }
  if (out.enabled && out.retention === "none") out.retention = "short";
  if (raw.warming === "off" || raw.warming === "on") out.warming = raw.warming;
  if (typeof raw.promptCacheKey === "string" && CACHE_KEY_MODES.has(raw.promptCacheKey)) {
    out.promptCacheKey = raw.promptCacheKey as ResolvedPromptCaching["promptCacheKey"];
  }
  return out;
}

/** Defaults: caching on at the 5-minute tier, warming off. */
export const PROMPT_CACHING_DEFAULTS: Readonly<ResolvedPromptCaching> = Object.freeze({
  enabled: true, format: "auto", retention: "short", warming: "off", promptCacheKey: "auto",
});

/**
 * Effective prompt-caching settings: defaults, then the top-level value, then
 * the provider's own. Invalid values are ignored, so a typo in the hand-edited
 * config never produces a flag pi does not understand. `enabled` is false
 * exactly when `retention` is "none".
 */
export function resolvePromptCaching(globalSetting?: unknown, providerSetting?: unknown): ResolvedPromptCaching {
  const out = overlayCaching(overlayCaching({ ...PROMPT_CACHING_DEFAULTS }, globalSetting), providerSetting);
  if (!out.enabled) out.retention = "none";
  return out;
}

/** True for ids that name a Claude model, bare or namespaced. */
export function isClaudeModelId(id: string): boolean {
  const lower = id.toLowerCase();
  return lower.includes("claude") || lower.startsWith("anthropic/");
}

/**
 * Hosts known to forward Anthropic cache_control markers on an OpenAI-shaped
 * request: OpenRouter, Anthropic's own OpenAI-compatible endpoint, and a
 * local proxy (llmproxy, LiteLLM and the like on localhost or a .local name).
 * "auto" sends markers only there; any other host needs format "anthropic".
 */
export function forwardsAnthropicMarkers(baseUrl?: string): boolean {
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host === "openrouter.ai" || host.endsWith(".openrouter.ai")) return true;
    if (host === "api.anthropic.com") return true;
  } catch {
    return false;
  }
  return isLocalUrl(baseUrl);
}

function isOpenAIHost(baseUrl?: string): boolean {
  try {
    return new URL(baseUrl ?? "").hostname.toLowerCase() === "api.openai.com";
  } catch {
    return false;
  }
}

/**
 * The compat flags and cache lifetimes that ask for prompt caching on one
 * model, or undefined when caching is off (or format is "none").
 *
 * Lifetimes are what make a model eligible for pi's cache warming, so they
 * are returned only with warming "on". With warming "off" (the default) pi
 * never warms these models, whatever its own cacheWarming setting says.
 */
export function promptCachingFor(
  modelId: string,
  baseUrl: string | undefined,
  caching: ResolvedPromptCaching | undefined,
): { compat: Record<string, unknown>; promptCache: PromptCacheLifetimes } | undefined {
  if (!caching?.enabled || caching.retention === "none" || caching.format === "none") return undefined;
  const long = caching.retention === "long";
  const anthropic = caching.format === "anthropic" ||
    (caching.format === "auto" && isClaudeModelId(modelId) && forwardsAnthropicMarkers(baseUrl));
  if (anthropic) {
    return {
      compat: { cacheControlFormat: "anthropic", supportsLongCacheRetention: long },
      promptCache: caching.warming !== "on" ? {}
        : long ? { ...ANTHROPIC_CACHE_LIFETIMES } : { short: ANTHROPIC_CACHE_LIFETIMES.short },
    };
  }
  // OpenAI-style: the upstream caches automatically, so only the routing key
  // and (on OpenAI itself) long retention are worth asking for. Long retention
  // is refused elsewhere because other OpenAI-compatible servers may reject
  // prompt_cache_retention outright.
  const openai = isOpenAIHost(baseUrl);
  const longHere = long && openai;
  return {
    compat: { promptCacheKeyMode: caching.promptCacheKey, supportsLongCacheRetention: longHere },
    promptCache: openai && caching.warming === "on"
      ? (longHere ? { ...OPENAI_CACHE_LIFETIMES } : { short: OPENAI_CACHE_LIFETIMES.short })
      : {},
  };
}

function normalizeLifetimes(value: unknown): PromptCacheLifetimes | undefined {
  if (!isRecord(value)) return undefined;
  const out: PromptCacheLifetimes = {};
  for (const tier of ["short", "long"] as const) {
    const v = value[tier];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) out[tier] = Math.floor(v);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Token limits documented at bambooed.ai/llms.txt; its catalog omits them. */
const BAMBOOED_LIMITS: Record<string, { contextWindow: number; maxTokens?: number }> = {
  "panda-1": { contextWindow: 32_768 },
  "panda-1-mini": { contextWindow: 16_384 },
  // The output limit leaves room for a prompt inside the 8K window.
  "panda-1-nano": { contextWindow: 8_192, maxTokens: 2_048 },
  // A page needs a long answer; 12,288 is the budget Bambooed recommends.
  "pandesign-1": { contextWindow: 32_768, maxTokens: 12_288 },
  // It may route to any Panda model, so use the smallest window.
  "bambooed-auto": { contextWindow: 8_192, maxTokens: 2_048 },
};

export function buildProviderModels(
  models: CachedModel[],
  nativeModels: readonly NativeCatalogModel[] = [],
  compatBaseUrl?: string,
  caching?: ResolvedPromptCaching,
) {
  const directLongCat = normalizeEndpoint(compatBaseUrl) === TEMPLATES.longcat.baseUrl;
  const bambooed = normalizeEndpoint(compatBaseUrl) === TEMPLATES.bambooed.baseUrl;
  return models.map((m) => {
    const id = m.id;
    const longCat25 = directLongCat && id === "LongCat-2.5";
    const limits = bambooed ? BAMBOOED_LIMITS[id] : undefined;
    const inferred = inferNativeModelMetadata(id, nativeModels, compatBaseUrl);
    // cachedModels is a hand-editable file, so every field is validated at
    // this single choke point before pi sees it.
    const explicitReasoning = typeof m.reasoning === "boolean" ? m.reasoning : undefined;
    const explicitMap = normalizeThinkingLevelMap(m.thinkingLevelMap);
    // A hand-written thinking map is an explicit statement that the model
    // thinks; without it pi would ignore the map entirely.
    const reasoning = explicitReasoning ??
      (hasPositiveThinkingLevel(explicitMap) ? true : undefined) ??
      (longCat25 ? false : inferred?.reasoning) ??
      false;
    const thinkingLevelMap = explicitMap ?? (reasoning ? inferred?.thinkingLevelMap : undefined);
    const explicitCompat = isRecord(m.compat) ? m.compat : undefined;
    // The direct Chat Completions API documents system messages and max_tokens.
    const longCatCompat = longCat25 ? {
      supportsDeveloperRole: false,
      supportsStore: false,
      supportsReasoningEffort: false,
      maxTokensField: "max_tokens" as const,
    } : undefined;
    const baseCompat = longCatCompat
      ? { ...longCatCompat, ...explicitCompat }
      : explicitCompat ?? (reasoning ? inferred?.compat : undefined);
    // Caching flags fill in underneath: a hand-written or catalog flag wins.
    const cachingHints = promptCachingFor(id, compatBaseUrl, caching);
    const compat = cachingHints ? { ...cachingHints.compat, ...(baseCompat ?? {}) } : baseCompat;
    const promptCache = normalizeLifetimes(m.promptCache) ??
      normalizeLifetimes(cachingHints?.promptCache);
    return {
      id,
      name: id,
      reasoning,
      input: m.input ?? ((longCat25 ? ["text", "image"] : ["text"]) as ModelInput[]),
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      // Re-validated here as well as at fetch time: cachedModels is a
      // hand-editable file, so this is the single choke point pi sees.
      contextWindow: normalizeTokenCount(m.contextWindow, MAX_CONTEXT_WINDOW) ?? limits?.contextWindow ?? (longCat25 ? 1_048_576 : 128_000),
      maxTokens: normalizeTokenCount(m.maxTokens, MAX_OUTPUT_TOKENS) ?? limits?.maxTokens ?? (longCat25 ? 262_144 : 4_096),
      ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
      ...(m.samplingParams ? { samplingParams: m.samplingParams } : {}),
      ...(compat ? { compat } : {}),
      ...(promptCache ? { promptCache } : {}),
    };
  });
}

/**
 * Carry hand-edited capability metadata (reasoning / input / contextWindow /
 * maxTokens) forward from the previous cache when a fresh /models fetch omits
 * it. The fetched list decides which ids exist; the old cache only fills gaps,
 * so a provider that does report a field always wins.
 */
export function mergeModelMetadata(previous: CachedModel[], fetched: CachedModel[]): CachedModel[] {
  const prior = new Map(previous.map((m) => [m.id, m]));
  return fetched.map((m) => {
    const old = prior.get(m.id);
    if (!old) return m;
    return {
      ...m,
      contextWindow: m.contextWindow ?? old.contextWindow,
      maxTokens: m.maxTokens ?? old.maxTokens,
      reasoning: m.reasoning ?? old.reasoning,
      input: m.input ?? old.input,
      // A hand-written map wins: the catalog can now supply a derived map,
      // and README promises /compat-refresh keeps hand-edited fields.
      thinkingLevelMap: old.thinkingLevelMap ?? m.thinkingLevelMap,
      samplingParams: m.samplingParams ?? old.samplingParams,
      compat: m.compat ?? old.compat,
      promptCache: m.promptCache ?? old.promptCache,
    };
  });
}

/**
 * Stand-in API key for providers that genuinely use none. pi's registerProvider
 * throws `"apiKey" or "oauth" is required when defining models` on a falsy
 * value, which would abort the extension factory before any /compat-* command
 * is registered — leaving no in-app way to repair the config.
 */
export const KEYLESS_PLACEHOLDER = "unused";

/**
 * Template / config protocol for TypeSafe's Jev decision model. Jev answers
 * typed questions (choice, score, noul) over a state object; the TypeSafe
 * API serves no chat endpoint, so a provider saved with this protocol is a
 * tool login, never a pi chat provider.
 */
export const TYPESAFE_PROTOCOL = "typesafe";

/** Default model for typesafe_decide calls that do not name one. */
export const TYPESAFE_DEFAULT_MODEL = "jev-latest";

export function compatKey(key: string): string {
  return `compat-${key}`;
}

export function registerProvider(
  pi: ExtensionAPI,
  key: string,
  p: ProviderConfig,
  nativeModels: readonly NativeCatalogModel[] = [],
  globalCaching?: PromptCachingSetting,
): void {
  // Decision-model providers are tool logins, never chat providers: every
  // turn would fail against an API with no chat endpoint.
  if (isTypesafeProvider(p)) return;
  const caching = resolvePromptCaching(globalCaching, p.promptCaching);
  pi.registerProvider(compatKey(key), {
    name: `compat/${key.replace(/_/g, "-")}`,
    baseUrl: p.baseUrl,
    // pi rejects a provider that defines models unless apiKey is a non-empty
    // string, so a genuinely keyless endpoint (Ollama, llmproxy) still needs a
    // placeholder here. Deliberately not conditioned on the hostname: a .local
    // or LAN host can be key-protected, which is what the wizard now asks
    // about rather than inferring. Endpoints that ignore Authorization discard
    // this; ones that require a key return a clean 401.
    apiKey: p.apiKey ?? KEYLESS_PLACEHOLDER,
    api: "openai-completions" as const,
    models: buildProviderModels(p.cachedModels, nativeModels, p.baseUrl, caching),
  });
}

/**
 * Register a provider, reporting failure instead of throwing.
 *
 * Every saved provider is registered before any command is registered, so an
 * uncaught throw here would take down the whole extension — including the
 * /compat-login and /compat-logout commands needed to fix whatever caused it.
 * One malformed entry should cost the user that one provider, nothing more.
 */
export function tryRegisterProvider(
  pi: ExtensionAPI,
  key: string,
  p: ProviderConfig,
  nativeModels: readonly NativeCatalogModel[] = [],
  globalCaching?: PromptCachingSetting,
): boolean {
  try {
    registerProvider(pi, key, p, nativeModels, globalCaching);
    return true;
  } catch (e) {
    console.error(`[openai-compat:tryRegisterProvider] provider "${key}"`, e);
    return false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// TypeSafe decision model (protocol "typesafe")
//
// Jev is not a chat model: the TypeSafe API serves no chat endpoint, so a
// provider saved with this protocol is never passed to pi.registerProvider.
// Its login registers the typesafe_decide tool instead, and /compat-refresh
// has nothing to re-fetch for it.
// ─────────────────────────────────────────────────────────────────────────────

/** True for a saved provider that is a TypeSafe decision-model login. */
export function isTypesafeProvider(p: Pick<ProviderConfig, "protocol"> | undefined): boolean {
  return p?.protocol === TYPESAFE_PROTOCOL;
}

/**
 * Parameters for the typesafe_decide tool. `state` is the content Jev judges
 * (text or an object); `questions` maps a caller-chosen name to a TypeSafe
 * question in its own shape (choice, score, or noul with instructions and
 * criteria; see https://docs.typesafe.ai/primitives). `model` defaults to
 * jev-latest.
 */
export const TypesafeDecideParams = Type.Object({
  state: Type.Union([Type.String(), Type.Record(Type.String(), Type.Any())]),
  questions: Type.Record(Type.String(), Type.Any()),
  model: Type.Optional(Type.String()),
});

export type TypesafeDecideParams = Static<typeof TypesafeDecideParams>;

/** One answer in a TypeSafe systemone response, keyed by question name. */
export interface TypesafeAnswers {
  [question: string]: unknown;
}

/**
 * Remove the API key from server-controlled text before it reaches an error.
 * A misbehaving endpoint may echo the request back (headers, body, or URL),
 * so every echoed fragment is scrubbed, then truncated.
 */
export function redactTypesafeKey(text: string, apiKey: string): string {
  if (!text) return text;
  const scrubbed = apiKey.length > 0 ? text.split(apiKey).join("[redacted]") : text;
  return scrubbed.slice(0, MAX_ERROR_BODY);
}

/**
 * POST a decision request to TypeSafe and return the parsed response.
 * `fetchImpl` exists so tests can substitute a mock; production passes the
 * global fetch. The API key travels only in the Authorization header and is
 * never interpolated into an error: failures carry the HTTP status and a
 * truncated body.
 */
export async function callTypesafeSystemOne(
  baseUrl: string,
  apiKey: string,
  body: { model: string; state: unknown; questions: Record<string, unknown> },
  signal: AbortSignal | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<{ model: string; answers: TypesafeAnswers; usage: unknown }> {
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/systemone`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      throw new Error("TypeSafe: request aborted.");
    }
    throw new Error(`TypeSafe: request failed: ${redactTypesafeKey((e as Error)?.message ?? `${e}`, apiKey)}`);
  }
  let text: string;
  try {
    text = await res.text();
  } catch (e) {
    throw new Error(`TypeSafe: could not read the response (HTTP ${res.status}): ${redactTypesafeKey((e as Error)?.message ?? `${e}`, apiKey)}`);
  }
  if (!res.ok) {
    throw new Error(`TypeSafe: request failed (HTTP ${res.status}): ${redactTypesafeKey(text, apiKey)}`);
  }
  try {
    return JSON.parse(text) as { model: string; answers: TypesafeAnswers; usage: unknown };
  } catch {
    throw new Error("TypeSafe: the response was not JSON.");
  }
}

/** Dependencies of the tool execute path, injectable for tests. */
export interface TypesafeDecideDeps {
  loadConfig: () => ExtensionConfig;
  fetchImpl: typeof fetch;
}

const defaultTypesafeDecideDeps = (): TypesafeDecideDeps => ({ loadConfig, fetchImpl: fetch });

/**
 * Run one typesafe_decide call: resolve the saved TypeSafe login (failing
 * closed when no key is saved), POST the decision request, and return the
 * answers JSON as the tool result. Throws on failure instead of encoding
 * errors in the content, per pi's tool contract.
 */
export async function executeTypesafeDecide(
  params: { state: string | Record<string, unknown>; questions: Record<string, unknown>; model?: string },
  signal: AbortSignal | undefined,
  deps: TypesafeDecideDeps = defaultTypesafeDecideDeps(),
): Promise<{ content: Array<{ type: "text"; text: string }>; details: unknown }> {
  if (!params || typeof params !== "object" || params.questions == null || typeof params.questions !== "object") {
    throw new Error("TypeSafe: questions must be an object mapping a name to a question.");
  }
  const entry = Object.entries(deps.loadConfig().providers ?? {}).find(
    ([, p]) => isTypesafeProvider(p) && p.apiKey,
  );
  if (!entry) {
    throw new Error("TypeSafe: no API key saved. Run /compat-login and choose TypeSafe.");
  }
  const [, p] = entry;
  const data = await callTypesafeSystemOne(
    p.baseUrl,
    p.apiKey as string,
    { model: params.model || TYPESAFE_DEFAULT_MODEL, state: params.state, questions: params.questions },
    signal,
    deps.fetchImpl,
  );
  return {
    content: [{ type: "text", text: JSON.stringify(data.answers ?? data) }],
    details: data,
  };
}

// The tool is registered at most once per process: pi has no unregisterTool,
// so a logged-out provider leaves the registration behind and execute fails
// closed (no key saved) until the next /compat-login.
let typesafeToolRegistered = false;

/** Forget a previous tool registration (tests only). */
export function __resetTypesafeToolForTests(): void {
  typesafeToolRegistered = false;
}

/** Register the typesafe_decide tool, once per process. */
export function registerTypesafeTool(pi: ExtensionAPI): void {
  if (typesafeToolRegistered) return;
  typesafeToolRegistered = true;
  pi.registerTool({
    name: "typesafe_decide",
    label: "TypeSafe decide",
    description:
      "Ask TypeSafe's Jev decision model a structured question. Jev is not a chat model: send state plus " +
      "typed questions (choice, score, or noul with instructions and criteria) and get JSON answers. " +
      "Needs a saved TypeSafe login (/compat-login); never appears in /model.",
    parameters: TypesafeDecideParams,
    execute: async (toolCallId, params, signal) =>
      executeTypesafeDecide(params as TypesafeDecideParams, signal ?? undefined),
  });
}

/**
 * Key check for a TypeSafe login: GET the provider's own /models catalog and
 * require a models array. No model picker follows: Jev is a decision model,
 * and the saved login carries no chat models.
 */
export async function checkTypesafeKey(
  baseUrl: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/models`, { headers: catalogHeaders(baseUrl, apiKey) });
  } catch (e) {
    throw new Error(`TypeSafe: could not reach ${baseUrl} (${redactTypesafeKey((e as Error)?.message ?? `${e}`, apiKey)}). Key not saved.`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error("TypeSafe: the key was rejected (HTTP " + res.status + "). Key not saved.");
  }
  if (!res.ok) {
    let text: string;
    try {
      text = await res.text();
    } catch (e) {
      throw new Error(`TypeSafe: key check failed (HTTP ${res.status}): could not read the response. Key not saved.`);
    }
    throw new Error(`TypeSafe: key check failed (HTTP ${res.status}): ${redactTypesafeKey(text, apiKey)}. Key not saved.`);
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new Error("TypeSafe: the key check did not return JSON. Key not saved.");
  }
  const models = (data as { models?: unknown }).models;
  if (!Array.isArray(models)) {
    throw new Error("TypeSafe: the key check did not return a models list. Key not saved.");
  }
  return models
    .map((m) => (typeof m === "object" && m !== null ? (m as { name?: unknown }).name : undefined))
    .filter((n): n is string => typeof n === "string" && n.length > 0);
}

// ─────────────────────────────────────────────────────────────────────────────
// Extension — async factory so registration completes before pi shows /model
// ─────────────────────────────────────────────────────────────────────────────

export default async function (pi: ExtensionAPI) {
  let config = loadConfig();
  const nativeCatalog = loadNativeCatalogModels(await importPiAiCatalog());

  // Self-heal older configs: backfill discovery fields (modelsUrl/idField/
  // keepTask) we can derive from the template without prompting. Persist once
  // so /compat-refresh and the session_start rehydrate use the fixed values.
  if (migrateDiscoveryFields(config).healed.length > 0) saveConfig(config);

  // Register all saved providers immediately using cached model lists.
  // The factory is async, so pi waits for this to finish before startup
  // continues — providers are visible in /model from the very first render.
  // TypeSafe logins register the decision tool instead (never chat models).
  for (const [key, p] of Object.entries(config.providers)) {
    if (isTypesafeProvider(p)) {
      if (p.apiKey) registerTypesafeTool(pi);
      continue;
    }
    if (p.cachedModels.length > 0) {
      tryRegisterProvider(pi, key, p, nativeCatalog, config.promptCaching);
    }
  }

  // ── session_start ──────────────────────────────────────────────────────────
  // Reload config in case it changed (e.g. edited by hand) and re-register
  // any providers whose cache was empty at factory time.
  pi.on("session_start", async (_event, ctx) => {
    config = loadConfig();

    // Self-heal what we can (silently), and collect providers whose saved
    // baseUrl no longer matches the template — those need a manual re-login.
    const { healed, stale } = migrateDiscoveryFields(config);
    if (healed.length > 0) saveConfig(config);

    const registered: string[] = [];
    const failed: string[] = [];

    for (const [key, p] of Object.entries(config.providers)) {
      if (isTypesafeProvider(p)) {
        // A decision-model login: the tool, not chat models. Nothing to
        // re-fetch, so a saved key silently re-arms the tool each session.
        if (p.apiKey) registerTypesafeTool(pi);
        continue;
      }
      if (p.cachedModels.length > 0) {
        // Use cached list — fast, no network call.
        if (tryRegisterProvider(pi, key, p, nativeCatalog, config.promptCaching)) registered.push(p.displayName);
        else failed.push(p.displayName);
      } else {
        // Cache is empty (e.g. migrated from older config).  Try a live fetch,
        // honoring any per-provider discovery overrides stored on the config.
        try {
          const models = await fetchModels(p.baseUrl, p.apiKey, {
            url: p.modelsUrl,
            idField: p.modelsIdField,
            keepTask: p.modelsKeepTask,
          });
          if (models.length > 0) {
            p.cachedModels = models;
            saveConfig(config);
            if (tryRegisterProvider(pi, key, p, nativeCatalog, config.promptCaching)) {
              registered.push(`${p.displayName} (refreshed)`);
            } else {
              failed.push(p.displayName);
            }
          } else {
            // Reachable but no models yet (e.g. a local runner with nothing
            // loaded). Not a connectivity failure; stay quiet and leave it
            // saved so /compat-refresh can register it later.
          }
        } catch {
          failed.push(p.displayName);
        }
      }
    }

    if (registered.length > 0) {
      ctx.ui.notify(`OpenAI-compat: ${registered.join(", ")} available in /model`, "info");
    }
    if (failed.length > 0) {
      ctx.ui.notify(
        `OpenAI-compat: could not reach ${failed.join(", ")} — run /compat-login to refresh.`,
        "warning"
      );
    }
    // Warn about stale providers only once: re-notifying on every session_start
    // while the config stays stale would be noise. Persist the flag so the
    // notice survives restarts.
    const toNotify = stale.filter((key) => !config.providers[key]?.staleNotified);
    if (toNotify.length > 0) {
      const names = toNotify.map((key) => config.providers[key].displayName);
      ctx.ui.notify(
        `OpenAI-compat: ${names.join(", ")} ${names.length === 1 ? "has" : "have"} an out-of-date ` +
        `base URL — run /compat-login to update (its endpoint changed and can't be migrated automatically).`,
        "warning"
      );
      for (const key of toNotify) config.providers[key].staleNotified = true;
      saveConfig(config);
    }
  });

  // ── model_select ───────────────────────────────────────────────────────────
  // Track the last non-compat model for logout restoration.
  pi.on("model_select", async (event, _ctx) => {
    const compatProviderKeys = Object.keys(config.providers).map(compatKey);
    if (!compatProviderKeys.includes(event.model.provider)) {
      config.previousModel = { provider: event.model.provider, id: event.model.id };
      saveConfig(config);
    }
  });

  // ── /compat-login ──────────────────────────────────────────────────────────
  pi.registerCommand("compat-login", {
    description: "Fetch models from an OpenAI-compatible endpoint and add it to /model",
    handler: async (args, ctx) => {
      // Step 1 — pick provider template
      const entries = Object.keys(TEMPLATES).map((key) => ({
        key,
        label: TEMPLATES[key].displayName,
      }));
      let selectedKey: string | undefined;
      const mode = (ctx as typeof ctx & { mode?: string }).mode;
      if (ctx.hasUI && mode !== "rpc") {
        // Prefer Pi's current TUI package name, with the legacy name retained
        // for older Pi installations. Defer loading so non-TUI/test imports do not need Pi internals.
        const currentTuiModule = "@earendil-works/pi-tui";
        const legacyTuiModule = "@mariozechner/pi-tui";
        let tuiComponents: any;
        try { tuiComponents = await import(currentTuiModule); }
        catch { tuiComponents = await import(legacyTuiModule); }
        const { Input, SelectList } = tuiComponents;
        selectedKey = await ctx.ui.custom<string | undefined>((tui, theme, keybindings, done) => {
            const input = new Input({ placeholder: "Type to filter providers…" });
            const visibleCount = Math.max(3, Math.min(12, tui.terminal.rows - 10));
            let matches = entries;
            let selectedIndex = 0;
            let list: {
              setSelectedIndex(index: number): void;
              render(width: number): string[];
              invalidate(): void;
            };

            const updateList = () => {
              matches = filterProviderEntries(entries, input.getValue());
              selectedIndex = Math.min(selectedIndex, Math.max(0, matches.length - 1));
              list = new SelectList(
                matches.map(({ key, label }) => ({ value: key, label: label || key })),
                visibleCount,
                {
                  selectedPrefix: (text: string) => theme.fg("accent", text),
                  selectedText: (text: string) => theme.fg("accent", text),
                  description: (text: string) => theme.fg("muted", text),
                  scrollInfo: (text: string) => theme.fg("dim", text),
                  noMatch: (text: string) => theme.fg("warning", text),
                },
              );
              list.setSelectedIndex(selectedIndex);
            };
            updateList();

            return {
              get focused() { return input.focused; },
              set focused(value: boolean) { input.focused = value; },
              render(width: number) {
                return [
                  theme.fg("accent", theme.bold("Select Provider")),
                  "",
                  ...input.render(width),
                  ...list.render(width),
                  "",
                  theme.fg("dim", "Type to filter · ↑↓ move · Enter select · Esc cancel"),
                ];
              },
              invalidate() { input.invalidate(); list.invalidate(); },
              handleInput(data: string) {
                if (keybindings.matches(data, "tui.select.cancel")) { done(undefined); return; }
                if (keybindings.matches(data, "tui.select.confirm")) {
                  const selected = matches[selectedIndex];
                  if (selected) done(selected.key);
                  return;
                }
                if (keybindings.matches(data, "tui.select.up") || keybindings.matches(data, "tui.select.down")) {
                  if (matches.length) {
                    const direction = keybindings.matches(data, "tui.select.up") ? -1 : 1;
                    selectedIndex = (selectedIndex + direction + matches.length) % matches.length;
                    list.setSelectedIndex(selectedIndex);
                  }
                  tui.requestRender();
                  return;
                }
                input.handleInput(data);
                updateList();
                tui.requestRender();
              },
            };
          });
      } else {
        const selectedLabel = await ctx.ui.select("Select Provider", entries.map(({ label }) => label));
        selectedKey = entries.find((entry) => entry.label === selectedLabel)?.key;
      }
      if (!selectedKey) { ctx.ui.notify("Login cancelled.", "info"); return; }
      const key = selectedKey;
      const tpl = TEMPLATES[key];

      // Step 2 — base URL
      let baseUrl = tpl.baseUrl;
      // modelsUrl tracks the discovery URL through the same placeholder
      // substitutions baseUrl goes through, so providers that put the model
      // catalog on a different path (Cloudflare Workers AI)
      // get a fully-resolved URL by the time we call fetchModels.
      let modelsUrl: string | undefined = tpl.modelsUrl;
      if (key === "cloudflare_workers") {
        const entered = await ctx.ui.input(
          "Account ID: your Cloudflare Account ID (find it on the Cloudflare dashboard overview page)"
        );
        if (entered == null) { ctx.ui.notify("Login cancelled.", "info"); return; }
        const accountId = entered.trim();
        if (!accountId) { ctx.ui.notify("Account ID cannot be empty.", "error"); return; }
        baseUrl = tpl.baseUrl.replace("YOUR_ACCOUNT_ID", accountId);
        if (modelsUrl) modelsUrl = modelsUrl.replace("YOUR_ACCOUNT_ID", accountId);
      } else if (key === "cloudflare_ai_gateway") {
        const accountIdInput = await ctx.ui.input(
          "Account ID: your Cloudflare Account ID (find it on the Cloudflare dashboard overview page)"
        );
        if (accountIdInput == null) { ctx.ui.notify("Login cancelled.", "info"); return; }
        const accountId = accountIdInput.trim();
        if (!accountId) { ctx.ui.notify("Account ID cannot be empty.", "error"); return; }

        const gatewayInput = await ctx.ui.input(
          "Gateway Name: your AI Gateway name/slug (find it under AI → AI Gateway in the Cloudflare dashboard)"
        );
        if (gatewayInput == null) { ctx.ui.notify("Login cancelled.", "info"); return; }
        const gatewaySlug = gatewayInput.trim();
        if (!gatewaySlug) { ctx.ui.notify("Gateway name cannot be empty.", "error"); return; }

        const providerInput = await ctx.ui.input(
          "Provider: upstream provider slug (e.g. openai, workers-ai, anthropic — must match your gateway config; press Enter for openai)"
        );
        if (providerInput == null) { ctx.ui.notify("Login cancelled.", "info"); return; }
        const provider = providerInput.trim() || "openai";

        baseUrl = tpl.baseUrl
          .replace("YOUR_ACCOUNT_ID", accountId)
          .replace("YOUR_GATEWAY_SLUG", gatewaySlug)
          .replace("YOUR_PROVIDER", provider);
        if (modelsUrl) {
          modelsUrl = modelsUrl
            .replace("YOUR_ACCOUNT_ID", accountId)
            .replace("YOUR_GATEWAY_SLUG", gatewaySlug)
            .replace("YOUR_PROVIDER", provider);
        }
      } else if (tpl.promptUrl) {
        const defaultUrl = tpl.baseUrl;
        // pi renders only the dialog title, so the guidance goes there.
        const prompt = isLocalUrl(defaultUrl)
          ? `Base URL: press Enter for default (${defaultUrl})`
          : "Base URL: your endpoint (e.g. https://api.example.com/v1)";
        const entered = await ctx.ui.input(prompt);
        if (entered == null) { ctx.ui.notify("Login cancelled.", "info"); return; }
        baseUrl = (entered.trim() || defaultUrl).replace(/\/+$/, "");
        if (!baseUrl) { ctx.ui.notify("Base URL cannot be empty.", "error"); return; }
      }

      // Step 3 — API key (skipped for keyless templates)
      let apiKey: string | null = null;
      if (!tpl.keyless) {
        const keyPrompt = tpl.keyHint
          ? `API Key: required — get it at ${tpl.keyHint}`
          : "API Key: leave blank if keyless";
        const entered = await ctx.ui.input(keyPrompt);
        if (entered == null) { ctx.ui.notify("Login cancelled.", "info"); return; }
        apiKey = entered.trim() || null;
      }

      // Step 3b: TypeSafe decision-model login: a key check only, with no
      // chat models and no model picker. The saved login registers the
      // typesafe_decide tool instead of chat models.
      if (tpl.protocol === TYPESAFE_PROTOCOL) {
        if (!apiKey) {
          ctx.ui.notify("TypeSafe needs an API key: get one at console.typesafe.ai/keys.", "error");
          return;
        }
        ctx.ui.notify(`Checking the key against ${baseUrl} …`, "info");
        try {
          await checkTypesafeKey(baseUrl, apiKey);
        } catch (err) {
          ctx.ui.notify(`${err}`, "error");
          return;
        }
        config.providers[key] = {
          displayName: tpl.displayName,
          baseUrl,
          apiKey,
          cachedModels: [],
          protocol: TYPESAFE_PROTOCOL,
        };
        saveConfig(config);
        registerTypesafeTool(pi);
        ctx.ui.notify(
          `${tpl.displayName} saved: ask Jev with the typesafe_decide tool. ` +
          `It never appears in /model: Jev is a decision model, not a chat model.`,
          "info"
        );
        return;
      }

      // Step 4 — fetch fresh model list
      ctx.ui.notify(`Connecting to ${baseUrl} …`, "info");
      let models: CachedModel[];
      try {
        models = await fetchModels(baseUrl, apiKey, {
          url: modelsUrl,
          idField: tpl.modelsIdField,
          keepTask: tpl.modelsKeepTask,
        });
      } catch (err) {
        if (tpl.fallbackModels && tpl.fallbackModels.length > 0 && !isAuthFailure(err)) {
          ctx.ui.notify(
            `Could not fetch model list from ${tpl.displayName} (${err}).\nUsing built-in model list instead.`,
            "warning"
          );
          models = tpl.fallbackModels.map((id) => ({ id }));
        } else {
          ctx.ui.notify(`Connection failed — not saved.\n${err}`, "error");
          return;
        }
      }
      if (!models.length) {
        if (key === "hopscotch") {
          ctx.ui.notify("No supported Hopscotch chat models found. Nothing was saved.", "error");
          return;
        }
        // An empty catalog is not a failure: local runners (Docker Model
        // Runner, Ollama, LM Studio) legitimately report zero models until one
        // is pulled or loaded. Save the provider so /compat-refresh can pick
        // models up later, but skip registration — pi has nothing to list yet.
        config.providers[key] = {
          displayName: tpl.displayName,
          baseUrl,
          apiKey,
          cachedModels: [],
          modelsUrl,
          modelsIdField: tpl.modelsIdField,
          modelsKeepTask: tpl.modelsKeepTask,
        };
        saveConfig(config);
        ctx.ui.notify(
          `Connected to ${tpl.displayName}, but it reports no models yet. ` +
          `Saved — load or pull a model, then run /compat-refresh to add it to /model.`,
          "warning"
        );
        return;
      }

      // Apply model filter if the template defines one (keeps only free/known models).
      if (tpl.modelFilter && tpl.modelFilter.length > 0) {
        const filterSet = new Set(tpl.modelFilter);
        const filtered = models.filter((m) => filterSet.has(m.id));
        if (filtered.length > 0) {
          models = filtered;
        } else {
          ctx.ui.notify(
            `None of the expected free models were found — registering all ${models.length} model(s) returned by the provider. The provider may have renamed their models.`,
            "warning"
          );
        }
      }

      // Step 5 — save to config and register with pi.
      // The discovery overrides are persisted so session_start can re-fetch
      // correctly when cachedModels is empty (without them, the rehydrate
      // path would hit <baseUrl>/models and 404 for these providers).
      config.providers[key] = {
        displayName: tpl.displayName,
        baseUrl,
        apiKey,
        cachedModels: models,
        modelsUrl,
        modelsIdField: tpl.modelsIdField,
        modelsKeepTask: tpl.modelsKeepTask,
      };
      saveConfig(config);
      if (!tryRegisterProvider(pi, key, config.providers[key], nativeCatalog, config.promptCaching)) {
        ctx.ui.notify(
          `${tpl.displayName} was saved but could not be registered with pi. ` +
          `Run /compat-logout to remove it, or check the log for details.`,
          "error"
        );
        return;
      }

      ctx.ui.notify(
        `${tpl.displayName} registered — ${models.length} model(s) added to /model.`,
        "info"
      );
    },
  });

  // ── /compat-refresh ──────────────────────────────────────────────────────────
  // Force a re-fetch of an already-registered provider's model list, reusing
  // the persisted baseUrl/apiKey and discovery overrides — no need to re-enter
  // URLs, keys, or account IDs like /compat-login. Picks up newly added (or
  // dropped) upstream models without restarting the session.
  pi.registerCommand("compat-refresh", {
    description: "Re-fetch the model list for a registered OpenAI-compatible provider",
    handler: async (_args, ctx) => {
      const providerKeys = Object.keys(config.providers);
      if (!providerKeys.length) {
        ctx.ui.notify("No compat providers are registered. Run /compat-login first.", "info");
        return;
      }

      // Choose which provider(s) to refresh. With one provider, refresh it
      // directly; otherwise offer each by name plus an "All providers" option.
      let keys: string[];
      if (providerKeys.length === 1) {
        keys = providerKeys;
      } else {
        const ALL = "All providers";
        // Embed the internal provider key in each label so duplicate
        // displayNames (or a provider literally named "All providers") can't
        // collide with each other or the special "All providers" option.
        const options = providerKeys.map((k) => ({
          key: k,
          label: `${config.providers[k].displayName} [${k}]`,
        }));
        const labels = [ALL, ...options.map((o) => o.label)];
        const chosen = await ctx.ui.select("Refresh which provider?", labels);
        if (!chosen) { ctx.ui.notify("Cancelled.", "info"); return; }
        keys = chosen === ALL ? providerKeys : [options[labels.indexOf(chosen) - 1].key];
      }

      const refreshed: string[] = [];
      const failed: string[] = [];
      const empty: string[] = [];
      for (const key of keys) {
        const p = config.providers[key];
        // A decision-model login has no chat model list to re-fetch.
        if (isTypesafeProvider(p)) continue;
        ctx.ui.notify(`Refreshing ${p.displayName} …`, "info");
        try {
          const models = await fetchModels(p.baseUrl, p.apiKey, {
            url: p.modelsUrl,
            idField: p.modelsIdField,
            keepTask: p.modelsKeepTask,
          });
          if (models.length > 0) {
            // Only overwrite the cache on a successful, non-empty fetch — a
            // flaky refresh must never blank out a working provider's models.
            p.cachedModels = mergeModelMetadata(p.cachedModels, models);
            saveConfig(config);
            if (tryRegisterProvider(pi, key, p, nativeCatalog, config.promptCaching)) {
              refreshed.push(`${p.displayName} (${models.length})`);
            } else {
              failed.push(p.displayName);
            }
          } else {
            // Reachable but empty: not an error. Any existing cache is kept.
            empty.push(p.displayName);
          }
        } catch {
          failed.push(p.displayName);
        }
      }

      if (refreshed.length > 0) {
        ctx.ui.notify(`Refreshed: ${refreshed.join(", ")}.`, "info");
      }
      if (empty.length > 0) {
        ctx.ui.notify(
          `${empty.join(", ")} reported no models — nothing changed. ` +
          `Load or pull a model, then run /compat-refresh again.`,
          "info"
        );
      }
      if (failed.length > 0) {
        ctx.ui.notify(
          `Could not refresh ${failed.join(", ")} — kept the existing model list. ` +
          `Run /compat-login if the provider's URL or key changed.`,
          "warning"
        );
      }
    },
  });

  // ── /compat-logout ─────────────────────────────────────────────────────────
  pi.registerCommand("compat-logout", {
    description: "Remove an OpenAI-compatible provider from pi's model list",
    handler: async (_args, ctx) => {
      const providerKeys = Object.keys(config.providers);
      if (!providerKeys.length) {
        ctx.ui.notify("No compat providers are registered.", "info");
        return;
      }

      // If only one provider, confirm directly; otherwise ask which to remove.
      let key: string;
      if (providerKeys.length === 1) {
        key = providerKeys[0];
        const name = config.providers[key].displayName;
        const ok = await ctx.ui.confirm("Remove Provider", `Unregister "${name}"?`);
        if (!ok) { ctx.ui.notify("Cancelled.", "info"); return; }
      } else {
        const labels = providerKeys.map((k) => config.providers[k].displayName);
        const chosen = await ctx.ui.select("Remove which provider?", labels);
        if (!chosen) { ctx.ui.notify("Cancelled.", "info"); return; }
        key = providerKeys[labels.indexOf(chosen)];
      }

      const name = config.providers[key].displayName;
      // A provider saved with no models was never registered with pi, so
      // unregistering it may throw; removal from config must still proceed.
      try {
        pi.unregisterProvider(compatKey(key));
      } catch (e) {
        console.error(`[openai-compat:compat-logout] unregister "${key}"`, e);
      }
      delete config.providers[key];
      saveConfig(config);

      // If no compat providers remain, restore the previous model.
      const isLast = Object.keys(config.providers).length === 0;
      if (isLast && config.previousModel) {
        const prev = config.previousModel;
        try {
          await (pi as any).setModel({ provider: prev.provider, id: prev.id });
          ctx.ui.notify(`"${name}" removed. Restored ${prev.provider}/${prev.id}.`, "info");
        } catch {
          ctx.ui.notify(`"${name}" removed. Use /model to pick a model.`, "info");
        }
      } else {
        ctx.ui.notify(
          isLast
            ? `"${name}" removed. Use /model to pick a model.`
            : `"${name}" removed.`,
          "info"
        );
      }
    },
  });
}
