#!/usr/bin/env bash
#
# add-provider.sh — provision an OpenAI-compatible provider for pi-openai-compat
# without going through the /compat-login wizard inside pi.
#
# Prompts for the server (local by default, or any ssh destination), the
# provider (pick by number or type to filter), its API key and the config file
# path, fetches the model catalog, backs the existing config up to /tmp, and
# merges the result into ~/.config/pi-openai-compat/config.json — the same file,
# and the same shape, that /compat-login writes. For a remote server the prompts
# and the catalog fetch run here; the backup and merge run there over ssh. If the chosen
# provider is missing from this checkout's index.ts, it also offers to add the
# template there and to the README table, so the script works on older checkouts.
#
# Requires: node (already required to run the extension) and curl; ssh, and
# node on the remote host, for a remote server. No jq.
#
# Usage: scripts/add-provider.sh
#
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
INDEX_TS="$REPO_ROOT/index.ts"
README_MD="$REPO_ROOT/README.md"
DEFAULT_CONFIG="~/.config/pi-openai-compat/config.json"

command -v node >/dev/null 2>&1 || { echo "error: node is required but not on PATH." >&2; exit 1; }
command -v curl >/dev/null 2>&1 || { echo "error: curl is required but not on PATH." >&2; exit 1; }

TMPDIR_RUN="$(mktemp -d)"
trap 'rm -rf "$TMPDIR_RUN"' EXIT
HELPER="$TMPDIR_RUN/helper.js"

cat > "$HELPER" <<'NODE_EOF'
"use strict";
const fs = require("fs");
const path = require("path");

// Providers this script knows about even when the checkout's index.ts predates
// them. Merged under whatever index.ts already defines, so a current checkout
// simply wins and this table is inert.
const BUILTIN = {
  junie: {
    displayName: "JetBrains Junie (Ingrazzio)",
    baseUrl: "https://ingrazzio-cloud-prod.labs.jb.gg/llm/openai/v1",
    keyless: false,
    promptUrl: true,
    keyHint: "your Junie API token (JUNIE_API_KEY), sent as a Bearer token",
  },
  longcat: {
    displayName: "LongCat API Platform",
    baseUrl: "https://api.longcat.chat/openai/v1",
    keyless: false,
    keyHint: "longcat.chat/platform (API Keys)",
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
    // normalizeModels uses to keep the chat models.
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
    keyHint: "console.gmicloud.ai → Organization Settings → API Keys (docs at docs.gmicloud.ai/inference-engine)",
  },
  tokenharbor: {
    displayName: "Token Harbor",
    baseUrl: "https://tokenharbor.ai/v1",
    keyless: false,
    keyHint: "tokenharbor.ai/dashboard/api-keys (Universal Key, format thk_live_...; docs at tokenharbor.ai/docs)",
  },
  tokenrouter: {
    displayName: "TokenRouter",
    baseUrl: "https://api.tokenrouter.com/v1",
    keyless: false,
    keyHint: "tokenrouter.com console (model prices at tokenrouter.com/models)",
  },
  atria_asi: {
    displayName: "Atria ASI",
    baseUrl: "https://discovery-api.intern-ai.org.cn/v1",
    keyless: false,
    keyHint: "discovery.intern-ai.org.cn/token-plan (setup guide at github.com/atria-asi/Atria-Dawn)",
  },
  meta_muse: {
    displayName: "Meta Muse",
    baseUrl: "https://api.meta.ai/v1",
    keyless: false,
    keyHint: "dev.meta.ai (Meta developer console; Bearer API key)",
    modelFilter: ["muse-wonder-1.0", "muse-spark-1.3", "muse-spark-1.2", "muse-spark-1.1", "muse-ember-1.0"],
    fallbackModels: ["muse-wonder-1.0", "muse-spark-1.3", "muse-spark-1.2", "muse-spark-1.1", "muse-ember-1.0"],
  },
  kilo: {
    displayName: "Kilo AI",
    baseUrl: "https://api.kilo.ai/api/gateway",
    keyless: false,
    keyHint: "app.kilo.ai → Your Profile on your personal account (not an organization), at the bottom of the page; needs account credits (docs at kilo.ai/docs/gateway)",
  },
  modelscope: {
    displayName: "ModelScope",
    baseUrl: "https://api-inference.modelscope.cn/v1",
    keyless: false,
    keyHint: "modelscope.cn/my/myaccesstoken (SDK token, format ms-...; docs at modelscope.cn/docs/model-service/API-Inference/intro)",
  },
  aion_labs: {
    displayName: "Aion Labs",
    baseUrl: "https://api.aionlabs.ai/v1",
    keyless: false,
    keyHint: "aionlabs.ai/app/api-keys (docs at aionlabs.ai/docs/api-reference)",
  },
  agnes_ai: {
    displayName: "Agnes AI",
    baseUrl: "https://apihub.agnes-ai.com/v1",
    keyless: false,
    keyHint: "platform.agnes-ai.com → API Key management (keys look like sk-...; docs at wiki.agnes-ai.com)",
  },
  xiaomi_mimo: {
    displayName: "Xiaomi MiMo",
    baseUrl: "https://api.xiaomimimo.com/v1",
    keyless: false,
    keyHint: "platform.xiaomimimo.com → API Keys (docs at mimo.mi.com/docs)",
  },
  openai: {
    displayName: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    keyless: false,
    keyHint: "platform.openai.com/api-keys (paid; keys look like sk-...)",
  },
  anthropic: {
    displayName: "Anthropic (Claude)",
    baseUrl: "https://api.anthropic.com/v1",
    keyless: false,
    keyHint: "console.anthropic.com/settings/keys (paid; keys look like sk-ant-...)",
    fallbackModels: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-1"],
  },
  jetstream2: {
    displayName: "Jetstream2 (IU / ACCESS)",
    baseUrl: "https://llm.jetstream-cloud.org/api",
    keyless: false,
    keyHint: "llm.jetstream-cloud.org → sign in with ACCESS → your name (lower left) → Settings → Account → API keys",
    fallbackModels: ["gpt-oss-120b", "muse-glimmer", "qwen-3.8-27b", "gemma-4-31b-it"],
  },
  openmathmodel: {
    displayName: "Open Math Model (Open Math OS)",
    baseUrl: "https://os.openmathmodel.org/v1",
    keyless: false,
    keyHint: "team API key from Open Math OS at os.openmathmodel.org (keys look like nuc_ak_...; teams by application at openmathmodel.org)",
  },
  docker_model_runner: {
    displayName: "Docker Model Runner (local)",
    baseUrl: "http://localhost:12434/engines/v1",
    keyless: false,
    promptUrl: true,
  },  magnitude: {
    displayName: "Magnitude (local)",
    baseUrl: "http://localhost:10100/inference/v1",
    keyless: false,
    promptUrl: true,
  },
  // Below: providers llmproxy already offered, added here to match index.ts.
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
  typesafe: {
    displayName: "TypeSafe",
    baseUrl: "https://api.typesafe.ai/v1",
    keyless: false,
    // Decision model, not a chat provider: the login registers the
    // typesafe_decide tool, and no chat models are ever registered.
    protocol: "typesafe",
    keyHint: "console.typesafe.ai/keys",
  },
};

// README "Auth" column text for the built-in providers, used only by patchreadme.
const BUILTIN_AUTH = {
  xkiro: "`sk-xt-...` key from the xKiro console at xkiro.com (docs.xkiro.com)",
  aihubmix: "API key from console.aihubmix.com (docs.aihubmix.com); chat is served from aihubmix.com/v1, not the catalog-only /api/v1",
  lunomi: "API key from lunomi.io/keys (lunomi.io/docs)",
  "cheaper-inference": "Key with Run inference access from cheaperinference.com/dashboard/keys. Paid reseller that does not name its main upstream, may keep request content unless zero data retention is on, and does not refund wallet balances",
  bambooed: "API key from your account at bambooed.ai (bambooed.ai/llms.txt). Needs a paid plan or prepaid credits",
  atlara: "API key from cloud.atlara.ai (cloud.atlara.ai/docs)",
  hopscotch: "API key from https://platform.hopscotchlabs.ai/keys (docs.hopscotchlabs.ai)",
  martllm: "API key from martllm.com/dashboard/keys (martllm.com/docs). Prepaid credit",
  trustedrouter: "API key from https://trustedrouter.com/console/api-keys",
  droprouter: "API key from https://droprouter.com/#api-keys (droprouter.com/docs). Prepaid credits",
  teamorouter: "`sk-teamo-...` key from teamorouter.com (teamorouter.com/docs)",
  gmi: "API key from console.gmicloud.ai → Organization Settings → API Keys",
  tokenharbor: "`thk_live_...` Universal Key from tokenharbor.ai/dashboard/api-keys",
  tokenrouter: "API key from the TokenRouter console at tokenrouter.com (model prices at tokenrouter.com/models)",
  atria_asi: "Key from the console at discovery.intern-ai.org.cn/token-plan",
  meta_muse: "API key from the Meta developer console at dev.meta.ai (Chat Completions; models pinned to Muse Wonder/Spark/Ember)",
  kilo: "API key from app.kilo.ai → Your Profile (personal account), at the bottom of the page; needs account credits",
  modelscope: "`ms-...` SDK token from modelscope.cn/my/myaccesstoken",
  aion_labs: "API key from aionlabs.ai/app/api-keys (aionlabs.ai/docs)",
  agnes_ai: "`sk-...` key from the Agnes console at platform.agnes-ai.com (wiki.agnes-ai.com)",
  xiaomi_mimo: "API key from the Xiaomi MiMo console at platform.xiaomimimo.com → API Keys (mimo.mi.com/docs)",
  openai: "`sk-...` key from platform.openai.com/api-keys (paid)",
  anthropic: "`sk-ant-...` key from console.anthropic.com/settings/keys (paid); catalog fetched with `x-api-key`",
  jetstream2: "Open WebUI API key: sign in at llm.jetstream-cloud.org with ACCESS → Settings → Account → API keys",
  docker_model_runner: "Optional bearer token; leave blank for a default local install",
  magnitude: "Optional bearer token on the same machine; required from other devices (Magnitude → Settings → Network access)",
  openmathmodel: "`nuc_ak_...` team API key from Open Math OS at os.openmathmodel.org (teams by application at openmathmodel.org)",
  chutes: "API key from chutes.ai (chutes.ai/docs); prepaid credits",
  deepinfra: "API key from deepinfra.com/dash/api_keys (docs.deepinfra.com); the catalog also lists embedding and media models",
  hyperbolic: "`sk_live_...` key from app.hyperbolic.ai/settings/api-keys; needs a balance of at least $5. The older `api.hyperbolic.xyz/v1` address is shut down",
  llm7: "API key from dash.llm7.io (docs.llm7.io); usage-based prices; the catalog also lists image and audio models",
  nebius: "API key from tokenfactory.nebius.com (docs.tokenfactory.nebius.com); formerly Nebius AI Studio",
  novita: "API key from novita.ai (docs.novita.ai)",
  ovhcloud: "Optional API key from the OVHcloud control panel (Public Cloud, AI Endpoints); leave blank for anonymous use (2 requests per minute per IP and model)",
  pollinations: "Secret `sk_...` key from enter.pollinations.ai/keys (gen.pollinations.ai/docs); text models only",
  requesty: "API key from app.requesty.ai (docs.requesty.ai)",
  scaleway: "Secret key of a Scaleway API key (console, IAM, API keys)",
  typesafe: "API key from console.typesafe.ai/keys (decision model: registers the typesafe_decide tool, never appears in /model)",
};

/**
 * Locate the TEMPLATES object literal in index.ts and return [start, end)
 * offsets of the literal itself (braces included). Scans with a tiny tokenizer
 * so braces inside strings, template literals and comments never confuse the
 * depth count. Returns null if the shape is not what we expect.
 */
function templatesRange(src) {
  const decl = src.indexOf("const TEMPLATES");
  if (decl === -1) return null;
  // The declaration carries a TS type annotation between the name and the "= {".
  const eq = src.indexOf("= {", decl);
  if (eq === -1) return null;
  const start = src.indexOf("{", eq);
  let i = start, depth = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") { i = src.indexOf("\n", i); if (i === -1) return null; continue; }
    if (c === "/" && src[i + 1] === "*") { i = src.indexOf("*/", i); if (i === -1) return null; i += 2; continue; }
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      i++;
      while (i < src.length && src[i] !== quote) { if (src[i] === "\\") i++; i++; }
      i++;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) return [start, i + 1]; }
    i++;
  }
  return null;
}

/** Parse TEMPLATES out of index.ts. The literal is pure data, so evaluating it
 *  is exact and stays in step with the file as providers are added. */
function parseTemplates(indexPath) {
  try {
    const src = fs.readFileSync(indexPath, "utf8");
    const range = templatesRange(src);
    if (!range) return null;
    const literal = src.slice(range[0], range[1]);
    // eslint-disable-next-line no-new-func
    const obj = new Function("return (" + literal + ");")();
    if (!obj || typeof obj !== "object" || !Object.keys(obj).length) return null;
    return obj;
  } catch {
    return null;
  }
}

/** Templates from index.ts, with any BUILTIN entry the checkout lacks appended
 *  just before `custom` (which the wizard keeps last). */
function templateMenu(indexPath) {
  const parsed = parseTemplates(indexPath);
  const base = parsed || {};
  const out = {};
  for (const [k, v] of Object.entries(base)) {
    if (k === "custom") continue;
    out[k] = v;
  }
  for (const [k, v] of Object.entries(BUILTIN)) if (!(k in out)) out[k] = v;
  if (base.custom) out.custom = base.custom;
  else out.custom = { displayName: "Custom Endpoint", baseUrl: "", keyless: false, promptUrl: true };
  return { templates: out, parsed: parsed !== null, inFile: Object.keys(base) };
}

/** Mirror of fetchModels() in index.ts: normalize the catalog payload, honour
 *  the id-field / task overrides, drop empty ids, sort by id. */
function normalizeModels(body, idField, keepTask, templateKey) {
  const json = JSON.parse(body);
  let raw;
  if (Array.isArray(json)) raw = json;
  else if (json && typeof json === "object") {
    if (Array.isArray(json.data)) raw = json.data;
    else if (Array.isArray(json.result)) raw = json.result;
    else if (Array.isArray(json.models)) raw = json.models;
  }
  if (!raw) throw new Error('expected an array or an object with a "data", "result" or "models" array');
  const field = idField || "id";
  return raw
    .filter((m) => {
      if (Array.isArray(m?.supported_endpoints) && !m.supported_endpoints.includes("/v1/chat/completions")) return false;
      if (templateKey === "martllm" && !(m?.available === true && m.supports_tools === true &&
          Array.isArray(m.supported_parameters) && m.supported_parameters.includes("tools"))) return false;
      if (templateKey === "trustedrouter" && !(typeof m?.id === "string" &&
          !m.id.startsWith("trustedrouter/") && m.trustedrouter?.supports_chat === true &&
          Array.isArray(m.supported_parameters) && m.supported_parameters.includes("tools"))) return false;
      if (templateKey === "droprouter") return m?.type === "chat" && m.status === "live" &&
          m.capabilities?.endpoints?.["/v1/chat/completions"]?.tools === true;
      if (!keepTask) return true;
      const name = (m && m.task && m.task.name) || "";
      return name.toLowerCase() === keepTask.toLowerCase();
    })
    .map((m) => {
      const rawId = m ? m[field] : undefined;
      const id = typeof rawId === "string" ? rawId : typeof rawId === "number" ? String(rawId) : "";
      const out = { id };
      const caps = (m && m.capabilities) || {};
      if (typeof caps.vision === "boolean") out.input = caps.vision ? ["text", "image"] : ["text"];
      if (typeof caps.reasoning === "boolean") out.reasoning = caps.reasoning;
      // Bambooed: thinking {supported, efforts}, as normalizeRawCapabilities() reads it.
      const thinking = (m && m.thinking) || {};
      if (out.reasoning === undefined && typeof thinking.supported === "boolean") out.reasoning = thinking.supported;
      if (out.reasoning && Array.isArray(thinking.efforts)) {
        out.thinkingLevelMap = {};
        if (thinking.efforts.includes("off")) out.thinkingLevelMap.off = "off";
        for (const level of ["minimal", "low", "medium", "high", "xhigh", "max"]) {
          out.thinkingLevelMap[level] = thinking.efforts.includes(level) ? level : null;
        }
      }
      // Mirrors normalizeTokenCount() in index.ts: the catalog is untrusted,
      // so a non-numeric or absurd token count is dropped/clamped rather than
      // written into config.json.
      const num = (v, max) =>
        typeof v === "number" && Number.isFinite(v) && v > 0
          ? Math.min(Math.floor(v), max)
          : undefined;
      // Same fallbacks as fetchModels(): context_length, max_output_tokens and
      // when the usual fields are missing or invalid.
      // Also the OpenRouter-style top_provider block (Magnitude serves it).
      const top = m && m.top_provider && typeof m.top_provider === "object" ? m.top_provider : {};
      const ctx = num(m ? m.context_window : undefined, 10000000) ?? num(m ? m.context_length : undefined, 10000000) ??
        num(top.context_length, 10000000);
      const max = num(m ? m.max_tokens : undefined, 1000000) ?? num(m ? m.max_output_tokens : undefined, 1000000) ??
        num(m ? m.max_completion_tokens : undefined, 1000000) ?? num(top.max_completion_tokens, 1000000);
      if (ctx !== undefined) out.contextWindow = ctx;
      if (max !== undefined) out.maxTokens = max;
      return out;
    })
    .filter((m) => Boolean(m.id))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function writeAtomic(file, text, mode) {
  const tmp = file + ".tmp." + process.pid;
  fs.writeFileSync(tmp, text, { mode: mode || 0o600 });
  fs.renameSync(tmp, file);
  if (mode) { try { fs.chmodSync(file, mode); } catch {} }
}

const [cmd, ...args] = process.argv.slice(2);

if (cmd === "menu") {
  // args: indexPath
  process.stdout.write(JSON.stringify(templateMenu(args[0])));

} else if (cmd === "models") {
  // args: bodyFile idField keepTask modelFilterJson templateKey
  const [bodyFile, idField, keepTask, filterJson, templateKey] = args;
  let models = normalizeModels(fs.readFileSync(bodyFile, "utf8"), idField || null, keepTask || null, templateKey);
  const filter = filterJson ? JSON.parse(filterJson) : null;
  if (Array.isArray(filter) && filter.length) {
    const set = new Set(filter);
    const kept = models.filter((m) => set.has(m.id));
    if (kept.length || templateKey === "hopscotch" || templateKey === "martllm") models = kept;
    else process.stderr.write(
      "note: none of the template's expected models were returned — keeping all " +
      models.length + " model(s) the provider listed.\n");
  }
  process.stdout.write(JSON.stringify(models));

} else if (cmd === "merge") {
  // args: configPath providerKey. The provider JSON (which holds the API key)
  // arrives in ADD_PROVIDER_JSON rather than on the command line, where any
  // local user could read it from `ps`.
  const [configPath, key] = args;
  const provider = JSON.parse(process.env.ADD_PROVIDER_JSON || "{}");
  let config = { previousModel: null, providers: {} };
  if (fs.existsSync(configPath)) {
    const text = fs.readFileSync(configPath, "utf8").trim();
    if (text) {
      try {
        config = JSON.parse(text);
      } catch (e) {
        console.error("error: " + configPath + " is not valid JSON (" + e.message + ").");
        console.error("Refusing to overwrite it — fix or move the file and re-run.");
        process.exit(1);
      }
    }
    fs.copyFileSync(configPath, configPath + ".bak");
  } else {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    console.error("error: " + configPath + " does not contain a JSON object.");
    process.exit(1);
  }
  if (!config.providers || typeof config.providers !== "object") config.providers = {};
  if (!("previousModel" in config)) config.previousModel = null;
  const existed = key in config.providers;
  config.providers[key] = provider;
  writeAtomic(configPath, JSON.stringify(config, null, 2) + "\n", 0o600);
  process.stdout.write(existed ? "updated" : "added");

} else if (cmd === "patch-index") {
  // args: indexPath key tplJson  — insert a TEMPLATES entry before `custom:`
  const [indexPath, key, tplJson] = args;
  // The prompts cover only the basic fields; BUILTIN supplies the discovery ones.
  const tpl = { ...BUILTIN[key], ...JSON.parse(tplJson) };
  const src = fs.readFileSync(indexPath, "utf8");
  const existing = parseTemplates(indexPath);
  if (existing && key in existing) { process.stdout.write("present"); process.exit(0); }
  const anchor = src.indexOf("\n  custom: {");
  if (anchor === -1) { process.stdout.write("noanchor"); process.exit(0); }
  const lines = ["  " + JSON.stringify(key) + ": {"];
  lines.push('    displayName: ' + JSON.stringify(tpl.displayName) + ",");
  lines.push('    baseUrl: ' + JSON.stringify(tpl.baseUrl) + ",");
  lines.push('    keyless: ' + (tpl.keyless ? "true" : "false") + ",");
  if (tpl.keyHint) lines.push('    keyHint: ' + JSON.stringify(tpl.keyHint) + ",");
  if (tpl.promptUrl) lines.push("    promptUrl: true,");
  for (const f of ["modelFilter", "fallbackModels", "modelsUrl", "modelsIdField", "modelsKeepTask", "protocol"]) {
    if (tpl[f]) lines.push("    " + f + ": " + JSON.stringify(tpl[f]) + ",");
  }
  lines.push("  },");
  const block = "\n" + lines.join("\n");
  writeAtomic(indexPath, src.slice(0, anchor) + block + src.slice(anchor), null);
  process.stdout.write("patched");

} else if (cmd === "patch-readme") {
  // args: readmePath key displayName baseUrl
  const [readmePath, key, displayName, baseUrl] = args;
  const src = fs.readFileSync(readmePath, "utf8");
  if (src.includes("| **" + displayName + "** |")) { process.stdout.write("present"); process.exit(0); }
  const anchor = "| **Ollama (local)** |";
  const at = src.indexOf(anchor);
  if (at === -1) { process.stdout.write("noanchor"); process.exit(0); }
  const auth = BUILTIN_AUTH[key] || "API key from the provider's console";
  const row = "| **" + displayName + "** | `" + baseUrl + "` | " + auth + " |\n";
  writeAtomic(readmePath, src.slice(0, at) + row + src.slice(at), null);
  process.stdout.write("patched");

} else {
  console.error("unknown subcommand: " + cmd);
  process.exit(2);
}
NODE_EOF

node_helper() { node "$HELPER" "$@"; }

# ── Read the provider list straight out of index.ts ──────────────────────────
if [ ! -f "$INDEX_TS" ]; then
  echo "error: index.ts not found in the repo root ($INDEX_TS)." >&2
  exit 1
fi
MENU_JSON="$(node_helper menu "$INDEX_TS")"
if [ "$(printf '%s' "$MENU_JSON" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).parsed?"1":"0"))')" != "1" ]; then
  echo "warning: could not parse TEMPLATES out of index.ts — falling back to the" >&2
  echo "         providers built into this script." >&2
fi

# key <TAB> displayName <TAB> baseUrl, one row per template, in menu order.
mapfile -t ROWS < <(printf '%s' "$MENU_JSON" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const t=JSON.parse(s).templates;
  for (const [k,v] of Object.entries(t))
    console.log([k, String(v.displayName||k).replace(/\t/g," "), v.baseUrl||"<you supply the URL>"].join("\t"));
});')
KEYS=(); DISPLAYS=(); URLS=()
for row in "${ROWS[@]}"; do
  IFS=$'\t' read -r k d u <<<"$row"
  KEYS+=("$k"); DISPLAYS+=("$d"); URLS+=("${u:-}")
done

tpl_field() { # tpl_field <key> <field>
  printf '%s' "$MENU_JSON" | KEY="$1" FIELD="$2" node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const v=JSON.parse(s).templates[process.env.KEY][process.env.FIELD];
  if (v===undefined||v===null) process.stdout.write("");
  else if (typeof v==="object") process.stdout.write(JSON.stringify(v));
  else process.stdout.write(String(v));
});'
}

echo
echo "pi-openai-compat — add a provider"
echo "================================="

# ── Target server ────────────────────────────────────────────────────────────
# "local" edits this machine's config. Anything else is an ssh destination
# (host, user@host or an ~/.ssh/config alias): the prompts and the catalog
# fetch run here, and the backup and merge run on that host over ssh. The API
# key travels inside the ssh session's stdin, never on a command line.
echo
read -r -p "Server to add it to (local, or an ssh host such as user@host) [local]: " TARGET
TARGET="${TARGET:-local}"
case "$TARGET" in local|localhost|127.0.0.1|::1) TARGET=local ;; esac
if [ "$TARGET" != "local" ]; then
  command -v ssh >/dev/null 2>&1 || { echo "error: ssh is required for a remote server." >&2; exit 1; }
  echo "  Checking ssh access to $TARGET …"
  # -n: the check must not read this script's stdin (the user's answers).
  ssh -n -o ConnectTimeout=15 "$TARGET" 'command -v node >/dev/null 2>&1' \
    || { echo "error: cannot reach $TARGET over ssh, or node is not installed there." >&2; exit 1; }
fi

# Run a bash script read from stdin on the target (this machine or $TARGET).
run_on_target() {
  if [ "$TARGET" = "local" ]; then bash -s; else ssh -T -o ConnectTimeout=15 "$TARGET" bash -s; fi
}

# ── Provider menu (pick by number, or type text to filter) ──────────────────
print_rows() {
  local idx
  for idx in "$@"; do
    printf '%3d) %-28s %s\n' "$((idx + 1))" "${DISPLAYS[idx]}" "${URLS[idx]}"
  done
}
ALL_IDX=("${!KEYS[@]}")
echo
print_rows "${ALL_IDX[@]}"
echo
echo "Enter a number to choose, text to filter by key, name or URL (e.g. 'hub'),"
echo "or press Enter to show the full list again."
SEL=""
while [ -z "$SEL" ]; do
  read -r -p "Select a provider [1-${#KEYS[@]} or filter text]: " choice
  case "$choice" in
    '') print_rows "${ALL_IDX[@]}" ;;
    *[!0-9]*)
      q="${choice,,}"
      matches=()
      for i in "${ALL_IDX[@]}"; do
        hay="${KEYS[i]} ${DISPLAYS[i]} ${URLS[i]}"
        [[ "${hay,,}" == *"$q"* ]] && matches+=("$i")
      done
      if [ "${#matches[@]}" -eq 0 ]; then
        echo "  No provider matches '$choice'."
      elif [ "${#matches[@]}" -eq 1 ]; then
        read -r -p "  Use ${DISPLAYS[matches[0]]}? [Y/n]: " yn
        case "${yn:-Y}" in [Nn]*) ;; *) SEL="${matches[0]}" ;; esac
      else
        print_rows "${matches[@]}"
      fi
      ;;
    *) if [ "$choice" -ge 1 ] && [ "$choice" -le "${#KEYS[@]}" ]; then
         SEL="$((choice - 1))"
       else
         echo "  Out of range."
       fi ;;
  esac
done
TPL_KEY="${KEYS[SEL]}"

DISPLAY_NAME="$(tpl_field "$TPL_KEY" displayName)"
BASE_URL="$(tpl_field "$TPL_KEY" baseUrl)"
KEYLESS="$(tpl_field "$TPL_KEY" keyless)"
KEY_HINT="$(tpl_field "$TPL_KEY" keyHint)"
PROMPT_URL="$(tpl_field "$TPL_KEY" promptUrl)"
MODELS_URL="$(tpl_field "$TPL_KEY" modelsUrl)"
MODELS_ID_FIELD="$(tpl_field "$TPL_KEY" modelsIdField)"
MODELS_KEEP_TASK="$(tpl_field "$TPL_KEY" modelsKeepTask)"
MODEL_FILTER="$(tpl_field "$TPL_KEY" modelFilter)"
FALLBACK_MODELS="$(tpl_field "$TPL_KEY" fallbackModels)"
PROTOCOL="$(tpl_field "$TPL_KEY" protocol)"

echo
echo "Selected: $DISPLAY_NAME"

# The config key doubles as pi's provider id (compat-<key>), so let it be renamed.
read -r -p "Config key (pi will show it as compat/${TPL_KEY//_/-}) [$TPL_KEY]: " PROVIDER_KEY
PROVIDER_KEY="${PROVIDER_KEY:-$TPL_KEY}"

if [ "$TPL_KEY" = "custom" ]; then
  read -r -p "Display name [Custom Endpoint]: " in_disp
  DISPLAY_NAME="${in_disp:-Custom Endpoint}"
fi

# ── Base URL, including the placeholder substitutions the wizard performs ────
for ph in YOUR_ACCOUNT_ID YOUR_GATEWAY_SLUG YOUR_PROVIDER; do
  case "$BASE_URL$MODELS_URL" in
    *"$ph"*)
      read -r -p "Value for $ph: " val
      [ -n "$val" ] || { echo "error: $ph is required for this provider." >&2; exit 1; }
      BASE_URL="${BASE_URL//$ph/$val}"
      MODELS_URL="${MODELS_URL//$ph/$val}"
      ;;
  esac
done

if [ "$PROMPT_URL" = "true" ] || [ -z "$BASE_URL" ]; then
  read -r -p "Base URL${BASE_URL:+ [$BASE_URL]}: " in_url
  BASE_URL="${in_url:-$BASE_URL}"
fi
[ -n "$BASE_URL" ] || { echo "error: a base URL is required." >&2; exit 1; }
BASE_URL="${BASE_URL%/}"

# ── API key ──────────────────────────────────────────────────────────────────
IS_LOCAL=0
case "$BASE_URL" in
  *//localhost*|*//127.0.0.1*|*//[::1]*|*//0.0.0.0*) IS_LOCAL=1 ;;
esac

API_KEY=""
# A template with no keyHint (Ollama, Docker Model Runner, Magnitude, llmproxy, Custom)
# takes an optional key, as in /compat-login, whatever host the URL points at.
if [ "$KEYLESS" = "true" ] || [ "$IS_LOCAL" = "1" ] || [ -z "$KEY_HINT" ]; then
  echo "  (this endpoint is keyless — press Enter to skip, or paste a token if yours requires one)"
  read -r -s -p "API key (optional): " API_KEY; echo
else
  [ -n "$KEY_HINT" ] && echo "  Get your key at: $KEY_HINT"
  read -r -s -p "API key: " API_KEY; echo
  if [ -z "$API_KEY" ]; then
    echo "error: this provider requires an API key." >&2
    exit 1
  fi
fi

# ── Config file path (resolved on the target, so ~ means that host's home) ──
echo
read -r -p "Config file on $TARGET [$DEFAULT_CONFIG]: " CONFIG_PATH
CONFIG_PATH="${CONFIG_PATH:-$DEFAULT_CONFIG}"

# Prints "yes <path>" or "no <path>" with ~ expanded on the target.
PROBE="$({
  printf 'CONFIG_PATH=%q\n' "$CONFIG_PATH"
  cat <<'SH_EOF'
case "$CONFIG_PATH" in "~") CONFIG_PATH="$HOME" ;; "~"/*) CONFIG_PATH="$HOME/${CONFIG_PATH#\~/}" ;; esac
if [ -f "$CONFIG_PATH" ]; then echo "yes $CONFIG_PATH"; else echo "no $CONFIG_PATH"; fi
SH_EOF
} | run_on_target)"
CONFIG_PATH="${PROBE#* }"
if [ "${PROBE%% *}" != "yes" ]; then
  read -r -p "$CONFIG_PATH does not exist on $TARGET. Create it? [Y/n]: " yn
  case "${yn:-Y}" in [Nn]*) echo "Aborted."; exit 1 ;; esac
fi

# ── TypeSafe decision model: key check only, no chat catalog ──────────────────
# Jev answers typed questions; it has no chat endpoint, so there is no model
# list to fetch and no picker. The saved login carries no cached models; the
# extension registers the typesafe_decide tool for it instead.
if [ "$PROTOCOL" = "typesafe" ]; then
  echo
  echo "Checking the key against $BASE_URL/models (from this machine) …"
  CHECK_BODY="$TMPDIR_RUN/typesafe-models.json"
  CHECK_CODE="$(curl -sS -o "$CHECK_BODY" -w '%{http_code}' --max-time 45 \
    -H 'Accept: application/json' \
    -H "Authorization: Bearer $API_KEY" \
    "$BASE_URL/models" || echo 000)"
  if [ "$CHECK_CODE" = "401" ] || [ "$CHECK_CODE" = "403" ]; then
    echo "  The key was rejected (HTTP $CHECK_CODE). Not saved."
    exit 1
  fi
  if [ "$CHECK_CODE" != "200" ]; then
    # No body excerpt: a misbehaving endpoint may echo the request, key included.
    echo "  Key check failed (HTTP $CHECK_CODE). Not saved."
    exit 1
  fi
  if ! CHECK_COUNT="$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const m=JSON.parse(s).models;if(!Array.isArray(m))throw new Error("no models list");process.stdout.write(String(m.filter(m=>m&&typeof m.name==="string").length));}catch(e){process.exitCode=1;}})' < "$CHECK_BODY")"; then
    echo "  The key check did not return a models list. Not saved."
    exit 1
  fi
  echo "  Key is valid ($CHECK_COUNT model(s) listed)."
  MODELS_JSON="[]"
  MODEL_COUNT="0"
else
# ── Fetch the model catalog ──────────────────────────────────────────────────
FETCH_URL="${MODELS_URL:-$BASE_URL/models}"
echo
echo "Fetching models from $FETCH_URL (from this machine) …"
BODY="$TMPDIR_RUN/models.json"
# Same rule as catalogHeaders() in index.ts: Anthropic's /v1/models takes the
# key as x-api-key + anthropic-version and answers 401 to a Bearer API key.
AUTH_ARGS=()
if [ -n "$API_KEY" ]; then
  FETCH_HOST="${FETCH_URL#*://}"; FETCH_HOST="${FETCH_HOST%%/*}"; FETCH_HOST="${FETCH_HOST%%:*}"
  if [ "$(printf '%s' "$FETCH_HOST" | tr '[:upper:]' '[:lower:]')" = "api.anthropic.com" ]; then
    AUTH_ARGS=(-H "x-api-key: $API_KEY" -H "anthropic-version: 2023-06-01")
  else
    AUTH_ARGS=(-H "Authorization: Bearer $API_KEY")
  fi
fi
HTTP_CODE="$(curl -sS -o "$BODY" -w '%{http_code}' --max-time 45 \
  -H 'Accept: application/json' \
  ${AUTH_ARGS[@]+"${AUTH_ARGS[@]}"} \
  "$FETCH_URL" || echo 000)"

MODELS_JSON=""
if [ "$HTTP_CODE" = "200" ]; then
  if MODELS_JSON="$(node_helper models "$BODY" "$MODELS_ID_FIELD" "$MODELS_KEEP_TASK" "$MODEL_FILTER" "$TPL_KEY" 2>"$TMPDIR_RUN/err")"; then
    [ -s "$TMPDIR_RUN/err" ] && cat "$TMPDIR_RUN/err"
  else
    echo "  Could not read the catalog payload: $(cat "$TMPDIR_RUN/err")"
    MODELS_JSON=""
  fi
else
  echo "  HTTP $HTTP_CODE from $FETCH_URL"
  [ -s "$BODY" ] && head -c 300 "$BODY" && echo
fi

MODEL_COUNT=0
[ -n "$MODELS_JSON" ] && MODEL_COUNT="$(printf '%s' "$MODELS_JSON" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s).length)))')"

# Mirrors isAuthFailure() in index.ts: a fallback list stands in for an endpoint
# that is not there, never for a credential that was refused. Falling back on a
# 401/403 would write a provider that looks healthy in /model and fails on every
# completion, which is worse than saying the key was rejected.
if [ "$HTTP_CODE" = "403" ] && grep -q 'challenges.cloudflare.com\|<title>Just a moment' "$BODY"; then
  echo "  Cloudflare asked for a browser check, so the request never reached the"
  echo "  provider and the key was not tested. Try another network, or ask the"
  echo "  provider to allow yours. Nothing was saved."
  exit 1
fi
if [ "$MODEL_COUNT" = "0" ] && { [ "$HTTP_CODE" = "401" ] || [ "$HTTP_CODE" = "403" ]; }; then
  echo "  The provider rejected the API key (HTTP $HTTP_CODE)."
  echo "  Not using the built-in model list: that would save a provider whose"
  echo "  every request fails. Re-run with a valid key."
  exit 1
fi

if [ "$MODEL_COUNT" = "0" ]; then
  if [ "$TPL_KEY" = "hopscotch" ]; then
    echo "  No supported Hopscotch chat models found. Nothing was saved."
    exit 1
  fi
  if [ -n "$FALLBACK_MODELS" ]; then
    echo "  Using this template's built-in model list instead."
    MODELS_JSON="$(printf '%s' "$FALLBACK_MODELS" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify(JSON.parse(s).map(id=>({id})))))')"
  else
    echo "  No models discovered. Enter model IDs by hand (comma-separated), or"
    echo "  leave blank to save the provider anyway and run /compat-refresh later."
    read -r -p "  Model IDs: " manual
    MODELS_JSON="$(MANUAL="$manual" node -e '
const ids=(process.env.MANUAL||"").split(",").map(s=>s.trim()).filter(Boolean);
process.stdout.write(JSON.stringify(ids.map(id=>({id}))));')"
  fi
  MODEL_COUNT="$(printf '%s' "$MODELS_JSON" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s).length)))')"
fi
if [ "$PROTOCOL" != "typesafe" ]; then
  echo "  $MODEL_COUNT model(s)."
fi
fi

# ── Merge into the config ────────────────────────────────────────────────────
PROVIDER_JSON="$(
  DISPLAY_NAME="$DISPLAY_NAME" BASE_URL="$BASE_URL" API_KEY="$API_KEY" \
  MODELS_JSON="$MODELS_JSON" MODELS_URL="$MODELS_URL" \
  MODELS_ID_FIELD="$MODELS_ID_FIELD" MODELS_KEEP_TASK="$MODELS_KEEP_TASK" \
  PROTOCOL="$PROTOCOL" \
  node -e '
const e = process.env;
const out = {
  displayName: e.DISPLAY_NAME,
  baseUrl: e.BASE_URL,
  apiKey: e.API_KEY ? e.API_KEY : null,
  cachedModels: JSON.parse(e.MODELS_JSON || "[]"),
};
// Persisted so the session_start rehydrate path re-fetches from the right URL.
if (e.MODELS_URL) out.modelsUrl = e.MODELS_URL;
if (e.MODELS_ID_FIELD) out.modelsIdField = e.MODELS_ID_FIELD;
if (e.MODELS_KEEP_TASK) out.modelsKeepTask = e.MODELS_KEEP_TASK;
// A decision-model login: never a chat provider, so the extension registers
// the typesafe_decide tool for it instead of chat models.
if (e.PROTOCOL) out.protocol = e.PROTOCOL;
process.stdout.write(JSON.stringify(out));'
)"

# ── Back up to /tmp, then merge (on the target) ─────────────────────────────
OUT="$({
  echo 'set -euo pipefail'
  printf 'CONFIG_PATH=%q\nPROVIDER_KEY=%q\n' "$CONFIG_PATH" "$PROVIDER_KEY"
  printf 'export ADD_PROVIDER_JSON=%q\n' "$PROVIDER_JSON"
  echo 'T="$(mktemp -d)"; trap '"'"'rm -rf "$T"'"'"' EXIT'
  echo "cat > \"\$T/helper.js\" <<'NODE_EOF'"
  cat "$HELPER"
  echo 'NODE_EOF'
  cat <<'SH_EOF'
if [ -f "$CONFIG_PATH" ]; then
  # mktemp creates the file 0600; cp keeps that mode, since the copy holds keys.
  BK="$(mktemp "/tmp/pi-openai-compat-config.$(date +%Y%m%d-%H%M%S).XXXXXX")"
  cp "$CONFIG_PATH" "$BK"
  echo "backup $BK"
fi
echo "result $(node "$T/helper.js" merge "$CONFIG_PATH" "$PROVIDER_KEY")"
SH_EOF
} | run_on_target)"
BACKUP="$(printf '%s\n' "$OUT" | sed -n 's/^backup //p')"
RESULT="$(printf '%s\n' "$OUT" | sed -n 's/^result //p')"
[ -n "$RESULT" ] || { echo "error: the merge on $TARGET did not complete." >&2; exit 1; }
echo
[ -n "$BACKUP" ] && echo "Backed up the original config on $TARGET to $BACKUP (and $CONFIG_PATH.bak)."
if [ "$RESULT" = "updated" ]; then
  echo "Updated provider '$PROVIDER_KEY' in $CONFIG_PATH on $TARGET."
else
  echo "Added provider '$PROVIDER_KEY' to $CONFIG_PATH on $TARGET."
fi

# ── Offer to add the template to this checkout if it is missing ──────────────
IN_FILE="$(printf '%s' "$MENU_JSON" | KEY="$TPL_KEY" node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  process.stdout.write(JSON.parse(s).inFile.includes(process.env.KEY)?"1":"0");});')"

if [ "$IN_FILE" != "1" ] && [ "$TPL_KEY" != "custom" ]; then
  echo
  echo "'$TPL_KEY' is not in this checkout's index.ts TEMPLATES."
  read -r -p "Add it to index.ts and the README table too? [y/N]: " yn
  case "${yn:-N}" in
    [Yy]*)
      TPLJSON="$(DISPLAY_NAME="$DISPLAY_NAME" BASE_URL="$BASE_URL" KEYLESS="$KEYLESS" KEY_HINT="$KEY_HINT" PROMPT_URL="$PROMPT_URL" PROTOCOL="$PROTOCOL" node -e '
const e=process.env;
process.stdout.write(JSON.stringify({
  displayName: e.DISPLAY_NAME, baseUrl: e.BASE_URL,
  keyless: e.KEYLESS === "true", keyHint: e.KEY_HINT || undefined,
  promptUrl: e.PROMPT_URL === "true" || undefined,
  protocol: e.PROTOCOL || undefined }));')"
      echo "  index.ts:  $(node_helper patch-index "$INDEX_TS" "$TPL_KEY" "$TPLJSON")"
      echo "  README.md: $(node_helper patch-readme "$README_MD" "$TPL_KEY" "$DISPLAY_NAME" "$BASE_URL")"
      ;;
    *) echo "  Skipped — the config entry above works regardless." ;;
  esac
fi

echo
if [ "$PROTOCOL" = "typesafe" ]; then
  echo "Done. $DISPLAY_NAME is a decision model, so no chat models were registered."
  echo "Restart pi (or run /compat-login) on $TARGET: the extension registers"
  echo "the typesafe_decide tool, and nothing appears in /model."
else
  echo "Done. In pi on $TARGET, run /reload (then /model to pick a $DISPLAY_NAME model)."
fi
