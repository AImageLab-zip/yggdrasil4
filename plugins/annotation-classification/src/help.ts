/** What each type of this package records, and an example of when to use it (plugin API 1.4.0). */
import { defineMessages } from "react-intl";

export const help = defineMessages({
  single: {
    id: "annotationType.classification.single.description",
    defaultMessage: "One answer from a list you define, such as a grade or a diagnosis.",
  },
  singleExample: {
    id: "annotationType.classification.single.example",
    defaultMessage: "Lung-RADS category; tumour grade (LGG or HGG).",
  },
  multi: {
    id: "annotationType.classification.multi.description",
    defaultMessage: "Any number of answers from a list you define.",
  },
  multiExample: {
    id: "annotationType.classification.multi.example",
    defaultMessage: "Findings present on a chest X-ray: effusion, consolidation, nodule.",
  },
  boolean: {
    id: "annotationType.classification.boolean.description",
    defaultMessage: "A yes-or-no answer.",
  },
  booleanExample: {
    id: "annotationType.classification.boolean.example",
    defaultMessage: "Is the image of diagnostic quality?",
  },
  ordinal: {
    id: "annotationType.classification.ordinal.description",
    defaultMessage:
      "One level of an ordered scale, lowest first; agreement treats nearby levels as close.",
  },
  ordinalExample: {
    id: "annotationType.classification.ordinal.example",
    defaultMessage: "Likert image quality from 1 to 5; BI-RADS density A to D.",
  },
});
