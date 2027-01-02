import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { POST } from "../app/api/generate/route";
import { callAiJson } from "../lib/ai";
import { fallbackCourse } from "../lib/course";
import { resetRateLimits } from "../lib/rate-limit";
import type { CourseNode } from "../lib/types";

const UNUSED_FIELDS = [
  "summary",
  "learningObjectives",
  "estimatedMinutes",
  "difficulty",
] as const;

function collectNodes(nodes: CourseNode[]): CourseNode[] {
  return nodes.flatMap((node) => [node, ...collectNodes(node.children)]);
}

function assertSlimNode(node: CourseNode) {
  for (const field of UNUSED_FIELDS) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(node, field),
      false,
      `Expected node "${node.title}" to omit unused field "${field}"`,
    );
  }
  assert.deepEqual(
    Object.keys(node).sort(),
    ["children", "id", "kind", "title"],
    `Expected slim node keys on "${node.title}"`,
  );
}

function buildSlimSyllabusPayload(moduleCount: number, lessonsPerModule: number) {
  return {
    overview:
      "A rigorous, clinically integrated renal physiology course covering glomerular filtration, tubular transport, acid-base regulation, and pathophysiology for Step 1 preparation.",
    nodes: Array.from({ length: moduleCount }, (_, m) => ({
      kind: "module" as const,
      title: `Module ${m + 1}: Renal Physiology Core Unit ${m + 1}`,
      children: Array.from({ length: lessonsPerModule }, (_, l) => ({
        kind: "lesson" as const,
        title: `Lesson ${m + 1}.${l + 1}: Mechanisms and Clinical Correlation of Transport Pathway ${l + 1}`,
        children: [],
      })),
    })),
  };
}

function buildLegacySyllabusPayload(moduleCount: number, lessonsPerModule: number) {
  return {
    overview:
      "A rigorous, clinically integrated renal physiology course covering glomerular filtration, tubular transport, acid-base regulation, and pathophysiology for Step 1 preparation.",
    nodes: Array.from({ length: moduleCount }, (_, m) => ({
      kind: "module" as const,
      title: `Module ${m + 1}: Renal Physiology Core Unit ${m + 1}`,
      summary: `A major unit covering renal physiology core unit ${m + 1} with clinical and Step 1 integration across nephron segments.`,
      learningObjectives: [
        `Build a structured mechanistic model of renal physiology core unit ${m + 1}`,
        `Connect nephron transport dynamics to clinical lab abnormalities and diuretic pharmacology`,
        `Analyze Step 1 vignettes using quantitative clearance and acid-base reasoning`,
      ],
      estimatedMinutes: 120,
      difficulty: m < 2 ? "beginner" : m < 4 ? "intermediate" : "advanced",
      children: Array.from({ length: lessonsPerModule }, (_, l) => ({
        kind: "lesson" as const,
        title: `Lesson ${m + 1}.${l + 1}: Mechanisms and Clinical Correlation of Transport Pathway ${l + 1}`,
        summary: `A focused lesson on transport pathway ${l + 1} detailing cellular transporters, hormonal control, and high-yield clinical disorders.`,
        learningObjectives: [
          `Explain the primary cellular transport mechanism for pathway ${l + 1}`,
          `Recognize high-yield Step 1 clinical presentations and lab patterns`,
          `Predict physiological compensations and pharmacologic interventions`,
        ],
        estimatedMinutes: 25 + l * 5,
        difficulty: m < 2 ? "beginner" : m < 4 ? "intermediate" : "advanced",
        children: [],
      })),
    })),
  };
}

function buildFlatBranchExpandPayload(lessonCount: number) {
  return {
    nodes: Array.from({ length: lessonCount }, (_, l) => ({
      kind: "lesson" as const,
      title: `Lesson 1.${l + 1}: Mechanisms and Clinical Correlation of Transport Pathway ${l + 1}`,
      children: [],
    })),
  };
}

/**
 * Conservative ~4 chars/token estimate for JSON payloads (standard BPE approximation).
 */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

const TEST_AUTH_HEADERS = {
  "content-type": "application/json",
  authorization: "Bearer test-user-jwt",
};

async function withMockedAi<T>(
  aiPayload: unknown,
  fn: (capturedBodies: any[]) => Promise<T>,
): Promise<T> {
  const prevApiKey = process.env.AI_API_KEY;
  const prevSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevSupabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const prevSupabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const origFetch = globalThis.fetch;

  resetRateLimits();
  process.env.AI_API_KEY = "test-api-key";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  const capturedBodies: any[] = [];
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : String(input?.url || "");
    if (url.includes("/auth/v1/user")) {
      return new Response(
        JSON.stringify({ id: "00000000-0000-0000-0000-000000000001", email: "learner@example.com" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/rest/v1/courses")) {
      return new Response(JSON.stringify([]), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }
    if (init?.body && typeof init.body === "string") {
      capturedBodies.push(JSON.parse(init.body));
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(aiPayload) } }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    return await fn(capturedBodies);
  } finally {
    globalThis.fetch = origFetch;
    if (prevApiKey === undefined) delete process.env.AI_API_KEY;
    else process.env.AI_API_KEY = prevApiKey;
    if (prevSupabaseUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevSupabaseUrl;
    if (prevSupabaseAnonKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevSupabaseAnonKey;
    if (prevSupabaseServiceKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevSupabaseServiceKey;
  }
}

test("systemPrompt and user prompts omit the four unused node fields for full generation and branch expansion", async () => {
  const slimMock = buildSlimSyllabusPayload(7, 5);

  await withMockedAi(slimMock, async (capturedBodies) => {
    const fullRes = await POST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          topic: "Renal Physiology",
          audience: "second-year medical student",
          depth: 2,
          format: "course",
        }),
      }),
    );
    assert.equal(fullRes.status, 200);

    const expandRes = await POST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          topic: "Renal Physiology",
          audience: "second-year medical student",
          depth: 2,
          format: "course",
          parentPath: ["Module 1: Glomerular Filtration"],
        }),
      }),
    );
    assert.equal(expandRes.status, 200);
    const expanded = await expandRes.json();
    assert.ok(expanded.course.nodes.length > 0);
    assert.ok(expanded.course.nodes.length <= 7);
    for (const node of expanded.course.nodes) {
      assert.equal(node.kind, "lesson");
    }

    assert.equal(capturedBodies.length, 2);

    const [fullBody, expandBody] = capturedBodies;

    const fullSystemMsg = fullBody.messages.find((m: any) => m.role === "system")?.content as string;
    const fullUserMsg = fullBody.messages.find((m: any) => m.role === "user")?.content as string;
    assert.ok(fullSystemMsg.includes('"overview"'), "full systemPrompt must keep overview");
    assert.ok(fullSystemMsg.includes('"kind"'), "full systemPrompt must keep kind");
    assert.ok(fullSystemMsg.includes('"title"'), "full systemPrompt must keep title");
    assert.ok(fullSystemMsg.includes('"children"'), "full systemPrompt must keep children");
    assert.equal(fullBody.max_tokens, 8192, "full generation must keep default max_tokens cap");

    const expandSystemMsg = expandBody.messages.find((m: any) => m.role === "system")?.content as string;
    const expandUserMsg = expandBody.messages.find((m: any) => m.role === "user")?.content as string;
    assert.ok(expandSystemMsg.includes('"nodes"'), "branchExpandSystemPrompt must keep nodes");
    assert.ok(expandSystemMsg.includes('"kind"'), "branchExpandSystemPrompt must keep kind");
    assert.ok(expandSystemMsg.includes('"lesson"'), "branchExpandSystemPrompt must specify lesson kind");
    assert.ok(expandSystemMsg.includes('"title"'), "branchExpandSystemPrompt must keep title");
    assert.ok(expandSystemMsg.includes('"children"'), "branchExpandSystemPrompt must keep children");
    assert.equal(
      /overview/i.test(expandSystemMsg),
      false,
      "branchExpandSystemPrompt must omit overview",
    );
    assert.equal(
      /module/i.test(expandSystemMsg),
      false,
      "branchExpandSystemPrompt must omit module rules",
    );
    assert.equal(
      /Depth\s*[123]/i.test(expandSystemMsg),
      false,
      "branchExpandSystemPrompt must omit depth-based module-count rules",
    );
    assert.equal(
      /overview/i.test(expandUserMsg),
      false,
      `branch expansion user prompt must omit overview: "${expandUserMsg}"`,
    );
    assert.ok(
      typeof expandBody.max_tokens === "number" && expandBody.max_tokens <= 1024,
      `branch expansion must cap max_tokens <= 1024, got ${expandBody.max_tokens}`,
    );

    for (const [label, systemMsg, userMsg] of [
      ["full generation", fullSystemMsg, fullUserMsg],
      ["branch expansion", expandSystemMsg, expandUserMsg],
    ] as const) {
      for (const field of UNUSED_FIELDS) {
        assert.equal(
          systemMsg.includes(field),
          false,
          `Regression (${label}): systemPrompt reintroduced unused field "${field}"`,
        );
      }

      assert.equal(
        /summar/i.test(userMsg),
        false,
        `Regression (${label}): user prompt still mentions summaries: "${userMsg}"`,
      );
    }
  });
});

test("callAiJson respects optional maxTokens cap and AI_MAX_TOKENS lower bound", async () => {
  const prevAiMaxTokens = process.env.AI_MAX_TOKENS;

  try {
    delete process.env.AI_MAX_TOKENS;
    await withMockedAi({ nodes: [] }, async (capturedBodies) => {
      await callAiJson("prompt", "system");
      await callAiJson("prompt", "system", undefined, { maxTokens: 1024 });
      await callAiJson("prompt", "system", undefined, { maxTokens: 16384 });
      await callAiJson("prompt", "system", undefined, { maxTokens: 0 });
      await callAiJson("prompt", "system", undefined, { maxTokens: -100 });
      await callAiJson("prompt", "system", undefined, { maxTokens: Number.NaN });
      await callAiJson("prompt", "system", undefined, { maxTokens: Number.POSITIVE_INFINITY });

      assert.deepEqual(
        capturedBodies.map((b) => b.max_tokens),
        [8192, 1024, 8192, 8192, 8192, 8192, 8192],
      );
    });

    process.env.AI_MAX_TOKENS = "512";
    await withMockedAi({ nodes: [] }, async (capturedBodies) => {
      await callAiJson("prompt", "system", undefined, { maxTokens: 1024 });
      assert.equal(capturedBodies[0].max_tokens, 512);
    });
  } finally {
    if (prevAiMaxTokens === undefined) delete process.env.AI_MAX_TOKENS;
    else process.env.AI_MAX_TOKENS = prevAiMaxTokens;
  }
});

test("attachIds via POST /api/generate omits unused fields on slim AI output", async () => {
  const slimMock = buildSlimSyllabusPayload(7, 5);

  await withMockedAi(slimMock, async () => {
    const res = await POST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          topic: "Renal Physiology",
          audience: "medical student",
          depth: 2,
          format: "course",
        }),
      }),
    );

    assert.equal(res.status, 200);
    const { course } = await res.json();
    assert.equal(course.nodes.length, 7);

    const allNodes = collectNodes(course.nodes);
    assert.equal(allNodes.length, 42);
    for (const node of allNodes) {
      assertSlimNode(node);
    }
  });
});

test("attachIds preserves optional legacy fields when legacy inputs provide them", async () => {
  const legacyMock = buildLegacySyllabusPayload(7, 5);

  await withMockedAi(legacyMock, async () => {
    const res = await POST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          topic: "Renal Physiology",
          audience: "medical student",
          depth: 2,
          format: "course",
        }),
      }),
    );

    assert.equal(res.status, 200);
    const { course } = await res.json();
    const firstModule: CourseNode = course.nodes[0];
    const firstLesson: CourseNode = firstModule.children[0];

    assert.equal(typeof firstModule.summary, "string");
    assert.ok(Array.isArray(firstModule.learningObjectives) && firstModule.learningObjectives.length > 0);
    assert.equal(firstModule.estimatedMinutes, 120);
    assert.equal(firstModule.difficulty, "beginner");

    assert.equal(typeof firstLesson.summary, "string");
    assert.ok(Array.isArray(firstLesson.learningObjectives) && firstLesson.learningObjectives.length > 0);
    assert.equal(firstLesson.estimatedMinutes, 25);
    assert.equal(firstLesson.difficulty, "beginner");
  });
});

test("fallbackCourse follows requested depth and keeps topic-specific lesson titles", () => {
  const compact = fallbackCourse("Immunology", "Step 1 student", 1, "course");
  const standard = fallbackCourse("Immunology", "Step 1 student", 2, "course");
  const expanded = fallbackCourse("Immunology", "Step 1 student", 4, "course");

  assert.equal(compact.nodes.length, 5);
  assert.equal(compact.nodes[0].children.length, 4);
  assert.equal(standard.nodes.length, 7);
  assert.equal(standard.nodes[0].children.length, 5);
  assert.equal(expanded.nodes.length, 8);
  assert.equal(expanded.nodes[0].children.length, 6);
  assert.equal(standard.nodes[0].children[0].title.startsWith("Immunology:"), true);
  assert.notEqual(standard.nodes[0].children[0].title, standard.nodes[0].children[1].title);
});

test("branch expansion returns lesson nodes instead of whole fallback modules", async () => {
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  const prevGoogleKey = process.env.GOOGLE_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;

  try {
    await withMockedAi(null, async () => {
      delete process.env.AI_API_KEY;
      const res = await POST(
        new Request("http://localhost/api/generate", {
          method: "POST",
          headers: TEST_AUTH_HEADERS,
          body: JSON.stringify({
            topic: "Renal Physiology",
            audience: "medical student",
            depth: 2,
            format: "course",
            parentPath: ["Module 1: Glomerular Filtration"],
          }),
        }),
      );
      assert.equal(res.status, 200);
      const { course } = await res.json();
      assert.equal(course.nodes.length, 5);
      for (const node of course.nodes) {
        assert.equal(node.kind, "lesson");
        assert.equal(node.children.length, 0);
        assertSlimNode(node);
      }
    });
  } finally {
    if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiKey;
    if (prevGoogleKey === undefined) delete process.env.GOOGLE_API_KEY;
    else process.env.GOOGLE_API_KEY = prevGoogleKey;
  }
});

test("fallbackCourse and sparse-course padding emit slim nodes without unused fields", async () => {
  const fallback = fallbackCourse("Immunology", "Step 1 student", 2, "course");
  for (const node of collectNodes(fallback.nodes)) {
    assertSlimNode(node);
  }

  // Trigger fillSparseCourse via POST with a sparse AI response (only 1 module, 1 lesson)
  const sparseMock = buildSlimSyllabusPayload(1, 1);
  await withMockedAi(sparseMock, async () => {
    const res = await POST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          topic: "Immunology",
          audience: "Step 1 student",
          depth: 2,
          format: "course",
        }),
      }),
    );
    assert.equal(res.status, 200);
    const { course } = await res.json();
    assert.equal(course.nodes.length, 7);
    assert.equal(collectNodes(course.nodes).length, 42);
    for (const node of collectNodes(course.nodes)) {
      assertSlimNode(node);
    }
  });
});

test("benchmark: slim syllabus reduces JSON bytes and tokens by >=70% and stays well under the AI_MAX_TOKENS default", () => {
  const aiSource = fs.readFileSync(path.resolve(import.meta.dirname, "../lib/ai.ts"), "utf8");
  assert.ok(
    aiSource.includes("AI_MAX_TOKENS || 8192"),
    "AI_MAX_TOKENS default cap must remain 8192 in lib/ai.ts",
  );

  const AI_MAX_TOKENS = 8192;
  const depths = [
    { label: "depth 1 (5x4)", modules: 5, lessons: 4 },
    { label: "depth 2 (7x5)", modules: 7, lessons: 5 },
    { label: "depth 3+ (8x6)", modules: 8, lessons: 6 },
  ];

  for (const { label, modules, lessons } of depths) {
    const legacyJson = JSON.stringify(buildLegacySyllabusPayload(modules, lessons));
    const slimJson = JSON.stringify(buildSlimSyllabusPayload(modules, lessons));

    const legacyBytes = Buffer.byteLength(legacyJson, "utf8");
    const slimBytes = Buffer.byteLength(slimJson, "utf8");
    const legacyTokens = estimateTokens(legacyJson);
    const slimTokens = estimateTokens(slimJson);
    const byteReductionPct = ((legacyBytes - slimBytes) / legacyBytes) * 100;
    const tokenReductionPct = ((legacyTokens - slimTokens) / legacyTokens) * 100;

    console.log(
      `[benchmark ${label}] legacy: ${legacyBytes}B (~${legacyTokens} tok) -> slim: ${slimBytes}B (~${slimTokens} tok) | reduction: ${byteReductionPct.toFixed(1)}% bytes / ${tokenReductionPct.toFixed(1)}% tokens`,
    );

    assert.ok(
      tokenReductionPct >= 70,
      `Expected >=70% token reduction at ${label}, got ${tokenReductionPct.toFixed(1)}%`,
    );
    assert.ok(
      slimTokens < AI_MAX_TOKENS * 0.5,
      `Expected slim payload at ${label} (${slimTokens} tokens) to stay well under ${AI_MAX_TOKENS} tokens`,
    );
  }
});

test("benchmark: flat 7-lesson branch-expansion payload drastically reduces tokens vs full-syllabus payloads and fits within 1024-token cap", () => {
  const BRANCH_EXPAND_MAX_TOKENS = 1024;
  const flatJson = JSON.stringify(buildFlatBranchExpandPayload(7));
  const flatBytes = Buffer.byteLength(flatJson, "utf8");
  const flatTokens = estimateTokens(flatJson);

  assert.ok(
    flatTokens < BRANCH_EXPAND_MAX_TOKENS * 0.3,
    `Expected flat 7-lesson payload (${flatTokens} tokens) to leave ample headroom under ${BRANCH_EXPAND_MAX_TOKENS} tokens`,
  );

  const fullPayloads = [
    { label: "depth 1 (5x4)", modules: 5, lessons: 4, minReductionPct: 65 },
    { label: "depth 2 (7x5)", modules: 7, lessons: 5, minReductionPct: 80 },
    { label: "depth 3+ (8x6)", modules: 8, lessons: 6, minReductionPct: 85 },
  ];

  for (const { label, modules, lessons, minReductionPct } of fullPayloads) {
    const fullJson = JSON.stringify(buildSlimSyllabusPayload(modules, lessons));
    const fullBytes = Buffer.byteLength(fullJson, "utf8");
    const fullTokens = estimateTokens(fullJson);
    const byteReductionPct = ((fullBytes - flatBytes) / fullBytes) * 100;
    const tokenReductionPct = ((fullTokens - flatTokens) / fullTokens) * 100;

    console.log(
      `[benchmark branch-expand vs ${label}] full: ${fullBytes}B (~${fullTokens} tok) -> flat 7-lesson: ${flatBytes}B (~${flatTokens} tok) | reduction: ${byteReductionPct.toFixed(1)}% bytes / ${tokenReductionPct.toFixed(1)}% tokens`,
    );

    assert.ok(
      tokenReductionPct >= minReductionPct,
      `Expected >=${minReductionPct}% token reduction vs ${label}, got ${tokenReductionPct.toFixed(1)}%`,
    );
  }
});

test("supabase/schema.sql enforces NOT NULL user_id and strict owner-only RLS policies", () => {
  const schemaPath = path.resolve(import.meta.dirname, "../supabase/schema.sql");
  const schemaSql = fs.readFileSync(schemaPath, "utf8");

  assert.match(
    schemaSql,
    /user_id\s+uuid\s+not\s+null\s+references\s+auth\.users\(id\)\s+on\s+delete\s+cascade/i,
    "schema.sql must define user_id as NOT NULL referencing auth.users(id)",
  );
  assert.equal(
    /user_id\s+is\s+null/i.test(schemaSql),
    false,
    "schema.sql must not contain any 'user_id is null' clause",
  );
  assert.match(
    schemaSql,
    /create\s+policy\s+"Users can read their own courses"[\s\S]*?for\s+select[\s\S]*?using\s*\(\s*auth\.uid\(\)\s+is\s+not\s+null\s+and\s+auth\.uid\(\)\s*=\s*user_id\s*\)/i,
    "SELECT RLS policy must enforce auth.uid() is not null and auth.uid() = user_id",
  );
  assert.match(
    schemaSql,
    /create\s+policy\s+"Users can insert their own courses"[\s\S]*?for\s+insert[\s\S]*?with\s+check\s*\(\s*auth\.uid\(\)\s+is\s+not\s+null\s+and\s+auth\.uid\(\)\s*=\s*user_id\s*\)/i,
    "INSERT RLS policy must enforce auth.uid() is not null and auth.uid() = user_id",
  );

  const migrationPath = path.resolve(
    import.meta.dirname,
    "../supabase/migrations/001_enforce_user_ownership_rls.sql",
  );
  assert.ok(fs.existsSync(migrationPath), "Migration file for legacy null-user rows must exist");
  const migrationSql = fs.readFileSync(migrationPath, "utf8");
  assert.match(migrationSql, /orphaned_courses_archive/i);
  assert.match(migrationSql, /alter\s+column\s+user_id\s+set\s+not\s+null/i);
});

async function withMockedSupabaseEnv<T>(
  handler: (url: string, init?: RequestInit) => Promise<Response>,
  fn: () => Promise<T>,
): Promise<T> {
  const prevApiKey = process.env.AI_API_KEY;
  const prevSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const prevServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const origFetch = globalThis.fetch;

  delete process.env.AI_API_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-secret";

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return handler(url, init);
  }) as typeof fetch;

  try {
    return await fn();
  } finally {
    globalThis.fetch = origFetch;
    if (prevApiKey === undefined) delete process.env.AI_API_KEY;
    else process.env.AI_API_KEY = prevApiKey;
    if (prevSupabaseUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevSupabaseUrl;
    if (prevAnonKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevAnonKey;
    if (prevServiceKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevServiceKey;
  }
}

test("POST /api/generate returns 401 and emits no Supabase insert when unauthenticated", async () => {
  const outboundCalls: string[] = [];

  await withMockedSupabaseEnv(
    async (url) => {
      outboundCalls.push(url);
      return new Response("{}", { status: 200 });
    },
    async () => {
      const res = await POST(
        new Request("http://localhost/api/generate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            topic: "MARKER_TOPIC_RLS_CHECK",
            audience: "MARKER_AUDIENCE",
            depth: 1,
            format: "course",
          }),
        }),
      );

      assert.equal(res.status, 401);
      assert.equal(outboundCalls.length, 0, "Unauthenticated request must not call Supabase");
    },
  );
});

test("POST /api/generate returns 401 and emits no insert when session token is invalid", async () => {
  const courseInserts: string[] = [];

  await withMockedSupabaseEnv(
    async (url) => {
      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ message: "Invalid JWT" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/rest/v1/courses")) {
        courseInserts.push(url);
      }
      return new Response("{}", { status: 200 });
    },
    async () => {
      const res = await POST(
        new Request("http://localhost/api/generate", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer invalid-token",
          },
          body: JSON.stringify({
            topic: "Renal Physiology",
            audience: "medical student",
            depth: 1,
            format: "course",
          }),
        }),
      );

      assert.equal(res.status, 401);
      assert.equal(courseInserts.length, 0, "Invalid token must not insert into public.courses");
    },
  );
});

test("POST /api/generate verifies session, ignores client user_id, and inserts with user-scoped client", async () => {
  const verifiedUserId = "11111111-2222-3333-4444-555555555555";
  const spoofedUserId = "99999999-9999-9999-9999-999999999999";
  const capturedInserts: Array<{ headers: Headers; body: any }> = [];

  await withMockedSupabaseEnv(
    async (url, init) => {
      const headers = new Headers(init?.headers);
      if (url.includes("/auth/v1/user")) {
        assert.equal(headers.get("authorization"), "Bearer valid-user-jwt");
        assert.equal(headers.get("apikey"), "test-anon-key");
        return new Response(
          JSON.stringify({
            id: verifiedUserId,
            aud: "authenticated",
            role: "authenticated",
            email: "learner@example.com",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.includes("/rest/v1/courses")) {
        const body = init?.body && typeof init.body === "string" ? JSON.parse(init.body) : null;
        capturedInserts.push({ headers, body });
        return new Response(JSON.stringify(body), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }

      return new Response("{}", { status: 404 });
    },
    async () => {
      const res = await POST(
        new Request("http://localhost/api/generate", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer valid-user-jwt",
          },
          body: JSON.stringify({
            topic: "Cardiovascular Physiology",
            audience: "medical student",
            depth: 1,
            format: "course",
            user_id: spoofedUserId,
          }),
        }),
      );

      assert.equal(res.status, 200);
      assert.equal(capturedInserts.length, 1, "Expected exactly one insert into public.courses");

      const insert = capturedInserts[0];
      assert.equal(
        insert.headers.get("authorization"),
        "Bearer valid-user-jwt",
        "Insert must use caller's user-scoped Bearer token",
      );
      assert.equal(
        insert.headers.get("apikey"),
        "test-anon-key",
        "Insert must use anon key, not service role key",
      );
      assert.notEqual(
        insert.headers.get("authorization"),
        "Bearer test-service-role-secret",
        "Insert must never use SUPABASE_SERVICE_ROLE_KEY",
      );

      const insertedRow = Array.isArray(insert.body) ? insert.body[0] : insert.body;
      assert.equal(
        insertedRow.user_id,
        verifiedUserId,
        "Inserted row user_id must match verified auth.uid()",
      );
      assert.notEqual(
        insertedRow.user_id,
        spoofedUserId,
        "Client-supplied user_id must be ignored",
      );
    },
  );
});
