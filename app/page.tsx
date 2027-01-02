"use client";

import { FormEvent, KeyboardEvent, forwardRef, useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { getSupabaseBrowserClient } from "@/lib/supabase";
import { Course, CourseNode, LessonContent } from "@/lib/types";
import { CourseTree } from "@/components/CourseTree";
import { MindMap } from "@/components/MindMap";

type View = "course" | "mindmap";
type AuthMode = "signin" | "signup";
type Format = Course["format"];

type SelectedLesson = {
  module: CourseNode;
  lesson: CourseNode;
  lessonNumber: string;
  content?: LessonContent;
};

const COURSE_KEY = "worthylearn.course";
const LESSON_KEY = "worthylearn.lessons";
const OWNER_KEY = "worthylearn.owner";
const DEFAULT_AUDIENCE = "second-year medical student preparing for Step 1";
const MAX_PARENT_PATH_LENGTH = 180;

function clearStoredCourse() {
  try {
    localStorage.removeItem(COURSE_KEY);
    localStorage.removeItem(LESSON_KEY);
    localStorage.removeItem(OWNER_KEY);
  } catch {
    // Storage unavailable; nothing persisted to clear.
  }
}

function storedCourseOwner(): string | null {
  try {
    return localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
}

function formatApiError(payload: unknown, fallback: string): string {
  if (typeof payload === "string" && payload.trim()) return payload;
  if (payload && typeof payload === "object") {
    const record = payload as { formErrors?: unknown; fieldErrors?: Record<string, unknown> };
    if (Array.isArray(record.formErrors)) {
      const firstForm = record.formErrors.find((msg) => typeof msg === "string" && msg.trim());
      if (typeof firstForm === "string") return firstForm;
    }
    if (record.fieldErrors && typeof record.fieldErrors === "object") {
      for (const [field, messages] of Object.entries(record.fieldErrors)) {
        if (Array.isArray(messages) && typeof messages[0] === "string" && messages[0].trim()) {
          return `${field}: ${messages[0]}`;
        }
      }
    }
  }
  return fallback;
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
  const supabase = useMemo(() => getSupabaseBrowserClient(), []);
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [topic, setTopic] = useState("");
  const [audience, setAudience] = useState(DEFAULT_AUDIENCE);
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
  const userIdRef = useRef<string | null | undefined>(undefined);
  const authEpochRef = useRef(0);

  function clearUserContent() {
    authEpochRef.current += 1;
    lessonAbortRef.current?.abort();
    lessonAbortRef.current = null;
    generateAbortRef.current?.abort();
    generateAbortRef.current = null;
    lessonCacheRef.current.clear();
    setLoading(false);
    setLessonLoading(false);
    setExpandingModuleId(null);
    setStatusAnnouncement("");
    setCourse(null);
    setSelectedLesson(null);
    setShowBuilder(true);
    setError(null);
    setTopic("");
    setAudience(DEFAULT_AUDIENCE);
    setDepth(2);
    setFormat("course");
    setView("course");
  }

  function restoreCourseFor(userId: string | null) {
    if (!userId) return;
    if (storedCourseOwner() !== userId) {
      clearStoredCourse();
      return;
    }
    const stored = loadCourse();
    if (!stored) return;
    setCourse(stored);
    setTopic(stored.topic);
    setAudience(stored.audience);
    setDepth(stored.depth);
    setFormat(stored.format);
    setView(stored.format === "mindmap" ? "mindmap" : "course");
    setShowBuilder(false);
  }

  function applySession(nextSession: Session | null) {
    const nextUserId = nextSession?.user.id ?? null;
    if (userIdRef.current !== nextUserId) {
      if (userIdRef.current !== undefined) clearUserContent();
      userIdRef.current = nextUserId;
      restoreCourseFor(nextUserId);
    }
    setSession(nextSession);
    setReady(true);
  }

  useEffect(() => {
    return () => {
      lessonAbortRef.current?.abort();
      generateAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!supabase) {
      applySession(null);
      setAuthReady(true);
      return;
    }

    let active = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      applySession(data.session ?? null);
      setAuthReady(true);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      applySession(nextSession ?? null);
      setAuthReady(true);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [supabase]);

  const sessionUserId = session?.user.id ?? null;

  useEffect(() => {
    if (!ready || !sessionUserId || userIdRef.current !== sessionUserId) return;
    try {
      if (course) {
        localStorage.setItem(COURSE_KEY, JSON.stringify(course));
        localStorage.setItem(OWNER_KEY, sessionUserId);
      } else {
        localStorage.removeItem(COURSE_KEY);
      }
    } catch {
      // Storage full or unavailable; the course stays in memory only.
    }
  }, [course, ready, sessionUserId]);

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

  async function getAccessToken(): Promise<string | null> {
    if (!userIdRef.current) return null;
    if (supabase) {
      const { data } = await supabase.auth.getSession();
      if (data.session?.access_token) return data.session.access_token;
    }
    return session?.access_token ?? null;
  }

  async function handleAuthSubmit(e: FormEvent) {
    e.preventDefault();
    if (authLoading) return;
    if (!supabase) {
      setAuthError("Supabase authentication is not configured.");
      return;
    }
    setAuthLoading(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      if (authMode === "signin") {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (signInError) throw signInError;
        setPassword("");
      } else {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: email.trim(),
          password,
        });
        if (signUpError) throw signUpError;
        setPassword("");
        if (!data.session) {
          setAuthNotice("Account created. Check your email to confirm your address, then sign in.");
          setAuthMode("signin");
        }
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleSignOut() {
    clearUserContent();
    clearStoredCourse();
    applySession(null);
    if (!supabase) return;
    setAuthLoading(true);
    try {
      await supabase.auth.signOut();
    } finally {
      setAuthLoading(false);
    }
  }

  async function generate(e?: FormEvent) {
    e?.preventDefault();
    if (!topic.trim() || loading) return;
    if (generateAbortRef.current) {
      generateAbortRef.current.abort();
      generateAbortRef.current = null;
      setExpandingModuleId(null);
      setStatusAnnouncement("");
    }

    lessonAbortRef.current?.abort();
    lessonAbortRef.current = null;
    setLessonLoading(false);

    const epoch = authEpochRef.current;
    const accessToken = await getAccessToken();
    if (epoch !== authEpochRef.current) return;
    if (!accessToken) {
      setError("Please sign in to generate a course.");
      return;
    }
    if (generateAbortRef.current) return;

    const controller = new AbortController();
    generateAbortRef.current = controller;
    setLoading(true);
    setStatusAnnouncement("");
    setError(null);
    setSelectedLesson(null);
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${accessToken}`,
        },
        signal: controller.signal,
        body: JSON.stringify({ topic, audience, depth, format }),
      });
      const data = await res.json().catch(() => ({}));
      if (controller.signal.aborted || generateAbortRef.current !== controller) return;
      if (res.status === 401) {
        applySession(null);
        setError("Your session expired. Please sign in again.");
        return;
      }
      if (!res.ok) throw new Error(formatApiError(data.error, "Generation failed"));
      lessonCacheRef.current.clear();
      try {
        localStorage.removeItem(LESSON_KEY);
      } catch {}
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
    const epoch = authEpochRef.current;
    const accessToken = await getAccessToken();
    if (epoch !== authEpochRef.current) return;
    if (!accessToken) {
      setError("Please sign in to add lessons.");
      return;
    }
    if (generateAbortRef.current) return;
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
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${accessToken}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          topic: course.topic,
          audience: course.audience,
          depth: course.depth,
          format: course.format,
          parentPath: [target.title.slice(0, MAX_PARENT_PATH_LENGTH)],
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (controller.signal.aborted || generateAbortRef.current !== controller) return;
      if (res.status === 401) {
        applySession(null);
        setError("Your session expired. Please sign in again.");
        return;
      }
      if (!res.ok) throw new Error(formatApiError(data.error, "Could not add lessons"));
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
    const accessToken = await getAccessToken();
    if (controller.signal.aborted || lessonAbortRef.current !== controller) return;
    if (!accessToken) {
      lessonAbortRef.current = null;
      setError("Please sign in to view generated lessons.");
      return;
    }
    setSelectedLesson({ module, lesson, lessonNumber });
    setLessonLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/lesson", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${accessToken}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          courseTitle: course.topic,
          audience: course.audience,
          moduleTitle: module.title,
          lessonTitle: lesson.title,
          lessonNumber,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (controller.signal.aborted || lessonAbortRef.current !== controller) return;
      if (res.status === 401) {
        applySession(null);
        setError("Your session expired. Please sign in again.");
        return;
      }
      if (!res.ok) throw new Error(formatApiError(data.error, "Lesson generation failed"));
      lessonCacheRef.current.set(cacheKey, data.lesson);
      try {
        const lessons = loadLessons();
        lessons[cacheKey] = data.lesson;
        localStorage.setItem(LESSON_KEY, JSON.stringify(lessons));
      } catch {}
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
    <main className={session && course && !showBuilder ? "study-mode" : "start-mode"}>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {statusMessage}
      </div>

      {(!session || !course || showBuilder) && (
        <section className="hero">
          <nav>
            <div className="brand">WorthyLearn</div>
            <div className="nav-actions">
              {session ? (
                <>
                  <span className="auth-user">{session.user.email || "Signed in"}</span>
                  <button type="button" onClick={handleSignOut}>Sign out</button>
                </>
              ) : (
                <a href="#auth">Sign in</a>
              )}
            </div>
          </nav>
          <div className="hero-grid">
            <div>
              <h1>Build a course you can actually study.</h1>
              <p className="lede">
                Enter a topic, get a syllabus, then open any lesson. Your course stays in this browser.
              </p>
            </div>
            {!authReady ? (
              <div className="generator auth-card">
                <p className="lede">Checking your session…</p>
              </div>
            ) : !session ? (
              <form id="auth" className="generator auth-card" onSubmit={handleAuthSubmit}>
                <div>
                  <p className="eyebrow">Learner authentication</p>
                  <h2 className="auth-heading">{authMode === "signin" ? "Sign in to build courses" : "Create your account"}</h2>
                  <p className="auth-subtext">
                    Sign in with your WorthyLearn account to generate syllabi, open lessons, and save courses privately.
                  </p>
                </div>
                <div className="format-row" role="group" aria-label="Authentication mode">
                  <button
                    type="button"
                    aria-pressed={authMode === "signin"}
                    className={authMode === "signin" ? "active" : ""}
                    onClick={() => {
                      setAuthMode("signin");
                      setAuthError(null);
                    }}
                  >
                    Sign in
                  </button>
                  <button
                    type="button"
                    aria-pressed={authMode === "signup"}
                    className={authMode === "signup" ? "active" : ""}
                    onClick={() => {
                      setAuthMode("signup");
                      setAuthError(null);
                    }}
                  >
                    Create account
                  </button>
                </div>
                <label>
                  Email
                  <input
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="learner@example.com"
                  />
                </label>
                <label>
                  Password
                  <input
                    type="password"
                    autoComplete={authMode === "signin" ? "current-password" : "new-password"}
                    minLength={6}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 6 characters"
                  />
                </label>
                <button className="primary" disabled={authLoading || !supabase || !email.trim() || !password}>
                  {authLoading
                    ? authMode === "signin" ? "Signing in…" : "Creating account…"
                    : authMode === "signin" ? "Sign in" : "Create account"}
                </button>
                {!supabase && (
                  <p className="auth-subtext">
                    Authentication is unavailable because Supabase client settings are not configured.
                  </p>
                )}
                {authNotice && <p className="auth-notice" role="status">{authNotice}</p>}
                <div className="alert-region" role="alert" aria-live="assertive" aria-atomic="true">
                  {authError && <p className="error">{authError}</p>}
                </div>
              </form>
            ) : (
              builder
            )}
          </div>
        </section>
      )}

      {session && course && !showBuilder && (
        <div className="study-shell">
          <header className="study-bar">
            <div>
              <div className="brand">WorthyLearn</div>
              <p className="study-topic">{course.topic}</p>
            </div>
            <div className="nav-actions">
              <span className="auth-user">{session.user.email || "Signed in"}</span>
              <button type="button" onClick={() => setShowBuilder(true)}>New course</button>
              <button type="button" onClick={handleSignOut}>Sign out</button>
            </div>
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
