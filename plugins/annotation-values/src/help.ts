/** What each type of this package records, and an example of when to use it (plugin API 1.4.0). */
import { defineMessages } from "react-intl";

export const help = defineMessages({
  number: {
    id: "annotationType.values.number.description",
    defaultMessage: "A number, with an optional unit and range.",
  },
  numberExample: {
    id: "annotationType.values.number.example",
    defaultMessage: "Tumour volume in millilitres; ejection fraction in percent.",
  },
  text: {
    id: "annotationType.values.text.description",
    defaultMessage: "Free text, in one line or several.",
  },
  textExample: {
    id: "annotationType.values.text.example",
    defaultMessage: "A short report; why an image was excluded.",
  },
});
