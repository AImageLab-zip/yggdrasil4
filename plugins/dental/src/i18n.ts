/**
 * The plugin's own message catalogs, English and Italian. The app's catalogs cover the app and
 * its built-in plugins only, so a catalog plugin brings its texts: each message is a descriptor
 * (an ID and its English text), `IT` translates them ID by ID, and `useT()` formats them in the
 * app's language with a React Intl instance of the plugin's own (`createIntl`, from the host's
 * React Intl), so a missing ID never reaches the app's catalogs. `tests/i18n.test.ts` checks that
 * both catalogs hold the same IDs with the same arguments.
 */
import { host } from "@yggdrasil/plugin-api/author";
import type { IntlShape } from "react-intl";

export interface Message {
  readonly id: string;
  readonly defaultMessage: string;
}

const m = (id: string, defaultMessage: string): Message => ({ id, defaultMessage });

export const messages = {
  // Statuses of a tooth, and their one- to three-letter marks on the chart.
  statusPresent: m("dental.status.present", "Present"),
  statusMissing: m("dental.status.missing", "Missing"),
  statusImplant: m("dental.status.implant", "Implant"),
  statusCrown: m("dental.status.crown", "Crown"),
  statusRootRemnant: m("dental.status.rootRemnant", "Root remnant"),
  statusImpacted: m("dental.status.impacted", "Impacted"),
  statusDeciduous: m("dental.status.deciduous", "Retained deciduous"),
  markPresent: m("dental.mark.present", "P"),
  markMissing: m("dental.mark.missing", "M"),
  markImplant: m("dental.mark.implant", "I"),
  markCrown: m("dental.mark.crown", "C"),
  markRootRemnant: m("dental.mark.rootRemnant", "RR"),
  markImpacted: m("dental.mark.impacted", "Imp"),
  markDeciduous: m("dental.mark.deciduous", "D"),

  // The chart's halves of a row, by quadrant.
  quadrant1: m("dental.quadrant.1", "Upper right"),
  quadrant2: m("dental.quadrant.2", "Upper left"),
  quadrant3: m("dental.quadrant.3", "Lower left"),
  quadrant4: m("dental.quadrant.4", "Lower right"),
  quadrant5: m("dental.quadrant.5", "Upper right, deciduous"),
  quadrant6: m("dental.quadrant.6", "Upper left, deciduous"),
  quadrant7: m("dental.quadrant.7", "Lower left, deciduous"),
  quadrant8: m("dental.quadrant.8", "Lower right, deciduous"),
  patientRight: m("dental.chart.patientRight", "Patient's right"),
  patientLeft: m("dental.chart.patientLeft", "Patient's left"),

  // The reader's control.
  tooth: m("dental.chart.tooth", "Tooth {tooth}"),
  toothStatus: m("dental.chart.toothStatus", "Tooth {tooth}: {status}"),
  notCharted: m("dental.chart.notCharted", "Not charted"),
  statusOf: m("dental.chart.statusOf", "Status of tooth {tooth}"),
  pickTooth: m(
    "dental.chart.pickTooth",
    "Choose a tooth, then its status. On a tooth, the digits 1 to {count} set its status and 0 clears it.",
  ),
  fillRest: m("dental.chart.fillRest", "Mark the uncharted teeth: {status}"),
  charted: m(
    "dental.chart.charted",
    "{count, plural, one {# tooth charted} other {# teeth charted}}",
  ),
  noneCharted: m("dental.chart.noneCharted", "No tooth charted"),

  // The bundled guide: how teeth are numbered.
  guideTitle: m("dental.guide.title", "How teeth are numbered (FDI)"),
  guideText: m(
    "dental.guide.text",
    "Each tooth has two digits: its quadrant, then its place from the midline. The chart shows the patient's right on your left, as you face the patient.",
  ),
  guideFigure: m(
    "dental.guide.figure",
    "FDI chart: quadrants 1 and 2 above, 4 and 3 below; teeth numbered from the midline",
  ),

  // The wizard's editors.
  dentition: m("dental.editor.dentition", "Dentition"),
  dentitionHelp: m("dental.editor.dentitionHelp", "Which teeth the chart shows."),
  dentitionPermanent: m("dental.dentition.permanent", "Permanent (11–48)"),
  dentitionDeciduous: m("dental.dentition.deciduous", "Deciduous (51–85)"),
  dentitionMixed: m("dental.dentition.mixed", "Mixed (both)"),
  statuses: m("dental.editor.statuses", "Statuses readers record"),
  statusesHelp: m("dental.editor.statusesHelp", "At least one."),

  // The photo set's views and viewer.
  viewFrontal: m("dental.view.frontal", "Frontal"),
  viewLeftBuccal: m("dental.view.leftBuccal", "Left buccal"),
  viewRightBuccal: m("dental.view.rightBuccal", "Right buccal"),
  viewUpperOcclusal: m("dental.view.upperOcclusal", "Upper occlusal"),
  viewLowerOcclusal: m("dental.view.lowerOcclusal", "Lower occlusal"),
  photo: m("dental.viewer.photo", "Intraoral photo {index} of {count}"),
  previous: m("dental.viewer.previous", "Previous photo"),
  next: m("dental.viewer.next", "Next photo"),
  decoding: m("dental.viewer.decoding", "Decoding the photo…"),
  noDecoder: m(
    "dental.viewer.noDecoder",
    "This browser cannot decode photos in memory: it lacks WebCodecs' ImageDecoder. Open the series in a recent Chrome, Edge or Firefox.",
  ),
  decodeFailed: m("dental.viewer.decodeFailed", "The photo could not be decoded."),
  empty: m("dental.viewer.empty", "This series holds no photo."),
} as const;

/** The Italian catalog, by message ID. */
export const IT: Readonly<Record<string, string>> = {
  "dental.status.present": "Presente",
  "dental.status.missing": "Assente",
  "dental.status.implant": "Impianto",
  "dental.status.crown": "Corona",
  "dental.status.rootRemnant": "Residuo radicolare",
  "dental.status.impacted": "Incluso",
  "dental.status.deciduous": "Deciduo ritenuto",
  "dental.mark.present": "P",
  "dental.mark.missing": "A",
  "dental.mark.implant": "I",
  "dental.mark.crown": "C",
  "dental.mark.rootRemnant": "RR",
  "dental.mark.impacted": "Inc",
  "dental.mark.deciduous": "D",
  "dental.quadrant.1": "Superiore destro",
  "dental.quadrant.2": "Superiore sinistro",
  "dental.quadrant.3": "Inferiore sinistro",
  "dental.quadrant.4": "Inferiore destro",
  "dental.quadrant.5": "Superiore destro, deciduo",
  "dental.quadrant.6": "Superiore sinistro, deciduo",
  "dental.quadrant.7": "Inferiore sinistro, deciduo",
  "dental.quadrant.8": "Inferiore destro, deciduo",
  "dental.chart.patientRight": "Destra del paziente",
  "dental.chart.patientLeft": "Sinistra del paziente",
  "dental.chart.tooth": "Dente {tooth}",
  "dental.chart.toothStatus": "Dente {tooth}: {status}",
  "dental.chart.notCharted": "Non registrato",
  "dental.chart.statusOf": "Stato del dente {tooth}",
  "dental.chart.pickTooth":
    "Scegli un dente, poi il suo stato. Su un dente, le cifre da 1 a {count} ne impostano lo stato e 0 lo cancella.",
  "dental.chart.fillRest": "Segna i denti non registrati: {status}",
  "dental.chart.charted": "{count, plural, one {# dente registrato} other {# denti registrati}}",
  "dental.chart.noneCharted": "Nessun dente registrato",
  "dental.guide.title": "Come si numerano i denti (FDI)",
  "dental.guide.text":
    "Ogni dente ha due cifre: il quadrante, poi la posizione dalla linea mediana. Lo schema mostra la destra del paziente alla tua sinistra, come guardandolo di fronte.",
  "dental.guide.figure":
    "Schema FDI: quadranti 1 e 2 in alto, 4 e 3 in basso; denti numerati dalla linea mediana",
  "dental.editor.dentition": "Dentizione",
  "dental.editor.dentitionHelp": "Quali denti mostra lo schema.",
  "dental.dentition.permanent": "Permanente (11–48)",
  "dental.dentition.deciduous": "Decidua (51–85)",
  "dental.dentition.mixed": "Mista (entrambe)",
  "dental.editor.statuses": "Stati che i lettori registrano",
  "dental.editor.statusesHelp": "Almeno uno.",
  "dental.view.frontal": "Frontale",
  "dental.view.leftBuccal": "Laterale sinistra",
  "dental.view.rightBuccal": "Laterale destra",
  "dental.view.upperOcclusal": "Occlusale superiore",
  "dental.view.lowerOcclusal": "Occlusale inferiore",
  "dental.viewer.photo": "Foto intraorale {index} di {count}",
  "dental.viewer.previous": "Foto precedente",
  "dental.viewer.next": "Foto successiva",
  "dental.viewer.decoding": "Decodifica della foto…",
  "dental.viewer.noDecoder":
    "Questo browser non sa decodificare le foto in memoria: non ha l'ImageDecoder di WebCodecs. Apri la serie in un Chrome, Edge o Firefox recente.",
  "dental.viewer.decodeFailed": "Non è stato possibile decodificare la foto.",
  "dental.viewer.empty": "Questa serie non contiene foto.",
};

/** The English catalog, from the descriptors. */
export const EN: Readonly<Record<string, string>> = Object.fromEntries(
  Object.values(messages).map(({ id, defaultMessage }) => [id, defaultMessage]),
);

const CATALOGS: Readonly<Record<"en" | "it", Readonly<Record<string, string>>>> = {
  en: EN,
  it: IT,
};

/** The plugin's language for an app locale: Italian for `it`, `it-IT`…, English otherwise. */
export const languageOf = (locale: string): "en" | "it" =>
  locale.toLowerCase().split("-")[0] === "it" ? "it" : "en";

const intls = new Map<string, IntlShape>();

/** The plugin's React Intl instance for `language`, made once. */
function intlFor(language: "en" | "it"): IntlShape {
  let intl = intls.get(language);
  if (!intl) {
    intl = host().intl.createIntl({
      locale: language,
      defaultLocale: "en",
      messages: CATALOGS[language],
    });
    intls.set(language, intl);
  }
  return intl;
}

export type Translate = (
  message: Message,
  values?: Readonly<Record<string, string | number>>,
) => string;

/** Formats the plugin's messages in the app's language (a hook: it reads the app's locale). */
export function useT(): { t: Translate; intl: IntlShape } {
  const locale = host().intl.useIntl().locale;
  const intl = intlFor(languageOf(locale));
  return { t: (message, values) => intl.formatMessage(message, values), intl };
}
