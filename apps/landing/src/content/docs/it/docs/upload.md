---
title: Preparare i dati da caricare
description: Come organizzare una cartella perché la pagina Carica dati e il comando ygg trovino i pazienti, gli studi, le serie e le visite giusti.
---

La pagina Carica dati (e il [comando `ygg`](/it/docs/cli/), che segue le stesse regole) legge ciò che scegli o trascini: singoli file, una cartella o più cartelle insieme. Raggruppa i file in **pazienti**, nei loro **studi** e nelle **serie** di ogni studio, e mostra il risultato prima di caricare qualsiasi cosa. Nulla lascia il tuo computer finché non premi Carica: puoi prima controllare ogni paziente, correggere ciò che la pagina ha ipotizzato ed escludere dei file.

Come vengono raggruppati i file dipende dal loro formato.

## DICOM: qualsiasi struttura

I file DICOM dicono a quale paziente, studio e serie appartengono (Patient ID, Study e Series Instance UID), quindi la struttura delle cartelle non conta. Scegli la cartella scritta da uno scanner o da un'esportazione PACS così com'è: sottocartelle, file senza estensione e un `DICOMDIR` vanno bene (il `DICOMDIR` stesso viene escluso; le immagini che elenca vengono lette).

- Ogni serie diventa una serie, ogni istanza un'immagine della serie.
- La Modality (0008,0060) della serie sceglie la modalità del progetto che la accetta ([Formati supportati](/it/docs/formats/#modalità)), e la sua descrizione sceglie la sequenza quando il progetto ne ha (`AX T1 POST` → T1c).
- Il Patient ID è l'ID reale: viene mostrato a te e scritto nel tuo file di corrispondenza, mai caricato.

## Altri formati: una cartella per paziente

NIfTI, NRRD, PNG, JPEG, HEIC, video, vetrini, mesh e file di segnali non indicano il paziente. Quindi:

- **La cartella che contiene un file è il suo paziente**, e il suo nome è l'ID reale del paziente. Metti i file di ogni paziente direttamente in una cartella con il nome del paziente.
- **Ogni file è una serie** (una coppia NIfTI `.hdr`/`.img`, un'intestazione NRRD separata con i suoi dati, un record WFDB: una serie).
- **Il nome del file sceglie la sequenza**: una parola del nome che inizia con l'ID o il nome di una sequenza (`P001_t1ce.nii.gz` → T1c, `P001_flair.nii.gz` → FLAIR). Dai ai file i nomi delle sequenze definite dal progetto.
- I file scelti sciolti, fuori da qualsiasi cartella, vanno tutti a un solo paziente.

```text
dataset/
├── P001/
│   ├── P001_t1.nii.gz
│   ├── P001_t1ce.nii.gz
│   ├── P001_t2.nii.gz
│   └── P001_flair.nii.gz
└── P002/
    ├── P002_t1.nii.gz
    └── …
```

Scegli `dataset`: due pazienti, P001 e P002, uno studio ciascuno, quattro serie ciascuno.

Conta solo l'ultima cartella come paziente: in `dataset/P001/baseline/scan.nii.gz` il paziente sarebbe `baseline`. Tieni un solo livello di cartelle dei pazienti, oppure usa la struttura qui sotto per le visite. L'unica eccezione è una cartella con il nome di una delle modalità del progetto (sotto): rappresenta la modalità, e il paziente è la cartella che la contiene.

### Più modalità dello stesso formato

Un progetto può avere più modalità che accettano gli stessi file: panoramiche, teleradiografie e foto intraorali sono tutte PNG o JPEG. Allora è il percorso a scegliere la modalità, in quest'ordine:

1. **Una cartella con il nome di una modalità**, per ID o per nome (contano solo lettere e cifre, quindi `intraoral-photo`, `Intraoral photo` e `INTRAORAL_PHOTO` si equivalgono): `P001/panoramic/scan.png` è una panoramica del paziente P001.
2. **Una parola del nome del file** che inizia con una parola dell'ID o del nome di una modalità, o ne è un'abbreviazione: `P001_teleradiography.jpg`, `P001_ceph.jpg` e `P001_pano.jpg` trovano Teleradiography (cephalogram) e Panoramic.
3. **Una parola della cartella** che contiene il file, allo stesso modo.

Un file il cui percorso non nomina alcuna modalità va alla prima che accetta il suo formato, come prima. Controlla le scelte nella pagina e correggi quelle sbagliate.

```text
dataset/
├── P001/
│   ├── panoramic/P001.png
│   ├── teleradiography/P001.png
│   └── intraoral-photo/
│       ├── frontal.jpg
│       └── left.jpg
└── P002/
    ├── P002_panoramic.png
    ├── P002_teleradiography.png
    └── P002_intraoral_1.jpg
```

Entrambe le strutture danno due pazienti, P001 e P002, uno studio ciascuno.

### Più visite (timepoint)

Quando il progetto ha dei timepoint, ogni studio di un paziente ne riceve uno. Per i formati diversi da DICOM uno studio è una cartella: metti le visite in cartelle parallele, ciascuna con le stesse cartelle dei pazienti.

```text
dataset/
├── baseline/
│   ├── P001/P001_ct.nii.gz
│   └── P002/P002_ct.nii.gz
└── follow-up/
    ├── P001/P001_ct.nii.gz
    └── P002/P002_ct.nii.gz
```

P001 ha due studi, `baseline/P001` e `follow-up/P001`. La pagina assegna agli studi di un paziente i timepoint del progetto in ordine; controlla il timepoint di ogni studio e correggilo dove l'ipotesi è sbagliata.

### Foto e altre immagini 2D

Ogni file immagine è una serie a sé. Metti le foto di un paziente nella sua cartella; nella pagina, **Unisci** riunisce più serie di un paziente in una (ad esempio più foto intraorali in una serie) e **Dividi** fa il contrario.

## Prima di scegliere la cartella

- **Estrai gli archivi.** ZIP e altri archivi non vengono letti: estraili e scegli la cartella.
- **Converti ciò che non è supportato**: MetaImage (`.mha`, `.mhd`) in NIfTI o NRRD, AVI in MP4, vetrini NDPI e MIRAX in TIFF piramidale ([Non supportati](/it/docs/formats/#non-supportati)).
- **Vengono letti solo i formati del progetto.** Un progetto accetta i formati elencati dalle sue modalità (**Impostazioni** › **Modalità**); gli altri file vengono esclusi, ciascuno con il motivo.
- **Gli ID reali dei pazienti restano sul tuo computer.** Ogni paziente riceve uno pseudonimo (dal modello del progetto, scritto da te o da un file di corrispondenza che carichi). La pagina propone di salvare il file di corrispondenza, `real_id,pseudonym`, sul tuo computer; il server non riceve mai gli ID reali.

## Nella pagina

Dopo la scansione, ogni paziente è una scheda con i suoi studi e le sue serie. Prima di caricare puoi:

- dare o cambiare lo pseudonimo, e compilare il modulo clinico del paziente quando il progetto ne ha uno;
- spuntare **Dai alle serie il nome dei loro file** per tenere il nome di ogni file (senza estensione) come descrizione della sua serie, cifrata come il resto, come `--name-series` del comando: le serie si distinguono poi tra loro, per esempio un'arcata inferiore e una superiore, come richiedono i processori delle scansioni intraorali. Solo se i nomi dei file non identificano nessuno;
- impostare il timepoint di ogni studio, e la modalità e la sequenza di ogni serie;
- unire o dividere le serie, ed escludere una serie;
- guardare le immagini che la pagina segnala (testo impresso nei pixel), mascherare ciò che non va caricato, o escludere la serie. Non serve confermare nulla: caricando dichiari che i dati sono anonimi, e le serie segnalate vengono caricate con le segnalazioni registrate.

La pagina avvisa quando a uno studio manca una serie che il progetto richiede. La pagina gestisce anche caricamenti grandi, con migliaia di pazienti: mostra i pazienti e la revisione una pagina alla volta e, durante il caricamento, un riepilogo (i file e i pazienti rimasti, il tempo rimanente, una barra per modalità e le serie non riuscite) invece di una riga per file; il [comando `ygg`](/it/docs/cli/), che legge le cartelle allo stesso modo, è adatto ai caricamenti automatizzati o eseguiti su un server.
