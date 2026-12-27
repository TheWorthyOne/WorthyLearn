"use client";

import { FormEvent, KeyboardEvent, forwardRef, useEffect, useRef, useState } from "react";
import { Course, CourseNode, LessonContent } from "@/lib/types";
import { CourseTree } from "@/components/CourseTree";
import { MindMap } from "@/components/MindMap";

type View = "course" | "mindmap";
type Format = Course["format"];

type SelectedLesson = {
  module: CourseNode;
  lesson: CourseNode;
  lessonNumber: string;
  content?: LessonContent;
};

const COURSE_KEY = "worthylearn.course";
const LESSON_KEY = "worthylearn.lessons";

function readError(data: { error?: unknown }, fallback: string) {
  return typeof data.error === "string" && data.error.trim() ? data.error : fallback;
}

function loadCourse(): Course | null {
  try {
    const raw = localStorage.getItem(COURSE_KEY);
    return raw ? JSON.parse(raw) as Course : null;
  } catch {
    return null;
  }
}

function loadLessons(): Record<string, LessonContent> {
  try {
    const raw = localStorage.getItem(LESSON_KEY);
    return raw ? JSON.parse(raw) as Record<string, LessonContent> : {};
  } catch {
    return {};
  }
}

function lessonCacheId(courseId: string, lessonId: string) {
  return `${courseId}:${lessonId}`;
}

export default function Home() {
  const [topic, setTopic] = useState("");
  const [audience, setAudience] = useState("second-year medical student preparing for Step 1");
  const [depth, setDepth] = useState(2);
  const [format, setFormat] = useState<Format>("course");
  const [course, setCourse] = useState<Course | null>(null);
  const [view, setView] = useState<View>("course");
  const [selectedLesson, setSelectedLesson] = useState<SelectedLesson | null>(null);
  const [loading, setLoading] = useState(false);
  const [expandingModuleId, setExpandingModuleId] = useState<string | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState("");
  const [lessonLoading, setLessonLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [showBuilder, setShowBuilder] = useState(true);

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
    const stored = loadCourse();
    if (stored) {
      setCourse(stored);
      setTopic(stored.topic);
      setAudience(stored.audience);
      setDepth(stored.depth);
      setFormat(stored.format);
      setView(stored.format === "mindmap" ? "mindmap" : "course");
      setShowBuilder(false);
    }
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    if (course) localStorage.setItem(COURSE_KEY, JSON.stringify(course));
    else localStorage.removeItem(COURSE_KEY);
  }, [course, ready]);

  useEffect(() => {
    if (!selectedLesson) return;
    const readerEl = lessonReaderRef.current;
    if (!readerEl) return;
    readerEl.scrollIntoView({ behavior: "smooth", block: "start" });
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

  function appendLessons(current: Course, moduleId: string, newLessons: CourseNode[]): Course {
    return {
      ...current,
      nodes: current.nodes.map((module) =>
        module.id === moduleId
          ? { ...module, children: [...module.children, ...newLessons] }
          : module,
      ),
    };
  }

  async function generate(e?: FormEvent) {
    e?.preventDefault();
    if (!topic.trim()) return;
    if (generateAbortRef.current) return;

    lessonAbortRef.current?.abort();
    lessonAbortRef.current = null;
    setLessonLoading(false);

    const controller = new AbortController();
    generateAbortRef.current = controller;
    setLoading(true);
    setStatusAnnouncement("");
    setError(null);
    setSelectedLesson(null);
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({ topic, audience, depth, format }),
      });
      const data = await res.json();
      if (controller.signal.aborted || generateAbortRef.current !== controller) return;
      if (!res.ok) throw new Error(readError(data, "Generation failed"));
      lessonCacheRef.current.clear();
      localStorage.removeItem(LESSON_KEY);
      setCourse(data.course);
      setView(format === "mindmap" ? "mindmap" : "course");
      setShowBuilder(false);
      if (typeof data.warning === "string") setError(data.warning);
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

  async function expandModule(moduleId: string) {
    if (!course || expandingModuleId || generateAbortRef.current) return;
    const targetIndex = course.nodes.findIndex((node) => node.id === moduleId);
    if (targetIndex === -1) return;
    const target = course.nodes[targetIndex];
    const moduleNumber = targetIndex + 1;
    const cleanTitle = target.title.replace(/^Module\s+\d+\s*:\s*/i, "");

    const controller = new AbortController();
    generateAbortRef.current = controller;
    setExpandingModuleId(moduleId);
    setError(null);
    setStatusAnnouncement(`Adding lessons to Module ${moduleNumber}: ${cleanTitle}…`);
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          topic: course.topic,
          audience: course.audience,
          depth: course.depth,
          format: course.format,
          parentPath: [target.title],
        }),
      });
      const data = await res.json();
      if (controller.signal.aborted || generateAbortRef.current !== controller) return;
      if (!res.ok) throw new Error(readError(data, "Could not add lessons"));
      const lessons = Array.isArray(data.course?.nodes) ? data.course.nodes as CourseNode[] : [];
      setCourse((prev) => (prev ? appendLessons(prev, moduleId, lessons) : prev));
      if (lessons.length === 0) {
        setStatusAnnouncement(`No new lessons added to Module ${moduleNumber}: ${cleanTitle}`);
      } else if (lessons.length === 1) {
        setStatusAnnouncement(`Added 1 lesson to Module ${moduleNumber}: ${cleanTitle}`);
      } else {
        setStatusAnnouncement(`Added ${lessons.length} lessons to Module ${moduleNumber}: ${cleanTitle}`);
      }
      if (typeof data.warning === "string") setError(data.warning);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) return;
      if (generateAbortRef.current === controller) {
        setStatusAnnouncement("");
        setError(err instanceof Error ? err.message : "Something went wrong");
      }
    } finally {
      if (generateAbortRef.current === controller) {
        generateAbortRef.current = null;
        setExpandingModuleId(null);
      }
    }
  }

  async function openLesson(module: CourseNode, lesson: CourseNode, lessonNumber: string) {
    if (!course) return;
    lessonAbortRef.current?.abort();
    lessonAbortRef.current = null;

    const cacheKey = lessonCacheId(course.id, lesson.id);
    const cached = lessonCacheRef.current.get(cacheKey) ?? loadLessons()[cacheKey];
    if (cached) {
      lessonCacheRef.current.set(cacheKey, cached);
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
      if (!res.ok) throw new Error(readError(data, "Lesson generation failed"));
      lessonCacheRef.current.set(cacheKey, data.lesson);
      const lessons = loadLessons();
      lessons[cacheKey] = data.lesson;
      localStorage.setItem(LESSON_KEY, JSON.stringify(lessons));
      setSelectedLesson({ module, lesson, lessonNumber, content: data.lesson });
      if (typeof data.warning === "string") setError(data.warning);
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
      : statusAnnouncement;

  const lessonTrail = course
    ? course.nodes.flatMap((module, moduleIndex) =>
        module.children.map((lesson, lessonIndex) => ({
          module,
          lesson,
          lessonNumber: `${moduleIndex + 1}.${lessonIndex + 1}`,
        })),
      )
    : [];
  const selectedIndex = selectedLesson
    ? lessonTrail.findIndex((item) => item.lesson.id === selectedLesson.lesson.id)
    : -1;

  const builder = (
    <form id="build" className="generator" onSubmit={generate}>
      <label>
        What do you want to study?
        <textarea value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. renal physiology, immunology, acid-base" />
      </label>
      <label>
        Who is this for?
        <input value={audience} onChange={(e) => setAudience(e.target.value)} />
      </label>
      <label>
        Depth: {depth} <small>{depth === 2 ? "about 35 lessons" : depth > 2 ? "longer course" : "shorter course"}</small>
        <input type="range" min="1" max="5" value={depth} onChange={(e) => setDepth(Number(e.target.value))} />
      </label>
      <div className="format-row" role="group" aria-label="Course format">
        <button
          type="button"
          aria-pressed={format === "course"}
          className={format === "course" ? "active" : ""}
          onClick={() => setFormat("course")}
        >
          Course
        </button>
        <button
          type="button"
          aria-pressed={format === "mindmap"}
          className={format === "mindmap" ? "active" : ""}
          onClick={() => setFormat("mindmap")}
        >
          Mindmap
        </button>
      </div>
      <button className="primary" disabled={loading || !topic.trim()}>{loading ? "Generating…" : "Generate course"}</button>
      {course && (
        <button type="button" className="text-button" onClick={() => setShowBuilder(false)}>
          Back to course
        </button>
      )}
      <div className="alert-region" role="alert" aria-live="assertive" aria-atomic="true">
        {error && <p className="error">{error}</p>}
      </div>
    </form>
  );

  return (
    <main className={course && !showBuilder ? "study-mode" : "start-mode"}>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {statusMessage}
      </div>

      {(!course || showBuilder) && (
        <section className="hero">
          <nav>
            <div className="brand">WorthyLearn</div>
          </nav>
          <div className="hero-grid">
            <div>
              <h1>Build a course you can actually study.</h1>
              <p className="lede">
                Enter a topic, get a syllabus, then open any lesson. Your course stays in this browser.
              </p>
            </div>
            {builder}
          </div>
        </section>
      )}

      {course && !showBuilder && (
        <div className="study-shell">
          <header className="study-bar">
            <div>
              <div className="brand">WorthyLearn</div>
              <p className="study-topic">{course.topic}</p>
            </div>
            <button type="button" onClick={() => setShowBuilder(true)}>New course</button>
          </header>
          {error && <p className="error study-error">{error}</p>}

          <section className="results">
            <div className="results-header">
              <div>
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
              id="panel-outline"
              role="tabpanel"
              aria-labelledby="tab-outline"
              hidden={view !== "course"}
            >
              <CourseTree
                nodes={course.nodes}
                selectedLessonId={selectedLesson?.lesson.id}
                loading={loading}
                expandingModuleId={expandingModuleId}
                onExpand={expandModule}
                onLessonSelect={openLesson}
              />
            </div>
            <div
              id="panel-map"
              role="tabpanel"
              aria-labelledby="tab-map"
              hidden={view !== "mindmap"}
            >
              <MindMap
                topic={course.topic}
                nodes={course.nodes}
                selectedLessonId={selectedLesson?.lesson.id}
                onLessonSelect={openLesson}
              />
            </div>
          </section>

          {selectedLesson && (
            <LessonReader
              ref={lessonReaderRef}
              id="lesson"
              selected={selectedLesson}
              loading={lessonLoading}
              hasPrev={selectedIndex > 0}
              hasNext={selectedIndex >= 0 && selectedIndex < lessonTrail.length - 1}
              onPrev={() => {
                const prev = lessonTrail[selectedIndex - 1];
                if (prev) openLesson(prev.module, prev.lesson, prev.lessonNumber);
              }}
              onNext={() => {
                const next = lessonTrail[selectedIndex + 1];
                if (next) openLesson(next.module, next.lesson, next.lessonNumber);
              }}
            />
          )}
        </div>
      )}
    </main>
  );
}

const LessonReader = forwardRef<HTMLElement, {
  selected: SelectedLesson;
  loading: boolean;
  id: string;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
}>(
  function LessonReader({ selected, loading, id, hasPrev, hasNext, onPrev, onNext }, ref) {
    const lesson = selected.content;
    return (
      <section ref={ref} id={id} className="lesson-reader">
        <div className="lesson-meta">Lesson {selected.lessonNumber} · {selected.module.title.replace(/^Module\s+\d+\s*:\s*/i, "")}</div>
        <h2>{lesson?.title || selected.lesson.title}</h2>
        {loading && <p className="lede">Writing the lesson…</p>}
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
        <div className="lesson-nav">
          <button type="button" onClick={onPrev} disabled={!hasPrev || loading}>Previous lesson</button>
          <button type="button" onClick={onNext} disabled={!hasNext || loading}>Next lesson</button>
        </div>
      </section>
    );
  },
);

function LessonDiagram({ diagram }: { diagram: NonNullable<LessonContent["diagram"]> }) {
  return (
    <figure className="lesson-diagram">
      <figcaption>{diagram.title}</figcaption>
      <ol>
        {diagram.nodes.slice(0, 8).map((node, index) => (
          <li key={`${node}-${index}`}>{node}</li>
        ))}
      </ol>
    </figure>
  );
}
