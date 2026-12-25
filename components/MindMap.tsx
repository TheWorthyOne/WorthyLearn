"use client";

import { CourseNode } from "@/lib/types";

type Props = {
  topic: string;
  nodes: CourseNode[];
  onLessonSelect: (module: CourseNode, lesson: CourseNode, lessonNumber: string) => void;
};

export function MindMap({ topic, nodes, onLessonSelect }: Props) {
  return (
    <section className="roadmap-map" aria-label="Course mind map">
      <div className="map-title">{topic}</div>
      <div className="map-spine" aria-hidden="true" />
      <div className="map-modules">
        {nodes.map((module, moduleIndex) => {
          const cleanTitle = module.title.replace(/^Module\s+\d+\s*:\s*/i, "");
          return (
            <div className="map-module-row" key={module.id}>
              <h3 className="map-module">{cleanTitle}</h3>
              <ol className="map-lessons">
                {module.children.map((lesson, lessonIndex) => {
                  const lessonNumber = `${moduleIndex + 1}.${lessonIndex + 1}`;
                  return (
                    <li
                      key={lesson.id}
                      className={lessonIndex % 2 === 0 ? "map-lesson left" : "map-lesson right"}
                    >
                      <button
                        type="button"
                        onClick={() => onLessonSelect(module, lesson, lessonNumber)}
                      >
                        {lesson.title}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </div>
          );
        })}
      </div>
    </section>
  );
}
