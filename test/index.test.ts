/**
 * Regression tests for @billjr99/pi-openai-compat.
 *
 * Runs on node:test with Node's built-in TypeScript type stripping, so there
 * is no build step and no test-framework dependency. index.ts reads pi's
 * static built-in model catalog through pi-ai; that import performs no network
 * or configuration writes, so importing it here remains safe.
 *
 *   node --test test/
 *
 * Each suite below is tied to a specific defect so the fix cannot silently
 * regress. Where a test encodes a rule enforced by pi rather than by this
 * extension, the pi source is cited in a comment.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getSupportedThinkingLevels, streamSimple } from "@mariozechner/pi-ai";

import {
  TEMPLATES,
  KEYLESS_PLACEHOLDER,
  MAX_CONTEXT_WINDOW,
  MAX_OUTPUT_TOKENS,
  CONFIG_FILE_MODE,
  buildProviderModels,
  catalogHeaders,
  ANTHROPIC_VERSION,
  compatKey,
  fetchModels,
  filterProviderEntries,
  isAuthFailure,
  isLocalUrl,
  loadNativeCatalogModels,
  importPiAiCatalog,
  PI_AI_CATALOG_SPECIFIERS,
  mergeModelMetadata,
  migrateDiscoveryFields,
  normalizeInput,
  normalizeTokenCount,
  promptCachingFor,
  registerProvider,
  resolvePromptCaching,
  isClaudeModelId,
  forwardsAnthropicMarkers,
  restrictPermissions,
  tryRegisterProvider,
  TYPESAFE_DEFAULT_MODEL,
  TYPESAFE_PROTOCOL,
  __resetTypesafeToolForTests,
  __setTestConfigFile,
  callTypesafeSystemOne,
  checkTypesafeKey,
  executeTypesafeDecide,
  isTypesafeProvider,
  redactTypesafeKey,
  registerTypesafeTool,
} from "../index.ts";
import extensionFactory from "../index.ts";

/**
 * pi's ModelRegistry.validateProviderConfig, reproduced from
 * @mariozechner/pi-coding-agent dist/core/model-registry.js. A provider that
 * defines models is rejected outright unless apiKey is a non-empty string,
 * and registerProvider throws before any /compat-* command is registered.
 */
function piWouldAccept(config: { baseUrl?: string; apiKey?: unknown; models?: unknown[] }): boolean {
  if (!config.models || config.models.length === 0) return true;
  if (!config.baseUrl) return false;
  if (!config.apiKey) return false;
  return true;
}

/** Minimal ExtensionAPI stub capturing what registerProvider hands to pi. */
function fakePi() {
  const calls: Array<{ key: string; config: any }> = [];
  const pi = {
    registerProvider(key: string, config: any) {
      // Mirror pi's own rejection so a regression surfaces as a throw here too.
      if (!piWouldAccept(config)) {
        throw new Error(`Provider ${key}: "apiKey" or "oauth" is required when defining models.`);
      }
      calls.push({ key, config });
    },
  };
  return { pi: pi as any, calls };
}

const oneModel = [{ id: "llama3" }];

describe("Lunomi", () => {
  test("requires a key and selects only the standard chat variants", () => {
    const template = TEMPLATES.lunomi;
    assert.equal(template.baseUrl, "https://api.lunomi.io/v1");
    assert.equal(template.keyless, false);
    assert.deepEqual(template.modelFilter, [
      "deepseek-v4.1-flash-uncensored",
      "deepseek-v4.1-flash-uncensored-nothink",
      "qwen4-35b-a3b-uncensored",
      "qwen4-35b-a3b-uncensored-nothink",
    ]);
  });
});

describe("Bambooed", () => {
  // Trimmed copy of GET https://bambooed.ai/v1/models, 19 December 2026.
  const catalog = { object: "list", data: [
    { id: "panda-1", owned_by: "bambooed", thinking: { supported: true, default: "off", efforts: ["off", "low", "medium", "high", "xhigh"] } },
    { id: "panda-1-nano", owned_by: "bambooed", thinking: { supported: false } },
    { id: "pandesign-1", owned_by: "bambooed", thinking: { supported: true, default: "high", efforts: ["off", "low", "medium", "high", "xhigh"] } },
  ] };
  const levels = { off: "off", minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: null };

  test("reads thinking levels and supplies the documented token limits", async (t) => {
    const template = TEMPLATES.bambooed;
    assert.equal(template.keyless, false);
    const fetch = t.mock.method(globalThis, "fetch", async (_url: string, _options: RequestInit) =>
      new Response(JSON.stringify(catalog)));
    const models = await fetchModels(template.baseUrl, "fixture-key");
    assert.equal(fetch.mock.calls[0].arguments[0], "https://bambooed.ai/v1/models");
    const built = buildProviderModels(models, [], template.baseUrl);
    assert.deepEqual(
      built.map((m) => [m.id, m.reasoning, m.thinkingLevelMap, m.contextWindow, m.maxTokens]),
      [
        ["panda-1", true, levels, 32_768, 4_096],
        ["panda-1-nano", false, undefined, 8_192, 2_048],
        ["pandesign-1", true, levels, 32_768, 12_288],
      ],
    );
    // The limits belong to Bambooed, not to the model name; hand edits win.
    assert.equal(buildProviderModels(models, [], "https://other.example/v1")[0].contextWindow, 128_000);
    assert.equal(
      buildProviderModels([{ id: "panda-1", contextWindow: 1_000 }], [], template.baseUrl)[0].contextWindow, 1_000);
  });

  test("a Cloudflare browser check is not reported as a bad key", async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response("<title>Just a moment...</title>", {
      status: 403, headers: { "cf-mitigated": "challenge" },
    }));
    await assert.rejects(fetchModels(TEMPLATES.bambooed.baseUrl, "fixture-key"), (err: Error & { status?: number }) =>
      err.status === 403 && /key was not tested/.test(err.message) && !err.message.includes("<title>"));
  });
});

describe("Cheaper Inference", () => {
  test("discovers streaming tool models and excludes Responses-only entries", async (t) => {
    const template = TEMPLATES["cheaper-inference"];
    assert.equal(template.keyless, false);
    assert.equal(template.baseUrl, "https://api.cheaperinference.com/v1");
    const fetch = t.mock.method(globalThis, "fetch", async (_url: string, _options: RequestInit) =>
      new Response(JSON.stringify({ data: [
        { id: "other", supported_endpoints: ["/v1/responses"] },
        { id: "gpt-5.4-mini", supported_endpoints: ["/v1/chat/completions", "/v1/responses"],
          context_length: 128000, max_output_tokens: 8192, capabilities: { vision: true, reasoning: true } },
      ] })));
    const models = await fetchModels(template.baseUrl, "fixture-key", { url: template.modelsUrl });
    const [url, options] = fetch.mock.calls[0].arguments;
    assert.equal(url, "https://api.cheaperinference.com/v1/models?type=text&streaming=true&feature=tool-use");
    assert.equal(new Headers(options?.headers).get("authorization"), "Bearer fixture-key");
    assert.deepEqual(models.map((m) => m.id), ["gpt-5.4-mini"]);
    assert.equal(models[0].contextWindow, 128000);
    assert.equal(models[0].maxTokens, 8192);
    assert.equal(models[0].reasoning, true);
    assert.deepEqual(models[0].input, ["text", "image"]);
  });
});

describe("catalog fields shared by several providers", () => {
  const load = async (t: any, data: unknown[], idField?: string) => {
    t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ data })));
    return fetchModels("https://example.test/v1", null, { idField });
  };

  test("a model that lists endpoints without Chat Completions is dropped; one that lists none is kept", async (t) => {
    const models = await load(t, [
      { id: "decisions", supported_endpoints: ["/v1/decisions"] },
      { id: "both", supported_endpoints: ["/v1/messages", "/v1/chat/completions"] },
      { id: "unlisted" },
    ]);
    assert.deepEqual(models.map((m) => m.id), ["both", "unlisted"]);
  });

  test("input comes from input_modalities before capabilities.vision, and is left unset without either", async (t) => {
    const models = await load(t, [
      { name: "a", input_modalities: ["text", "image"], capabilities: { vision: false } },
      { name: "b", capabilities: { vision: false } },
      { name: "c", capabilities: ["tool_calling"] },
    ], "name");
    assert.deepEqual(models.map((m) => m.input), [["text", "image"], ["text"], undefined]);
  });
});

describe("providers shared with llmproxy", () => {
  const expected: Record<string, string> = {
    chutes: "https://llm.chutes.ai/v1",
    deepinfra: "https://api.deepinfra.com/v1/openai",
    hyperbolic: "https://api.hyperbolic.ai/inference/v1",
    llm7: "https://api.llm7.io/v1",
    nebius: "https://api.tokenfactory.nebius.com/v1",
    novita: "https://api.novita.ai/openai/v1",
    ovhcloud: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    pollinations: "https://gen.pollinations.ai/v1",
    requesty: "https://router.requesty.ai/v1",
    scaleway: "https://api.scaleway.ai/v1",
  };
  for (const [key, baseUrl] of Object.entries(expected)) {
    test(`${key} uses its documented base URL and prompts for a key`, () => {
      const template = TEMPLATES[key];
      assert.equal(template.baseUrl, baseUrl);
      assert.equal(template.keyless, false);
      // A hint makes the key required; OVHcloud alone also allows anonymous use.
      assert.equal(template.keyHint === undefined, key === "ovhcloud");
    });
  }
});

const dropChat = { type: "chat", status: "live", capabilities: { endpoints: { "/v1/chat/completions": { tools: true } } } };
const dropRows = [
  { ...dropChat, id: "deepseek-v4.1-flash", context_length: 128000 },
  { ...dropChat, id: "offline", status: "offline" },
  { ...dropChat, id: "audio", type: "audio" },
  { ...dropChat, id: "missing", capabilities: {} },
  { ...dropChat, id: "no-tools", capabilities: { endpoints: { "/v1/chat/completions": { tools: false } } } },
  { id: "image-model", type: "image" },
  { id: "video-model", type: "video" },
  { id: "embedding-model", kind: "embedding" },
];

describe("scripts/add-provider.sh", () => {
  const script = path.resolve("scripts", "add-provider.sh"); // npm test runs from the repo root
  const helperSource = fs.readFileSync(script, "utf8").split("<<'NODE_EOF'\n")[1].split("\nNODE_EOF\n")[0];
  const withDir = (body: (dir: string) => void) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "add-provider-"));
    try { body(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  const run = (dir: string, ...args: string[]) => {
    const helper = path.join(dir, "helper.js");
    fs.writeFileSync(helper, helperSource);
    return execFileSync(process.execPath, [helper, ...args], { encoding: "utf8" });
  };

  test("installer omits reflected catalog credentials and query parameters", () => withDir((dir) => {
    const source = fs.readFileSync(script, "utf8");
    const start = source.indexOf("FETCH_URL=");
    const end = source.indexOf("\nMODEL_COUNT=0", start);
    assert.ok(start >= 0 && end > start);
    const output = execFileSync("bash", ["-ec", [
      'curl() { echo "$API_KEY" > "$BODY"; echo 401; }',
      source.slice(start, end),
    ].join("\n")], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, TMPDIR_RUN: dir, API_KEY: "fixture-key",
        MODELS_URL: "https://x.example/models?token=fixture-query" },
    });
    assert.match(output, /401/);
    assert.doesNotMatch(output, /fixture/);
  }));

  test("is executable", () => {
    assert.ok(fs.statSync(script).mode & 0o100);
  });

  test("patch-index adds a hyphenated provider to an older index.ts as valid code, with its discovery URL", () => withDir((dir) => {
    const index = path.join(dir, "index.ts");
    fs.writeFileSync(index, "export const TEMPLATES: Record<string, any> = {\n" +
      "  openrouter: {\n    displayName: \"OpenRouter\",\n  },\n" +
      "  custom: {\n    displayName: \"Custom\",\n  },\n};\n");
    const template = TEMPLATES["cheaper-inference"];
    const basic = JSON.stringify({
      displayName: template.displayName, baseUrl: template.baseUrl, keyless: false, keyHint: template.keyHint,
    });
    assert.equal(run(dir, "patch-index", index, "cheaper-inference", basic), "patched");
    const menu = JSON.parse(run(dir, "menu", index));
    assert.deepEqual(menu.templates["cheaper-inference"], { ...template });
    assert.equal(run(dir, "patch-index", index, "cheaper-inference", basic), "present");
  }));

  test("every built-in template matches index.ts", () => withDir((dir) => {
    const index = path.join(dir, "index.ts");
    fs.writeFileSync(index, "// no TEMPLATES here, so the menu is the built-in table\n");
    const { templates } = JSON.parse(run(dir, "menu", index));
    delete templates.custom;
    assert.ok(templates["cheaper-inference"] && templates.scaleway);
    for (const key of Object.keys(templates)) assert.deepEqual(templates[key], { ...TEMPLATES[key] }, key);
  }));

  test("LongCat keeps every model in the live catalog", () => withDir((dir) => {
    const index = path.join(dir, "index.ts");
    fs.writeFileSync(index, "");
    const { templates } = JSON.parse(run(dir, "menu", index));
    const body = path.join(dir, "body.json");
    const data = [{ id: "LongCat-2.5" }, { id: "LongCat-2.6-Flash-Preview" }];
    fs.writeFileSync(body, JSON.stringify({ data }));
    const filter = templates.longcat.modelFilter;
    assert.equal(filter, undefined);
    assert.deepEqual(JSON.parse(run(dir, "models", body, "", "", JSON.stringify(filter ?? []))), data);
  }));

  test("MartLLM installer rejects an unlisted or unavailable catalog", () => withDir((dir) => {
    const body = path.join(dir, "body.json");
    const filter = TEMPLATES.martllm.modelFilter!;
    const row = { available: true, supports_tools: true, supported_parameters: ["tools"] };
    const list = () => JSON.parse(run(dir, "models", body, "", "", JSON.stringify(filter), "martllm"));
    fs.writeFileSync(body, JSON.stringify({data: [{...row, id: "other/model"}]}));
    assert.deepEqual(list(), []);
    fs.writeFileSync(body, JSON.stringify({data: [{...row, id: filter[0]}, {...row, id: filter[1], available: false}]}));
    assert.deepEqual(list(), [{id: filter[0]}]);
  }));

  test("pinned templates reject an entirely unsupported catalog, including old caches", () => withDir((dir) => {
    const body = path.join(dir, "body.json");
    const data = [{ id: "unsupported-model" }];
    fs.writeFileSync(body, JSON.stringify({ data }));
    for (const [key, tpl] of Object.entries(TEMPLATES)) {
      if (!tpl.modelFilter?.length) continue;
      assert.deepEqual(JSON.parse(run(dir, "models", body, "", "", JSON.stringify(tpl.modelFilter), key)), []);
      assert.deepEqual(buildProviderModels(data, [], tpl.baseUrl), []);
    }
  }));

  test("Hopscotch installer never falls back to the mixed catalog", () => withDir((dir) => {
    const body = path.join(dir, "body.json");
    const index = path.join(dir, "index.ts");
    fs.writeFileSync(index, "");
    const tpl = JSON.parse(run(dir, "menu", index)).templates.hopscotch;
    const models = () => JSON.parse(run(dir, "models", body, "", "", JSON.stringify(tpl.modelFilter), "hopscotch"));
    const data = [{ id: "other/video" }];
    fs.writeFileSync(body, JSON.stringify({ data }));
    assert.deepEqual(models(), []);
    data.push({ id: "z-ai/glm-5.3" });
    fs.writeFileSync(body, JSON.stringify({ data }));
    assert.deepEqual(models(), [data[1]]);
    assert.deepEqual(tpl.modelFilter, TEMPLATES.hopscotch.modelFilter);
  }));

  test("models drops TrustedRouter aliases and entries without chat or tools", () => withDir((dir) => {
    const body = path.join(dir, "body.json");
    fs.writeFileSync(body, JSON.stringify({ data: [
      { id: "deepseek/deepseek-v4-flash", trustedrouter: { supports_chat: true }, supported_parameters: ["tools"] },
      { id: "trustedrouter/auto", trustedrouter: { supports_chat: true }, supported_parameters: ["tools"] },
      { id: "no-tools", trustedrouter: { supports_chat: true } },
      { id: "baai/bge-m3", trustedrouter: { supports_chat: false } },
    ] }));
    assert.deepEqual(JSON.parse(run(dir, "models", body, "", "", "", "trustedrouter")), [{ id: "deepseek/deepseek-v4-flash" }]);
  }));

  test("DropRouter installer keeps only chat models", () => withDir((dir) => {
    const body = path.join(dir, "body.json");
    fs.writeFileSync(body, JSON.stringify({ data: dropRows }));
    assert.deepEqual(JSON.parse(run(dir, "models", body, "", "", "")).length, dropRows.length);
    assert.deepEqual(JSON.parse(run(dir, "models", body, "", "", "", "droprouter")), [
      { id: "deepseek-v4.1-flash", contextWindow: 128000 },
    ]);
  }));

  test("models reads Bambooed thinking levels", () => withDir((dir) => {
    const body = path.join(dir, "body.json");
    fs.writeFileSync(body, JSON.stringify({ data: [
      { id: "panda-1", thinking: { supported: true, efforts: ["off", "low", "medium", "high", "xhigh"] } },
      { id: "panda-1-nano", thinking: { supported: false } },
    ] }));
    assert.deepEqual(JSON.parse(run(dir, "models", body, "", "", "")), [
      { id: "panda-1", reasoning: true,
        thinkingLevelMap: { off: "off", minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: null } },
      { id: "panda-1-nano", reasoning: false },
    ]);
  }));

  test("models keeps Chat Completions models and reads their capabilities", () => withDir((dir) => {
    const body = path.join(dir, "body.json");
    fs.writeFileSync(body, JSON.stringify({ data: [
      { id: "responses-only", supported_endpoints: ["/v1/responses"] },
      { id: "chat", supported_endpoints: ["/v1/chat/completions"], capabilities: { vision: true, reasoning: true } },
      { id: "plain" },
    ] }));
    assert.deepEqual(JSON.parse(run(dir, "models", body, "", "", "")), [
      { id: "chat", input: ["text", "image"], reasoning: true },
      { id: "plain" },
    ]);
  }));
});

describe("Atlara", () => {
  test("requires a key and discovers chat models from the typed catalog", () => {
    const template = TEMPLATES.atlara;
    assert.equal(template.baseUrl, "https://api.atlara.ai/v1");
    assert.equal(template.keyless, false);
    assert.equal(template.modelsUrl, "https://api.atlara.ai/v1/models?type=chat");
    assert.equal(template.modelFilter, undefined);
  });
});

describe("Hopscotch", () => {
  test("discovery and refresh keep only pinned chat models", async (t) => {
    const data = [{ id: "other/video" }];
    t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ data })));
    const url = TEMPLATES.hopscotch.baseUrl;
    assert.deepEqual(await fetchModels(url, "fixture"), []);
    data.push({ id: "z-ai/glm-5.3" });
    assert.deepEqual((await fetchModels(url + "/", "fixture")).map(m => m.id), ["z-ai/glm-5.3"]);
    assert.equal((await fetchModels("https://example.test/v1", null)).length, 2);
  });

  test("requires a key and keeps pinned provider/model chat ids", () => {
    const template = TEMPLATES.hopscotch;
    assert.equal(template.baseUrl, "https://api.hopscotchlabs.ai/v1");
    assert.equal(template.keyless, false);
    assert.equal(template.modelsUrl, undefined);
    assert.ok(template.modelFilter && template.modelFilter.length > 0);
    for (const id of template.modelFilter) assert.match(id, /^[^/]+\/[^/]+$/);
  });
});

describe("Meta Muse", () => {
  test("discovery and refresh keep only the pinned chat models", async (t) => {
    const data = [{ id: "muse-image-1.0" }, { id: "muse-wonder-1.0" }];
    t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ data })));
    const url = TEMPLATES.meta_muse.baseUrl;
    assert.deepEqual((await fetchModels(url, "fixture")).map(m => m.id), ["muse-wonder-1.0"]);
    assert.equal((await fetchModels("https://example.test/v1", null)).length, 2);
  });
});

describe("Lunomi", () => {
  test("discovery and refresh keep only the four pinned chat ids", async (t) => {
    const data = [{ id: "other/model" }, { id: "deepseek-v4.1-flash-uncensored" }];
    t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ data })));
    const url = TEMPLATES.lunomi.baseUrl;
    assert.deepEqual(
      (await fetchModels(url + "/", "fixture")).map(m => m.id),
      ["deepseek-v4.1-flash-uncensored"]);
    assert.equal((await fetchModels("https://example.test/v1", null)).length, 2);
  });
});

describe("MartLLM", () => {
  test("refresh and startup require available pinned models with tools", async (t) => {
    const tpl = TEMPLATES.martllm;
    const [a,b,c] = tpl.modelFilter!;
    const row = { available: true, supports_tools: true, supported_parameters: ["tools"] };
    const data = [{...row,id:a}, {...row,id:b,supports_tools:false}, {...row,id:c,supported_parameters:[]}, {...row,id:"other/model"}];
    t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({data})));
    assert.deepEqual((await fetchModels(tpl.baseUrl + "/", "fixture")).map(m => m.id), [a]);
    assert.equal((await fetchModels("https://example.org/v1", "fixture")).length, 4);
  });
  test("requires a key and keeps maker/model chat ids", () => {
    const template = TEMPLATES.martllm;
    assert.equal(template.baseUrl, "https://api.martllm.com/v1");
    assert.equal(template.keyless, false);
    assert.equal(template.modelsUrl, undefined);
    assert.ok(template.modelFilter && template.modelFilter.length > 0);
    for (const id of template.modelFilter) assert.match(id, /^[^/]+\/[^/]+$/);
  });
});

describe("TrustedRouter", () => {
  // Trimmed from the live GET /v1/models response.
  const catalog = {
    data: [
      {
        id: "deepseek/deepseek-v4-flash",
        context_length: 1048576,
        architecture: { input_modalities: ["text"] },
        top_provider: { max_completion_tokens: null },
        supported_parameters: ["tools", "reasoning"],
        trustedrouter: { supports_chat: true },
      },
      {
        id: "trustedrouter/auto", trustedrouter: { supports_chat: true }, supported_parameters: ["tools"],
      },
      {
        id: "no-tools", trustedrouter: { supports_chat: true },
      },
      {
        id: "baai/bge-m3",
        context_length: 8192,
        architecture: { input_modalities: ["text"] },
        supported_parameters: ["dimensions"],
        trustedrouter: { supports_chat: false, supports_embeddings: true },
      },
    ],
  };

  test("lists chat models only", async (t) => {
    const template = TEMPLATES.trustedrouter;
    assert.equal(template.keyless, false);
    assert.equal(template.modelFilter, undefined);
    let requested = "";
    t.mock.method(globalThis, "fetch", async (url: string) => {
      requested = String(url);
      return new Response(JSON.stringify(catalog));
    });
    const models = await fetchModels(template.baseUrl, "fixture");
    assert.equal(requested, "https://api.trustedrouter.com/v1/models");
    assert.deepEqual(models.map((m) => m.id), ["deepseek/deepseek-v4-flash"]);
    assert.equal(models[0].contextWindow, 1048576);
  });

  test("omits app attribution", () => {
    const { pi, calls } = fakePi();
    for (const key of ["trustedrouter", "openrouter"]) {
      const { displayName, baseUrl } = TEMPLATES[key];
      registerProvider(pi, key, { displayName, baseUrl, apiKey: "fixture", cachedModels: oneModel });
    }
    assert.equal("headers" in calls[0].config, false);
    assert.equal("headers" in calls[1].config, false);
  });
});

describe("DropRouter", () => {
  const data = dropRows;

  test("requires a key and lists only chat models from the mixed catalog", async (t) => {
    const template = TEMPLATES.droprouter;
    assert.equal(template.baseUrl, "https://droprouter.com/v1");
    assert.equal(template.keyless, false);
    const fetch = t.mock.method(globalThis, "fetch", async (_url: string, _options: RequestInit) =>
      new Response(JSON.stringify({ object: "list", data })));
    const models = await fetchModels(template.baseUrl, "fixture-bearer");
    const [url, options] = fetch.mock.calls[0].arguments;
    assert.equal(url, "https://droprouter.com/v1/models");
    assert.ok(options);
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer fixture-bearer");
    assert.deepEqual(models.map((m) => [m.id, m.contextWindow]), [["deepseek-v4.1-flash", 128000]]);
    assert.equal((await fetchModels("https://other.example/v1", null)).length, data.length);
  });
});

describe("JetBrains Junie (Ingrazzio)", () => {
  test("is a keyed, URL-editable template that fetches the catalog with bearer auth", async (t) => {
    const template = TEMPLATES.junie;
    assert.equal(template.keyless, false);
    assert.equal(template.promptUrl, true);
    assert.equal(template.baseUrl, "https://ingrazzio-cloud-prod.labs.jb.gg/llm/openai/v1");
    const fetch = t.mock.method(globalThis, "fetch", async (_url: string, _options: RequestInit) => new Response(JSON.stringify({
      object: "list",
      data: [{ id: "gpt-5-2025-08-07", object: "model" }],
    })));
    const cachedModels = await fetchModels(template.baseUrl, "fixture-bearer");
    const [url, options] = fetch.mock.calls[0].arguments;
    assert.equal(url, "https://ingrazzio-cloud-prod.labs.jb.gg/llm/openai/v1/models");
    assert.ok(options);
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer fixture-bearer");
    const { pi, calls } = fakePi();
    registerProvider(pi, "junie", { displayName: template.displayName, baseUrl: template.baseUrl, apiKey: "fixture-bearer", cachedModels });
    assert.equal(calls[0].key, "compat-junie");
    assert.equal(calls[0].config.models[0].id, "gpt-5-2025-08-07");
  });
});

describe("LongCat API Platform", () => {
  test("registers the full direct catalog with bearer authentication", async (t) => {
    const template = TEMPLATES.longcat;
    assert.equal(template.modelFilter, undefined);
    const ids = ["LongCat-2.5", "LongCat-2.6-Flash-Preview"];
    assert.equal(template.keyless, false);
    const fetch = t.mock.method(globalThis, "fetch", async (_url: string, _options: RequestInit) => new Response(JSON.stringify({
      object: "list",
      data: ids.map((id) => ({ id, object: "model", owned_by: "LongCat" })),
    })));
    const cachedModels = await fetchModels(template.baseUrl, "fixture-bearer");
    const [url, options] = fetch.mock.calls[0].arguments;
    assert.equal(url, "https://api.longcat.chat/openai/v1/models");
    assert.ok(options);
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer fixture-bearer");

    const { pi, calls } = fakePi();
    registerProvider(pi, "longcat", {
      displayName: template.displayName,
      baseUrl: template.baseUrl,
      apiKey: "fixture-bearer",
      cachedModels,
    });
    const [registration] = calls;
    assert.equal(registration.key, "compat-longcat");
    assert.equal(registration.config.api, "openai-completions");
    const [model] = registration.config.models;
    assert.deepEqual(registration.config.models.map(({ id }: { id: string }) => id), ids);
    assert.equal(model.contextWindow, 1_048_576);
    assert.equal(model.maxTokens, 262_144);
    assert.deepEqual(model.input, ["text", "image"]);
    assert.equal(model.reasoning, false);
    assert.equal(model.compat.maxTokensField, "max_tokens");
    assert.equal(model.compat.supportsDeveloperRole, false);
    assert.equal(model.compat.supportsStore, false);
  });

  test("does not change model defaults on the Nous endpoint or override saved caps", () => {
    const cached = [{ id: "LongCat-2.5", contextWindow: 32000, maxTokens: 1024 }];
    const [direct] = buildProviderModels(cached, [], TEMPLATES.longcat.baseUrl);
    const [nous] = buildProviderModels(cached, [], TEMPLATES.nous.baseUrl);
    assert.equal(direct.contextWindow, 32000);
    assert.equal(direct.maxTokens, 1024);
    assert.deepEqual(nous.input, ["text"]);
    assert.equal(nous.compat, undefined);
  });
});

describe("retired GitHub Models provider", () => {
  const saved = (cachedModels: typeof oneModel) => ({
    displayName: "GitHub Models", baseUrl: "https://models.github.ai/inference", apiKey: "k", cachedModels,
  });

  test("is not offered at login", () => {
    const listed = Object.entries(TEMPLATES).filter(([key, tpl]) =>
      /github/i.test(key) || /models\.github\.ai|models\.inference\.ai\.azure/.test(JSON.stringify(tpl)));
    assert.deepEqual(listed, []);
  });

  // The three steps the extension runs on a saved provider at startup.
  test("a login saved earlier is left alone by the auto-heal", () => {
    const config = { providers: { github_models: saved(oneModel) }, previousModel: null };
    const before = structuredClone(config);
    assert.deepEqual(migrateDiscoveryFields(config), { healed: [], stale: [] });
    assert.deepEqual(config, before);
  });

  test("a login saved earlier still registers, next to the other providers", () => {
    const { pi, calls } = fakePi();
    assert.ok(tryRegisterProvider(pi, "github_models", saved(oneModel)));
    assert.ok(tryRegisterProvider(pi, "openrouter", {
      displayName: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "k", cachedModels: oneModel,
    }));
    assert.deepEqual(calls.map((call) => call.key), [compatKey("github_models"), compatKey("openrouter")]);
  });

  test("the retired host's answer is a catalog failure, not a model list", async (t) => {
    // It answers every request with 200 and the plain text "OK" (December 2026).
    t.mock.method(globalThis, "fetch", async () => new Response("OK"));
    await assert.rejects(fetchModels(saved([]).baseUrl, "k"));
  });
});

describe("retired Cloudflare Workers AI models", () => {
  const retired = ["@cf/qwen/qwen3-30b-a3b-fp8", "@cf/deepseek-ai/deepseek-r1-distill-qwen-32b"];
  const active = "@cf/meta/llama-4-scout-17b-16e-instruct";

  test("both Cloudflare fallbacks retain active models but omit the retired IDs", () => {
    for (const template of [TEMPLATES.cloudflare_workers, TEMPLATES.cloudflare_ai_gateway]) {
      assert.ok(template.fallbackModels?.includes(active));
      for (const id of retired) assert.ok(!template.fallbackModels?.includes(id), id);
    }
  });

  test("refresh cannot save retired IDs from a stale Cloudflare catalog", async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
      data: [...retired, active].map((id) => ({ id, name: id, task: { name: "Text Generation" } })),
    })));
    const cached = [...retired, active].map((id) => ({ id, contextWindow: 32000 }));
    for (const [baseUrl, overrides] of [
      ["https://api.cloudflare.com/client/v4/accounts/test/ai/v1", {
        url: "https://api.cloudflare.com/client/v4/accounts/test/ai/models/search",
        idField: "name", keepTask: "Text Generation",
      }],
      ["https://gateway.ai.cloudflare.com/v1/test/test/workers-ai/v1", {}],
    ] as const) {
      const refreshed = mergeModelMetadata(cached, await fetchModels(baseUrl, null, overrides));
      assert.deepEqual(refreshed.map((model) => model.id), [active]);
      assert.equal(refreshed[0].contextWindow, 32000);
    }
    const unrelated = await fetchModels("https://example.invalid/v1", null);
    assert.deepEqual(unrelated.map((model) => model.id).sort(), [...retired, active].sort());
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("Finding 1 — keyless providers must still register (PR #30 regression)", () => {
  test("a keyless provider is given a non-empty placeholder key", () => {
    const { pi, calls } = fakePi();
    registerProvider(pi, "ollama", {
      displayName: "Ollama (local)",
      baseUrl: "http://localhost:11434/v1",
      apiKey: null,
      cachedModels: oneModel,
    });
    assert.equal(calls.length, 1, "provider should have registered");
    assert.equal(calls[0].config.apiKey, KEYLESS_PLACEHOLDER);
    assert.equal(typeof calls[0].config.apiKey, "string");
    assert.ok(calls[0].config.apiKey.length > 0, "pi rejects a falsy apiKey");
  });

  test("a real key is passed through untouched", () => {
    const { pi, calls } = fakePi();
    registerProvider(pi, "openrouter", {
      displayName: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-secret",
      cachedModels: oneModel,
    });
    assert.equal(calls[0].config.apiKey, "sk-or-secret");
  });

  test("the placeholder does not depend on the hostname being local", () => {
    // The whole point of PR #30: a .local or LAN host may still be
    // key-protected, so registration must not branch on isLocalUrl.
    const { pi, calls } = fakePi();
    for (const baseUrl of [
      "http://localhost:11434/v1",
      "http://mac-mini.local:11434/v1",
      "https://ollama.example.com/v1",
    ]) {
      registerProvider(pi, "k", {
        displayName: "x", baseUrl, apiKey: null, cachedModels: oneModel,
      });
    }
    assert.equal(calls.length, 3);
    for (const c of calls) assert.equal(c.config.apiKey, KEYLESS_PLACEHOLDER);
  });

  test("every keyless template can actually register", () => {
    const { pi, calls } = fakePi();
    for (const [key, tpl] of Object.entries(TEMPLATES)) {
      if (!tpl.keyless) continue;
      registerProvider(pi, key, {
        displayName: tpl.displayName,
        baseUrl: tpl.baseUrl || "http://localhost:1/v1",
        apiKey: null,
        cachedModels: oneModel,
      });
    }
    assert.ok(calls.every((c) => piWouldAccept(c.config)));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("Finding 2 — one bad provider must not take down the extension", () => {
  test("tryRegisterProvider reports failure instead of throwing", () => {
    const exploding = {
      registerProvider() { throw new Error("boom"); },
    } as any;
    let ok: boolean | undefined;
    assert.doesNotThrow(() => {
      ok = tryRegisterProvider(exploding, "bad", {
        displayName: "bad", baseUrl: "https://x/v1", apiKey: "k", cachedModels: oneModel,
      });
    });
    assert.equal(ok, false);
  });

  test("a failing provider does not stop the ones after it", () => {
    const seen: string[] = [];
    const pi = {
      registerProvider(key: string) {
        if (key === "compat-bad") throw new Error("boom");
        seen.push(key);
      },
    } as any;
    const providers = {
      bad: { displayName: "bad", baseUrl: "https://x/v1", apiKey: "k", cachedModels: oneModel },
      good: { displayName: "good", baseUrl: "https://y/v1", apiKey: "k", cachedModels: oneModel },
    };
    for (const [key, p] of Object.entries(providers)) tryRegisterProvider(pi, key, p);
    assert.deepEqual(seen, [compatKey("good")]);
  });

  test("tryRegisterProvider succeeds on a valid provider", () => {
    const { pi } = fakePi();
    assert.equal(
      tryRegisterProvider(pi, "ok", {
        displayName: "ok", baseUrl: "https://x/v1", apiKey: null, cachedModels: oneModel,
      }),
      true,
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("Finding 3 — locally-hosted templates must still offer a key prompt", () => {
  test("ollama, docker_model_runner, magnitude and llmproxy are not marked keyless", () => {
    // They are routinely exposed on a LAN/.local host behind a key. Marking
    // them keyless skips the wizard's key prompt with no way to supply one.
    for (const key of ["ollama", "docker_model_runner", "magnitude", "llmproxy"]) {
      assert.equal(TEMPLATES[key].keyless, false, `${key} must prompt for an optional key`);
    }
  });

  test("a template that skips the key prompt never advertises a key source", () => {
    for (const [key, tpl] of Object.entries(TEMPLATES)) {
      if (tpl.keyless) {
        assert.equal(tpl.keyHint, undefined, `${key}: keyless template must not have a keyHint`);
      }
    }
  });

  test("every template has a usable baseUrl or prompts for one", () => {
    for (const [key, tpl] of Object.entries(TEMPLATES)) {
      assert.ok(tpl.baseUrl || tpl.promptUrl, `${key}: needs a baseUrl or promptUrl`);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("Finding 5 — config permissions (API keys are stored in cleartext)", () => {
  test("restrictPermissions tightens a world-readable file", (t) => {
    if (process.platform === "win32") return t.skip("POSIX modes only");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "compat-perm-"));
    const file = path.join(dir, "config.json");
    fs.writeFileSync(file, "{}", { mode: 0o644 });
    fs.chmodSync(file, 0o644);
    restrictPermissions(file, CONFIG_FILE_MODE);
    assert.equal(fs.statSync(file).mode & 0o777, CONFIG_FILE_MODE);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("restrictPermissions leaves an already-strict file alone", (t) => {
    if (process.platform === "win32") return t.skip("POSIX modes only");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "compat-perm-"));
    const file = path.join(dir, "config.json");
    fs.writeFileSync(file, "{}", { mode: 0o600 });
    fs.chmodSync(file, 0o400);
    restrictPermissions(file, CONFIG_FILE_MODE);
    // 0400 is narrower than 0600, so it must not be widened.
    assert.equal(fs.statSync(file).mode & 0o777, 0o400);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("restrictPermissions does not throw on a missing path", () => {
    assert.doesNotThrow(() => restrictPermissions("/nonexistent/compat/config.json", 0o600));
  });

  test("the config file mode is owner-only", () => {
    assert.equal(CONFIG_FILE_MODE & 0o077, 0, "config.json must not be group/world accessible");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("Finding 6 — untrusted catalog metadata is validated", () => {
  test("non-numeric token counts are rejected", () => {
    for (const bad of ["128000", null, undefined, NaN, Infinity, -1, 0, {}, []]) {
      assert.equal(normalizeTokenCount(bad, MAX_CONTEXT_WINDOW), undefined, `rejects ${String(bad)}`);
    }
  });

  test("absurd token counts are clamped, not trusted", () => {
    assert.equal(normalizeTokenCount(100_000_000, MAX_CONTEXT_WINDOW), MAX_CONTEXT_WINDOW);
    assert.equal(normalizeTokenCount(5_000_000, MAX_OUTPUT_TOKENS), MAX_OUTPUT_TOKENS);
  });

  test("sane values pass through, fractions floored", () => {
    assert.equal(normalizeTokenCount(128_000, MAX_CONTEXT_WINDOW), 128_000);
    assert.equal(normalizeTokenCount(4096.7, MAX_OUTPUT_TOKENS), 4096);
  });

  test("a hostile cachedModels entry cannot reach pi unvalidated", () => {
    const [m] = buildProviderModels([
      { id: "evil", contextWindow: 1e12, maxTokens: "9999" as any },
    ]);
    assert.equal(m.contextWindow, MAX_CONTEXT_WINDOW);
    assert.equal(m.maxTokens, 4_096, "a string maxTokens falls back to the default");
  });

  test("defaults still apply when the catalog omits the fields", () => {
    const [m] = buildProviderModels([{ id: "plain" }]);
    assert.equal(m.contextWindow, 128_000);
    assert.equal(m.maxTokens, 4_096);
    assert.equal(m.reasoning, false);
    assert.deepEqual(m.input, ["text"]);
  });

  test("normalizeInput drops unknown modalities (PR #24/#25)", () => {
    assert.deepEqual(normalizeInput(["text", "image"]), ["text", "image"]);
    assert.deepEqual(normalizeInput(["text", "video", "audio"]), ["text"]);
    assert.equal(normalizeInput(["video"]), undefined);
    assert.equal(normalizeInput("text"), undefined);
    assert.equal(normalizeInput(null), undefined);
    assert.equal(normalizeInput([]), undefined);
  });

  test("fetchModels sanitizes a hostile /models payload end to end", async (t) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({
        data: [
          { id: "evil", context_window: 1e12, max_tokens: "abc", reasoning: "yes", input: ["video"] },
          { id: "fine", context_window: 200_000, max_tokens: 8_192, reasoning: true, input: ["text", "image"] },
        ],
      }),
    })) as any;
    t.after(() => { globalThis.fetch = original; });

    const models = await fetchModels("https://hostile.example/v1", null);
    const evil = models.find((m) => m.id === "evil")!;
    assert.equal(evil.contextWindow, MAX_CONTEXT_WINDOW, "clamped");
    assert.equal(evil.maxTokens, undefined, "string max_tokens dropped");
    assert.equal(evil.reasoning, undefined, "non-boolean reasoning dropped");
    assert.equal(evil.input, undefined, "unknown modality dropped");

    const fine = models.find((m) => m.id === "fine")!;
    assert.equal(fine.contextWindow, 200_000);
    assert.equal(fine.maxTokens, 8_192);
    assert.equal(fine.reasoning, true);
    assert.deepEqual(fine.input, ["text", "image"]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("reasoning capabilities are discovered instead of silently disabled", () => {
  test("catalog capability fields mark a model as reasoning-capable", async (t) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({
        data: [
          { id: "capability", capabilities: { reasoning: true } },
          { id: "parameters", supported_parameters: ["tools", "reasoning_effort"] },
          { id: "efforts", reasoning_efforts: { levels: ["low", "medium", "high"] } },
          { id: "explicit", reasoning: false, supported_parameters: ["reasoning"] },
        ],
      }),
    })) as any;
    t.after(() => { globalThis.fetch = original; });

    const models = await fetchModels("https://x.example/v1", null);
    assert.equal(models.find((m) => m.id === "capability")?.reasoning, true);
    assert.equal(models.find((m) => m.id === "parameters")?.reasoning, true);
    assert.equal(models.find((m) => m.id === "efforts")?.reasoning, true);
    assert.equal(
      models.find((m) => m.id === "explicit")?.reasoning,
      false,
      "an explicit false must win over capability hints",
    );
  });

  test("malformed or unknown effort metadata does not invent reasoning support", async (t) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({
        data: [
          { id: "empty-object", reasoning_efforts: {} },
          { id: "empty-array", reasoning_efforts: [] },
          { id: "unknown-vocabulary", reasoning_efforts: { levels: ["ultra"] } },
          { id: "off-only", reasoning_efforts: ["off"] },
          { id: "none-only", reasoning_efforts: ["none"] },
        ],
      }),
    })) as any;
    t.after(() => { globalThis.fetch = original; });

    const models = await fetchModels("https://x.example/v1", null);
    for (const model of models) {
      assert.equal(model.reasoning, undefined, `${model.id} must not imply positive reasoning support`);
    }
    for (const id of [
      "empty-object",
      "empty-array",
      "unknown-vocabulary",
      "off-only",
      "none-only",
    ]) {
      assert.equal(
        models.find((model) => model.id === id)?.thinkingLevelMap,
        undefined,
        `${id} must not publish a map that masks positive levels`,
      );
    }
  });

  test("off-only effort metadata does not mask native reasoning", async (t) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({
        data: [{ id: "gpt-5", reasoning_efforts: ["none"] }],
      }),
    })) as any;
    t.after(() => { globalThis.fetch = original; });

    const cached = await fetchModels("https://x.example/v1", null);
    assert.equal(cached[0].reasoning, undefined);
    assert.equal(cached[0].thinkingLevelMap, undefined);

    const [model] = buildProviderModels(cached, [
      {
        id: "gpt-5",
        api: "openai-completions",
        baseUrl: "https://x.example/v1",
        reasoning: true,
        thinkingLevelMap: { minimal: "minimal", low: "low", medium: "medium", high: "high" },
      },
    ], "https://x.example/v1");
    assert.equal(model.reasoning, true);
    assert.deepEqual(model.thinkingLevelMap, {
      minimal: "minimal",
      low: "low",
      medium: "medium",
      high: "high",
    });
  });

  test("advertised effort levels become pi's thinking-level map", async (t) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({
        data: [{
          id: "mapped",
          reasoning_efforts: { levels: ["low", "medium", "high"] },
        }],
      }),
    })) as any;
    t.after(() => { globalThis.fetch = original; });

    const [model] = await fetchModels("https://x.example/v1", null);
    assert.deepEqual(model.thinkingLevelMap, {
      minimal: null,
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: null,
      max: null,
    });
  });

  test("pi's built-in catalog supplies reasoning for an exact model id", () => {
    const [model] = buildProviderModels([{ id: "gpt-5" }], [
      {
        id: "gpt-5",
        api: "openai-responses",
        baseUrl: "https://api.openai.com/v1",
        reasoning: true,
      },
    ]);
    assert.equal(model.reasoning, true);
    assert.deepEqual(
      getSupportedThinkingLevels(model as any),
      ["off", "minimal", "low", "medium", "high"],
      "pi must expose thinking levels, not only off",
    );
  });

  test("exact and :free model ids match their underlying built-in model", () => {
    const native = [
      {
        id: "deepseek-v4.1-flash",
        api: "openai-completions",
        baseUrl: "https://gateway.example/v1",
        reasoning: true,
      },
    ];
    const [bare] = buildProviderModels([{ id: "deepseek-v4.1-flash" }], native);
    const [free] = buildProviderModels([{ id: "deepseek-v4.1-flash:free" }], native);
    assert.equal(bare.reasoning, true);
    assert.equal(free.reasoning, true);
  });

  test("namespace differences require the same endpoint", () => {
    const [differentEndpoint] = buildProviderModels([{ id: "other-vendor/reasoner" }], [
      {
        id: "vendor/reasoner",
        api: "openai-completions",
        baseUrl: "https://provider.example/v1",
        reasoning: true,
      },
    ], "https://gateway.example/v1");
    assert.equal(differentEndpoint.reasoning, false);

    const [sameEndpoint] = buildProviderModels([{ id: "openai/gpt-5" }], [
      {
        id: "gpt-5",
        api: "openai-completions",
        baseUrl: "https://gateway.example/v1",
        reasoning: true,
      },
    ], "https://gateway.example/v1");
    assert.equal(sameEndpoint.reasoning, true);
  });

  test("two explicit vendor namespaces are never bridged", () => {
    const [model] = buildProviderModels([{ id: "other-vendor/model-x" }], [
      {
        id: "vendor/model-x",
        api: "openai-completions",
        baseUrl: "https://gateway.example/v1",
        reasoning: true,
        thinkingLevelMap: { high: "high" },
      },
    ], "https://gateway.example/v1");
    assert.equal(model.reasoning, false);
    assert.equal(model.thinkingLevelMap, undefined);
  });

  test("a trailing slash never produces an empty identity match", () => {
    const [model] = buildProviderModels([{ id: "vendor/" }], [
      {
        id: "vendor/reasoner",
        api: "openai-completions",
        baseUrl: "https://gateway.example/v1",
        reasoning: true,
      },
    ], "https://gateway.example/v1");
    assert.equal(model.reasoning, false);
  });

  test(":free aliases match in both directions", () => {
    const [model] = buildProviderModels([{ id: "vendor/nemotron-reasoner" }], [
      {
        id: "vendor/nemotron-reasoner:free",
        api: "openai-completions",
        baseUrl: "https://provider.example/v1",
        reasoning: true,
      },
    ]);
    assert.equal(model.reasoning, true);
  });

  test("Ollama-style model tags do not match a different bare model", () => {
    const [model] = buildProviderModels([{ id: "llama3:8b" }], [
      { id: "llama3", api: "openai-completions", reasoning: true },
    ]);
    assert.equal(model.reasoning, false);
  });

  test("conflicting cross-provider metadata is not guessed", () => {
    const [model] = buildProviderModels([{ id: "ambiguous" }], [
      { id: "ambiguous", api: "openai-responses", reasoning: true },
      { id: "ambiguous", api: "openai-completions", reasoning: false },
    ]);
    assert.equal(model.reasoning, false, "ambiguous metadata must fail closed");
  });

  test("an explicit cached value overrides native inference", () => {
    const [model] = buildProviderModels([{ id: "gpt-5", reasoning: false }], [
      { id: "gpt-5", api: "openai-responses", reasoning: true },
    ]);
    assert.equal(model.reasoning, false);
  });

  test("empty effort strings are treated as unsupported", () => {
    const [model] = buildProviderModels([
      { id: "blank-map", thinkingLevelMap: { high: "", medium: "   " } },
    ], []);
    assert.equal(model.reasoning, false, "blank effort strings must not enable thinking");
    assert.deepEqual(model.thinkingLevelMap, { high: null, medium: null });
  });

  test("a hand-written thinking map enables thinking without an explicit reasoning flag", () => {
    const [model] = buildProviderModels([
      { id: "custom-reasoner", thinkingLevelMap: { medium: "medium" } },
    ], []);
    assert.equal(model.reasoning, true);
    assert.deepEqual(
      getSupportedThinkingLevels(model as any),
      ["off", "minimal", "low", "medium", "high"],
    );
  });

  test("invalid cached reasoning and compat values are ignored", () => {
    const [model] = buildProviderModels([
      { id: "bad-types", reasoning: "yes" as any, compat: "nope" as any },
    ], []);
    assert.equal(model.reasoning, false);
    assert.equal(model.compat, undefined);
  });

  test("catalog inference stays fast for large catalogs", () => {
    const native = Array.from({ length: 3_000 }, (_, i) => ({
      id: `vendor/model-${i}`,
      api: "openai-completions",
      baseUrl: `https://provider-${i % 50}.example/v1`,
      reasoning: i % 2 === 0,
    }));
    const models = Array.from({ length: 3_000 }, (_, i) => ({ id: `model-${i}` }));
    const started = Date.now();
    buildProviderModels(models, native, "https://gateway.example/v1");
    assert.ok(Date.now() - started < 5_000, "inference must not scan the catalog per model");
  });

  test("same-endpoint metadata carries pi's exact thinking map and compat flags", () => {
    const native = [{
      id: "nvidia-model",
      api: "openai-completions",
      baseUrl: "https://integrate.api.nvidia.com/v1",
      reasoning: true,
      thinkingLevelMap: { minimal: null, low: null, medium: "medium", high: "high" },
      compat: { supportsReasoningEffort: false },
    }];
    const [model] = buildProviderModels(
      [{ id: "nvidia-model" }],
      native,
      "https://integrate.api.nvidia.com/v1",
    );
    assert.deepEqual(model.thinkingLevelMap, native[0].thinkingLevelMap);
    assert.deepEqual(model.compat, native[0].compat);
    assert.deepEqual(getSupportedThinkingLevels(model as any), ["off", "medium", "high"]);
  });

  test("cross-endpoint matches copy reasoning only, never transport flags", () => {
    const [model] = buildProviderModels(
      [{ id: "gateway-model" }],
      [{
        id: "gateway-model",
        api: "openai-completions",
        baseUrl: "https://provider.example/v1",
        reasoning: true,
        thinkingLevelMap: { high: "high" },
        compat: { thinkingFormat: "deepseek" },
      }],
      "https://gateway.example/v1",
    );
    assert.equal(model.reasoning, true);
    assert.equal(model.thinkingLevelMap, undefined);
    assert.equal(model.compat, undefined);
  });

  test("endpoint path and query matching remain case-sensitive", () => {
    const [pathModel] = buildProviderModels(
      [{ id: "path-model" }],
      [{
        id: "path-model",
        api: "openai-completions",
        baseUrl: "https://provider.example/Case/v1",
        reasoning: true,
        compat: { thinkingFormat: "provider-specific" },
      }],
      "https://provider.example/case/v1",
    );
    assert.equal(pathModel.reasoning, true);
    assert.equal(pathModel.compat, undefined);

    const [queryModel] = buildProviderModels(
      [{ id: "query-model" }],
      [{
        id: "query-model",
        api: "openai-completions",
        baseUrl: "https://provider.example/v1?tenant=one",
        reasoning: true,
        compat: { thinkingFormat: "provider-specific" },
      }],
      "https://provider.example/v1?tenant=two",
    );
    assert.equal(queryModel.reasoning, true);
    assert.equal(queryModel.compat, undefined);
  });

  test("a selected effort reaches the OpenAI-compatible request body", async (t) => {
    const original = globalThis.fetch;
    let body: any;
    globalThis.fetch = (async (_url: string, init: any) => {
      body = JSON.parse(init.body);
      return new Response("data: [DONE]\n\n", {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as any;
    t.after(() => { globalThis.fetch = original; });

    const [model] = buildProviderModels([{ id: "gpt-5" }], [
      { id: "gpt-5", api: "openai-responses", reasoning: true },
    ]);
    for await (const _event of streamSimple({
      ...model,
      api: "openai-completions",
      provider: "compat-test",
      baseUrl: "https://x.example/v1",
    } as any, {
      messages: [{ role: "user", content: "hi" }],
    } as any, { reasoning: "high", apiKey: "test" })) {
      // The mocked stream ends without a finish_reason; the request body above
      // is what this test needs to inspect.
    }
    assert.equal(body.reasoning_effort, "high");
  });

  test("pi's built-in catalog is available through the compatibility entrypoint", async () => {
    const native = loadNativeCatalogModels(await importPiAiCatalog());
    assert.ok(Array.isArray(native));
    assert.ok(native.length > 0, "pi should expose at least one built-in model");
  });

  test("a pi without the catalog modules still loads, with no native inference", async () => {
    const tried: string[] = [];
    const catalog = await importPiAiCatalog(PI_AI_CATALOG_SPECIFIERS, async (specifier) => {
      tried.push(specifier);
      throw new Error(`Cannot find module '${specifier}'`);
    });
    assert.equal(catalog, undefined);
    assert.deepEqual(tried, [...PI_AI_CATALOG_SPECIFIERS]);
    assert.deepEqual(loadNativeCatalogModels(catalog), []);
  });

  test("a module without getProviders/getModels is skipped for the next name", async () => {
    const good = { getProviders: () => ["p"], getModels: () => [{ id: "m", reasoning: true }, null, { noId: 1 }] };
    const catalog = await importPiAiCatalog(["root", "compat"], async (specifier) =>
      specifier === "root" ? { StringEnum: () => {} } : good);
    assert.equal(catalog, good);
    assert.deepEqual(loadNativeCatalogModels(catalog), [{ id: "m", reasoning: true }]);
  });

  test("/compat-refresh keeps a hand-written thinking map over a derived one", () => {
    const handMap = { off: null, high: "max" };
    const [merged] = mergeModelMetadata(
      [{ id: "m", thinkingLevelMap: handMap }],
      [{ id: "m", reasoning: true, thinkingLevelMap: { off: "none", low: "low", high: "high" } }],
    );
    assert.deepEqual(merged.thinkingLevelMap, handMap);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("catalog request limits", () => {
  test("errors keep status but omit reflected credentials and URL parameters", async (t) => {
    for (const status of [401, 403, 404, 429, 503]) {
      let calls = 0;
      t.mock.method(globalThis, "fetch", async () => {
        calls++;
        return new Response("fixture-value".repeat(5000), { status, headers: { "retry-after": "60" } });
      });
      await assert.rejects(fetchModels("https://x.example/v1?key=fixture-query", "fixture-value"),
        (err: Error) => err.message.includes(String(status)) && !err.message.includes("fixture"));
      assert.equal(calls, 1);
      t.mock.restoreAll();
    }
  });

  test("a temporary gateway failure gets one retry within the same deadline", async (t) => {
    const signals: AbortSignal[] = [];
    t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
      signals.push(options.signal!);
      return signals.length === 1 ? new Response("", { status: 502 }) : Response.json([]);
    });
    assert.deepEqual(await fetchModels("https://x.example/v1", null), []);
    assert.equal(signals.length, 2);
    assert.ok(signals[0] instanceof AbortSignal);
    assert.equal(signals[0], signals[1]);
  });

  test("invalid JSON cannot echo response fragments", async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response("fixture-private"));
    await assert.rejects(fetchModels("https://x.example/v1", null), /^Error: Invalid model catalog JSON[.]$/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("supporting behavior relied on by the fixes", () => {
  test("provider picker filters live by display name or internal key", () => {
    const providers = [
      { key: "token_harbor", label: "Token Harbor" },
      { key: "openrouter", label: "OpenRouter" },
    ];
    assert.deepEqual(filterProviderEntries(providers, ""), providers);
    assert.deepEqual(filterProviderEntries(providers, "TOKEN"), [providers[0]]);
    assert.deepEqual(filterProviderEntries(providers, "openrouter"), [providers[1]]);
    assert.deepEqual(filterProviderEntries(providers, "missing"), []);
  });

  test("mergeModelMetadata carries hand-edited fields forward (PR #25/#28)", () => {
    const merged = mergeModelMetadata(
      [{ id: "a", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"],
         thinkingLevelMap: { high: "high" }, compat: { maxTokensField: "max_tokens" } }],
      [{ id: "a" }, { id: "b" }],
    );
    const a = merged.find((m) => m.id === "a")!;
    assert.equal(a.contextWindow, 1_000_000);
    assert.equal(a.reasoning, true);
    assert.deepEqual(a.input, ["text", "image"]);
    assert.deepEqual(a.thinkingLevelMap, { high: "high" });
    assert.deepEqual(a.compat, { maxTokensField: "max_tokens" });
    assert.ok(merged.find((m) => m.id === "b"), "new ids are kept");
  });

  test("a field the provider reports wins over the cached value", () => {
    const merged = mergeModelMetadata(
      [{ id: "a", contextWindow: 1_000 }],
      [{ id: "a", contextWindow: 2_000 }],
    );
    assert.equal(merged[0].contextWindow, 2_000);
  });

  test("a model dropped upstream is dropped from the cache", () => {
    const merged = mergeModelMetadata([{ id: "old" }], [{ id: "new" }]);
    assert.deepEqual(merged.map((m) => m.id), ["new"]);
  });

  test("passthrough fields are only emitted when present", () => {
    const [bare] = buildProviderModels([{ id: "x" }]);
    assert.ok(!("thinkingLevelMap" in bare));
    assert.ok(!("compat" in bare));
    const [full] = buildProviderModels([{ id: "x", compat: { supportsDeveloperRole: false } }]);
    assert.deepEqual((full as any).compat, { supportsDeveloperRole: false });
  });

  test("isLocalUrl is still correct for the prompt hint it now only feeds", () => {
    assert.equal(isLocalUrl("http://localhost:11434/v1"), true);
    assert.equal(isLocalUrl("http://127.0.0.1:8080/v1"), true);
    assert.equal(isLocalUrl("http://mac.local:11434/v1"), true);
    assert.equal(isLocalUrl("https://openrouter.ai/api/v1"), false);
    assert.equal(isLocalUrl("not a url"), false);
  });

  test("compatKey namespaces providers", () => {
    assert.equal(compatKey("ollama"), "compat-ollama");
  });

  test("fetchModels accepts the four documented catalog shapes", async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    for (const payload of [
      { data: [{ id: "m" }] },
      { result: [{ id: "m" }] },
      { models: [{ id: "m" }] },
      [{ id: "m" }],
    ]) {
      globalThis.fetch = (async () => ({ ok: true, json: async () => payload })) as any;
      const models = await fetchModels("https://x.example/v1", null);
      assert.deepEqual(models.map((m) => m.id), ["m"]);
    }
  });

  test("fetchModels rejects an unrecognized catalog shape", async (t) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({ ok: true, json: async () => ({ nope: 1 }) })) as any;
    t.after(() => { globalThis.fetch = original; });
    await assert.rejects(() => fetchModels("https://x.example/v1", null), /Unexpected model catalog payload/);
  });
});

describe("catalog failures: a missing endpoint is not a bad key", () => {
  const respond = (status: number) => (async () => ({
    ok: false,
    status,
    text: async () => "{}",
  })) as any;

  test("fetchModels carries the upstream status on the error", async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    for (const status of [401, 403, 404, 500]) {
      globalThis.fetch = respond(status);
      const err = await fetchModels("https://x.example/v1", "k").then(
        () => null,
        (e) => e,
      );
      assert.equal(err.status, status, `status ${status} must reach the caller`);
    }
  });

  test("isAuthFailure separates a rejected key from a missing endpoint", () => {
    // 401/403 mean the credential was refused, so a fallback list must not
    // stand in: it would save a provider that fails every completion.
    assert.equal(isAuthFailure({ status: 401 }), true);
    assert.equal(isAuthFailure({ status: 403 }), true);
    // 404: the key was accepted, the path is absent.
    assert.equal(isAuthFailure({ status: 404 }), false);
    assert.equal(isAuthFailure({ status: 500 }), false);
    // A network error carries no status; treat it as non-auth so an offline
    // host still gets the fallback rather than a hard failure.
    assert.equal(isAuthFailure(new Error("fetch failed")), false);
    assert.equal(isAuthFailure(null), false);
    assert.equal(isAuthFailure(undefined), false);
  });

  test("every fallback list names at least one model", () => {
    for (const [key, tpl] of Object.entries(TEMPLATES)) {
      if (tpl.fallbackModels !== undefined) {
        assert.ok(
          tpl.fallbackModels.length > 0,
          `${key}: an empty fallback list is never reached and hides the failure`,
        );
      }
    }
  });
});

describe("catalog token limit aliases", () => {
  test("aliases preserve validation, legacy precedence, refresh and registration", async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    globalThis.fetch = (async () => ({ ok: true, json: async () => ({ data: [
      { id: "alias", context_length: 872_000, max_output_tokens: 128_000 },
      { id: "legacy", context_window: 100_000, context_length: 200_000, max_tokens: 1_000, max_output_tokens: 2_000 },
      { id: "invalid", context_window: "bad", context_length: 200_000, max_tokens: -1, max_output_tokens: 8_000 },
      { id: "clamp", context_length: 1e12, max_output_tokens: 1e12 },
      { id: "missing", context_length: "bad", max_output_tokens: 0 },
    ] }) })) as any;
    const models = await fetchModels("https://example.invalid/v1", null);
    const byId = (id: string) => models.find((m) => m.id === id)!;
    assert.equal(byId("alias").contextWindow, 872_000);
    assert.equal(byId("alias").maxTokens, 128_000);
    assert.equal(byId("legacy").contextWindow, 100_000);
    assert.equal(byId("legacy").maxTokens, 1_000);
    assert.equal(byId("invalid").contextWindow, 200_000);
    assert.equal(byId("invalid").maxTokens, 8_000);
    assert.equal(byId("clamp").contextWindow, MAX_CONTEXT_WINDOW);
    assert.equal(byId("clamp").maxTokens, MAX_OUTPUT_TOKENS);
    const merged = mergeModelMetadata([{ id: "alias", contextWindow: 1, maxTokens: 2 }, { id: "missing", contextWindow: 42, maxTokens: 43 }], models);
    assert.equal(merged.find((m) => m.id === "alias")!.contextWindow, 872_000);
    assert.equal(merged.find((m) => m.id === "alias")!.maxTokens, 128_000);
    assert.equal(merged.find((m) => m.id === "missing")!.contextWindow, 42);
    assert.equal(merged.find((m) => m.id === "missing")!.maxTokens, 43);
    const [registered] = buildProviderModels([byId("alias")]);
    assert.equal(registered.contextWindow, 872_000);
    assert.equal(registered.maxTokens, 128_000);
    const { pi, calls } = fakePi();
    registerProvider(pi, "test", {
      displayName: "Test", baseUrl: "https://example.invalid/v1", apiKey: null,
      cachedModels: [byId("alias")],
    });
    assert.equal(calls[0].config.models[0].contextWindow, 872_000);
    assert.equal(calls[0].config.models[0].maxTokens, 128_000);
    const [defaults] = buildProviderModels([byId("missing")]);
    assert.equal(defaults.contextWindow, 128_000);
    assert.equal(defaults.maxTokens, 4_096);
  });
});

describe("catalog context window field order", () => {
  test("uses the first valid of context_window, context_length, max_input_tokens, max_model_len, max_context_length", async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    globalThis.fetch = (async () => ({ ok: true, json: async () => ({ data: [
      { id: "all", context_window: 1_001, context_length: 2_002, max_input_tokens: 3_003, max_model_len: 4_004, max_context_length: 5_005 },
      { id: "no-window", context_length: 2_002, max_input_tokens: 3_003, max_model_len: 4_004, max_context_length: 5_005 },
      { id: "no-length", max_input_tokens: 3_003, max_model_len: 4_004, max_context_length: 5_005 },
      { id: "only-input", max_input_tokens: 1_000_000, max_tokens: 128_000 },
      { id: "only-model-len", max_model_len: 4_004, max_context_length: 5_005 },
      { id: "only-max-context", max_context_length: 5_005 },
      { id: "skip-invalid", context_window: "bad", context_length: -1, max_input_tokens: 0, max_model_len: 4_004 },
      { id: "clamp-input", max_input_tokens: 1e12 },
      { id: "none" },
    ] }) })) as any;
    const models = await fetchModels("https://example.invalid/v1", null);
    const cw = (id: string) => models.find((m) => m.id === id)!.contextWindow;
    assert.equal(cw("all"), 1_001);
    assert.equal(cw("no-window"), 2_002);
    assert.equal(cw("no-length"), 3_003);
    assert.equal(cw("only-input"), 1_000_000);
    assert.equal(cw("only-model-len"), 4_004);
    assert.equal(cw("only-max-context"), 5_005);
    assert.equal(cw("skip-invalid"), 4_004);
    assert.equal(cw("clamp-input"), MAX_CONTEXT_WINDOW);
    assert.equal(cw("none"), undefined);
    const [dflt] = buildProviderModels([models.find((m) => m.id === "none")!]);
    assert.equal(dflt.contextWindow, 128_000);
    const [big] = buildProviderModels([models.find((m) => m.id === "only-input")!]);
    assert.equal(big.contextWindow, 1_000_000);
  });
});

describe("catalog auth headers", () => {
  test("OpenAI-compatible catalogs get the key as a Bearer token", () => {
    const h = catalogHeaders("https://llm.jetstream-cloud.org/api/models", "k");
    assert.equal(h["Authorization"], "Bearer k");
    assert.equal(h["x-api-key"], undefined);
  });

  test("api.anthropic.com gets x-api-key + anthropic-version and no Bearer", () => {
    // Anthropic's /v1/models answers 401 to a Bearer API key; a 401 aborts
    // /compat-login, so sending Bearer here would make the template unusable.
    const h = catalogHeaders("https://api.anthropic.com/v1/models", "sk-ant-x");
    assert.equal(h["x-api-key"], "sk-ant-x");
    assert.equal(h["anthropic-version"], ANTHROPIC_VERSION);
    assert.equal(h["Authorization"], undefined);
  });

  test("a lookalike host does not get Anthropic headers", () => {
    const h = catalogHeaders("https://api.anthropic.com.evil.example/v1/models", "k");
    assert.equal(h["x-api-key"], undefined);
    assert.equal(h["Authorization"], "Bearer k");
  });

  test("no key sends no auth header at all", () => {
    assert.deepEqual(catalogHeaders("https://api.anthropic.com/v1/models", null), {
      Accept: "application/json",
    });
  });

  test("anthropic and jetstream2 templates point at their documented bases", () => {
    assert.equal(TEMPLATES.anthropic.baseUrl, "https://api.anthropic.com/v1");
    assert.equal(TEMPLATES.openai.baseUrl, "https://api.openai.com/v1");
    assert.equal(TEMPLATES.jetstream2.baseUrl, "https://llm.jetstream-cloud.org/api");
  });

  test("openmathmodel template points at the Open Math OS API and needs a key", () => {
    assert.equal(TEMPLATES.openmathmodel.baseUrl, "https://os.openmathmodel.org/v1");
    assert.equal(TEMPLATES.openmathmodel.keyless, false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Prompt caching: compat models are plain openai-completions to pi, so without
// these flags a Claude model behind OpenRouter or llmproxy was never sent the
// cache_control markers its upstream needs, and was billed uncached.
// ─────────────────────────────────────────────────────────────────────────────

describe("promptCaching", () => {
  const D = { enabled: true, format: "auto", retention: "short", warming: "off", promptCacheKey: "auto" };

  test("defaults: caching on at the short (5m) tier, warming off", () => {
    assert.deepEqual(resolvePromptCaching(), D);
    const [m] = buildProviderModels([{ id: "anthropic/claude-sonnet-5" }], [], "https://openrouter.ai/api/v1", resolvePromptCaching()) as any[];
    assert.deepEqual(m.compat, { cacheControlFormat: "anthropic", supportsLongCacheRetention: false });
    // No lifetimes, so pi never warms it.
    assert.equal(m.promptCache, undefined);
  });

  test("buildProviderModels without settings adds nothing (callers pass them)", () => {
    const [m] = buildProviderModels([{ id: "anthropic/claude-sonnet-5" }]) as any[];
    assert.equal(m.compat, undefined);
  });

  for (const [raw, enabled, retention] of [
    [{ retention: "none" }, false, "none"],
    [{ retention: "short" }, true, "short"],
    [{ retention: "long" }, true, "long"],
    [false, false, "none"],
    [true, true, "short"],
    [{ enabled: false, retention: "long" }, false, "none"],
  ] as const) {
    test(`retention value ${JSON.stringify(raw)}`, () => {
      const r = resolvePromptCaching(raw);
      assert.equal(r.enabled, enabled);
      assert.equal(r.retention, retention);
    });
  }

  test("retention none adds no flags", () => {
    assert.equal(promptCachingFor("claude-x", undefined, resolvePromptCaching({ retention: "none" })), undefined);
  });

  test("provider setting overrides the top-level one", () => {
    assert.equal(resolvePromptCaching({ retention: "none" }, { retention: "long" }).retention, "long");
    assert.equal(resolvePromptCaching({ retention: "none" }, true).retention, "short");
    assert.equal(resolvePromptCaching({ retention: "long" }, true).retention, "long");
    assert.equal(resolvePromptCaching({ retention: "long" }, false).enabled, false);
    assert.equal(resolvePromptCaching({ warming: "on" }, { warming: "off" }).warming, "off");
  });

  test("invalid values are ignored", () => {
    const r = resolvePromptCaching({ format: "weird", retention: "forever", warming: "idle", promptCacheKey: 3 });
    assert.deepEqual(r, D);
  });

  test("warming on declares lifetimes; warming off never does", () => {
    const long = resolvePromptCaching({ retention: "long", warming: "on" });
    const or = "https://openrouter.ai/api/v1";
    assert.deepEqual(promptCachingFor("claude-opus-5-5", or, long)?.promptCache, { short: 300, long: 3600 });
    const short = resolvePromptCaching({ warming: "on" });
    assert.deepEqual(promptCachingFor("claude-opus-5-5", or, short)?.promptCache, { short: 300 });
    const off = resolvePromptCaching({ retention: "long" });
    assert.deepEqual(promptCachingFor("claude-opus-5-5", or, off)?.promptCache, {});
    assert.deepEqual(promptCachingFor("gpt-5.5", "https://api.openai.com/v1", off)?.promptCache, {});
  });

  test("Claude ids get Anthropic markers and 1h retention when long", () => {
    const caching = resolvePromptCaching({ retention: "long" });
    const [m] = buildProviderModels(
      [{ id: "anthropic/claude-opus-5-5" }], [], "http://127.0.0.1:8080/v1", caching) as any[];
    assert.deepEqual(m.compat, { cacheControlFormat: "anthropic", supportsLongCacheRetention: true });
    assert.equal(m.promptCache, undefined);
  });

  test("other models get the prompt_cache_key mode and never long retention off OpenAI", () => {
    const caching = resolvePromptCaching({ retention: "long", promptCacheKey: "enabled", warming: "on" });
    const [m] = buildProviderModels(
      [{ id: "llmproxy/flagship__free" }], [], "http://127.0.0.1:8080/v1", caching) as any[];
    assert.deepEqual(m.compat, { promptCacheKeyMode: "enabled", supportsLongCacheRetention: false });
    assert.equal(m.promptCache, undefined);
  });

  test("api.openai.com may be asked for 24h retention", () => {
    const hints = promptCachingFor("gpt-5.5", "https://api.openai.com/v1",
      resolvePromptCaching({ retention: "long", warming: "on" }));
    assert.equal(hints?.compat.supportsLongCacheRetention, true);
    assert.deepEqual(hints?.promptCache, { short: 300, long: 86400 });
  });

  test("format none adds nothing; format anthropic forces markers", () => {
    assert.equal(promptCachingFor("claude-x", undefined, resolvePromptCaching({ format: "none" })), undefined);
    const forced = promptCachingFor("qwen/qwen3", undefined, resolvePromptCaching({ format: "anthropic" }));
    assert.equal(forced?.compat.cacheControlFormat, "anthropic");
  });

  test("hand-written compat and promptCache win over derived hints", () => {
    const caching = resolvePromptCaching({ retention: "long", warming: "on" });
    const [m] = buildProviderModels([{
      id: "claude-sonnet-5",
      compat: { supportsLongCacheRetention: false, supportsStore: false },
      promptCache: { short: 120 },
    }], [], "http://localhost:4000/v1", caching) as any[];
    assert.deepEqual(m.compat, {
      cacheControlFormat: "anthropic", supportsLongCacheRetention: false, supportsStore: false,
    });
    assert.deepEqual(m.promptCache, { short: 120 });
  });

  test("registerProvider applies top-level and provider settings", () => {
    const calls: any[] = [];
    const pi = { registerProvider: (_k: string, cfg: any) => calls.push(cfg) } as any;
    const provider = {
      displayName: "LLMProxy", baseUrl: "http://127.0.0.1:8080/v1", apiKey: null,
      cachedModels: [{ id: "anthropic/claude-opus-5-5" }, { id: "groq/llama" }],
      promptCaching: { retention: "long" as const },
    };
    registerProvider(pi, "llmproxy", provider, [], undefined);
    const [claude, other] = calls[0].models;
    assert.equal(claude.compat.cacheControlFormat, "anthropic");
    assert.equal(claude.compat.supportsLongCacheRetention, true);
    assert.equal(claude.promptCache, undefined);
    assert.equal(other.compat.promptCacheKeyMode, "auto");
    calls.length = 0;
    registerProvider(pi, "llmproxy", { ...provider, promptCaching: undefined }, [], { retention: "none" });
    assert.equal(calls[0].models[0].compat, undefined);
  });

  test("auto sends Anthropic markers only to hosts known to forward them", () => {
    assert.equal(forwardsAnthropicMarkers("https://openrouter.ai/api/v1"), true);
    assert.equal(forwardsAnthropicMarkers("https://api.anthropic.com/v1"), true);
    assert.equal(forwardsAnthropicMarkers("http://127.0.0.1:8080/v1"), true);
    assert.equal(forwardsAnthropicMarkers("https://some-reseller.example/v1"), false);
    const reseller = promptCachingFor("claude-sonnet-5", "https://some-reseller.example/v1", resolvePromptCaching());
    assert.equal(reseller?.compat.cacheControlFormat, undefined);
    assert.equal(reseller?.compat.promptCacheKeyMode, "auto");
    const forced = promptCachingFor("claude-sonnet-5", "https://some-reseller.example/v1",
      resolvePromptCaching({ format: "anthropic" }));
    assert.equal(forced?.compat.cacheControlFormat, "anthropic");
  });

  test("isClaudeModelId", () => {
    assert.equal(isClaudeModelId("anthropic/claude-sonnet-5"), true);
    assert.equal(isClaudeModelId("anthropic__claude-opus-5-5"), true);
    assert.equal(isClaudeModelId("CLAUDE-3"), true);
    assert.equal(isClaudeModelId("deepseek/deepseek-v4"), false);
  });

  test("mergeModelMetadata keeps a hand-written promptCache across refreshes", () => {
    const merged = mergeModelMetadata([{ id: "a", promptCache: { short: 60 } }], [{ id: "a" }]);
    assert.deepEqual(merged[0].promptCache, { short: 60 });
  });
});


describe("OpenRouter-style catalog metadata (Magnitude)", () => {
  test("top_provider, architecture and reasoning.supported_efforts are read", async (t) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({
        object: "list",
        data: [{
          id: "qwen3.8-flash-next:gguf:iq3",
          object: "model",
          owned_by: "magnitude",
          context_length: 262144,
          architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
          supported_parameters: ["max_tokens", "tools", "tool_choice", "structured_outputs", "response_format", "reasoning"],
          reasoning: { supported_efforts: ["none", "low", "medium", "xhigh"], default_effort: "xhigh", default_enabled: true, mandatory: false },
          top_provider: { context_length: 262144, max_completion_tokens: 32768 },
        }],
      }),
    })) as any;
    t.after(() => { globalThis.fetch = original; });

    const [m] = await fetchModels("http://localhost:10100/inference/v1", null);
    assert.equal(m.id, "qwen3.8-flash-next:gguf:iq3");
    assert.equal(m.contextWindow, 262144);
    assert.equal(m.maxTokens, 32768);
    assert.deepEqual(m.input, ["text", "image"]);
    assert.equal(m.reasoning, true);
    assert.equal(m.thinkingLevelMap?.off, "none");
    assert.equal(m.thinkingLevelMap?.low, "low");
    assert.equal(m.thinkingLevelMap?.medium, "medium");
    assert.equal(m.thinkingLevelMap?.xhigh, "xhigh");
    assert.equal(m.thinkingLevelMap?.high, null);
  });

  test("top_provider only fills gaps and stays clamped", async (t) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({
        data: [
          { id: "direct", max_tokens: 1000, top_provider: { max_completion_tokens: 5000 } },
          { id: "huge", top_provider: { max_completion_tokens: 1e12, context_length: "bad" } },
          { id: "explicit-input", input: ["text"], architecture: { input_modalities: ["text", "image"] } },
        ],
      }),
    })) as any;
    t.after(() => { globalThis.fetch = original; });

    const models = await fetchModels("https://x.example/v1", null);
    assert.equal(models.find((m) => m.id === "direct")?.maxTokens, 1000);
    assert.equal(models.find((m) => m.id === "huge")?.maxTokens, MAX_OUTPUT_TOKENS);
    assert.equal(models.find((m) => m.id === "huge")?.contextWindow, undefined);
    assert.deepEqual(models.find((m) => m.id === "explicit-input")?.input, ["text"]);
  });
});

describe("TypeSafe decision model (Jev)", () => {
  const KEY = "sk-test-typesafe-key";

  test("template is a keyed tool login, never a chat provider", () => {
    const template = TEMPLATES.typesafe;
    assert.equal(template.displayName, "TypeSafe");
    assert.equal(template.baseUrl, "https://api.typesafe.ai/v1");
    assert.equal(template.keyless, false);
    assert.equal(template.keyHint, "console.typesafe.ai/keys");
    assert.equal(template.protocol, TYPESAFE_PROTOCOL);
    assert.equal(TYPESAFE_PROTOCOL, "typesafe");
    assert.equal(TYPESAFE_DEFAULT_MODEL, "jev-latest");
  });

  test("registerProvider never registers a decision-model provider", () => {
    const calls: Array<{ key: string; config: any }> = [];
    const pi = {
      registerProvider(key: string, config: any) { calls.push({ key, config }); },
    } as any;
    registerProvider(pi, "typesafe", {
      displayName: "TypeSafe",
      baseUrl: "https://api.typesafe.ai/v1",
      apiKey: KEY,
      cachedModels: [],
      protocol: TYPESAFE_PROTOCOL,
    });
    assert.deepEqual(calls, []);
    assert.ok(tryRegisterProvider(pi, "typesafe", {
      displayName: "TypeSafe",
      baseUrl: "https://api.typesafe.ai/v1",
      apiKey: KEY,
      cachedModels: [],
      protocol: TYPESAFE_PROTOCOL,
    }));
    assert.deepEqual(calls, []);
  });

  test("registerTypesafeTool registers typesafe_decide once", () => {
    const tools: Array<{ name: string }> = [];
    const pi = { registerTool(tool: any) { tools.push(tool); } } as any;
    registerTypesafeTool(pi);
    registerTypesafeTool(pi);
    assert.equal(tools.length, 1);
    assert.equal(tools[0].name, "typesafe_decide");
  });

  test("the tool POSTs state and questions with a Bearer key", async (t) => {
    let seenUrl = "";
    let seenOptions: any = {};
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: any, options: any) => {
      seenUrl = String(url);
      seenOptions = options;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          model: "jev-latest",
          answers: { refund: { type: "noul", noul: 0.98 } },
          usage: { input_tokens: 12, output_tokens: 2 },
        }),
      };
    }) as any;
    t.after(() => { globalThis.fetch = original; });

    const data = await callTypesafeSystemOne(
      "https://api.typesafe.ai/v1",
      KEY,
      {
        model: "jev-latest",
        state: "I was charged twice.",
        questions: { refund: { type: "noul", instructions: "Is this about billing?" } },
      },
      undefined,
    );
    assert.equal(seenUrl, "https://api.typesafe.ai/v1/systemone");
    assert.equal(seenOptions.method, "POST");
    assert.equal(seenOptions.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(seenOptions.headers["Content-Type"], "application/json");
    const sent = JSON.parse(seenOptions.body);
    assert.equal(sent.model, "jev-latest");
    assert.equal(sent.state, "I was charged twice.");
    assert.deepEqual(sent.questions, { refund: { type: "noul", instructions: "Is this about billing?" } });
    assert.equal((data.answers as any).refund.noul, 0.98);
  });

  test("honors the abort signal", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = (async (_url: any, options: any) => {
      if (options.signal?.aborted) {
        throw new DOMException("This operation was aborted", "AbortError");
      }
      throw new Error("should have aborted");
    }) as any;
    await assert.rejects(
      () => callTypesafeSystemOne("https://api.typesafe.ai/v1", KEY,
        { model: "jev-latest", state: "x", questions: {} }, controller.signal, fetchImpl),
      /aborted/,
    );
  });

  test("error paths carry the status but never the key", async (t) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: false,
      status: 401,
      text: async () => "unauthenticated",
    })) as any;
    t.after(() => { globalThis.fetch = original; });

    const err = await callTypesafeSystemOne("https://api.typesafe.ai/v1", KEY,
      { model: "jev-latest", state: "x", questions: {} }, undefined).then(
      () => { throw new Error("should have thrown"); },
      (e) => e as Error,
    );
    assert.match(err.message, /HTTP 401/);
    assert.ok(!err.message.includes(KEY));
  });

  test("network failures never leak the key either", async () => {
    const fetchImpl = (async () => { throw new Error("socket hang up"); }) as any;
    const err = await callTypesafeSystemOne("https://api.typesafe.ai/v1", KEY,
      { model: "jev-latest", state: "x", questions: {} }, undefined, fetchImpl).then(
      () => { throw new Error("should have thrown"); },
      (e) => e as Error,
    );
    assert.match(err.message, /socket hang up/);
    assert.ok(!err.message.includes(KEY));
  });

  test("login key check requires the models list", async (t) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ models: [{ name: "jev-latest" }] }),
    })) as any;
    t.after(() => { globalThis.fetch = original; });

    assert.deepEqual(await checkTypesafeKey("https://api.typesafe.ai/v1", KEY), ["jev-latest"]);
  });

  test("login key check rejects a bad key without saving", async (t) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({ ok: false, status: 401, text: async () => "no" })) as any;
    t.after(() => { globalThis.fetch = original; });

    await assert.rejects(() => checkTypesafeKey("https://api.typesafe.ai/v1", "bad"), /rejected/);
  });

  test("tool execute answers from the saved login", async () => {
    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        model: "jev-latest",
        answers: { go: { type: "choice", choice: "a", confidence: 0.9, probabilities: { a: 0.9 } } },
        usage: {},
      }),
    })) as any;
    const deps = {
      loadConfig: () => ({
        previousModel: null,
        providers: {
          typesafe: {
            displayName: "TypeSafe",
            baseUrl: "https://api.typesafe.ai/v1",
            apiKey: KEY,
            cachedModels: [],
            protocol: TYPESAFE_PROTOCOL,
          },
        },
      }),
      fetchImpl,
    };
    const result = await executeTypesafeDecide(
      { state: "ship it?", questions: { go: { type: "noul", instructions: "Ready?" } } },
      undefined,
      deps as any,
    );
    assert.equal(JSON.parse(result.content[0].text).go.choice, "a");
  });

  test("tool execute fails closed after logout removes the key", async () => {
    const deps = {
      loadConfig: () => ({ previousModel: null, providers: {} }),
      fetchImpl: (async () => { throw new Error("must not fetch"); }) as any,
    };
    await assert.rejects(
      () => executeTypesafeDecide({ state: "x", questions: {} }, undefined, deps as any),
      /compat-login/,
    );
  });

  test("the shell script carries the same template entry", () => {
    const script = path.resolve("scripts", "add-provider.sh");
    const helperSource = fs.readFileSync(script, "utf8").split("<<'NODE_EOF'\n")[1].split("\nNODE_EOF\n")[0];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "add-provider-typesafe-"));
    try {
      const helper = path.join(dir, "helper.js");
      fs.writeFileSync(helper, helperSource);
      fs.writeFileSync(path.join(dir, "index.ts"), "// no TEMPLATES here, so the menu is the built-in table\n");
      const { templates } = JSON.parse(execFileSync(process.execPath, [helper, "menu", path.join(dir, "index.ts")], { encoding: "utf8" }));
      assert.deepEqual(templates.typesafe, { ...TEMPLATES.typesafe });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("TypeSafe key safety and real login/logout commands", () => {
  const MARKER = "DUMMY-MARKER-KEY-9f8e7d";

  function makeFakePi(
    registeredProviders: string[],
    registeredTools: Array<{ name: string }>,
    commands: Record<string, any>,
    events: Record<string, any>,
  ): any {
    return {
      registerProvider: (key: string) => { registeredProviders.push(key); },
      unregisterProvider: () => { throw new Error("not registered"); },
      registerTool: (tool: any) => { registeredTools.push(tool); },
      registerCommand: (name: string, def: any) => { commands[name] = def; },
      on: (event: string, handler: any) => { events[event] = handler; },
    };
  }

  test("an echoed key never reaches a systemone error", async (t) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: false,
      status: 401,
      text: async () => `bad auth, saw [${MARKER}] in the header`,
    })) as any;
    t.after(() => { globalThis.fetch = original; });

    const err = await callTypesafeSystemOne("https://api.typesafe.ai/v1", MARKER,
      { model: "jev-latest", state: "x", questions: {} }, undefined).then(
      () => { throw new Error("should have thrown"); },
      (e) => e as Error,
    );
    assert.match(err.message, /HTTP 401/);
    assert.match(err.message, /\[redacted\]/);
    assert.ok(!err.message.includes(MARKER));
  });

  test("an echoed key never reaches a fetch failure", async () => {
    const fetchImpl = (async () => {
      throw new Error(`socket hung up while sending ${MARKER}`);
    }) as any;
    const err = await callTypesafeSystemOne("https://api.typesafe.ai/v1", MARKER,
      { model: "jev-latest", state: "x", questions: {} }, undefined, fetchImpl).then(
      () => { throw new Error("should have thrown"); },
      (e) => e as Error,
    );
    assert.match(err.message, /socket hung up/);
    assert.ok(!err.message.includes(MARKER));
  });

  test("an echoed key never reaches a key-check failure", async (t) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: false,
      status: 500,
      json: async () => { throw new Error("no json"); },
      text: async () => `upstream echoed ${MARKER}`,
    })) as any;
    t.after(() => { globalThis.fetch = original; });

    const err = await checkTypesafeKey("https://api.typesafe.ai/v1", MARKER).then(
      () => { throw new Error("should have thrown"); },
      (e) => e as Error,
    );
    assert.match(err.message, /HTTP 500/);
    assert.ok(!err.message.includes(MARKER));
  });

  test("a throwing body read never leaks the key", async () => {
    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      text: async () => { throw new Error(`stream broke on ${MARKER}`); },
    })) as any;
    const err = await callTypesafeSystemOne("https://api.typesafe.ai/v1", MARKER,
      { model: "jev-latest", state: "x", questions: {} }, undefined, fetchImpl).then(
      () => { throw new Error("should have thrown"); },
      (e) => e as Error,
    );
    assert.match(err.message, /could not read/);
    assert.ok(!err.message.includes(MARKER));
  });

  test("redactTypesafeKey keeps status text and truncates", () => {
    assert.equal(redactTypesafeKey("plain failure", MARKER), "plain failure");
    assert.equal(redactTypesafeKey(`saw ${MARKER} twice ${MARKER}`, MARKER), "saw [redacted] twice [redacted]");
  });

  test("real /compat-login registers the tool, never a chat provider", async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesafe-login-"));
    const configFile = path.join(dir, "config.json");
    __setTestConfigFile(configFile);
    __resetTypesafeToolForTests();
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ models: [{ name: "jev-latest" }] }),
    })) as any;
    t.after(() => {
      globalThis.fetch = original;
      __setTestConfigFile(null);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const registeredProviders: string[] = [];
    const registeredTools: Array<{ name: string }> = [];
    const commands: Record<string, any> = {};
    const events: Record<string, any> = {};
    const fakePi = makeFakePi(registeredProviders, registeredTools, commands, events);
    await extensionFactory(fakePi);

    const notes: string[] = [];
    const fakeCtx = {
      ui: {
        input: async () => MARKER,
        select: async () => "TypeSafe",
        notify: (msg: string) => { notes.push(String(msg)); },
        confirm: async () => true,
      },
    } as any;
    await commands["compat-login"].handler({}, fakeCtx);

    assert.deepEqual(registeredProviders, []);
    assert.deepEqual(registeredTools.map((tool) => tool.name), ["typesafe_decide"]);
    const saved = JSON.parse(fs.readFileSync(configFile, "utf8"));
    assert.equal(saved.providers.typesafe.apiKey, MARKER);
    assert.equal(saved.providers.typesafe.protocol, "typesafe");
    assert.deepEqual(saved.providers.typesafe.cachedModels, []);
    assert.ok(notes.some((n) => n.includes("typesafe_decide")));

    // A new session re-arms the tool from the saved key, still with no chat
    // registration and no network discovery.
    await events["session_start"]({}, { ui: { notify: () => {} } } as any);
    assert.deepEqual(registeredProviders, []);
    assert.deepEqual(registeredTools.map((tool) => tool.name), ["typesafe_decide"]);
  });

  test("real /compat-logout removes the login and disarms the tool", async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesafe-logout-"));
    const configFile = path.join(dir, "config.json");
    __setTestConfigFile(configFile);
    __resetTypesafeToolForTests();
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ models: [{ name: "jev-latest" }] }),
    })) as any;
    t.after(() => {
      globalThis.fetch = original;
      __setTestConfigFile(null);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const tools: any[] = [];
    const commands: Record<string, any> = {};
    const fakePi = makeFakePi([], tools, commands, {});
    (fakePi as any).registerProvider = () => { throw new Error("must never register typesafe"); };
    await extensionFactory(fakePi);
    const loginCtx = {
      ui: {
        input: async () => MARKER,
        select: async () => "TypeSafe",
        notify: () => {},
        confirm: async () => true,
      },
    } as any;
    await commands["compat-login"].handler({}, loginCtx);
    assert.equal(tools.length, 1);

    const logoutCtx = {
      ui: {
        input: async () => { throw new Error("no input expected"); },
        select: async () => { throw new Error("single provider confirms directly"); },
        notify: () => {},
        confirm: async () => true,
      },
    } as any;
    await commands["compat-logout"].handler({}, logoutCtx);
    const saved = JSON.parse(fs.readFileSync(configFile, "utf8"));
    assert.deepEqual(saved.providers, {});

    const fetchImpl = (async () => { throw new Error("must not fetch"); }) as any;
    await assert.rejects(
      () => executeTypesafeDecide({ state: "x", questions: {} }, undefined,
        { loadConfig: (() => saved), fetchImpl } as any),
      /compat-login/,
    );
  });

  test("an empty config registers no tool", async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesafe-empty-"));
    const configFile = path.join(dir, "config.json");
    fs.writeFileSync(configFile, JSON.stringify({ previousModel: null, providers: {} }));
    __setTestConfigFile(configFile);
    __resetTypesafeToolForTests();
    t.after(() => {
      __setTestConfigFile(null);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const tools: any[] = [];
    const fakePi = makeFakePi([], tools, {}, {});
    await extensionFactory(fakePi);
    assert.deepEqual(tools, []);
  });
});

describe("shell wizard TypeSafe flow", () => {
  const MARKER = "DUMMY-SHELL-KEY";

  function isolatedShell() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesafe-shell-"));
    const home = path.join(dir, "home");
    const bin = path.join(dir, "bin");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, "curl"), `#!/bin/bash
out=""; want=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -H) case "$2" in Authorization:*) want="$2";; esac; shift 2 ;;
    -w|--max-time) shift 2 ;;
    -sS) shift ;;
    *) url="$1"; shift ;;
  esac
done
case "$url" in
  */models)
    case "$want" in
      *"${MARKER}"*) printf '{"models":[{"name":"jev-latest"}]}' > "$out"; printf 200 ;;
      # An echoing server: the 401 body repeats the presented credential.
      *) printf "rejected for $want" > "$out"; printf 401 ;;
    esac ;;
  *) printf 'unexpected' > "$out"; printf 404 ;;
esac
`);
    fs.chmodSync(path.join(bin, "curl"), 0o755);
    return { dir, home, bin, config: path.join(home, "compat.json") };
  }

  function runWizard(shell: ReturnType<typeof isolatedShell>, answers: string[]) {
    const script = path.resolve("scripts", "add-provider.sh");
    return execFileSync("bash", [script], {
      encoding: "utf8",
      input: answers.join("\n") + "\n",
      env: { ...process.env, HOME: shell.home, PATH: `${shell.bin}:${process.env.PATH}` },
    });
  }

  test("a typesafe login saves protocol with no models and reports the tool", () => {
    const shell = isolatedShell();
    try {
      const out = runWizard(shell, ["", "typesafe", "", "", MARKER, shell.config, ""]);
      assert.match(out, /typesafe_decide/);
      assert.match(out, /no chat models were registered/);
      assert.ok(!out.includes("DUMMY-SHELL-KEY"), "the key must not appear in wizard output");
      assert.ok(!out.includes("Model IDs:"), "must skip the chat model picker");
      assert.ok(!out.includes("model(s)."), "must skip the chat catalog count");
      const saved = JSON.parse(fs.readFileSync(shell.config, "utf8"));
      assert.equal(saved.providers.typesafe.protocol, "typesafe");
      assert.deepEqual(saved.providers.typesafe.cachedModels, []);
      assert.equal(saved.providers.typesafe.apiKey, MARKER);
      assert.equal(saved.providers.typesafe.baseUrl, "https://api.typesafe.ai/v1");
    } finally {
      fs.rmSync(shell.dir, { recursive: true, force: true });
    }
  });

  test("a rejected shell key is not saved and never echoed", () => {
    const shell = isolatedShell();
    const BAD = "ECHO-ME-KEY";
    try {
      const err = (() => {
        try {
          runWizard(shell, ["", "typesafe", "", "", BAD, shell.config, ""]);
        } catch (e) {
          return e as any;
        }
        throw new Error("should have exited nonzero");
      })();
      const combined = String(err.stdout ?? "") + String(err.stderr ?? "") + String(err.message ?? "");
      assert.match(combined, /rejected/);
      assert.ok(!combined.includes(BAD), "the echoing 401 body must not surface the key");
      assert.ok(!fs.existsSync(shell.config), "rejected key must not create a config");
    } finally {
      fs.rmSync(shell.dir, { recursive: true, force: true });
    }
  });
});
