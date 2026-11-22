/**
 * The strings of the landing site's own pages (the landing page, the security policy's frame, the
 * header and footer) in every language the site has. The docs are Starlight content, one
 * file per language under `src/content/docs/<locale>/`; Starlight's own interface strings come with
 * Starlight.
 *
 * `en` is the source; every other language is typed `Dictionary`, so TypeScript fails on a missing
 * or extra key. Translations follow the glossary in `docs/i18n-glossary.md`.
 */

export const languages = ["en", "it"] as const;
export type Lang = (typeof languages)[number];

/** Each language's name, in that language (the language switch). */
export const languageNames: Record<Lang, string> = { en: "English", it: "Italiano" };

/** A same-site path in `lang`: English at the root, every other language under `/<lang>/`. */
export function localePath(lang: Lang, path: string): string {
  return lang === "en" ? path : `/${lang}${path}`;
}

/** The language of a same-site path (`/it/…` is Italian, the rest English). */
export function langOf(pathname: string): Lang {
  return languages.find((lang) => lang !== "en" && pathname.startsWith(`/${lang}/`)) ?? "en";
}

/** The same page in `lang`, from a path in any language. */
export function translatePath(pathname: string, lang: Lang): string {
  const from = langOf(pathname);
  const bare = from === "en" ? pathname : pathname.slice(from.length + 1);
  return localePath(lang, bare);
}

const en = {
  meta: {
    title: "Yggdrasil by AImageLab: medical imaging, encrypted in the browser",
    description:
      "An open-source platform to collect, view, annotate, process and export medical images. Files are de-identified and encrypted in the browser, so the server stores data it cannot read.",
  },
  layout: {
    skip: "Skip to content",
    home: "Yggdrasil by AImageLab, home",
    mainNav: "Main",
    nav: {
      privacy: "Privacy",
      howItWorks: "How it works",
      modalities: "Modalities",
      docs: "Docs",
    },
    signIn: "Sign in",
    request: "Request a project",
    developedBy: "Developed by",
  },
  footer: {
    label: "Site",
    docs: "Docs",
    status: "Status",
    security: "Security policy",
    privacy: "Privacy notice",
    terms: "Terms of use",
    source: "Source code (AGPL-3.0)",
  },
  hero: {
    titleStart: "Medical images for research,",
    titleNowrap: "de-identified",
    titleEnd: "and encrypted in your browser.",
    lede: "Yggdrasil is an open-source platform to collect, view, annotate, process and export imaging data. The server stores ciphertext: only the members of a project can read its images and annotations.",
    request: "Request a project",
    signIn: "Sign in",
    tryDemo: "Try the demo",
    selfHost: "Self-host it",
    institution: (name: string) => `This installation is run by ${name}. `,
    developedBy: "Developed by",
    university: ", University of Modena and Reggio Emilia.",
    shotAlt:
      "A looping video of the Yggdrasil viewer on public data: a chest CT in axial, sagittal and coronal views, swept through the lungs with a processor's lung segmentation in green and blue; its volume rendering turning; a glioblastoma MRI in four sequences scrolled through the tumour; and a dermoscopy lesion outlined point by point with the polygon tool.",
    caption:
      "The viewer on public data: a CT with a processor's lung segmentation, its volume rendering, a four-sequence brain MRI, and a lesion outlined by hand.",
    pause: "Pause video",
    play: "Play video",
    credits: "Images from public research datasets:",
    datasets: [
      {
        name: "LIDC-IDRI",
        href: "https://doi.org/10.7937/K9/TCIA.2015.LO9QL9SX",
        licence: "CC BY 3.0",
      },
      { name: "UPENN-GBM", href: "https://doi.org/10.7937/TCIA.709X-DN49", licence: "CC BY 4.0" },
      { name: "ISIC Archive", href: "https://www.isic-archive.com/", licence: "CC0" },
    ],
  },
  privacy: {
    title: "We store data we cannot read",
    lede: "Your files are de-identified and encrypted in your browser before anything is uploaded. Here is what happens to one CT series.",
    guaranteesTitle: "What the design guarantees",
    guarantees: [
      "Identifying metadata is removed on your device before anything is uploaded: DICOM follows the PS3.15 Annex E profile; other formats lose their header text, embedded metadata and original file names.",
      "Each project has its own key. Only members' devices hold it, unlocked by a known device or a passkey. Signing in with an email code never unlocks data.",
      "Processors receive keys only for the inputs of their jobs, unless a project admin grants more, which every member sees.",
      "The encryption format is published with test vectors and uses audited libraries only.",
    ],
    modelLink: "Read the privacy and security model",
    limitsTitle: "The honest limits",
    limits: [
      "The operator sees sizes, counts, timing, modality types, task progress and the other metadata the specification lists, but not the content.",
      "Identifying text burned into pixels, or a face in a head scan, is the uploader's to remove. The upload screen flags the known risks.",
      "Exports leave the encryption on purpose: an export worker decrypts what an admin chose into a plain archive, kept until its link expires.",
      "Every member of a project holds its key; a removed member may keep data they had already opened.",
      "The server delivers the web app, so a malicious operator could ship altered code. Self-hosting removes that trust.",
      "If every admin of a project loses access to their keys, nobody can recover the data, AImageLab included.",
    ],
  },
  flow: {
    label: "What happens to a file when it is uploaded",
    institution: "City General Hospital",
    emptied: "emptied",
    removed: "removed",
    fileTitle: "On your computer",
    fileText: "A CT series as the scanner wrote it: names and IDs in its headers.",
    browserTitle: "In your browser",
    browserText:
      "Identifying tags are removed and the patient gets a pseudonym. You review what changes, then every file is encrypted with the project's key.",
    browserSummary: [
      "PatientName and PatientID are replaced by the pseudonym CHE-014.",
      "PatientBirthDate and StudyDate are emptied; InstitutionName is removed.",
      "The image and the remaining tags are encrypted with the project's key.",
    ],
    serverTitle: "On the server",
    serverText:
      "Ciphertext only. The server sees sizes, counts and timing, never names, pixels or annotations.",
    readable: "Readable",
    readableValue: "1 series, 133 files, 70.0 MB, uploaded 14:02",
    notReadable: "Not readable",
    notReadableValue: "Patient, images, annotations, forms",
  },
  howItWorks: {
    title: "How it works",
    lede: "One project, five steps. A versioned manifest says which modalities the project accepts, which tasks its annotators see and which processors run; each page of the app has a guided tour.",
    steps: {
      collect: {
        name: "Collect",
        text: "Drop files or folders. The browser groups them into patients, studies and series, removes identifying metadata, shows you what it removed, then encrypts and uploads.",
        alt: "The upload review for one CT series of 133 files: the patient's name and ID are replaced by the pseudonym CHE-014, seven UIDs are replaced, the study and acquisition dates are emptied and 15 other fields are removed.",
      },
      view: {
        name: "View",
        text: "Volumes open in multiplanar views with crosshairs, a volume rendering and hanging protocols; 2D images and forms open beside them. Decryption happens in the browser.",
        alt: "The workspace with a public brain MRI study of a glioblastoma: its four sequences, T1, T1c, T2 and FLAIR, in a two by two grid, each showing a tumour with oedema, and the tumour segmentation task.",
      },
      annotate: {
        name: "Annotate",
        text: "The project's tasks sit next to the image: choices, scales, measurements, shapes and segmentations, each with its guideline. Work saves itself, and other annotators can correct it.",
        alt: "A dermoscopy image of a pigmented skin lesion with its outline drawn as a polygon, and the task panel listing the outline.",
      },
      process: {
        name: "Process",
        text: "Processors, your models on your machines, claim jobs over HTTPS, decrypt only the inputs they are granted, and post results as proposals for people to correct.",
        alt: "The Processors page: a registered lung segmentation processor with per-job access, and its job on a CT series, succeeded.",
      },
      export: {
        name: "Release",
        text: "An admin freezes a citable snapshot or releases a chosen part of the data: an export worker the project trusts decrypts it into open formats such as DICOM SEG, NIfTI, nnU-Net and COCO, with a dataset card, behind a link that expires.",
        alt: "The Export page: this server's export worker registered, and the form to choose patients, tasks and labels for a new export.",
      },
    },
  },
  modalities: {
    title: "Modalities and annotation types",
    lede: "Modalities and annotation types are plugins with a public contract, so new ones do not change the core. These pictures are the app on public research data.",
    shots: {
      ctMpr: {
        title: "CT in three planes",
        text: "A chest CT, crosshairs in the right lung, a processor's lung segmentation overlaid.",
        alt: "Axial, sagittal and coronal views of a chest CT, with the right lung shown in green and the left in blue.",
      },
      ct3d: {
        title: "Volume rendering",
        text: "The same CT rendered in 3D.",
        alt: "A volume rendering of the chest CT showing the spine and ribs.",
      },
      brainGrid: {
        title: "Brain MRI, four sequences",
        text: "T1, T1 with contrast, T2 and FLAIR side by side, navigation linked.",
        alt: "Four brain MRI sequences of a glioblastoma in a two by two grid, each showing the tumour and its oedema.",
      },
      photo: {
        title: "Photos and dermoscopy",
        text: "Photos, dermoscopy and other 2D images, with shapes drawn on them.",
        alt: "A dermoscopy image of a pigmented skin lesion with its outline.",
      },
    },
    modalitiesTitle: "Modalities",
    modalities: [
      { name: "Volumes", detail: "CT, MRI, CBCT and PET/CT, from DICOM, NIfTI or NRRD" },
      {
        name: "2D images",
        detail: "Radiographs, panoramic and cephalometric images, mammograms, photos",
      },
      { name: "Forms", detail: "Clinical forms for a patient or a visit, with or without images" },
    ],
    annotationsTitle: "Annotation types",
    annotations: [
      { name: "Classification", types: "Single and multiple choice, yes or no, ordinal scales" },
      { name: "Values", types: "Free text, numbers with a unit" },
      { name: "Geometry", types: "Points, boxes, polygons, in 2D and on volumes" },
      {
        name: "Segmentation",
        types: "Labelmaps painted with brushes, thresholds and interpolation",
      },
    ],
  },
  use: {
    title: "Use it",
    requestTitle: "Request a project here",
    requestText:
      "Each installation belongs to one institution and holds only that institution's projects; partners from elsewhere join them as invited members.",
    requestInstitution: (name: string) => `This one is run by ${name}.`,
    requestAgreed: "Storage, members, processors and duration are agreed for each project.",
    requestForm:
      "The form asks about you, the project, its modalities, data volume, annotators, ethics approval and duration. Your email is verified with a code. Every project admin and uploader is responsible for the data they upload, including its de-identification and its legal basis.",
    request: "Request a project",
    ownTitle: "Run your own",
    ownText:
      "Another institution runs its own installation of the same release, with no closed features: one machine with Docker Compose, its own storage and its own keys. Its data never reaches this one.",
    installGuide: "Read the install guide",
  },
  openSource: {
    title: "Open source",
    source: {
      title: "Source code",
      text: "AGPL-3.0 only, free for research use. No CLA.",
    },
    specs: {
      title: "Specifications",
      text: "Manifest, annotations, plugins, processors and the YGG1 format.",
    },
    sdk: { title: "Processor SDK", text: "Run your model on a project's data in Python." },
    contributing: {
      title: "Contributing",
      text: "Contributions under the Developer Certificate of Origin.",
    },
  },
  cite: {
    title: "How to cite",
    noPaper: "No paper describes Yggdrasil 4 yet. Until one does, cite the software.",
    repository: "The source code repository",
  },
  team: {
    title: "Team, partners and sponsors",
    team: "Team",
    developedBy: "Yggdrasil is developed by",
    lab: "AImageLab, University of Modena and Reggio Emilia",
    roles: { lead: "Lead developer", maintainer: "Maintainer" },
    partners: "Partners",
    sponsorsTitle: "Sponsors and funding",
    sponsorsText:
      "Donations and sponsorships fund development. Sponsors at the Supporter, Lab and Institution tiers are listed here and in the README, never inside the annotation workspace, and sponsorship confers no control over the roadmap.",
    tiers: { Institution: "Institution", Lab: "Lab", Supporter: "Supporter" },
    sponsorContact: "To sponsor the project, contact",
    licenceTitle: "Licensing",
    licenceText:
      "Research use is free under the AGPL-3.0. Companies support development and hosting through sponsorship. For a use the AGPL does not fit, such as a closed product, AImageLab offers a separate licence, agreed case by case.",
    licenceContact: "For a separate licence, contact",
    fundedBy: "Funded by",
  },
  security: {
    title: "Security policy",
    description: "How to report a vulnerability in Yggdrasil privately.",
    reportStart: "Report vulnerabilities privately at",
    reportMiddle: ". The same contact is in",
    /** Shown where the policy below is in another language than the page; empty in English. */
    originalLanguage: "",
  },
};

export type Dictionary = typeof en;

const it: Dictionary = {
  meta: {
    title: "Yggdrasil by AImageLab: imaging medico, cifrato nel browser",
    description:
      "Una piattaforma open source per raccogliere, visualizzare, annotare, elaborare ed esportare immagini mediche. I file sono de-identificati e cifrati nel browser, quindi il server conserva dati che non può leggere.",
  },
  layout: {
    skip: "Vai al contenuto",
    home: "Yggdrasil by AImageLab, pagina iniziale",
    mainNav: "Principale",
    nav: {
      privacy: "Privacy",
      howItWorks: "Come funziona",
      modalities: "Modalità",
      docs: "Documentazione",
    },
    signIn: "Accedi",
    request: "Richiedi un progetto",
    developedBy: "Sviluppato da",
  },
  footer: {
    label: "Sito",
    docs: "Documentazione",
    status: "Stato del servizio",
    security: "Politica di sicurezza",
    privacy: "Informativa sulla privacy",
    terms: "Condizioni d'uso",
    source: "Codice sorgente (AGPL-3.0)",
  },
  hero: {
    titleStart: "Immagini mediche per la ricerca,",
    titleNowrap: "de-identificate",
    titleEnd: "e cifrate nel tuo browser.",
    lede: "Yggdrasil è una piattaforma open source per raccogliere, visualizzare, annotare, elaborare ed esportare dati di imaging. Il server conserva solo dati cifrati: soltanto i membri di un progetto possono leggerne le immagini e le annotazioni.",
    request: "Richiedi un progetto",
    signIn: "Accedi",
    tryDemo: "Prova la demo",
    selfHost: "Installalo sul tuo server",
    institution: (name: string) => `Questa installazione è gestita da ${name}. `,
    developedBy: "Sviluppato da",
    university: ", Università degli Studi di Modena e Reggio Emilia.",
    shotAlt:
      "Un video in loop del visualizzatore di Yggdrasil su dati pubblici: una TC del torace nelle viste assiale, sagittale e coronale, percorsa attraverso i polmoni con la segmentazione dei polmoni di un processore in verde e blu; il suo rendering volumetrico che ruota; una RM cerebrale di un glioblastoma in quattro sequenze, scorsa attraverso il tumore; e una lesione dermatoscopica contornata punto per punto con lo strumento poligono.",
    caption:
      "Il visualizzatore su dati pubblici: una TC con la segmentazione dei polmoni di un processore, il suo rendering volumetrico, una RM cerebrale in quattro sequenze e una lesione contornata a mano.",
    pause: "Metti in pausa il video",
    play: "Riproduci il video",
    credits: "Immagini da dataset di ricerca pubblici:",
    datasets: [
      {
        name: "LIDC-IDRI",
        href: "https://doi.org/10.7937/K9/TCIA.2015.LO9QL9SX",
        licence: "CC BY 3.0",
      },
      { name: "UPENN-GBM", href: "https://doi.org/10.7937/TCIA.709X-DN49", licence: "CC BY 4.0" },
      { name: "ISIC Archive", href: "https://www.isic-archive.com/", licence: "CC0" },
    ],
  },
  privacy: {
    title: "Conserviamo dati che non possiamo leggere",
    lede: "I tuoi file vengono de-identificati e cifrati nel tuo browser prima di qualsiasi caricamento. Ecco cosa succede a una serie TC.",
    guaranteesTitle: "Cosa garantisce l'architettura",
    guarantees: [
      "I metadati identificativi vengono rimossi sul tuo dispositivo prima di qualsiasi caricamento: per DICOM si segue il profilo PS3.15 Annex E; gli altri formati perdono il testo delle intestazioni, i metadati incorporati e i nomi originali dei file.",
      "Ogni progetto ha la propria chiave. Solo i dispositivi dei membri la possiedono, sbloccata da un dispositivo noto o da una passkey. L'accesso con un codice via email non sblocca mai i dati.",
      "I processori ricevono le chiavi solo per gli input dei propri job, a meno che un amministratore del progetto non conceda di più, e ogni membro lo vede.",
      "Il formato di cifratura è pubblicato con vettori di test e usa solo librerie sottoposte ad audit.",
    ],
    modelLink: "Leggi il modello di privacy e sicurezza",
    limitsTitle: "I limiti reali",
    limits: [
      "L'operatore vede dimensioni, conteggi, tempi, tipi di modalità, avanzamento delle attività e gli altri metadati elencati nella specifica, ma non il contenuto.",
      "Il testo identificativo impresso nei pixel, o un volto in una scansione della testa, va rimosso da chi carica i dati. La schermata di caricamento segnala i rischi noti.",
      "Le esportazioni escono dalla cifratura di proposito: un worker di esportazione decifra ciò che un amministratore ha scelto in un archivio in chiaro, conservato finché il suo link non scade.",
      "Ogni membro di un progetto ne possiede la chiave; un membro rimosso può conservare i dati che aveva già aperto.",
      "Il server distribuisce l'applicazione web, quindi un operatore malintenzionato potrebbe distribuire codice alterato. Installarla sul proprio server elimina questa fiducia.",
      "Se tutti gli amministratori di un progetto perdono l'accesso alle proprie chiavi, nessuno può recuperare i dati, AImageLab compresa.",
    ],
  },
  flow: {
    label: "Cosa succede a un file quando viene caricato",
    institution: "Ospedale Civile",
    emptied: "svuotato",
    removed: "rimosso",
    fileTitle: "Sul tuo computer",
    fileText: "Una serie TC così come l'ha scritta lo scanner: nomi e ID nelle intestazioni.",
    browserTitle: "Nel tuo browser",
    browserText:
      "I tag identificativi vengono rimossi e il paziente riceve uno pseudonimo. Rivedi cosa cambia, poi ogni file viene cifrato con la chiave del progetto.",
    browserSummary: [
      "PatientName e PatientID sono sostituiti dallo pseudonimo CHE-014.",
      "PatientBirthDate e StudyDate vengono svuotati; InstitutionName viene rimosso.",
      "L'immagine e i tag rimanenti vengono cifrati con la chiave del progetto.",
    ],
    serverTitle: "Sul server",
    serverText:
      "Solo dati cifrati. Il server vede dimensioni, conteggi e tempi, mai nomi, pixel o annotazioni.",
    readable: "Leggibile",
    readableValue: "1 serie, 133 file, 70,0 MB, caricata alle 14:02",
    notReadable: "Non leggibile",
    notReadableValue: "Paziente, immagini, annotazioni, moduli",
  },
  howItWorks: {
    title: "Come funziona",
    lede: "Un progetto, cinque passaggi. Un manifest versionato stabilisce quali modalità accetta il progetto, quali attività vedono i suoi annotatori e quali processori vengono eseguiti; ogni pagina dell'app ha un tour guidato.",
    steps: {
      collect: {
        name: "Raccogli",
        text: "Trascina file o cartelle. Il browser li raggruppa in pazienti, studi e serie, rimuove i metadati identificativi, ti mostra cosa ha rimosso, poi cifra e carica.",
        alt: "La revisione del caricamento di una serie TC di 133 file: il nome e l'ID del paziente sono sostituiti dallo pseudonimo CHE-014, sette UID sono sostituiti, le date dello studio e dell'acquisizione sono svuotate e altri 15 campi sono rimossi.",
      },
      view: {
        name: "Visualizza",
        text: "I volumi si aprono in viste multiplanari con mirino, un rendering volumetrico e hanging protocol; immagini 2D e moduli si aprono accanto. La decifratura avviene nel browser.",
        alt: "L'area di lavoro con uno studio RM cerebrale pubblico di un glioblastoma: le sue quattro sequenze, T1, T1c, T2 e FLAIR, in una griglia due per due, ognuna con un tumore con edema, e l'attività di segmentazione del tumore.",
      },
      annotate: {
        name: "Annota",
        text: "Le attività del progetto stanno accanto all'immagine: scelte, scale, misure, forme e segmentazioni, ognuna con le sue linee guida. Il lavoro si salva da solo, e altri annotatori possono correggerlo.",
        alt: "Un'immagine dermatoscopica di una lesione cutanea pigmentata con il contorno tracciato come poligono, e il pannello dell'attività che elenca il contorno.",
      },
      process: {
        name: "Elabora",
        text: "I processori, i tuoi modelli sulle tue macchine, prendono in carico i job via HTTPS, decifrano solo gli input a cui hanno accesso e pubblicano i risultati come proposte da correggere.",
        alt: "La pagina Processori: un processore di segmentazione dei polmoni registrato con accesso per singolo job, e il suo job su una serie TC, completato.",
      },
      export: {
        name: "Rilascia",
        text: "Un amministratore congela uno snapshot citabile o rilascia una parte scelta dei dati: un worker di esportazione di cui il progetto si fida la decifra in formati aperti come DICOM SEG, NIfTI, nnU-Net e COCO, con una dataset card, dietro un link che scade.",
        alt: "La pagina Esportazione: il worker di esportazione di questo server registrato, e il modulo per scegliere pazienti, attività ed etichette per una nuova esportazione.",
      },
    },
  },
  modalities: {
    title: "Modalità e tipi di annotazione",
    lede: "Modalità e tipi di annotazione sono plugin con un contratto pubblico, quindi aggiungerne di nuovi non cambia il nucleo. Queste immagini sono l'app su dati di ricerca pubblici.",
    shots: {
      ctMpr: {
        title: "TC in tre piani",
        text: "Una TC del torace, mirino nel polmone destro, la segmentazione dei polmoni di un processore sovrapposta.",
        alt: "Viste assiale, sagittale e coronale di una TC del torace, con il polmone destro in verde e il sinistro in blu.",
      },
      ct3d: {
        title: "Rendering volumetrico",
        text: "La stessa TC resa in 3D.",
        alt: "Un rendering volumetrico della TC del torace che mostra la colonna vertebrale e le costole.",
      },
      brainGrid: {
        title: "RM cerebrale, quattro sequenze",
        text: "T1, T1 con contrasto, T2 e FLAIR affiancate, con navigazione collegata.",
        alt: "Quattro sequenze RM cerebrali di un glioblastoma in una griglia due per due, ognuna con il tumore e il suo edema.",
      },
      photo: {
        title: "Foto e dermatoscopie",
        text: "Foto, dermatoscopie e altre immagini 2D, con forme disegnate sopra.",
        alt: "Un'immagine dermatoscopica di una lesione cutanea pigmentata con il suo contorno.",
      },
    },
    modalitiesTitle: "Modalità",
    modalities: [
      { name: "Volumi", detail: "TC, RM, CBCT e PET/TC, da DICOM, NIfTI o NRRD" },
      {
        name: "Immagini 2D",
        detail: "Radiografie, ortopanoramiche e teleradiografie, mammografie, foto",
      },
      {
        name: "Moduli",
        detail: "Moduli clinici per un paziente o una visita, con o senza immagini",
      },
    ],
    annotationsTitle: "Tipi di annotazione",
    annotations: [
      { name: "Classificazione", types: "Scelta singola e multipla, sì o no, scale ordinali" },
      { name: "Valori", types: "Testo libero, numeri con unità di misura" },
      { name: "Geometria", types: "Punti, riquadri, poligoni, in 2D e sui volumi" },
      {
        name: "Segmentazione",
        types: "Mappe di etichette dipinte con pennelli, soglie e interpolazione",
      },
    ],
  },
  use: {
    title: "Usalo",
    requestTitle: "Richiedi un progetto qui",
    requestText:
      "Ogni installazione appartiene a una sola istituzione e ospita solo i progetti di quell'istituzione; i partner di altre sedi vi partecipano come membri invitati.",
    requestInstitution: (name: string) => `Questa è gestita da ${name}.`,
    requestAgreed:
      "Spazio di archiviazione, membri, processori e durata vengono concordati per ogni progetto.",
    requestForm:
      "Il modulo chiede informazioni su di te, sul progetto, sulle sue modalità, sul volume di dati, sugli annotatori, sull'approvazione etica e sulla durata. La tua email viene verificata con un codice. Ogni amministratore di progetto e ogni persona che carica dati è responsabile dei dati che carica, inclusa la loro de-identificazione e la loro base giuridica.",
    request: "Richiedi un progetto",
    ownTitle: "Gestiscine uno tuo",
    ownText:
      "Un'altra istituzione gestisce la propria installazione della stessa release, senza funzioni chiuse: una macchina con Docker Compose, il proprio spazio di archiviazione e le proprie chiavi. I suoi dati non raggiungono mai questa.",
    installGuide: "Leggi la guida all'installazione",
  },
  openSource: {
    title: "Open source",
    source: {
      title: "Codice sorgente",
      text: "Solo AGPL-3.0, libero per l'uso in ricerca. Nessun CLA.",
    },
    specs: {
      title: "Specifiche",
      text: "Manifest, annotazioni, plugin, processori e il formato YGG1.",
    },
    sdk: {
      title: "SDK dei processori",
      text: "Esegui il tuo modello sui dati di un progetto in Python.",
    },
    contributing: {
      title: "Contribuire",
      text: "Contributi secondo il Developer Certificate of Origin.",
    },
  },
  cite: {
    title: "Come citare",
    noPaper:
      "Nessun articolo descrive ancora Yggdrasil 4. Finché non ce n'è uno, cita il software.",
    repository: "Il repository del codice sorgente",
  },
  team: {
    title: "Team, partner e sponsor",
    team: "Team",
    developedBy: "Yggdrasil è sviluppato da",
    lab: "AImageLab, Università degli Studi di Modena e Reggio Emilia",
    roles: { lead: "Sviluppatore principale", maintainer: "Manutentore" },
    partners: "Partner",
    sponsorsTitle: "Sponsor e finanziamenti",
    sponsorsText:
      "Donazioni e sponsorizzazioni finanziano lo sviluppo. Gli sponsor dei livelli Supporter, Lab e Institution sono elencati qui e nel README, mai nell'area di lavoro di annotazione, e la sponsorizzazione non dà alcun controllo sulla roadmap.",
    tiers: { Institution: "Institution", Lab: "Lab", Supporter: "Supporter" },
    sponsorContact: "Per sponsorizzare il progetto, contatta",
    licenceTitle: "Licenza",
    licenceText:
      "L'uso in ricerca è libero secondo la licenza AGPL-3.0. Le aziende sostengono lo sviluppo e l'hosting tramite sponsorizzazioni. Per un uso a cui la AGPL non si adatta, come un prodotto chiuso, AImageLab offre una licenza separata, concordata caso per caso.",
    licenceContact: "Per una licenza separata, contatta",
    fundedBy: "Finanziato da",
  },
  security: {
    title: "Politica di sicurezza",
    description: "Come segnalare privatamente una vulnerabilità in Yggdrasil.",
    reportStart: "Segnala le vulnerabilità privatamente a",
    reportMiddle: ". Lo stesso contatto è in",
    originalLanguage:
      "La politica che segue è in inglese, la lingua del repository da cui proviene.",
  },
};

const dictionaries: Record<Lang, Dictionary> = { en, it };

/** The strings of `lang`. */
export const t = (lang: Lang): Dictionary => dictionaries[lang];
