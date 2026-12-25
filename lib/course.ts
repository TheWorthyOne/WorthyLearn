import type { Course, CourseNode } from "./types";

const fallbackModuleStems = [
  "Foundational Concepts and Vocabulary",
  "Structures, Systems, and Mechanisms",
  "Core Processes and Regulation",
  "Applied Analysis and Case Reasoning",
  "Advanced Integration and Edge Cases",
  "Projects, Practice, and Mastery",
  "Exam Review and Mixed Practice",
  "Capstone Synthesis",
];

const fallbackLessonStems = [
  "Key terminology and conceptual map",
  "Primary mechanisms and causal relationships",
  "Important examples and representative cases",
  "Common misconceptions and failure modes",
  "Applied practice: guided analysis",
  "Mixed review and synthesis",
];

export function courseShape(depth: number) {
  if (depth >= 3) return { modules: 8, lessons: 6 };
  if (depth >= 2) return { modules: 7, lessons: 5 };
  return { modules: 5, lessons: 4 };
}

export function makeId(prefix = "node") {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export function fallbackCourse(topic: string, audience: string, depth: number, format: Course["format"]): Course {
  const { modules, lessons } = courseShape(depth);
  return {
    id: makeId("course"),
    topic,
    audience,
    depth,
    format,
    createdAt: new Date().toISOString(),
    overview: `A generated learning path for ${topic}, tuned for ${audience || "self-guided learners"}.`,
    nodes: Array.from({ length: modules }, (_, moduleIndex) => {
      const stem = fallbackModuleStems[moduleIndex % fallbackModuleStems.length];
      return {
        id: makeId("module"),
        kind: "module" as const,
        title: `Module ${moduleIndex + 1}: ${stem}`,
        children: Array.from({ length: lessons }, (_, lessonIndex) => ({
          id: makeId("lesson"),
          kind: "lesson" as const,
          title: `${topic}: ${fallbackLessonStems[lessonIndex % fallbackLessonStems.length]}`,
          children: [],
        })),
      };
    }),
  };
}

export function fallbackExpandLessons(topic: string, moduleTitle: string, count = 5): CourseNode[] {
  const cleanModule = moduleTitle.replace(/^Module\s+\d+\s*:\s*/i, "") || topic;
  return Array.from({ length: count }, (_, index) => ({
    id: makeId("lesson"),
    kind: "lesson" as const,
    title: `${cleanModule}: follow-up ${index + 1} for ${topic}`,
    children: [],
  }));
}

export function flattenNodes(nodes: CourseNode[], depth = 0, parentId?: string): Array<CourseNode & { depth: number; parentId?: string }> {
  return nodes.flatMap((node) => [
    { ...node, depth, parentId },
    ...flattenNodes(node.children, depth + 1, node.id),
  ]);
}
