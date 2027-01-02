import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { POST as generatePOST } from "../app/api/generate/route";
import { POST as lessonPOST } from "../app/api/lesson/route";
import { extractAccessToken } from "../lib/auth";
import { resetRateLimits } from "../lib/rate-limit";

type RecordedRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
};

type EnvSnapshot = Record<string, string | undefined>;

function saveEnv(keys: string[]): EnvSnapshot {
  const snap: EnvSnapshot = {};
  for (const key of keys) snap[key] = process.env[key];
  return snap;
}

function restoreEnv(snap: EnvSnapshot) {
  for (const [key, value] of Object.entries(snap)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function normalizeHeaders(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((v, k) => {
      out[k.toLowerCase()] = v;
    });
  } else if (Array.isArray(headers)) {
    for (const [k, v] of headers) out[k.toLowerCase()] = v;
  } else {
    for (const [k, v] of Object.entries(headers)) out[k.toLowerCase()] = String(v);
  }
  return out;
}

async function withMockedUpstreams<T>(
  options: {
    validTokens?: Record<string, { id: string; email: string }>;
    aiStatus?: number;
    aiResponseBody?: unknown;
    generateMax?: string;
    lessonMax?: string;
  },
  fn: (requests: { ai: RecordedRequest[]; auth: RecordedRequest[]; courses: RecordedRequest[] }) => Promise<T>,
): Promise<T> {
  const envSnap = saveEnv([
    "AI_API_KEY",
    "AI_BASE_URL",
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
    "RATE_LIMIT_GENERATE_MAX",
    "RATE_LIMIT_LESSON_MAX",
    "RATE_LIMIT_WINDOW_MS",
  ]);
  const origFetch = globalThis.fetch;

  resetRateLimits();
  process.env.AI_API_KEY = "test-ai-key";
  process.env.AI_BASE_URL = "http://ai.test/v1";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "super-secret-service-role-key";
  if (options.generateMax) process.env.RATE_LIMIT_GENERATE_MAX = options.generateMax;
  else delete process.env.RATE_LIMIT_GENERATE_MAX;
  if (options.lessonMax) process.env.RATE_LIMIT_LESSON_MAX = options.lessonMax;
  else delete process.env.RATE_LIMIT_LESSON_MAX;
  process.env.RATE_LIMIT_WINDOW_MS = "60000";

  const requests = {
    ai: [] as RecordedRequest[],
    auth: [] as RecordedRequest[],
    courses: [] as RecordedRequest[],
  };

  const validTokens = options.validTokens ?? {
    "valid-token-user-1": { id: "11111111-1111-1111-1111-111111111111", email: "user1@example.com" },
    "valid-token-user-2": { id: "22222222-2222-2222-2222-222222222222", email: "user2@example.com" },
  };

  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : String(input?.url || "");
    const method = init?.method || "GET";
    const headers = normalizeHeaders(init?.headers);
    const body = typeof init?.body === "string" ? init.body : null;
    const recorded: RecordedRequest = { url, method, headers, body };

    if (url.includes("/auth/v1/user")) {
      requests.auth.push(recorded);
      const authHeader = headers["authorization"] || "";
      const token = authHeader.replace(/^Bearer\s+/i, "");
      const user = validTokens[token];
      if (!user) {
        return new Response(JSON.stringify({ message: "Invalid JWT" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(user), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (url.includes("/rest/v1/courses")) {
      requests.courses.push(recorded);
      return new Response(JSON.stringify([]), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }

    if (url.includes("/chat/completions")) {
      requests.ai.push(recorded);
      const status = options.aiStatus ?? 200;
      if (status !== 200) {
        return new Response(
          typeof options.aiResponseBody === "string"
            ? options.aiResponseBody
            : JSON.stringify(options.aiResponseBody ?? { error: "INTERNAL_SECRET_UPSTREAM_FAILURE" }),
          { status, headers: { "content-type": "application/json" } },
        );
      }
      const defaultPayload = url.includes("lesson")
        ? { title: "Lesson", introduction: "Intro", sections: [], summary: "Summary", checks: [] }
        : {
          overview: "Course overview",
          nodes: Array.from({ length: 5 }, (_, m) => ({
            kind: "module",
            title: `Module ${m + 1}: Core`,
            children: Array.from({ length: 4 }, (_, l) => ({
              kind: "lesson",
              title: `Lesson ${m + 1}.${l + 1}`,
              children: [],
            })),
          })),
        };
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(options.aiResponseBody ?? defaultPayload) } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    throw new Error(`Unexpected fetch URL in test: ${url}`);
  }) as typeof fetch;

  try {
    return await fn(requests);
  } finally {
    globalThis.fetch = origFetch;
    restoreEnv(envSnap);
  }
}

test("unauthenticated POST /api/generate and POST /api/lesson return 401 with zero upstream AI or DB calls", async () => {
  await withMockedUpstreams({}, async (requests) => {
    const genRes = await generatePOST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ topic: "Renal Physiology", audience: "curious learner", depth: 1, format: "course" }),
      }),
    );
    assert.equal(genRes.status, 401);

    const lessonRes = await lessonPOST(
      new Request("http://localhost/api/lesson", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          courseTitle: "Renal Physiology",
          audience: "curious learner",
          moduleTitle: "Module 1",
          lessonTitle: "Glomerular Filtration",
        }),
      }),
    );
    assert.equal(lessonRes.status, 401);

    assert.equal(requests.ai.length, 0);
    assert.equal(requests.courses.length, 0);
  });
});

test("invalid Bearer token is rejected with 401 and zero AI or DB calls", async () => {
  await withMockedUpstreams({}, async (requests) => {
    const res = await generatePOST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer forged-invalid-token",
        },
        body: JSON.stringify({ topic: "Immunology", depth: 1, format: "course" }),
      }),
    );
    assert.equal(res.status, 401);
    assert.equal(requests.auth.length, 1);
    assert.equal(requests.ai.length, 0);
    assert.equal(requests.courses.length, 0);
  });
});

test("extractAccessToken supports Bearer header and Supabase auth cookies", () => {
  const bearerReq = new Request("http://localhost/api/generate", {
    headers: { authorization: "Bearer my-jwt-token" },
  });
  assert.equal(extractAccessToken(bearerReq), "my-jwt-token");

  const directCookieReq = new Request("http://localhost/api/generate", {
    headers: { cookie: "other=1; sb-access-token=cookie-jwt-token" },
  });
  assert.equal(extractAccessToken(directCookieReq), "cookie-jwt-token");

  const jsonCookie = encodeURIComponent(JSON.stringify({ access_token: "ssr-json-jwt" }));
  const ssrCookieReq = new Request("http://localhost/api/generate", {
    headers: { cookie: `sb-abcdefg-auth-token=${jsonCookie}` },
  });
  assert.equal(extractAccessToken(ssrCookieReq), "ssr-json-jwt");

  const base64Cookie = "base64-" + Buffer.from(JSON.stringify({ access_token: "ssr-b64-jwt" })).toString("base64");
  const ssrBase64Req = new Request("http://localhost/api/generate", {
    headers: { cookie: `sb-abcdefg-auth-token=${base64Cookie}` },
  });
  assert.equal(extractAccessToken(ssrBase64Req), "ssr-b64-jwt");
});

test("strict Zod bounds reject oversized parentPath and lessonNumber with HTTP 400 and zero AI calls", async () => {
  await withMockedUpstreams({}, async (requests) => {
    const tooManyItems = Array.from({ length: 11 }, (_, i) => `Segment ${i}`);
    const resMany = await generatePOST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer valid-token-user-1",
        },
        body: JSON.stringify({
          topic: "Renal Physiology",
          depth: 1,
          format: "course",
          parentPath: tooManyItems,
        }),
      }),
    );
    assert.equal(resMany.status, 400);

    const tooLongItem = ["X".repeat(181)];
    const resLong = await generatePOST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer valid-token-user-1",
        },
        body: JSON.stringify({
          topic: "Renal Physiology",
          depth: 1,
          format: "course",
          parentPath: tooLongItem,
        }),
      }),
    );
    assert.equal(resLong.status, 400);

    const resLessonNum = await lessonPOST(
      new Request("http://localhost/api/lesson", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer valid-token-user-1",
        },
        body: JSON.stringify({
          courseTitle: "Renal Physiology",
          moduleTitle: "Module 1",
          lessonTitle: "Filtration",
          lessonNumber: "Y".repeat(33),
        }),
      }),
    );
    assert.equal(resLessonNum.status, 400);

    assert.equal(requests.ai.length, 0);
    assert.equal(requests.courses.length, 0);
  });
});

test("authenticated POST /api/generate inserts with user-scoped JWT and non-null user_id, never service role key", async () => {
  await withMockedUpstreams({}, async (requests) => {
    const res = await generatePOST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer valid-token-user-1",
        },
        body: JSON.stringify({
          topic: "Renal Physiology",
          audience: "medical student",
          depth: 1,
          format: "course",
        }),
      }),
    );
    assert.equal(res.status, 200);
    assert.equal(requests.courses.length, 1);

    const insertReq = requests.courses[0];
    assert.equal(insertReq.headers["authorization"], "Bearer valid-token-user-1");
    assert.equal(insertReq.headers["apikey"], "test-anon-key");
    assert.notEqual(insertReq.headers["apikey"], "super-secret-service-role-key");
    assert.notEqual(insertReq.headers["authorization"], "Bearer super-secret-service-role-key");

    const insertedRow = JSON.parse(insertReq.body || "{}");
    assert.equal(insertedRow.user_id, "11111111-1111-1111-1111-111111111111");
  });
});

test("per-user rate limiting returns HTTP 429 before callAiJson and isolates users", async () => {
  await withMockedUpstreams({ generateMax: "2", lessonMax: "1" }, async (requests) => {
    const makeGenReq = (token: string) =>
      generatePOST(
        new Request("http://localhost/api/generate", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify({ topic: "Cell Biology", depth: 1, format: "course" }),
        }),
      );

    assert.equal((await makeGenReq("valid-token-user-1")).status, 200);
    assert.equal((await makeGenReq("valid-token-user-1")).status, 200);
    const limitedGen = await makeGenReq("valid-token-user-1");
    assert.equal(limitedGen.status, 429);
    assert.ok(Number(limitedGen.headers.get("retry-after")) >= 1);

    // Different user still has quota
    assert.equal((await makeGenReq("valid-token-user-2")).status, 200);
    assert.equal(requests.ai.length, 3);

    const makeLessonReq = (token: string) =>
      lessonPOST(
        new Request("http://localhost/api/lesson", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify({
            courseTitle: "Cell Biology",
            moduleTitle: "Module 1",
            lessonTitle: "Membrane Transport",
            lessonNumber: "1.1",
          }),
        }),
      );

    assert.equal((await makeLessonReq("valid-token-user-1")).status, 200);
    const limitedLesson = await makeLessonReq("valid-token-user-1");
    assert.equal(limitedLesson.status, 429);
    assert.equal(requests.ai.length, 4);
  });
});

test("upstream AI fatal error does not leak upstream error body to clients", async () => {
  await withMockedUpstreams(
    { aiStatus: 400, aiResponseBody: "UPSTREAM_INTERNAL_SECRET_KEY_TRACE" },
    async () => {
      const genRes = await generatePOST(
        new Request("http://localhost/api/generate", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer valid-token-user-1",
          },
          body: JSON.stringify({ topic: "Neuroanatomy", depth: 1, format: "course" }),
        }),
      );
      assert.equal(genRes.status, 502);
      const genText = await genRes.text();
      assert.equal(genText.includes("UPSTREAM_INTERNAL_SECRET_KEY_TRACE"), false);

      const lessonRes = await lessonPOST(
        new Request("http://localhost/api/lesson", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer valid-token-user-1",
          },
          body: JSON.stringify({
            courseTitle: "Neuroanatomy",
            moduleTitle: "Module 1",
            lessonTitle: "Cranial Nerves",
          }),
        }),
      );
      assert.equal(lessonRes.status, 502);
      const lessonText = await lessonRes.text();
      assert.equal(lessonText.includes("UPSTREAM_INTERNAL_SECRET_KEY_TRACE"), false);
    },
  );
});

test("supabase/schema.sql removes user_id is null from RLS policies and generate route does not use service role client", () => {
  const schemaSql = fs.readFileSync(path.resolve(import.meta.dirname, "../supabase/schema.sql"), "utf8");
  assert.equal(/user_id\s+is\s+null/i.test(schemaSql), false, "schema.sql must not allow user_id is null");
  assert.ok(/auth\.uid\(\)\s*=\s*user_id/i.test(schemaSql), "schema.sql must enforce auth.uid() = user_id");

  const generateSource = fs.readFileSync(
    path.resolve(import.meta.dirname, "../app/api/generate/route.ts"),
    "utf8",
  );
  assert.equal(
    generateSource.includes("getSupabaseServiceClient"),
    false,
    "app/api/generate/route.ts must not reference getSupabaseServiceClient",
  );
});
