import type { Task } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import type { TaskStatus } from "./AnnotateSection.tsx";
import { taskPages } from "./TaskSwitcher.tsx";

const status = (
  key: string,
  drawing: boolean,
  { required = false, done = false } = {},
): TaskStatus => ({
  key,
  task: { id: key.split("|")[0] ?? key, name: key } as Task,
  drawing,
  required,
  done,
});

const name = ({ task }: TaskStatus) => String(task.name);
const questions = (level: string | null) => (level ? `Questions · ${level}` : "Questions");

describe("the task switcher's pages", () => {
  it("puts each drawn task alone and a section's questions together, in panel order", () => {
    const pages = taskPages(
      [
        {
          key: "series-s1",
          level: "series",
          tasks: [
            status("mask|s1", true, { required: true }),
            status("grade|s1", false, { required: true, done: true }),
            status("outline|s1", true),
            status("note|s1", false),
          ],
        },
      ],
      name,
      questions,
    );
    expect(pages.map(({ id, kind, name }) => [id, kind, name])).toEqual([
      ["mask|s1", "mask", "mask|s1"],
      ["outline|s1", "outline", "outline|s1"],
      ["questions|series-s1", "questions|series", "Questions"],
    ]);
    // The questions are done once their required ones are, whatever the optional ones.
    expect(pages.map(({ done, required }) => [done, required])).toEqual([
      [false, true],
      [false, false],
      [true, true],
    ]);
  });

  it("names the questions by level when several levels have some", () => {
    const pages = taskPages(
      [
        { key: "patient-p1", level: "patient", tasks: [status("age|p1", false)] },
        { key: "series-s1", level: "series", tasks: [status("grade|s1", false)] },
        { key: "asset-a1", level: "asset", tasks: undefined },
      ],
      name,
      questions,
    );
    expect(pages.map(({ name }) => name)).toEqual(["Questions · patient", "Questions · series"]);
    // With nothing required, a page is done once any of its tasks is.
    expect(pages.every(({ done }) => !done)).toBe(true);
  });
});
