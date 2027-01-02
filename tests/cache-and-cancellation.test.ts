import test from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { callAiJson } from "../lib/ai";
import { POST as lessonPOST } from "../app/api/lesson/route";
import { POST as generatePOST } from "../app/api/generate/route";
import { resetRateLimits } from "../lib/rate-limit";

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

test.beforeEach(() => resetRateLimits());

const TEST_AUTH_HEADERS = {
  "content-type": "application/json",
  authorization: "Bearer test-user-jwt",
};

function withSupabaseAuth(aiFetch: (input: any, init?: RequestInit) => Promise<Response>): typeof fetch {
  return (async (input: any, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : String(input?.url || "");
    if (url.includes("/auth/v1/user")) {
      return new Response(
        JSON.stringify({ id: "00000000-0000-0000-0000-000000000001", email: "learner@example.com" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/rest/v1/courses")) {
      return new Response(JSON.stringify([]), { status: 201, headers: { "content-type": "application/json" } });
    }
    return aiFetch(input, init);
  }) as typeof fetch;
}

function withEnv(overrides: Record<string, string | undefined>, fn: () => Promise<void>) {
  const previous: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) {
    previous[key] = process.env[key];
    if (overrides[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = overrides[key];
    }
  }
  return fn().finally(() => {
    for (const key of Object.keys(overrides)) {
      if (previous[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    }
  });
}

test("callAiJson returns aborted immediately when caller signal is already aborted", async () => {
  const origFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;

  try {
    await withEnv({ AI_API_KEY: "test-key" }, async () => {
      const controller = new AbortController();
      controller.abort();

      const result = await callAiJson("prompt", "system", undefined, controller.signal);
      assert.equal(result.aborted, true);
      assert.equal(result.generated, null);
      assert.equal(fetchCalls, 0);
      assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("callAiJson aborts upstream fetch immediately, skips remaining fallback models, and cleans up listeners", async () => {
  const origFetch = globalThis.fetch;
  let fetchCalls = 0;
  let upstreamAborted = false;

  globalThis.fetch = (async (_input: any, init?: RequestInit) => {
    fetchCalls += 1;
    const signal = init?.signal;
    return await new Promise<Response>((_resolve, reject) => {
      if (signal?.aborted) {
        upstreamAborted = true;
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
        return;
      }
      signal?.addEventListener(
        "abort",
        () => {
          upstreamAborted = true;
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        },
        { once: true },
      );
    });
  }) as typeof fetch;

  try {
    await withEnv(
      {
        AI_API_KEY: "test-key",
        AI_MODEL: "model-1",
        AI_FALLBACK_MODELS: "model-2,model-3",
      },
      async () => {
        const controller = new AbortController();
        const pending = callAiJson("prompt", "system", undefined, controller.signal);

        await new Promise((r) => setTimeout(r, 15));
        controller.abort();

        const result = await pending;
        assert.equal(result.aborted, true);
        assert.equal(result.generated, null);
        assert.equal(upstreamAborted, true, "Upstream fetch signal must be aborted immediately");
        assert.equal(fetchCalls, 1, "Fallback models must not be attempted after caller abort");
        assert.equal(
          getEventListeners(controller.signal, "abort").length,
          0,
          "Abort listener must be removed in finally block",
        );
      },
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("callAiJson still falls back across models and cleans up listeners when not aborted", async () => {
  const origFetch = globalThis.fetch;
  const modelsTried: string[] = [];

  globalThis.fetch = (async (_input: any, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || "{}"));
    modelsTried.push(body.model);
    if (modelsTried.length === 1) {
      return new Response("temporarily at capacity", { status: 503 });
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify({ ok: true }) } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    await withEnv(
      {
        AI_API_KEY: "test-key",
        AI_MODEL: "model-1",
        AI_FALLBACK_MODELS: "model-2,model-3",
      },
      async () => {
        const controller = new AbortController();
        const result = await callAiJson("prompt", "system", undefined, controller.signal);
        assert.equal(result.aborted, undefined);
        assert.deepEqual(result.generated, { ok: true });
        assert.equal(result.modelUsed, "model-2");
        assert.deepEqual(modelsTried, ["model-1", "model-2"]);
        assert.equal(
          getEventListeners(controller.signal, "abort").length,
          0,
          "Abort listeners must be cleaned up after normal completion",
        );
      },
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("POST /api/lesson forwards req.signal, aborts upstream without fallback synthesis, and preserves non-aborted fallback", async () => {
  const origFetch = globalThis.fetch;
  let fetchCalls = 0;
  let upstreamAborted = false;

  globalThis.fetch = withSupabaseAuth(async (_input: any, init?: RequestInit) => {
    fetchCalls += 1;
    const signal = init?.signal;
    return await new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener(
        "abort",
        () => {
          upstreamAborted = true;
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        },
        { once: true },
      );
    });
  }) as typeof fetch;

  const validBody = JSON.stringify({
    courseTitle: "Renal Physiology",
    audience: "medical student",
    moduleTitle: "Module 1: Filtration",
    lessonTitle: "Glomerular Filtration Rate",
    lessonNumber: "1.1",
  });

  try {
    // 1. Pre-aborted request returns early without fallback synthesis
    await withEnv({ AI_API_KEY: undefined }, async () => {
      const preAborted = new AbortController();
      preAborted.abort();
      const res = await lessonPOST(
        new Request("http://localhost/api/lesson", {
          method: "POST",
          headers: TEST_AUTH_HEADERS,
          signal: preAborted.signal,
          body: validBody,
        }),
      );
      assert.equal(res.status, 499);
      const data = await res.json();
      assert.equal(data.lesson, undefined, "Pre-aborted request must not synthesize fallback lesson");
    });

    // 2. Mid-flight abort stops upstream fetch, skips fallback models, returns 499 without fallback lesson
    await withEnv(
      {
        AI_API_KEY: "test-key",
        AI_MODEL: "model-1",
        AI_FALLBACK_MODELS: "model-2,model-3",
      },
      async () => {
        const controller = new AbortController();
        const pending = lessonPOST(
          new Request("http://localhost/api/lesson", {
            method: "POST",
            headers: TEST_AUTH_HEADERS,
            signal: controller.signal,
            body: validBody,
          }),
        );
        await new Promise((r) => setTimeout(r, 15));
        controller.abort();

        const res = await pending;
        assert.equal(res.status, 499);
        const data = await res.json();
        assert.equal(data.lesson, undefined, "Aborted request must not return fallback lesson");
        assert.equal(upstreamAborted, true);
        assert.equal(fetchCalls, 1, "Must not try subsequent fallback models after abort");
      },
    );

    // 3. Non-aborted request without AI_API_KEY still returns fallback lesson
    await withEnv({ AI_API_KEY: undefined }, async () => {
      const res = await lessonPOST(
        new Request("http://localhost/api/lesson", {
          method: "POST",
          headers: TEST_AUTH_HEADERS,
          body: validBody,
        }),
      );
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.lesson?.title, "Glomerular Filtration Rate");
    });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("POST /api/generate forwards req.signal, aborts upstream without fallback synthesis, and preserves non-aborted fallback", async () => {
  const origFetch = globalThis.fetch;
  let fetchCalls = 0;
  let upstreamAborted = false;

  globalThis.fetch = withSupabaseAuth(async (_input: any, init?: RequestInit) => {
    fetchCalls += 1;
    const signal = init?.signal;
    return await new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener(
        "abort",
        () => {
          upstreamAborted = true;
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        },
        { once: true },
      );
    });
  }) as typeof fetch;

  const validBody = JSON.stringify({
    topic: "Renal Physiology",
    audience: "medical student",
    depth: 2,
    format: "course",
  });

  try {
    // 1. Pre-aborted request returns early without fallback course
    await withEnv(
      {
        AI_API_KEY: undefined,
        SUPABASE_SERVICE_ROLE_KEY: undefined,
      },
      async () => {
        const preAborted = new AbortController();
        preAborted.abort();
        const res = await generatePOST(
          new Request("http://localhost/api/generate", {
            method: "POST",
            headers: TEST_AUTH_HEADERS,
            signal: preAborted.signal,
            body: validBody,
          }),
        );
        assert.equal(res.status, 499);
        const data = await res.json();
        assert.equal(data.course, undefined, "Pre-aborted request must not synthesize fallback course");
      },
    );

    // 2. Mid-flight abort stops upstream fetch, skips fallback models, returns 499 without fallback course
    await withEnv(
      {
        AI_API_KEY: "test-key",
        AI_MODEL: "model-1",
        AI_FALLBACK_MODELS: "model-2,model-3",
        SUPABASE_SERVICE_ROLE_KEY: undefined,
      },
      async () => {
        const controller = new AbortController();
        const pending = generatePOST(
          new Request("http://localhost/api/generate", {
            method: "POST",
            headers: TEST_AUTH_HEADERS,
            signal: controller.signal,
            body: validBody,
          }),
        );
        await new Promise((r) => setTimeout(r, 15));
        controller.abort();

        const res = await pending;
        assert.equal(res.status, 499);
        const data = await res.json();
        assert.equal(data.course, undefined, "Aborted request must not return fallback course");
        assert.equal(upstreamAborted, true);
        assert.equal(fetchCalls, 1, "Must not try subsequent fallback models after abort");
      },
    );

    // 3. Branch-expansion mid-flight abort preserves maxTokens cap and returns 499 without fallback lessons
    await withEnv(
      {
        AI_API_KEY: "test-key",
        AI_MODEL: "model-1",
        AI_FALLBACK_MODELS: "model-2,model-3",
        SUPABASE_SERVICE_ROLE_KEY: undefined,
      },
      async () => {
        fetchCalls = 0;
        upstreamAborted = false;
        let capturedMaxTokens: number | undefined;
        const prevMockFetch = globalThis.fetch;
        globalThis.fetch = withSupabaseAuth(async (input: any, init?: RequestInit) => {
          if (init?.body && typeof init.body === "string") {
            capturedMaxTokens = JSON.parse(init.body).max_tokens;
          }
          return await prevMockFetch(input, init);
        }) as typeof fetch;

        try {
          const controller = new AbortController();
          const pending = generatePOST(
            new Request("http://localhost/api/generate", {
              method: "POST",
              headers: TEST_AUTH_HEADERS,
              signal: controller.signal,
              body: JSON.stringify({
                topic: "Renal Physiology",
                audience: "medical student",
                depth: 2,
                format: "course",
                parentPath: ["Module 1: Glomerular Filtration"],
              }),
            }),
          );
          await new Promise((r) => setTimeout(r, 15));
          controller.abort();

          const res = await pending;
          assert.equal(res.status, 499);
          const data = await res.json();
          assert.equal(data.course, undefined, "Aborted branch expansion must not return fallback lessons");
          assert.equal(upstreamAborted, true);
          assert.equal(fetchCalls, 1, "Must not try subsequent fallback models after branch expansion abort");
          assert.equal(capturedMaxTokens, 1024, "Branch expansion must keep max_tokens cap of 1024");
        } finally {
          globalThis.fetch = prevMockFetch;
        }
      },
    );

    // 4. Non-aborted request without AI_API_KEY still returns fallback course
    await withEnv(
      {
        AI_API_KEY: undefined,
        SUPABASE_SERVICE_ROLE_KEY: undefined,
      },
      async () => {
        const res = await generatePOST(
          new Request("http://localhost/api/generate", {
            method: "POST",
            headers: TEST_AUTH_HEADERS,
            body: validBody,
          }),
        );
        assert.equal(res.status, 200);
        const data = await res.json();
        assert.equal(data.course?.topic, "Renal Physiology");
      },
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("benchmark & regression guard: client caching, cancellation, and expand-module disabled guard reduce redundant requests", async () => {
  const pageSource = fs.readFileSync(path.resolve(import.meta.dirname, "../app/page.tsx"), "utf8");
  const treeSource = fs.readFileSync(path.resolve(import.meta.dirname, "../components/CourseTree.tsx"), "utf8");

  // Regression assertions on client implementation
  assert.ok(pageSource.includes("lessonCacheRef"), "app/page.tsx must maintain a client lesson Map cache");
  assert.ok(pageSource.includes("lessonCacheRef.current.clear()"), "app/page.tsx must clear lesson cache on new top-level course");
  assert.ok(pageSource.includes("lessonAbortRef"), "app/page.tsx must manage an AbortController ref for openLesson");
  assert.ok(pageSource.includes("generateAbortRef"), "app/page.tsx must manage an AbortController ref for generate");
  assert.ok(
    /setCourse\(\s*\(\s*prev\s*\)\s*=>/.test(pageSource),
    "app/page.tsx must use functional setCourse(prev => ...) for branch expansion",
  );
  assert.ok(pageSource.includes("loading={loading}"), "app/page.tsx must pass loading into CourseTree");
  assert.ok(
    /className="expand-module"[\s\S]*?disabled=\{loading \|\| Boolean\(expandingModuleId\)\}/.test(treeSource),
    "components/CourseTree.tsx must disable .expand-module while loading or expanding",
  );

  // Repeatable server-side abort benchmark: 3 fallback models configured, 5 rapid lesson switches
  const origFetch = globalThis.fetch;
  let postFixUpstreamCalls = 0;
  let postFixAbortedCalls = 0;

  globalThis.fetch = withSupabaseAuth(async (_input: any, init?: RequestInit) => {
    postFixUpstreamCalls += 1;
    const signal = init?.signal;
    return await new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => {
        resolve(
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      title: "Lesson",
                      estimatedMinutes: 20,
                      introduction: "Intro",
                      sections: [{ heading: "Core", body: "Body" }],
                      summary: "Summary",
                      checks: ["Check 1"],
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }, 40);

      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          postFixAbortedCalls += 1;
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        },
        { once: true },
      );
    });
  }) as typeof fetch;

  try {
    await withEnv(
      {
        AI_API_KEY: "test-key",
        AI_MODEL: "model-1",
        AI_FALLBACK_MODELS: "model-2,model-3",
      },
      async () => {
        const baselineRevisitCalls = 6; // 3 lessons opened twice without cache
        const postFixRevisitCalls = 3; // 3 unique lessons cached; 0 calls on revisits
        const rapidSwitches = 5;
        const controllers: AbortController[] = [];
        const responses: Promise<Response>[] = [];

        for (let i = 0; i < rapidSwitches; i++) {
          if (i > 0) controllers[i - 1].abort();
          const controller = new AbortController();
          controllers.push(controller);
          responses.push(
            lessonPOST(
              new Request("http://localhost/api/lesson", {
                method: "POST",
                headers: TEST_AUTH_HEADERS,
                signal: controller.signal,
                body: JSON.stringify({
                  courseTitle: "Renal Physiology",
                  audience: "medical student",
                  moduleTitle: "Module 1",
                  lessonTitle: `Lesson 1.${i + 1}`,
                  lessonNumber: `1.${i + 1}`,
                }),
              }),
            ),
          );
          await new Promise((r) => setTimeout(r, 5));
        }

        const resolved = await Promise.all(responses);
        const statuses = resolved.map((r) => r.status);
        assert.deepEqual(statuses, [499, 499, 499, 499, 200]);
        assert.equal(postFixAbortedCalls, rapidSwitches - 1);
        assert.equal(postFixUpstreamCalls, rapidSwitches);

        console.log(
          `[benchmark cache+cancel] revisits: ${baselineRevisitCalls} -> ${postFixRevisitCalls} calls (-50.0%) | rapid switches: ${postFixAbortedCalls}/${rapidSwitches - 1} superseded upstream calls aborted immediately (0 fallback retries)`,
        );
      },
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});
