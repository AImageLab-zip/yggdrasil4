Liver lesion study on contrast-enhanced abdominal CT.

Goal: a dataset to train a liver and lesion segmentation model, and to compare radiologists' LI-RADS categories.

Imaging: portal-venous phase CT series in DICOM, from two hospitals, about 300 patients, one study per patient.

Annotation:
- On each CT series, segment the liver and every focal lesion, with two labels: Liver (the whole liver parenchyma, vessels inside it included) and Lesion (any focal liver lesion).
- Two radiologists segment each series independently; then another annotator corrects their masks.
- Per patient: the LI-RADS category of the largest lesion, one of LR-3, LR-4, LR-5 or LR-M.

Clinical data for each patient: age in years, and whether the patient has cirrhosis (yes or no).

No AI models yet. The project is not open and not a demo.
