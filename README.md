# @billjr99/pi-openai-compat — pi-coding-agent extension

Registers OpenAI-compatible LLM endpoints as first-class providers inside
[pi](https://pi.dev), so their models appear directly in pi's native `/model`
list and `Ctrl+L` picker alongside built-in Anthropic, OpenAI, and Google
models.  No custom model selection UI — pi handles it natively.

Multiple providers can be registered at the same time.  All of their models
appear together in `/model` under their own provider label.

---

## Disclaimer

Use this extension at your own risk. The authors and contributors provide it
as is, without express or implied warranties. To the extent permitted by law,
they accept no liability for charges, losses or damages arising from its use.

Labels such as “free” are inferred from third-party sources and may be out of
date. Check your provider’s pricing, limits and account terms before sending
requests. Even a model labeled “free” can incur charges. The extension reports
zero as a placeholder for model costs. A zero in Pi is not a billing estimate.

## Quick start

```bash
# Install from npm
pi install npm:@billjr99/pi-openai-compat

# Or from GitHub
pi install git:github.com/BillJr99/pi-openai-compat
```

Then inside pi:

```
/compat-login
```

Pick your provider, enter credentials, and pi fetches the model list
automatically.  Your models are immediately available in `/model`.

If pi is already running when you install, type `/reload` first.

---

## Supported providers

> **About the provider list.** The providers offered in the setup wizard and the provider templates are gathered from the community as a convenience. Their inclusion is not an endorsement or a recommendation of any provider, its models, its terms or its handling of your data. Review each provider yourself before you send it a key or any prompt.

| Provider | Default base URL | Auth |
|---|---|---|
| **OpenRouter** | `https://openrouter.ai/api/v1` | `sk-or-...` from openrouter.ai/keys |
| **Demon Route** | `https://api.demonroute.com/v1` | API key from demonroute.com (Console → Keys) |
| **Meta Muse** | `https://api.meta.ai/v1` | API key from the Meta developer console at dev.meta.ai (Chat Completions; models pinned to Muse Wonder/Spark/Ember) |
| **NVIDIA NIM** | `https://integrate.api.nvidia.com/v1` | `nvapi-...` from build.nvidia.com |
| **Nous Research Portal** | `https://inference-api.nousresearch.com/v1` | Nous Portal API key |
| **LongCat API Platform** | `https://api.longcat.chat/openai/v1` | API key from longcat.chat/platform (API Keys) |
| **JetBrains Junie (Ingrazzio)** | `https://ingrazzio-cloud-prod.labs.jb.gg/llm/openai/v1` (editable) | Junie API token, sent as a Bearer token; paid credits |
| **Google Gemini** | `https://generativelanguage.googleapis.com/v1beta/openai` | API key from aistudio.google.com/apikey |
| **Cerebras** | `https://api.cerebras.ai/v1` | API key from cloud.cerebras.ai |
| **SambaNova** | `https://api.sambanova.ai/v1` | API key from cloud.sambanova.ai |
| **Mistral** | `https://api.mistral.ai/v1` | API key from console.mistral.ai/api-keys |
| **Groq** | `https://api.groq.com/openai/v1` | API key from console.groq.com/keys |
| **Cohere** | `https://api.cohere.com/compatibility/v1` | API key from dashboard.cohere.com/api-keys |
| **Zhipu (Z.ai / BigModel)** | `https://open.bigmodel.cn/api/paas/v4` | API key from open.bigmodel.cn/usercenter/apikeys |
| **DeepSeek** | `https://api.deepseek.com/v1` | API key from platform.deepseek.com |
| **xAI (Grok)** | `https://api.x.ai/v1` | API key from console.x.ai |
| **Hugging Face** | `https://router.huggingface.co/v1` | `hf_...` token from huggingface.co/settings/tokens |
| **Moonshot (Kimi)** | `https://api.moonshot.ai/v1` | `sk-...` key from platform.moonshot.ai |
| **MiniMax** | `https://api.minimax.io/v1` | API key from platform.minimax.io |
| **Z.ai** | `https://api.z.ai/api/paas/v4` | API key from z.ai |
| **Venice AI** | `https://api.venice.ai/api/v1` | API key from venice.ai/settings/api |
| **Fireworks AI** | `https://api.fireworks.ai/inference/v1` | API key from fireworks.ai/account/api-keys |
| **Together AI** | `https://api.together.xyz/v1` | API key from api.together.ai/settings/api-keys |
| **Cloudflare Workers AI** | `https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1` | API token from dash.cloudflare.com (`Workers AI: Read`) |
| **Cloudflare AI Gateway** | `https://gateway.ai.cloudflare.com/v1/{account}/{gateway}/openai` | API token from dash.cloudflare.com (`AI Gateway: Run` + `Workers AI: Read`) |
| **Vercel AI Gateway** | `https://ai-gateway.vercel.sh/v1` | API key from vercel.com |
| **OpenCode Console** (formerly Zen) | `https://opencode.ai/inference/openai/v1` (models: `https://opencode.ai/inference/v1/models`) | Personal API key or service account key from opencode.ai/console; free models answer 403 outside OpenCode |
| **B.AI** | `https://api.b.ai/v1` | API key from the B.AI console at b.ai (docs.b.ai) |
| **xKiro** | `https://api.xkiro.com/v1` | `sk-xt-...` key from the xKiro console at xkiro.com (docs.xkiro.com) |
| **AIHubMix** | `https://aihubmix.com/v1` | API key from console.aihubmix.com (docs.aihubmix.com); use `/v1`, since `/api/v1` is a catalog-only API |
| **Lunomi** | `https://api.lunomi.io/v1` | API key from lunomi.io/keys. The template selects the four standard chat IDs from the authenticated catalog. |
| **Cheaper Inference** | `https://api.cheaperinference.com/v1` | [API key](https://www.cheaperinference.com/dashboard/keys) with Run inference access. Paid, and off until you add a key. Lists streaming text models with tool use and Chat Completions support. [Read this first](#cheaper-inference). |
| **Bambooed** | `https://bambooed.ai/v1` | API key from your account at [bambooed.ai](https://bambooed.ai/llms.txt). Needs a paid plan or prepaid credits. [Details](#bambooed). |
| **Atlara** | `https://api.atlara.ai/v1` | API key from cloud.atlara.ai (cloud.atlara.ai/docs). The template lists chat models from the authenticated `/v1/models?type=chat` catalog. |
| **Hopscotch** | `https://api.hopscotchlabs.ai/v1` | API key from https://platform.hopscotchlabs.ai/keys (docs.hopscotchlabs.ai). Paid API. Discovery and refresh accept only `z-ai/glm-5.3`, `anthropic/claude-sonnet-5-5` and `moonshot-kimi/kimi-k3.1-pro`. No match leaves existing settings intact. |
| **MartLLM** | `https://api.martllm.com/v1` | API key from [martllm.com](https://martllm.com/dashboard/keys). Prepaid credit. Discovery requires availability and tool support and is limited to `deepseek/deepseek-v4-flash`, `google/gemini-3.1-flash-lite` and `z-ai/glm-5.3`. |
| **TrustedRouter** | `https://api.trustedrouter.com/v1` | [API key](https://trustedrouter.com/console/api-keys) ([docs](https://trustedrouter.com/docs)). Paid API. Discovery excludes automatic routing aliases under `trustedrouter/` and requires explicit chat and tool support. Eligible accounts may get starter credit; do not assume free usage. |
| **DropRouter** | `https://droprouter.com/v1` | API key from https://droprouter.com/#api-keys (droprouter.com/docs). Prepaid credits. Lists live chat models advertising tools on `/v1/chat/completions`. Requests pass through third-party suppliers. Trial credit is not a recurring free tier. |
| **TeamoRouter** | `https://api.teamorouter.com/v1` | `sk-teamo-...` key from teamorouter.com (teamorouter.com/docs) |
| **GMI Cloud** | `https://api.gmi-serving.com/v1` | API key from console.gmicloud.ai → Organization Settings → API Keys |
| **Token Harbor** | `https://tokenharbor.ai/v1` | `thk_live_...` Universal Key from tokenharbor.ai/dashboard/api-keys |
| **TokenRouter** | `https://api.tokenrouter.com/v1` | API key from the TokenRouter console at tokenrouter.com (model prices at tokenrouter.com/models) |
| **Atria ASI** | `https://discovery-api.intern-ai.org.cn/v1` | Key from the console at discovery.intern-ai.org.cn/token-plan (the older `api.atria-asi.ai` address is shut down; if you saved it, run `/compat-login` again) |
| **Kilo AI** | `https://api.kilo.ai/api/gateway` | API key from app.kilo.ai → Your Profile (personal account), at the bottom of the page; needs account credits |
| **ModelScope** | `https://api-inference.modelscope.cn/v1` | `ms-...` SDK token from modelscope.cn/my/myaccesstoken |
| **Aion Labs** | `https://api.aionlabs.ai/v1` | API key from aionlabs.ai/app/api-keys (aionlabs.ai/docs) |
| **Agnes AI** | `https://apihub.agnes-ai.com/v1` | `sk-...` key from the Agnes console at platform.agnes-ai.com (wiki.agnes-ai.com) |
| **Xiaomi MiMo** | `https://api.xiaomimimo.com/v1` | API key from the Xiaomi MiMo console at platform.xiaomimimo.com → API Keys (mimo.mi.com/docs) |
| **OpenAI** | `https://api.openai.com/v1` | `sk-...` key from platform.openai.com/api-keys (paid) |
| **Anthropic (Claude)** | `https://api.anthropic.com/v1` | `sk-ant-...` key from console.anthropic.com/settings/keys (paid); catalog fetched with `x-api-key` |
| **Jetstream2 (IU / ACCESS)** | `https://llm.jetstream-cloud.org/api` | Open WebUI API key: sign in at llm.jetstream-cloud.org with ACCESS → Settings → Account → API keys |
| **Open Math Model (Open Math OS)** | `https://os.openmathmodel.org/v1` | `nuc_ak_...` team API key from Open Math OS at os.openmathmodel.org (teams by application at openmathmodel.org) |
| **Chutes AI** | `https://llm.chutes.ai/v1` | API key from chutes.ai (chutes.ai/docs); prepaid credits |
| **DeepInfra** | `https://api.deepinfra.com/v1/openai` | API key from deepinfra.com/dash/api_keys (docs.deepinfra.com); the catalog also lists embedding and media models |
| **Hyperbolic** | `https://api.hyperbolic.ai/inference/v1` | `sk_live_...` key from app.hyperbolic.ai/settings/api-keys; needs a balance of at least $5. The older `api.hyperbolic.xyz/v1` address is shut down |
| **LLM7** | `https://api.llm7.io/v1` | API key from dash.llm7.io (docs.llm7.io); usage-based prices; the catalog also lists image and audio models |
| **Nebius Token Factory** | `https://api.tokenfactory.nebius.com/v1` | API key from tokenfactory.nebius.com (docs.tokenfactory.nebius.com); formerly Nebius AI Studio |
| **Novita AI** | `https://api.novita.ai/openai/v1` | API key from novita.ai (docs.novita.ai) |
| **OVHcloud AI Endpoints** | `https://oai.endpoints.kepler.ai.cloud.ovh.net/v1` | Optional API key from the OVHcloud control panel (Public Cloud, AI Endpoints); leave blank for anonymous use (2 requests per minute per IP and model) |
| **Pollinations** | `https://gen.pollinations.ai/v1` | Secret `sk_...` key from enter.pollinations.ai/keys (gen.pollinations.ai/docs); text models only |
| **Requesty** | `https://router.requesty.ai/v1` | API key from app.requesty.ai (docs.requesty.ai) |
| **Scaleway Generative APIs** | `https://api.scaleway.ai/v1` | Secret key of a Scaleway API key (console, IAM, API keys) |
| **Ollama (local)** | `http://localhost:11434/v1` (editable) | Optional bearer token; leave blank for a default local install |
| **Ollama Cloud** | `https://ollama.com/v1` | Ollama Cloud API key from ollama.com |
| **Docker Model Runner (local)** | `http://localhost:12434/engines/v1` (editable) | Optional bearer token; leave blank for a default local install |
| **Magnitude (local)** | `http://localhost:10100/inference/v1` (editable) | Optional bearer token on the same machine; required from other devices (Magnitude → Settings → Network access) |
| **llmproxy** | `http://localhost:8080/v1` (editable) | Keyless by default; bearer token if your instance requires one |
| **TypeSafe** | `https://api.typesafe.ai/v1` | API key from console.typesafe.ai/keys; decision model, tool only, never in `/model` |
| **Custom** | Any URL you supply | Optional bearer token |

### JetBrains Junie (Ingrazzio)

Choose **JetBrains Junie (Ingrazzio)** in `/compat-login`, paste your Junie API token, and confirm the
base URL. JetBrains documents the gateway host and Bearer authentication
([custom proxies](https://junie.jetbrains.com/docs/custom-proxies.html)) but not the request schema, so
the default `/llm/openai/v1` path is unverified. If the model list fails to load, re-run `/compat-login`
and enter the host root or `/v1` instead. Junie credits are a paid pool.

### LongCat API Platform

Create a key in the [LongCat API Platform](https://longcat.chat/platform), then
choose **LongCat API Platform** in `/compat-login`. Both the command and
`scripts/add-provider.sh` load the full catalog that LongCat returns for your key.
In `/model`, select any listed `compat-longcat/` model, such as
`compat-longcat/LongCat-2.5` or `compat-longcat/LongCat-2.6-Flash-Preview`.

The extension sends OpenAI-compatible Chat Completions using bearer
authentication. This is the direct Meituan provider, separate from any LongCat
models offered by Nous Research Portal. [Model catalog](https://longcat.chat/platform/docs/api/models) · [Chat Completions](https://longcat.chat/platform/docs/api/chat)

LongCat-2.5 supports text and image input, a 1,048,576-token context window,
and up to 262,144 output tokens per request. This integration leaves the
provider's thinking setting at its default. Check your account quota and
pricing before use. [Model limits](https://longcat.chat/platform/docs/api/model-params) · [Image inputs](https://longcat.chat/platform/docs/image-video-understanding) · [Pricing](https://longcat.chat/platform/docs/pricing/longcat-2.5)

### Bambooed

Bambooed serves the Panda writing models and PanDesign-1, which turns a brief into one HTML page. Every request needs a paid plan or prepaid credits; without either it answers HTTP 402.

| Model | Context window | Thinking |
|---|---|---|
| `panda-1` | 32K | Off unless you pick a level |
| `panda-1-mini` | 16K | None |
| `panda-1-nano` | 8K | None |
| `bambooed-auto` (picks one of the three) | Set to 8K, the smallest of the three | None |
| `pandesign-1` | 32K | On by default |

The catalog does not list token limits, so the extension supplies them from [Bambooed's documentation](https://bambooed.ai/llms.txt). Thinking levels are low, medium, high and xhigh. Thinking tokens are billed as output. The small windows suit writing better than long coding sessions.

Bambooed sits behind Cloudflare, which refuses API clients on some networks with HTTP 403 and a browser check. `/compat-login` tells you when that happens. The key was not tested in that case, so try another network or ask Bambooed to allow yours.

### Cheaper Inference

Cheaper Inference (operated by Keak AI, Inc.) is a paid reseller that does not name its main upstream provider, may keep the content of your requests unless zero data retention is on, and does not refund wallet balances except where the law requires it or it confirms a billing error ([terms](https://www.cheaperinference.com/legal/terms), [privacy policy](https://www.cheaperinference.com/legal/privacy), [subprocessors, a draft page](https://www.cheaperinference.com/legal/subprocessors); read 18 December 2026). The service is new: its web domain was registered on 6 July 2026.

You can turn on zero data retention in the account's Data Protection settings. Nothing is sent to Cheaper Inference until you choose it in `/compat-login` and enter a key.

> **Providers whose model catalog lives at a non-standard `/models` path (as of June 2026)**
> Some providers don't return models at `<base_url>/models`. The extension
> handles them in one of two ways:
>
> 1. **Live discovery via a per-template URL override** (`modelsUrl`,
>    `modelsIdField`, `modelsKeepTask` on the template). Used for **GitHub
>    Models** and **Cloudflare Workers AI** — `/compat-login` fetches the real
>    catalog and registers actual current models, not a curated guess.
> 2. **Built-in fallback list** when no working catalog endpoint exists. Used
>    when discovery fails or when the upstream simply has no `/models` at all
>    (e.g. **Hugging Face** returns HTML, **Cloudflare AI Gateway** has no
>    catalog endpoint).
>
> A fallback list stands in for a missing endpoint, never for a rejected
> credential: a catalog fetch that fails with 401 or 403 aborts the login
> instead, so a mistyped key cannot be saved as a provider that looks healthy
> in `/model` and then fails on every completion.
>
> | Provider | Default `/models` symptom | Handling |
> |---|---|---|
> | **Cloudflare Workers AI** | HTTP 405 (no `GET /v1/models`; real catalog at `/ai/models/search`, id field is `name`, mixed task types) | Live discovery — `modelsUrl: …/ai/models/search`, `modelsIdField: name`, `modelsKeepTask: "Text Generation"` |
> | **Cloudflare AI Gateway** | HTTP 401 (token missing `AI Gateway: Run`) or HTTP 400 *"Please configure AI Gateway"* (gateway slug doesn't exist, or the upstream isn't configured on it) | Built-in fallback list |
> | **Hugging Face** | Returns HTML rather than JSON | Built-in fallback list |
>
> **Auto-heal for older configs:** if you logged in before live discovery
> existed, your saved provider is missing these `modelsUrl`/`modelsIdField`/
> `modelsKeepTask` fields. On startup the extension backfills them from the
> template whenever it can do so without prompting — i.e. when your saved base
> URL still matches the template (Cloudflare Workers AI). When the base URL
> itself changed, it can't be migrated silently and you'll get a one-time notice
> to run `/compat-login`.
>
> **Retired: GitHub Models.** GitHub
> [shut the service down on 30 July 2026](https://github.blog/changelog/2026-08-09-github-models-is-now-retired/),
> so it is no longer in the list above. A login you saved earlier still loads
> and does not affect your other providers, but its models no longer answer.
> Run `/compat-logout` to remove it.

### TypeSafe (Jev decision model)

Choose **TypeSafe** in `/compat-login` and paste an API key from
[console.typesafe.ai/keys](https://console.typesafe.ai/keys). The login checks
the key against the provider and saves it. No models are registered: Jev is a
decision model, not a chat model, so it never appears in `/model` and
`/compat-refresh` skips it.

Instead the login registers the `typesafe_decide` tool. Give it a `state`
(string or object) and `questions` (an object mapping a name you choose to a
TypeSafe question in its own shape: `choice`, `score`, or `noul`, each with
`instructions` and, for choice and score, `criteria`). The tool POSTs to
`/systemone` and returns the answers JSON. `model` defaults to `jev-latest`.
[Primitives](https://docs.typesafe.ai/primitives) ·
[Quick start](https://docs.typesafe.ai/introduction/quickstart.md)

---

## Commands

Three commands are available; `/compat-login` is the only one you need to get started.

### `/compat-login`

Walks you through a short wizard:

1. Select a provider from the list above (or choose Custom).
2. For Ollama, Docker Model Runner, Magnitude, llmproxy and Custom, confirm or change the base URL.
3. Enter your API key.  For the local templates the key is optional: press
   Enter to skip it on a default install, or supply one if you have put the
   server behind a reverse proxy or exposed it on your LAN.  The prompt is
   never skipped based on the hostname, because a `.local` or LAN address is
   no guarantee that the endpoint is unauthenticated.
4. The extension connects, fetches the model list from `/v1/models`, and
   registers the provider with pi.

After login, the provider's models appear in pi's `/model` command and
`Ctrl+L` picker immediately.  You can run `/compat-login` again to add a
second provider — all providers are active simultaneously.

### `/compat-refresh`

Discovery during refresh and startup uses the same pinned model lists as
login for Meta Muse, Lunomi, Hopscotch and MartLLM. This keeps non-chat
models and unsupported model IDs out of the picker, including in old caches.
If a pinned list has no matches, setup stops without saving the provider.

Re-fetches the model list for an already-registered provider, reusing the
saved base URL, API key, and discovery settings — no need to re-enter URLs,
keys, or account IDs. Use it to pick up models a provider has added (or
dropped) since you logged in, without restarting your session.

If you have multiple providers registered, you are asked which one to refresh
(or choose **All providers**); with a single provider it refreshes directly.
A failed or empty refresh leaves the existing model list untouched, so a flaky
network call can't blank out a working provider.  Capability metadata you have
hand-edited into `cachedModels` (see [Config file](#config-file)) survives a
refresh: the fetched list decides which model IDs exist, and any field the
provider's catalog omits is carried forward from the previous cache.

### `/compat-logout`

Unregisters a provider from pi.  If you have multiple providers registered,
you are asked which one to remove.  If you have only one, you are asked to
confirm.

When the last compat provider is removed, the extension restores whichever
built-in model you were using before you added any compat providers.

---

## Typical workflow

```
/compat-login
  → pick Ollama
  → press Enter to accept http://localhost:11434/v1
  → 3 models added to /model

/model
  → scroll to ollama/gemma4:latest
  → select it

(start chatting)

/compat-logout
  → confirm remove Ollama
  → previous model restored automatically
```

To add OpenRouter alongside Ollama:

```
/compat-login
  → pick OpenRouter
  → enter API key
  → 300+ models added to /model alongside your Ollama models
```

---

## How it works

The extension uses pi's `registerProvider` API to register each configured
endpoint as a named provider.  This is the same mechanism pi uses internally
for Anthropic, OpenAI, and Google.  Registered providers appear in `/model`
and `Ctrl+L` with their own label, and pi handles all model selection,
routing, and request formatting natively.

On unregistration, pi's built-in `unregisterProvider` restores the original
model list automatically.

Model lists are cached in `config.json` at startup so no network call is
needed to re-register providers when pi restarts.

---

## Config file

Credentials and cached model lists are stored at:

```
~/.config/pi-openai-compat/config.json
```

API keys are stored in plaintext, so the extension creates the file `0600` and
the directory `0700`, and tightens both on load if an older version left them
world-readable.  Delete the file to clear all saved credentials.

Each provider's `cachedModels` array holds one entry per model.  Only `id` is
required; the rest are optional and fall back to conservative defaults when the
provider's `/models` catalog does not report them:

| Field | Type | Default | Notes |
|---|---|---|---|
| `id` | string | required | Model ID as sent in requests. |
| `contextWindow` | number | `128000` | Context window in tokens. |
| `maxTokens` | number | `4096` | Maximum output tokens per response. |
| `reasoning` | boolean | inferred / `false` | Enables pi's thinking mode for the model. An explicit cached value overrides native-catalog inference. |
| `input` | `["text"]` or `["text","image"]` | `["text"]` | Modalities pi may send; `image` lets pi attach image blocks. Any other value is ignored. |
| `thinkingLevelMap` | object | omitted | pi thinking-level remap, passed through to the registered model. Keys are pi thinking levels (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`); string values are sent to the provider, `null` hides an unsupported level. See [pi's docs](https://pi.dev/docs/latest/models#thinking-level-map). A map with at least one positive level also enables thinking, so `reasoning` does not have to be set as well. |
| `samplingParams` | object | omitted | **Not currently applied.** Preserved in the config and passed to pi, but pi's `registerProvider` builds each model from a fixed field list that does not include it (verified against pi 0.73.1), so it has no effect today. Kept for forward compatibility. |
| `compat` | object | omitted | OpenAI compatibility flags for the model (`thinkingFormat`, `chatTemplateKwargs`, `maxTokensField`, `supportsDeveloperRole`, …). See [pi's docs](https://pi.dev/docs/latest/models#openai-compatibility). Flags set here win over the ones [`promptCaching`](#prompt-caching) derives. |
| `promptCache` | object | derived / omitted | Prompt cache lifetimes in seconds for pi's retention tiers, e.g. `{ "short": 300, "long": 3600 }`. Pi warms only tiers with a known lifetime. Wins over the lifetimes `promptCaching` derives, and makes the model eligible for pi's cache warming. |

`contextWindow` and `maxTokens` are validated before they reach pi: a value
that is not a positive finite number is ignored in favor of the default, and
anything above 10,000,000 (context) or 1,000,000 (output) is clamped.  pi drives
its context accounting off these numbers, so an inflated value from a
misreporting or hostile catalog would otherwise inflate every request sent.

Most OpenAI-compatible catalogs report only the model ID, so the extension now
recovers reasoning capability from two sources:

1. Capability fields published by the catalog itself — `reasoning`,
   `capabilities.reasoning`, a reasoning entry in `supported_parameters`, or
   advertised `reasoning_efforts` levels.
2. Pi's built-in model catalog. An exact model ID is used when the catalog
   agrees that the model supports reasoning; the known `:free` routing alias
   is matched in both directions (`x` matches `x:free`). A namespace
   difference is bridged only for the same endpoint **and** only when one of
   the two IDs is bare — two explicit vendor namespaces (`other-vendor/x` vs
   `vendor/x`) are never treated as the same model. For a same-endpoint,
   same-API match, Pi's exact thinking-level map and OpenAI compatibility
   flags are reused too.

An explicit `reasoning` value in `config.json` overrides native-catalog
inference. If a custom model is unknown to both sources, edit the entry by
hand and `/reload`:

```json
{
  "providers": {
    "cpa": {
      "cachedModels": [
        { "id": "claude-sonnet-4-6", "contextWindow": 1000000, "maxTokens": 128000,
          "reasoning": true, "input": ["text", "image"] }
      ]
    }
  }
}
```

`/compat-refresh` keeps these hand-edited fields for any model ID that is still
present in the refreshed catalog; a field the provider does report always wins.

#### Prompt caching

Every compat provider is registered with pi as a plain `openai-completions`
endpoint, so pi cannot tell on its own that a model such as
`anthropic/claude-sonnet-5` behind OpenRouter or an OpenAI-compatible proxy is
only cached when the request carries Anthropic `cache_control` markers. The
`promptCaching` setting tells it. It is **on by default at the 5-minute tier,
with warming off**, and can be set at the top of `config.json` (every provider)
or on one provider (overrides the top-level value):

```json
{
  "promptCaching": { "retention": "long", "warming": "off" },
  "providers": {
    "openrouter": { "...": "...", "promptCaching": { "format": "anthropic" } },
    "local":      { "...": "...", "promptCaching": { "retention": "none" } }
  }
}
```

`true` or `false` toggles only `enabled`; an object overrides individual keys:

| Key | Default | Meaning |
|---|---|---|
| `retention` | `"short"` | `"none"`: no caching flags. `"short"`: the 5-minute tier. `"long"`: also allow the 1-hour tier, meaning the Anthropic `"ttl": "1h"` cache, and OpenAI `prompt_cache_retention: "24h"` on `api.openai.com` only (other OpenAI-compatible servers may reject that field). |
| `enabled` | `true` | The same switch as a bool, kept for compatibility: `false` is `"retention": "none"`. Setting `retention` to `"short"` or `"long"` turns caching on unless the same block says `"enabled": false`; turning it on over an inherited `"none"` gives `"short"`. |
| `warming` | `"off"` | `"off"`: the models declare no cache lifetimes, so pi never warms them, whatever its own `cacheWarming` setting says. `"on"`: they declare their lifetimes (Anthropic 300 s, plus 3600 s with `"long"`; OpenAI 300 s, plus 86400 s with `"long"`, on `api.openai.com` only), and pi warms them as its global `cacheWarming` (`"streaming"` or `"idle"`) allows. |
| `format` | `"auto"` | `"auto"`: Anthropic markers for Claude model ids (any id containing `claude` or starting with `anthropic/`) on hosts known to forward them (OpenRouter, `api.anthropic.com`, and a local proxy on `localhost`, `127.0.0.1`, `::1` or a `.local` name), OpenAI style for everything else. `"anthropic"` or `"openai"` forces one style for every model; `"none"` adds nothing. |
| `promptCacheKey` | `"auto"` | pi's `promptCacheKeyMode` for OpenAI-style models: `"auto"`, `"enabled"` (send `prompt_cache_key` whenever caching is active, useful for a proxy that routes on it) or `"disabled"`. |

What each model gets unless `retention` is `"none"`:

| Model | `compat` flags added | `promptCache` lifetimes (only with `warming: "on"`) |
|---|---|---|
| Claude on a forwarding host, or any model with `format: "anthropic"` | `cacheControlFormat: "anthropic"`, `supportsLongCacheRetention` (true with `"long"`) | `short: 300`, plus `long: 3600` with `"long"` |
| Others on `api.openai.com` | `promptCacheKeyMode`, `supportsLongCacheRetention` (true with `"long"`) | `short: 300`, plus `long: 86400` with `"long"` |
| Others elsewhere | `promptCacheKeyMode`, `supportsLongCacheRetention: false` | none (the upstream caches automatically, if at all) |

With `cacheControlFormat: "anthropic"`, pi places `cache_control` markers on the
system prompt, the last tool definition and the newest user, assistant or
tool-result text. Which tier a request uses is pi's own setting:
`cacheRetention` in pi's settings or the `PI_CACHE_RETENTION` environment
variable (`long` selects the long tier, which falls back to the short one where
`supportsLongCacheRetention` is false). Hand-written `compat` flags and
`promptCache` on a cached model always win over these derived values (a
hand-written `promptCache` makes that one model eligible for warming even with
`warming: "off"`), and a change takes effect on the next `/reload` or pi
restart.

#### Thinking levels on providers that do not take `reasoning_effort`

Pi's compatibility flags decide how a thinking level is sent. When the native
catalog entry for the same endpoint says a model does **not** support the
OpenAI-style `reasoning_effort` parameter (NVIDIA NIM, for example, enables
reasoning on its own), the thinking levels are still offered in pi, but no
`reasoning_effort` field is added to the request. To send it anyway, set the
flag on the model in `config.json`:

```json
{ "id": "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
  "reasoning": true,
  "compat": { "supportsReasoningEffort": true } }
```

### Adding a provider without pi — `scripts/add-provider.sh`

`/compat-login` is the normal path, but the repo also ships a standalone script
that writes the same config entry from a shell:

```
scripts/add-provider.sh
```

It first asks which server to configure: press Enter for `local` (this
machine), or give any ssh destination (`host`, `user@host`, or an
`~/.ssh/config` alias).  It then lists every provider in `TEMPLATES` (read out of
`index.ts` at runtime, so it never drifts).  Pick one by number, or type text
(part of the key, name or URL, such as `hub` for AIHubMix) to narrow the list; a
single match asks for confirmation, and Enter on its own shows the full list
again.  It then prompts for the API key (typed hidden) and for the config file
path, defaulting to `~/.config/pi-openai-compat/config.json` on the chosen
server and offering to create it if it is missing.  It fetches the model
catalog, copies the existing config to
`/tmp/pi-openai-compat-config.<timestamp>.<random>` (mode `600`, since it holds
keys) and to `config.json.bak`, writes `providers.<key>` with `displayName` /
`baseUrl` / `apiKey` / `cachedModels` exactly as the wizard would, and leaves the
result `chmod 600`.  Existing providers and `previousModel` are preserved, and
re-running it just updates the one entry.

For a remote server, every prompt and the catalog fetch still run on your
machine.  The script then opens one ssh session that resolves `~` against the
remote home, makes the `/tmp` backup and does the merge there.  The remote host
needs `node` but no checkout of this repo.  The API key is sent inside that
session's input stream, never as a command-line argument, so it does not show
up in `ps` on either machine.

If the catalog cannot be fetched (provider down, no catalog route), it falls
back to the template's built-in model list, or lets you type model IDs by hand.
A key the provider rejects (HTTP 401/403) stops the script instead, because
saving it would leave a provider whose every request fails.  If the provider
you pick is missing from this checkout's `index.ts` — the script carries its own
copy of the newest templates — it offers to add the template and the README row
too.

Afterwards, run `/reload` in pi on that server to pick up the new provider.

---

## Publishing to npmjs.com

### First-time setup

1. Register at https://www.npmjs.com/signup — use `billjr99` as your username
   to match the `@billjr99/` package scope.
2. Verify your email address (required before publishing).
3. Enable two-factor authentication under your npm account settings.
4. Log in from the command line:

```bash
npm login
```

### Publishing

```bash
cd /path/to/pi-openai-compat
npm publish --access public
```

`--access public` is required for scoped packages on the first publish.
Subsequent publishes do not need it.

The package is immediately available at
https://www.npmjs.com/package/@billjr99/pi-openai-compat.

### Releasing a new version

```bash
npm version patch   # 1.0.0 → 1.0.1  (bug fixes)
npm version minor   # 1.0.0 → 1.1.0  (new features)
npm version major   # 1.0.0 → 2.0.0  (breaking changes)
npm publish --access public
```

`npm version` also creates a git tag, so GitHub gets release tags automatically.

### Automated publishing via GitHub Actions

Every push to `main` automatically bumps the patch version and publishes to npm
via `.github/workflows/publish.yml`. This workflow uses **npm trusted publishing**
(OIDC) — no long-lived token or secret is needed anywhere.

#### Required one-time setup on npmjs.com

> **Do this before the first automated publish or it will fail.**

1. Go to **npmjs.com** → sign in → click your avatar → **Packages** →
   `@billjr99/pi-openai-compat`
2. Click **Settings** (in the left sidebar of the package page)
3. Scroll to **Publishing** → enable **Trusted Publishing**
4. Add a publisher with these exact values:

| Field | Value |
|---|---|
| Repository owner | `BillJr99` |
| Repository name | `pi-openai-compat` |
| Workflow filename | `publish.yml` |
| Environment | *(leave blank)* |

5. Click **Save**

No token to copy, no secret to rotate. That's the only setup step.

#### What the workflow does

```yaml
# .github/workflows/publish.yml
on:
  push:
    branches: [main]

permissions:
  contents: write    # push the version-bump commit back to main
  id-token: write    # request an OIDC token from GitHub for npm auth
```

On every push to `main` the workflow:

1. Checks out the repo with `GITHUB_TOKEN` so it can push back
2. Runs `npm version patch --no-git-tag-version` to increment the patch number
   in `package.json` (e.g. `1.1.0` → `1.1.1`)
3. Commits the updated `package.json` with `[skip ci]` in the message so the
   commit does not re-trigger the workflow
4. Pushes the bump commit to `main`
5. Runs `npm publish --access public --provenance`
   - GitHub mints a short-lived OIDC token proving the job is running from
     this exact repo and workflow
   - npm validates it against the trusted publisher config above and allows
     the publish — no `NPM_TOKEN` secret required
   - `--provenance` attaches a signed build attestation to the package,
     visible on the npmjs.com package page under **Provenance**

The published package is immediately available at
https://www.npmjs.com/package/@billjr99/pi-openai-compat.

### Installing from npm

```bash
pi install npm:@billjr99/pi-openai-compat         # latest
pi install npm:@billjr99/pi-openai-compat@1.0.0   # pinned version
pi update  npm:@billjr99/pi-openai-compat          # update to latest
pi remove  npm:@billjr99/pi-openai-compat          # uninstall
```

---

## Troubleshooting

The extension gives model discovery 30 seconds, including one retry after
half a second for HTTP 502, 503 or 504. It skips the retry for browser checks
and responses with a Retry-After header. This applies only to catalog reads.
Catalog errors show the HTTP status and omit the request URL and response
body because a provider may echo credentials there. The installer also hides
these details when catalog discovery fails.

**Connection fails during `/compat-login`**
Verify the base URL does not have a trailing slash and ends with `/v1`.
Confirm the API key is correct and has model-access permissions.
For Ollama: ensure `ollama serve` is running.
For Magnitude: a 401 `authentication_error` from WSL, a container or another
machine means the key is missing; copy it from Magnitude → Settings → Network
access. Check with `curl -H "Authorization: Bearer $KEY" http://localhost:10100/inference/v1/models`.
For Docker Model Runner: the runner must be listening on a host TCP port
(`docker desktop enable model-runner --tcp 12434` on Docker Desktop; Docker
Engine on Linux listens on 12434 once the `docker-model-plugin` package is
installed). Check with `curl http://localhost:12434/engines/v1/models`. From
inside a container, use `http://model-runner.docker.internal/engines/v1`.
For self-hosted Open WebUI: the OpenAI-compatible API is under `/api/v1`, not
the SPA root — e.g. `https://your-host/api/v1`, not `https://your-host`.
Hitting the root returns the HTML SPA and `/compat-login` fails with a JSON
parse error.

**Cloudflare AI Gateway returns 401 Unauthorized**
Check both: (1) the API token has `AI Gateway: Run` *and* `Workers AI: Read`
under "Permissions", scoped to the correct account; and (2) the gateway slug
in the URL actually exists under that account — list them with:

```bash
curl https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/ai-gateway/gateways \
  -H "Authorization: Bearer $TOKEN"
```

An empty `result` array means the gateway isn't there (you may need to create it
in **dash.cloudflare.com → AI → AI Gateway**, or you're querying the wrong
account).

**No models appear after login**
For Ollama: pull at least one model first (`ollama pull llama3`).
For Docker Model Runner: pull at least one model first (`docker model pull ai/llama3.2`);
its model ids are namespaced, e.g. `ai/llama3.2`.
For OpenRouter: some keys are restricted to free-tier models only.
For NIM: confirm your account has inference access enabled.

**`/compat-login` reports N models but far fewer appear in `/model`**
The usual cause is a **scoped or restricted API key/account** — the catalog
endpoint advertises the full model list, but your credentials are only entitled
to a subset, so pi only surfaces the ones you can actually use. Check whether your
key is limited to specific models or a free tier on the provider's dashboard.

**Models appear in `/model` but requests fail**
Check `/compat-login` ran successfully (no error message).
Verify Ollama is still running if using a local endpoint.
