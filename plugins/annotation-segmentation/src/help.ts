/** What each type of this package records, and an example of when to use it (plugin API 1.4.0). */
import { defineMessages } from "react-intl";

export const help = defineMessages({
  labelmap: {
    id: "annotationType.segmentation.labelmap.description",
    defaultMessage: "A mask that gives every pixel or voxel one of the labels you define.",
  },
  labelmapExample: {
    id: "annotationType.segmentation.labelmap.example",
    defaultMessage: "Tumour core and oedema on T1c and FLAIR.",
  },
});
