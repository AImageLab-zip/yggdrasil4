/** A refused descriptor's problems in plain words ("inputs is missing"), for every page. */
import { defineMessage, type IntlShape } from "react-intl";
import type { DescriptorProblem } from "./descriptor.ts";

const theFile = defineMessage({ id: "processors.register.theFile", defaultMessage: "The file" });

const invalidMessage = defineMessage<{ problems: string }>({
  id: "processors.register.invalid",
  defaultMessage: "This descriptor cannot be used: {problems}.",
});

const problemMessages = {
  missing: defineMessage<{ field: string }>({
    id: "processors.register.problemMissing",
    defaultMessage: "{field} is missing",
  }),
  extra: defineMessage<{ field: string }>({
    id: "processors.register.problemExtra",
    defaultMessage: "{field} is not allowed",
  }),
  type: defineMessage<{ field: string }>({
    id: "processors.register.problemType",
    defaultMessage: "{field} has the wrong type",
  }),
  value: defineMessage<{ field: string }>({
    id: "processors.register.problemValue",
    defaultMessage: "{field} has a value that is not allowed",
  }),
  other: defineMessage<{ field: string; detail: string }>({
    id: "processors.register.problemOther",
    defaultMessage: "{field}: {detail}",
  }),
};

/** One problem of a descriptor in plain words ("inputs is missing"). */
export function descriptorProblemText(intl: IntlShape, problem: DescriptorProblem): string {
  const field = problem.field || intl.formatMessage(theFile);
  return problem.kind === "other"
    ? intl.formatMessage(problemMessages.other, { field, detail: problem.detail })
    : intl.formatMessage(problemMessages[problem.kind], { field });
}

/** Every problem of a refused descriptor, in one sentence. */
export function invalidDescriptorText(
  intl: IntlShape,
  problems: readonly DescriptorProblem[],
): string {
  const each = problems.map((problem) => descriptorProblemText(intl, problem));
  return intl.formatMessage(invalidMessage, {
    problems: intl.formatList(each, { type: "unit" }),
  });
}
