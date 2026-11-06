/**
 * The plugin's message catalogs, English and Italian: data only (no imports), so the package
 * script writes them as the package's catalog files (`dist/messages.en.json`,
 * `dist/messages.it.json`, plugin API 1.10.0), which the app merges into its own for the
 * interface's language. Every ID lies under the package's ID, as the catalog requires. Each
 * message is a descriptor (an ID and its English text); `IT` translates them ID by ID.
 * `tests/i18n.test.ts` checks that both catalogs hold the same IDs with the same arguments.
 */

/** The package's ID: every message ID starts with it and a dot. */
export const PACKAGE_ID = "it.unimore.aimagelab.dental";

export interface Message {
  readonly id: string;
  readonly defaultMessage: string;
}

const m = (id: string, defaultMessage: string): Message => ({
  id: `${PACKAGE_ID}.${id}`,
  defaultMessage,
});

export const messages = {
  // Statuses of a tooth, and their one- to three-letter marks on the chart.
  statusPresent: m("status.present", "Present"),
  statusMissing: m("status.missing", "Missing"),
  statusImplant: m("status.implant", "Implant"),
  statusCrown: m("status.crown", "Crown"),
  statusRootRemnant: m("status.rootRemnant", "Root remnant"),
  statusImpacted: m("status.impacted", "Impacted"),
  statusDeciduous: m("status.deciduous", "Retained deciduous"),
  markPresent: m("mark.present", "P"),
  markMissing: m("mark.missing", "M"),
  markImplant: m("mark.implant", "I"),
  markCrown: m("mark.crown", "C"),
  markRootRemnant: m("mark.rootRemnant", "RR"),
  markImpacted: m("mark.impacted", "Imp"),
  markDeciduous: m("mark.deciduous", "D"),

  // The chart's halves of a row, by quadrant.
  quadrant1: m("quadrant.1", "Upper right"),
  quadrant2: m("quadrant.2", "Upper left"),
  quadrant3: m("quadrant.3", "Lower left"),
  quadrant4: m("quadrant.4", "Lower right"),
  quadrant5: m("quadrant.5", "Upper right, deciduous"),
  quadrant6: m("quadrant.6", "Upper left, deciduous"),
  quadrant7: m("quadrant.7", "Lower left, deciduous"),
  quadrant8: m("quadrant.8", "Lower right, deciduous"),
  patientRight: m("chart.patientRight", "Patient's right"),
  patientLeft: m("chart.patientLeft", "Patient's left"),

  // The reader's control.
  tooth: m("chart.tooth", "Tooth {tooth}"),
  toothStatus: m("chart.toothStatus", "Tooth {tooth}: {status}"),
  notCharted: m("chart.notCharted", "Not charted"),
  statusOf: m("chart.statusOf", "Status of tooth {tooth}"),
  pickTooth: m(
    "chart.pickTooth",
    "Choose a tooth, then its status. On a tooth, the digits 1 to {count} set its status and 0 clears it.",
  ),
  fillRest: m("chart.fillRest", "Mark the uncharted teeth: {status}"),
  charted: m("chart.charted", "{count, plural, one {# tooth charted} other {# teeth charted}}"),
  noneCharted: m("chart.noneCharted", "No tooth charted"),

  // The bundled guide: how teeth are numbered.
  guideTitle: m("guide.title", "How teeth are numbered (FDI)"),
  guideText: m(
    "guide.text",
    "Each tooth has two digits: its quadrant, then its place from the midline. The chart shows the patient's right on your left, as you face the patient.",
  ),
  guideFigure: m(
    "guide.figure",
    "FDI chart: quadrants 1 and 2 above, 4 and 3 below; teeth numbered from the midline",
  ),

  // The wizard's editors.
  dentition: m("editor.dentition", "Dentition"),
  dentitionHelp: m("editor.dentitionHelp", "Which teeth the chart shows."),
  dentitionPermanent: m("dentition.permanent", "Permanent (11–48)"),
  dentitionDeciduous: m("dentition.deciduous", "Deciduous (51–85)"),
  dentitionMixed: m("dentition.mixed", "Mixed (both)"),
  statuses: m("editor.statuses", "Statuses readers record"),
  statusesHelp: m("editor.statusesHelp", "At least one."),

  // The photo set's views and viewer.
  viewFrontal: m("view.frontal", "Frontal"),
  viewLeftBuccal: m("view.leftBuccal", "Left buccal"),
  viewRightBuccal: m("view.rightBuccal", "Right buccal"),
  viewUpperOcclusal: m("view.upperOcclusal", "Upper occlusal"),
  viewLowerOcclusal: m("view.lowerOcclusal", "Lower occlusal"),
  photo: m("viewer.photo", "Intraoral photo {index} of {count}"),
  previous: m("viewer.previous", "Previous photo"),
  next: m("viewer.next", "Next photo"),
  decoding: m("viewer.decoding", "Decoding the photo…"),
  noDecoder: m(
    "viewer.noDecoder",
    "This browser cannot decode photos in memory: it lacks WebCodecs' ImageDecoder. Open the series in a recent Chrome, Edge or Firefox.",
  ),
  decodeFailed: m("viewer.decodeFailed", "The photo could not be decoded."),
  empty: m("viewer.empty", "This series holds no photo."),

  // What the app shows for the plugin (plugin API 1.10.0): its types' names, descriptions and
  // examples, the photo set's descriptor and de-identification choices, and why a photo is left
  // out of an upload.
  odontogramName: m("type.odontogram.name", "Odontogram (FDI tooth chart)"),
  odontogramDescription: m(
    "type.odontogram.description",
    "A tooth chart in FDI notation: the reader records each tooth's status (present, missing, implant, crown, root remnant, impacted, retained deciduous).",
  ),
  odontogramExample: m("type.odontogram.example", "Dental status at the first visit"),
  markerName: m("type.marker.name", "Tooth marker (FDI)"),
  markerDescription: m(
    "type.marker.description",
    "A point on an image or a volume slice, labelled with the FDI number of the tooth it marks.",
  ),
  markerExample: m("type.marker.example", "Where tooth 36 is on a panoramic radiograph"),
  photoSetName: m("photoSet.name", "Intraoral photo set"),
  photoSetDescription: m(
    "photoSet.description",
    "Orthodontic intraoral photos in five standard views (frontal, left and right buccal, upper and lower occlusal), from JPEG and PNG files named by their view.",
  ),
  stripName: m("deid.strip.name", "Strip photo metadata"),
  stripDescription: m(
    "deid.strip.description",
    "Removes EXIF (camera, serial number, dates, GPS), XMP, IPTC, comments, thumbnails and PNG text chunks, keeping only what decoders need. The pixels are not touched or encoded again; the EXIF orientation is kept as metadata so viewers turn the photo upright.",
  ),
  keepIccName: m("deid.keepIcc.name", "Keep colour profile"),
  keepIccDescription: m(
    "deid.keepIcc.description",
    "Keeps the embedded ICC colour profile (APP2 in JPEG, iCCP in PNG), which describes the camera's colours and nothing about the patient.",
  ),
  rejectedView: m(
    "upload.rejectedView",
    "The file name names no intraoral view, or several: name each photo with one of frontal (front), left (sx), right (dx), upper (max, sup) or lower (mand, inf)",
  ),
} as const;

/** The Italian texts, by message ID without the package's prefix. */
const ITALIAN: Readonly<Record<string, string>> = {
  "status.present": "Presente",
  "status.missing": "Assente",
  "status.implant": "Impianto",
  "status.crown": "Corona",
  "status.rootRemnant": "Residuo radicolare",
  "status.impacted": "Incluso",
  "status.deciduous": "Deciduo ritenuto",
  "mark.present": "P",
  "mark.missing": "A",
  "mark.implant": "I",
  "mark.crown": "C",
  "mark.rootRemnant": "RR",
  "mark.impacted": "Inc",
  "mark.deciduous": "D",
  "quadrant.1": "Superiore destro",
  "quadrant.2": "Superiore sinistro",
  "quadrant.3": "Inferiore sinistro",
  "quadrant.4": "Inferiore destro",
  "quadrant.5": "Superiore destro, deciduo",
  "quadrant.6": "Superiore sinistro, deciduo",
  "quadrant.7": "Inferiore sinistro, deciduo",
  "quadrant.8": "Inferiore destro, deciduo",
  "chart.patientRight": "Destra del paziente",
  "chart.patientLeft": "Sinistra del paziente",
  "chart.tooth": "Dente {tooth}",
  "chart.toothStatus": "Dente {tooth}: {status}",
  "chart.notCharted": "Non registrato",
  "chart.statusOf": "Stato del dente {tooth}",
  "chart.pickTooth":
    "Scegli un dente, poi il suo stato. Su un dente, le cifre da 1 a {count} ne impostano lo stato e 0 lo cancella.",
  "chart.fillRest": "Segna i denti non registrati: {status}",
  "chart.charted": "{count, plural, one {# dente registrato} other {# denti registrati}}",
  "chart.noneCharted": "Nessun dente registrato",
  "guide.title": "Come si numerano i denti (FDI)",
  "guide.text":
    "Ogni dente ha due cifre: il quadrante, poi la posizione dalla linea mediana. Lo schema mostra la destra del paziente alla tua sinistra, come guardandolo di fronte.",
  "guide.figure":
    "Schema FDI: quadranti 1 e 2 in alto, 4 e 3 in basso; denti numerati dalla linea mediana",
  "editor.dentition": "Dentizione",
  "editor.dentitionHelp": "Quali denti mostra lo schema.",
  "dentition.permanent": "Permanente (11–48)",
  "dentition.deciduous": "Decidua (51–85)",
  "dentition.mixed": "Mista (entrambe)",
  "editor.statuses": "Stati che i lettori registrano",
  "editor.statusesHelp": "Almeno uno.",
  "view.frontal": "Frontale",
  "view.leftBuccal": "Laterale sinistra",
  "view.rightBuccal": "Laterale destra",
  "view.upperOcclusal": "Occlusale superiore",
  "view.lowerOcclusal": "Occlusale inferiore",
  "viewer.photo": "Foto intraorale {index} di {count}",
  "viewer.previous": "Foto precedente",
  "viewer.next": "Foto successiva",
  "viewer.decoding": "Decodifica della foto…",
  "viewer.noDecoder":
    "Questo browser non sa decodificare le foto in memoria: non ha l'ImageDecoder di WebCodecs. Apri la serie in un Chrome, Edge o Firefox recente.",
  "viewer.decodeFailed": "Non è stato possibile decodificare la foto.",
  "viewer.empty": "Questa serie non contiene foto.",
  "type.odontogram.name": "Odontogramma (schema dentale FDI)",
  "type.odontogram.description":
    "Uno schema dentale in notazione FDI: il lettore registra lo stato di ogni dente (presente, assente, impianto, corona, residuo radicolare, incluso, deciduo ritenuto).",
  "type.odontogram.example": "Stato dentale alla prima visita",
  "type.marker.name": "Marcatore di dente (FDI)",
  "type.marker.description":
    "Un punto su un'immagine o una sezione di un volume, etichettato con il numero FDI del dente che indica.",
  "type.marker.example": "Dove si trova il dente 36 in una radiografia panoramica",
  "photoSet.name": "Serie di foto intraorali",
  "photoSet.description":
    "Foto intraorali ortodontiche nelle cinque viste standard (frontale, laterale sinistra e destra, occlusale superiore e inferiore), da file JPEG e PNG che nel nome indicano la vista.",
  "deid.strip.name": "Rimuovi i metadati delle foto",
  "deid.strip.description":
    "Rimuove EXIF (fotocamera, numero di serie, date, GPS), XMP, IPTC, commenti, miniature e blocchi di testo PNG, tenendo solo ciò che serve ai decoder. I pixel non vengono toccati né ricodificati; l'orientamento EXIF resta nei metadati perché i visualizzatori raddrizzino la foto.",
  "deid.keepIcc.name": "Mantieni il profilo colore",
  "deid.keepIcc.description":
    "Mantiene il profilo colore ICC incorporato (APP2 nei JPEG, iCCP nei PNG), che descrive i colori della fotocamera e nulla del paziente.",
  "upload.rejectedView":
    "Il nome del file non indica una vista intraorale, o ne indica più d'una: dai a ogni foto un nome con frontale (front), sinistra (sx), destra (dx), superiore (max, sup) o inferiore (mand, inf)",
};

/** The Italian catalog, by message ID. */
export const IT: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(ITALIAN).map(([id, text]) => [`${PACKAGE_ID}.${id}`, text]),
);

/** The English catalog, from the descriptors. */
export const EN: Readonly<Record<string, string>> = Object.fromEntries(
  Object.values(messages).map(({ id, defaultMessage }) => [id, defaultMessage]),
);
