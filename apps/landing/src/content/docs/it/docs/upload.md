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

Conta solo l'ultima cartella come paziente: in `dataset/P001/baseline/scan.nii.gz` il paziente sarebbe `baseline`. Tieni un solo livello di cartelle dei pazienti, oppure usa la struttura qui sotto per le visite.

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
- impostare il timepoint di ogni studio, e la modalità e la sequenza di ogni serie;
- unire o dividere le serie, ed escludere una serie;
- controllare le immagini che la pagina segnala (testo impresso nei pixel): **Prossimo da controllare** le porta una alla volta, e **Conferma le altre…** conferma tutte le restanti insieme, dopo che dichiari di averle controllate in un altro visualizzatore o che i pixel identificativi verranno gestiti dopo il caricamento (il caricamento registra quali serie sono state confermate così).

La pagina avvisa quando a uno studio manca una serie che il progetto richiede. La pagina gestisce anche caricamenti grandi, con migliaia di pazienti; il [comando `ygg`](/it/docs/cli/), che legge le cartelle allo stesso modo, è adatto ai caricamenti automatizzati o eseguiti su un server.
