"use client";

import { useId, useState } from "react";
import { CourseNode } from "@/lib/types";

type Props = {
  nodes: CourseNode[];
  selectedLessonId?: string;
  expandingModuleId?: string | null;
  onExpand: (moduleId: string) => void;
  onLessonSelect: (module: CourseNode, lesson: CourseNode, lessonNumber: string) => void;
  loading?: boolean;
};

export function CourseTree({ nodes, selectedLessonId, loading = false, expandingModuleId, onExpand, onLessonSelect }: Props) {
  return (
    <div className="syllabus-list">
      {nodes.map((node, index) => (
        <ModuleBlock
          key={node.id}
          module={node}
          moduleIndex={index + 1}
          selectedLessonId={selectedLessonId}
          loading={loading}
          expandingModuleId={expandingModuleId}
          onExpand={onExpand}
          onLessonSelect={onLessonSelect}
        />
      ))}
    </div>
  );
}

function ModuleBlock({ module, moduleIndex, selectedLessonId, loading, expandingModuleId, onExpand, onLessonSelect }: {
  module: CourseNode;
  moduleIndex: number;
  selectedLessonId?: string;
  loading: boolean;
  expandingModuleId?: string | null;
  onExpand: (moduleId: string) => void;
  onLessonSelect: (module: CourseNode, lesson: CourseNode, lessonNumber: string) => void;
}) {
  const [open, setOpen] = useState(moduleIndex === 1);
  const panelId = useId();
  const cleanTitle = module.title.replace(/^Module\s+\d+\s*:\s*/i, "");
  const isExpanding = expandingModuleId === module.id;

  return (
    <section className="module-block">
      <h3 className="module-heading-wrap">
        <button
          type="button"
          className="module-heading"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen(!open)}
        >
          <strong>Module {moduleIndex}: {cleanTitle}</strong>
          <span>{module.children.length} lessons</span>
        </button>
      </h3>
      <div id={panelId} className="module-panel" hidden={!open}>
        <ol className="lesson-list">
          {module.children.map((lesson, lessonIndex) => {
            const lessonNumber = `${moduleIndex}.${lessonIndex + 1}`;
            const current = lesson.id === selectedLessonId;
            return (
              <li className="lesson-row" key={lesson.id}>
                <button
                  type="button"
                  className={current ? "lesson-main current" : "lesson-main"}
                  aria-current={current ? "page" : undefined}
                  onClick={() => onLessonSelect(module, lesson, lessonNumber)}
                >
                  <span className="lesson-index">{lessonIndex + 1}</span>
                  <span className="lesson-title">{lesson.title}</span>
                </button>
              </li>
            );
          })}
        </ol>
        <button
          type="button"
          className="expand-module"
          disabled={loading || Boolean(expandingModuleId)}
          aria-busy={isExpanding}
          aria-label={
            isExpanding
              ? `Adding lessons to Module ${moduleIndex}: ${cleanTitle}`
              : `Add more lessons to Module ${moduleIndex}: ${cleanTitle}`
          }
          onClick={() => onExpand(module.id)}
        >
          {isExpanding ? "Adding lessons…" : "Add more lessons"}
        </button>
      </div>
    </section>
  );
}
