/**
 * Steps a later version of the wizard fills in (structure, modalities, tasks: WP-16; processors:
 * WP-31; guides: WP-34). Until then their parts of the manifest come from a template or an
 * imported manifest; the step lists the problems the draft has there.
 */
import { defineMessages, FormattedMessage } from "react-intl";
import { stepOf } from "./manifest.ts";
import { ProblemList } from "./ProblemList.tsx";
import { Notice, type WizardState } from "./parts.tsx";
import type { StepId } from "./steps.ts";

const messages = defineMessages({
  later: {
    id: "wizard.placeholder.later",
    defaultMessage:
      "This step is not available in this version yet. Start from a template or import a manifest to define this part.",
  },
});

export function PlaceholderStep({ wizard, step }: { wizard: WizardState; step: StepId }) {
  const problems = wizard.problems.filter((problem) => stepOf(problem.pointer) === step);
  return (
    <div className="flex flex-col gap-4" data-guide={`wizard-placeholder-${step}`}>
      <Notice>
        <FormattedMessage {...messages.later} />
      </Notice>
      <ProblemList problems={problems} />
    </div>
  );
}
