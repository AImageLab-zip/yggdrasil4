/** What each type of this package records, and an example of when to use it (plugin API 1.4.0). */
import { defineMessages } from "react-intl";

export const help = defineMessages({
  term: {
    id: "annotationType.references.term.description",
    defaultMessage: "Terms from a list of coded concepts, such as SNOMED CT or RadLex.",
  },
  termExample: {
    id: "annotationType.references.term.example",
    defaultMessage: "The anatomical site of a finding, as a SNOMED CT code.",
  },
  attachment: {
    id: "annotationType.references.attachment.description",
    defaultMessage: "Files attached to the item, encrypted like the images.",
  },
  attachmentExample: {
    id: "annotationType.references.attachment.example",
    defaultMessage: "A pathology report as a PDF.",
  },
});
