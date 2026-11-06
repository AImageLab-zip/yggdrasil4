/**
 * The plugin's messages, in English (each an ID and its text) and in Italian. `scripts/package.ts`
 * writes them as the package's catalogs, `dist/messages.en.json` and `dist/messages.it.json`
 * (plugin API 1.10.0): the app merges the one of its language into its own, so the plugin's
 * components format them with the app's React Intl, and the app translates the type's name,
 * description and example by the IDs the type names. Every ID starts with the package's ID and a
 * dot, as the catalog requires. Data only, no imports: the package script reads it too.
 */
export const messages = {
  name: { id: "org.example.rating.name", defaultMessage: "Star rating" },
  description: {
    id: "org.example.rating.description",
    defaultMessage: "A rating from one star to a maximum the task sets.",
  },
  example: { id: "org.example.rating.example", defaultMessage: "Image quality, from 1 to 5" },
  stars: {
    id: "org.example.rating.stars",
    defaultMessage: "{count, plural, one {# star} other {# stars}}",
  },
  max: { id: "org.example.rating.max", defaultMessage: "Most stars" },
  maxHelp: {
    id: "org.example.rating.maxHelp",
    defaultMessage: "Readers give from one star to this many (2 to 10).",
  },
} as const;

/** The English catalog, from the messages. */
export const EN: Readonly<Record<string, string>> = Object.fromEntries(
  Object.values(messages).map(({ id, defaultMessage }) => [id, defaultMessage]),
);

/** The Italian catalog: the same IDs, with the same arguments. */
export const IT: Readonly<Record<string, string>> = {
  "org.example.rating.name": "Valutazione a stelle",
  "org.example.rating.description": "Una valutazione da una stella a un massimo fissato dal task.",
  "org.example.rating.example": "Qualità dell'immagine, da 1 a 5",
  "org.example.rating.stars": "{count, plural, one {# stella} other {# stelle}}",
  "org.example.rating.max": "Stelle al massimo",
  "org.example.rating.maxHelp": "I lettori danno da una stella a questo numero (da 2 a 10).",
};
