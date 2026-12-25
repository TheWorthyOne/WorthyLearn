"use client";

import { useId, useState } from "react";
import { CourseNode } from "@/lib/types";

type Props = {
  nodes: CourseNode[];
  onExpand: (path: string[]) => void;
  onLessonSelect: (module: CourseNode, lesson: CourseNode, lessonNumber: string) => void;
  loading?: boolean;
  parentPath?: string[];
};

export function CourseTree({ nodes, onExpand, onLessonSelect, loading = false, parentPath = [] }: Props) {
  return (
    <div className="syllabus-list">
      {nodes.map((node, index) => (
        <ModuleBlock
          key={node.id}
          module={node}
          moduleIndex={index + 1}
          path={[...parentPath, node.title]}
          loading={loading}
          onExpand={onExpand}
          onLessonSelect={onLessonSelect}
        />
      ))}
    </div>
  );
}

function ModuleBlock({ module, moduleIndex, path, loading, onExpand, onLessonSelect }: {
  module: CourseNode;
  moduleIndex: number;
  path: string[];
  loading: boolean;
  onExpand: (path: string[]) => void;
  onLessonSelect: (module: CourseNode, lesson: CourseNode, lessonNumber: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const panelId = useId();
  const cleanTitle = module.title.replace(/^Module\s+\d+\s*:\s*/i, "");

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
            return (
              <li className="lesson-row" key={lesson.id}>
                <button
                  type="button"
                  className="lesson-main"
                  onClick={() => onLessonSelect(module, lesson, lessonNumber)}
                >
                  <span className="lesson-index">{lessonIndex + 1}</span>
                  <span className="lesson-title">{lesson.title}</span>
                  <span className="start-cue" aria-hidden="true">Start →</span>
                </button>
              </li>
            );
          })}
        </ol>
        <button type="button" className="expand-module" disabled={loading} onClick={() => onExpand(path)}>
          Add more lessons to this module
        </button>
      </div>
    </section>
  );
}
