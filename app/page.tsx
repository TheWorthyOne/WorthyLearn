"use client";

import { FormEvent, KeyboardEvent, forwardRef, useEffect, useRef, useState } from "react";
import { Course, CourseNode, LessonContent } from "@/lib/types";
import { CourseTree } from "@/components/CourseTree";
import { MindMap } from "@/components/MindMap";

type View = "course" | "mindmap";

type SelectedLesson = {
  module: CourseNode;
  lesson: CourseNode;
  lessonNumber: string;
  content?: LessonContent;
};

export default function Home() {
  const [topic, setTopic] = useState("");
  const [audience, setAudience] = useState("second-year medical student preparing for Step 1");
  const [depth, setDepth] = useState(2);
  const [course, setCourse] = useState<Course | null>(null);
  const [view, setView] = useState<View>("course");
  const [selectedLesson, setSelectedLesson] = useState<SelectedLesson | null>(null);
  const [loading, setLoading] = useState(false);
  const [lessonLoading, setLessonLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lessonReaderRef = useRef<HTMLElement>(null);
  const outlineTabRef = useRef<HTMLButtonElement>(null);
  const mapTabRef = useRef<HTMLButtonElement>(null);
  const lessonCacheRef = useRef<Map<string, LessonContent>>(new Map());
  const lessonAbortRef = useRef<AbortController | null>(null);
  const generateAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      lessonAbortRef.current?.abort();
      generateAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!selectedLesson) return;
    const readerEl = lessonReaderRef.current;
    if (!readerEl) return;
    readerEl.scrollIntoView({ behavior: "smooth", block: "start" });
    readerEl.focus({ preventScroll: true });
  }, [selectedLesson]);

  function handleTabKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const nextView: View = view === "course" ? "mindmap" : "course";
      setView(nextView);
      if (nextView === "course") {
        outlineTabRef.current?.focus();
      } else {
        mapTabRef.current?.focus();
      }
    } else if (e.key === "Home") {
      e.preventDefault();
      setView("course");
      outlineTabRef.current?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      setView("mindmap");
      mapTabRef.current?.focus();
    }
  }

  function replaceBranch(current: Course, path: string[], newChildren: Course["nodes"]): Course {
    const visit = (nodes: Course["nodes"], remaining: string[]): Course["nodes"] => {
      const [target, ...rest] = remaining;
      return nodes.map((node) => {
        if (node.title !== target) return node;
        if (rest.length === 0) return { ...node, children: [...node.children, ...newChildren] };
        return { ...node, children: visit(node.children, rest) };
      });
    };

    return { ...current, nodes: visit(current.nodes, path) };
  }

  async function generate(e?: FormEvent, parentPath: string[] = []) {
    e?.preventDefault();
    if (!topic.trim()) return;
    if (generateAbortRef.current) return;

    lessonAbortRef.current?.abort();
    lessonAbortRef.current = null;
    setLessonLoading(false);

    const controller = new AbortController();
    generateAbortRef.current = controller;
    setLoading(true);
    setError(null);
    setSelectedLesson(null);
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({ topic, audience, depth, format: view, parentPath }),
      });
      const data = await res.json();
      if (controller.signal.aborted || generateAbortRef.current !== controller) return;
      if (!res.ok) throw new Error(data.error || "Generation failed");
      if (parentPath.length) {
        setCourse((prev) => (prev ? replaceBranch(prev, parentPath, data.course.nodes) : data.course));
      } else {
        lessonCacheRef.current.clear();
        setCourse(data.course);
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) return;
      if (generateAbortRef.current === controller) {
        setError(err instanceof Error ? err.message : "Something went wrong");
      }
    } finally {
      if (generateAbortRef.current === controller) {
        generateAbortRef.current = null;
        setLoading(false);
      }
    }
  }

  async function openLesson(module: CourseNode, lesson: CourseNode, lessonNumber: string) {
    if (!course) return;

    lessonAbortRef.current?.abort();
    lessonAbortRef.current = null;

    const cacheKey = JSON.stringify([course.id, module.title, lesson.title]);
    const cached = lessonCacheRef.current.get(cacheKey);
    if (cached) {
      setSelectedLesson({ module, lesson, lessonNumber, content: cached });
      setLessonLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();
    lessonAbortRef.current = controller;
    setSelectedLesson({ module, lesson, lessonNumber });
    setLessonLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/lesson", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          courseTitle: course.topic,
          audience: course.audience,
          moduleTitle: module.title,
          lessonTitle: lesson.title,
          lessonNumber,
        }),
      });
      const data = await res.json();
      if (controller.signal.aborted || lessonAbortRef.current !== controller) return;
      if (!res.ok) throw new Error(data.error || "Lesson generation failed");
      lessonCacheRef.current.set(cacheKey, data.lesson);
      setSelectedLesson({ module, lesson, lessonNumber, content: data.lesson });
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) return;
      if (lessonAbortRef.current === controller) {
        setError(err instanceof Error ? err.message : "Something went wrong");
      }
    } finally {
      if (lessonAbortRef.current === controller) {
        lessonAbortRef.current = null;
        setLessonLoading(false);
      }
    }
  }

  const statusMessage = loading
    ? "Generating course…"
    : lessonLoading
      ? "Generating full lesson…"
      : "";

  return (
    <main>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {statusMessage}
      </div>

      <section className="hero">
        <nav>
          <div className="brand">WorthyLearn</div>
          <a href="#build">Build a course</a>
        </nav>
        <div className="hero-grid">
          <div>
            <p className="eyebrow">AI generated syllabus + mindmap</p>
            <h1>Learn anything through a full course map.</h1>
            <p className="lede">
              Generate a full syllabus with modules, dozens of lessons, detailed lesson pages,
              and a clickable mindmap that opens each lesson.
            </p>
          </div>
          <form id="build" className="generator" onSubmit={generate}>
            <label>
              What can I help you learn?
              <textarea value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. advanced cell biology, renal physiology, immunology for Step 1" />
            </label>
            <label>
              Who is this for?
              <input value={audience} onChange={(e) => setAudience(e.target.value)} />
            </label>
            <label>
              Depth: {depth} <small>{depth === 2 ? "≈ 30-45 lessons" : depth > 2 ? "expanded course" : "compact course"}</small>
              <input type="range" min="1" max="5" value={depth} onChange={(e) => setDepth(Number(e.target.value))} />
            </label>
            <div className="format-row" role="group" aria-label="Course format">
              <button
                type="button"
                aria-pressed={view === "course"}
                className={view === "course" ? "active" : ""}
                onClick={() => setView("course")}
              >
                Course
              </button>
              <button
                type="button"
                aria-pressed={view === "mindmap"}
                className={view === "mindmap" ? "active" : ""}
                onClick={() => setView("mindmap")}
              >
                Mindmap
              </button>
            </div>
            <button className="primary" disabled={loading || !topic.trim()}>{loading ? "Generating…" : "Generate course"}</button>
            <div className="alert-region" role="alert" aria-live="assertive" aria-atomic="true">
              {error && <p className="error">{error}</p>}
            </div>
          </form>
        </div>
      </section>

      {course && (
        <section className="results">
          <div className="results-header">
            <div>
              <p className="eyebrow">Generated syllabus</p>
              <h2>{course.topic}</h2>
              <p>{course.overview}</p>
            </div>
            <div className="tabs" role="tablist" aria-label="Syllabus view">
              <button
                ref={outlineTabRef}
                id="tab-outline"
                type="button"
                role="tab"
                aria-selected={view === "course"}
                aria-controls="panel-outline"
                tabIndex={view === "course" ? 0 : -1}
                className={view === "course" ? "active" : ""}
                onClick={() => setView("course")}
                onKeyDown={handleTabKeyDown}
              >
                Outline
              </button>
              <button
                ref={mapTabRef}
                id="tab-map"
                type="button"
                role="tab"
                aria-selected={view === "mindmap"}
                aria-controls="panel-map"
                tabIndex={view === "mindmap" ? 0 : -1}
                className={view === "mindmap" ? "active" : ""}
                onClick={() => setView("mindmap")}
                onKeyDown={handleTabKeyDown}
              >
                Map
              </button>
            </div>
          </div>
          <div
            id={view === "course" ? "panel-outline" : "panel-map"}
            role="tabpanel"
            aria-labelledby={view === "course" ? "tab-outline" : "tab-map"}
          >
            {view === "course" ? (
              <CourseTree
                nodes={course.nodes}
                loading={loading}
                onExpand={(path) => generate(undefined, path)}
                onLessonSelect={openLesson}
              />
            ) : (
              <MindMap topic={course.topic} nodes={course.nodes} onLessonSelect={openLesson} />
            )}
          </div>
        </section>
      )}

      {selectedLesson && (
        <LessonReader ref={lessonReaderRef} id="lesson" selected={selectedLesson} loading={lessonLoading} />
      )}
    </main>
  );
}

const LessonReader = forwardRef<HTMLElement, { selected: SelectedLesson; loading: boolean; id: string }>(
  function LessonReader({ selected, loading, id }, ref) {
    const lesson = selected.content;
    return (
      <section ref={ref} id={id} tabIndex={-1} className="lesson-reader">
        <div className="lesson-meta">Lesson {selected.lessonNumber} of {selected.module.title.replace(/^Module\s+\d+\s*:\s*/i, "")}</div>
        <h2>{lesson?.title || selected.lesson.title}</h2>
        {loading && <p className="lede">Generating full lesson…</p>}
        {lesson && (
          <>
            <p className="lesson-intro">{lesson.introduction}</p>
            {lesson.diagram && <LessonDiagram diagram={lesson.diagram} />}
            {lesson.sections.map((section) => (
              <article key={section.heading} className="lesson-section">
                <h3>{section.heading}</h3>
                {section.body.split(/\n\n+/).map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
              </article>
            ))}
            <article className="lesson-section summary-box">
              <h3>Summary</h3>
              <p>{lesson.summary}</p>
            </article>
            {lesson.checks.length > 0 && (
              <article className="lesson-section">
                <h3>Test your knowledge</h3>
                <ol>{lesson.checks.map((check) => <li key={check}>{check}</li>)}</ol>
              </article>
            )}
          </>
        )}
      </section>
    );
  },
);

function LessonDiagram({ diagram }: { diagram: NonNullable<LessonContent["diagram"]> }) {
  return (
    <div className="lesson-diagram">
      <strong>{diagram.title}</strong>
      <div className="diagram-flow">
        {diagram.nodes.slice(0, 8).map((node, index) => (
          <span key={`${node}-${index}`}>{node}</span>
        ))}
      </div>
    </div>
  );
}
