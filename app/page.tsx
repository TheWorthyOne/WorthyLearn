"use client";

import { FormEvent, KeyboardEvent, forwardRef, useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { getSupabaseBrowserClient } from "@/lib/supabase";
import { Course, CourseNode, LessonContent } from "@/lib/types";
import { CourseTree } from "@/components/CourseTree";
import { MindMap } from "@/components/MindMap";

type View = "course" | "mindmap";
type AuthMode = "signin" | "signup";

type SelectedLesson = {
  module: CourseNode;
  lesson: CourseNode;
  lessonNumber: string;
  content?: LessonContent;
};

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

  useEffect(() => {
    if (!supabase) {
      setAuthReady(true);
      return;
    }

    let active = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      setSession(data.session ?? null);
      setAuthReady(true);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      setSession(nextSession ?? null);
      setAuthReady(true);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [supabase]);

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

  async function getAccessToken(): Promise<string | null> {
    if (supabase) {
      const { data } = await supabase.auth.getSession();
      if (data.session?.access_token) return data.session.access_token;
    }
    return session?.access_token ?? null;
  }

  async function handleAuthSubmit(e: FormEvent) {
    e.preventDefault();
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
    if (supabase) {
      await supabase.auth.signOut();
    }
    setSession(null);
    setCourse(null);
    setSelectedLesson(null);
    setError(null);
  }

  async function generate(e?: FormEvent, parentPath: string[] = []) {
    e?.preventDefault();
    if (!topic.trim()) return;
    const accessToken = await getAccessToken();
    if (!accessToken) {
      setError("Please sign in to generate a course.");
      return;
    }
    setLoading(true);
    setError(null);
    setSelectedLesson(null);
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ topic, audience, depth, format: view, parentPath }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setSession(null);
        throw new Error("Your session expired. Please sign in again.");
      }
      if (!res.ok) throw new Error(formatApiError(data.error, "Generation failed"));
      if (parentPath.length && course) {
        setCourse(replaceBranch(course, parentPath, data.course.nodes));
      } else {
        setCourse(data.course);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }

  async function openLesson(module: CourseNode, lesson: CourseNode, lessonNumber: string) {
    if (!course) return;
    const accessToken = await getAccessToken();
    if (!accessToken) {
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
        body: JSON.stringify({
          courseTitle: course.topic,
          audience: course.audience,
          moduleTitle: module.title,
          lessonTitle: lesson.title,
          lessonNumber,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setSession(null);
        throw new Error("Your session expired. Please sign in again.");
      }
      if (!res.ok) throw new Error(formatApiError(data.error, "Lesson generation failed"));
      setSelectedLesson({ module, lesson, lessonNumber, content: data.lesson });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setLessonLoading(false);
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
            <p className="eyebrow">AI generated syllabus + mindmap</p>
            <h1>Learn anything through a full course map.</h1>
            <p className="lede">
              Generate a full syllabus with modules, dozens of lessons, detailed lesson pages,
              and a clickable mindmap that opens each lesson.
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
          )}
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
              <CourseTree nodes={course.nodes} onExpand={(path) => generate(undefined, path)} onLessonSelect={openLesson} />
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
