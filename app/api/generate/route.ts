import { NextResponse } from "next/server";
import { z } from "zod";
import { callAiJson, getAiApiKey } from "@/lib/ai";
import { fallbackCourse, fallbackExpandLessons, makeId } from "@/lib/course";
import {
  extractAccessToken,
  getSupabaseUserClient,
  isSupabaseConfigured,
} from "@/lib/supabase";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Course, CourseNode } from "@/lib/types";

const requestSchema = z.object({
  topic: z.string().min(2).max(180),
  audience: z.string().max(180).default("curious beginner"),
  depth: z.coerce.number().int().min(1).max(5).default(2),
  format: z.enum(["course", "roadmap", "mindmap"]).default("course"),
  parentPath: z.array(z.string()).default([]),
});

const systemPrompt = `You generate rigorous, roadmap.sh-style course syllabi. Return ONLY valid JSON with this exact shape:
{
  "overview": "string",
  "nodes": [{
    "kind": "module",
    "title": "Module 1: string",
    "children": [{
      "kind": "lesson",
      "title": "string",
      "children": []
    }]
  }]
}
Rules:
- Depth 1: EXACTLY 5 modules, EXACTLY 4 lessons each.
- Depth 2: EXACTLY 7 modules, EXACTLY 5 lessons each, 35 total lessons.
- Depth 3+: EXACTLY 8 modules, EXACTLY 6 lessons each, 48 total lessons.
- Each lesson must be a concrete teachable lesson, not a vague category.
- For medical/life-science audiences, use appropriate professional vocabulary and exam/clinical/research relevance.
- Include practical/case/data-analysis lessons where useful.
- Avoid fluff. Make it look like a serious course syllabus.`;

const branchExpandSystemPrompt = `You generate focused follow-up lessons for a course branch. Return ONLY valid JSON with this exact shape:
{
  "nodes": [{
    "kind": "lesson",
    "title": "string",
    "children": []
  }]
}
Rules:
- Generate 5 to 7 concrete teachable lessons for the requested branch.
- Every item in "nodes" must be a flat lesson with "kind": "lesson", a specific "title", and "children": [].
- For medical/life-science audiences, use appropriate professional vocabulary and exam/clinical/research relevance.
- Include practical/case/data-analysis lessons where useful.
- Avoid fluff. Make each lesson distinct and directly actionable.`;

function lessonCount(course: Course) {
  return course.nodes.reduce((sum, module) => sum + module.children.length, 0);
}

function fillSparseCourse(course: Course): Course {
  const targetModules = course.depth >= 3 ? 8 : course.depth >= 2 ? 7 : 5;
  const targetLessonsPerModule = course.depth >= 3 ? 6 : course.depth >= 2 ? 5 : 4;
  const fallback = fallbackCourse(course.topic, course.audience, course.depth, course.format);
  const nodes = [...course.nodes];

  while (nodes.length < targetModules) {
    const fallbackModule = fallback.nodes[nodes.length % fallback.nodes.length];
    nodes.push({ ...fallbackModule, id: makeId("module") });
  }

  const filled = nodes.slice(0, targetModules).map((module, moduleIndex) => {
    const children = [...module.children];
    const fallbackChildren = fallback.nodes[moduleIndex % fallback.nodes.length].children;
    while (children.length < targetLessonsPerModule) {
      const fallbackLesson = fallbackChildren[children.length % fallbackChildren.length];
      children.push({ ...fallbackLesson, id: makeId("lesson") });
    }
    return { ...module, children: children.slice(0, targetLessonsPerModule) };
  });

  return { ...course, nodes: filled };
}

function attachIds(course: Omit<Course, "id" | "createdAt">): Course {
  const withIds = (nodes: any[], fallbackKind: "module" | "lesson" = "module"): CourseNode[] =>
    nodes.map((node) => {
      const kind: "module" | "lesson" =
        node.kind === "lesson" || fallbackKind === "lesson" ? "lesson" : "module";
      const result: CourseNode = {
        id: makeId(kind),
        kind,
        title: String(node.title || "Untitled topic"),
        children: Array.isArray(node.children) ? withIds(node.children, "lesson") : [],
      };

      if (typeof node.summary === "string" && node.summary.trim().length > 0) {
        result.summary = node.summary;
      }
      if (Array.isArray(node.learningObjectives) && node.learningObjectives.length > 0) {
        result.learningObjectives = node.learningObjectives.map(String).slice(0, 6);
      }
      if (typeof node.estimatedMinutes === "number" && Number.isFinite(node.estimatedMinutes)) {
        result.estimatedMinutes = node.estimatedMinutes;
      }
      if (
        node.difficulty === "beginner"
        || node.difficulty === "intermediate"
        || node.difficulty === "advanced"
      ) {
        result.difficulty = node.difficulty;
      }

      return result;
    });

  return {
    id: makeId("course"),
    createdAt: new Date().toISOString(),
    ...course,
    nodes: withIds(course.nodes),
  };
}

function attachLessonIds(nodes: any[]): CourseNode[] {
  return nodes.slice(0, 7).map((node) => ({
    id: makeId("lesson"),
    kind: "lesson" as const,
    title: String(node?.title || "Untitled lesson"),
    children: [],
  }));
}

function expandLessonsFromGenerated(generated: any): CourseNode[] {
  const nodes = Array.isArray(generated?.nodes) ? generated.nodes : [];
  const lessons: any[] = [];
  for (const node of nodes) {
    if (node?.kind === "lesson" || !Array.isArray(node?.children) || node.children.length === 0) {
      lessons.push(node);
      continue;
    }
    lessons.push(...node.children);
  }
  return attachLessonIds(lessons.filter((node) => String(node?.title || "").trim()));
}

export async function POST(req: Request) {
  let supabase: SupabaseClient | null = null;
  let verifiedUserId: string | null = null;

  if (isSupabaseConfigured()) {
    const accessToken = extractAccessToken(req);
    if (!accessToken) {
      return NextResponse.json(
        { error: "Authentication required. Please sign in to generate and save courses." },
        { status: 401 },
      );
    }

    supabase = getSupabaseUserClient(accessToken);
    if (!supabase) {
      return NextResponse.json(
        { error: "Supabase authentication is not properly configured." },
        { status: 503 },
      );
    }

    const { data: authData, error: authError } = await supabase.auth.getUser(accessToken);
    if (authError || !authData.user?.id) {
      return NextResponse.json(
        { error: "Invalid or expired session. Please sign in again." },
        { status: 401 },
      );
    }

    verifiedUserId = authData.user.id;
  }

  const parsed = requestSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid generate request" }, { status: 400 });
  }

  const { topic, audience, depth, format, parentPath } = parsed.data;

  if (parentPath.length) {
    const moduleTitle = parentPath[parentPath.length - 1] || topic;
    if (!getAiApiKey()) {
      return NextResponse.json({ course: { nodes: fallbackExpandLessons(topic, moduleTitle) } });
    }

    const prompt = `Expand this branch of a course on "${topic}" for ${audience}: ${parentPath.join(" > ")}. Generate 5-7 concrete child lessons. Return JSON with nodes only. Each node should be a lesson with kind "lesson", a title, and empty children.`;
    const { generated, fatal } = await callAiJson(prompt, branchExpandSystemPrompt, undefined, { maxTokens: 1024 });

    if (fatal) {
      return NextResponse.json({ error: fatal }, { status: 502 });
    }

    const lessons = generated ? expandLessonsFromGenerated(generated) : [];
    if (!lessons.length) {
      return NextResponse.json({
        course: { nodes: fallbackExpandLessons(topic, moduleTitle) },
        warning: "Could not expand this module, so fallback lessons were added.",
      });
    }

    return NextResponse.json({ course: { nodes: lessons } });
  }

  let course: Course;

  if (!getAiApiKey()) {
    course = fallbackCourse(topic, audience, depth, format);
  } else {
    const prompt = `Create a ${format} syllabus for "${topic}" for ${audience}. Requested depth: ${depth}. If depth is 2, you MUST produce exactly 7 modules with exactly 5 lessons in each module.`;

    const { generated, fatal } = await callAiJson(prompt, systemPrompt);

    if (fatal) {
      return NextResponse.json({ error: fatal }, { status: 502 });
    }

    if (!generated) {
      course = fallbackCourse(topic, audience, depth, format);
      return NextResponse.json({
        course,
        warning: "All configured AI models failed, so a fallback course was generated.",
      });
    }

    course = attachIds({
      topic,
      audience,
      depth,
      format,
      overview: generated.overview || `A generated learning path for ${topic}.`,
      nodes: Array.isArray(generated.nodes) ? generated.nodes : [],
    });

    if (lessonCount(course) < (depth >= 2 ? 30 : 16)) {
      course = fillSparseCourse(course);
      course.overview = `${course.overview} Additional modules and lessons were added to reach the requested course depth.`;
    }
  }

  if (supabase && verifiedUserId) {
    const { error: insertError } = await supabase.from("courses").insert({
      id: course.id,
      user_id: verifiedUserId,
      topic: course.topic,
      audience: course.audience,
      depth: course.depth,
      format: course.format,
      overview: course.overview,
      content: course,
    });

    if (insertError) {
      return NextResponse.json(
        { error: "Failed to save course for the authenticated user." },
        { status: 500 },
      );
    }
  }

  return NextResponse.json({ course });
}
