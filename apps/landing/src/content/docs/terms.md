---
title: Terms of use
description: Draft terms of use of the hosted Yggdrasil service, pending legal review.
banner:
  content: <strong data-legal-draft>DRAFT, pending review.</strong> These terms are not in force yet. Text in [square brackets] is a placeholder the operator fills in.
---

:::caution[DRAFT, pending review]
This is a draft for legal review. It is not in force and binds no one until the operator has reviewed it, filled in every placeholder in [square brackets] and removed this notice. Until then, use only public or synthetic data on this service.
:::

These terms apply to the hosted Yggdrasil service at [PLACEHOLDER: the service's address, for example `https://ygg.example.org`] ("the service"), run by [PLACEHOLDER: the operator's legal name, address and registration details] ("the operator"). Yggdrasil itself is free software under the GNU AGPL v3.0; these terms cover the service, not the software.

By signing in, sending a project request or using a project on the service, you accept these terms. If you act for an institution, you confirm that you may do so.

## 1. What the service is for

- **Research only.** The service is for medical imaging research: collecting, viewing, annotating, processing and exporting images and the data that goes with them.
- **Not a medical device.** The service and its tools are not a medical device. Do not use them, or anything they produce (annotations, measurements, processor outputs), for diagnosis, treatment or any other clinical decision about a person.
- **Projects.** The operator provides project spaces on request. A project is approved, with its quotas and duration, case by case; the service is non-profit and has no price list.

## 2. Responsibility for the data

- **The project's institution and its members are responsible for the data they upload.** That includes approval by an ethics committee where one is required, the lawful basis for processing it, informing the people the data is about, and de-identifying it before upload.
- **De-identification is your responsibility.** The browser de-identifies file metadata (for example DICOM headers) before upload. It does **not** remove identifying information burned into the pixels (text on an image, faces in a head scan, a photo of a wristband). Check what you upload.
- **Never upload direct identifiers.** Patients are known to the service only by the pseudonym codes your site assigns. Keep the mapping between real identities and pseudonyms at your site; it is never uploaded.
- **The operator hosts project data on behalf of the project's institution**, under a data processing agreement between them (see the [privacy notice](/privacy/)). [PLACEHOLDER: confirm with the DPO and reference the data processing agreement template.]

## 3. Synthetic or public data only until the cryptography review

Until the external review of Yggdrasil's cryptography has passed, upload **only synthetic data or data that is already public**. No real patient data, de-identified or not, may be uploaded before then. The operator announces on [PLACEHOLDER: where the operator announces it, for example the status page or the landing page] when the review has passed and these terms have been updated.

## 4. Encryption, keys and data that cannot be recovered

- Files and descriptive data are encrypted in your browser with keys that only the project's members hold. The operator cannot read them, and cannot restore access to them.
- **If every admin of a project loses access to their keys, the project's data cannot be recovered by anyone, the operator included.** Each project has at least two admins. Keep your printed recovery code safe and register a passkey.
- **Deletion is final.** Deleted patients, studies, series, files and annotations, and deleted projects, cannot be restored by the operator. Encrypted backups do not change this: they are useless without the members' keys.
- The service stores some data in readable form so that it can work: sizes, counts, times, roles and the other metadata listed in the [privacy notice](/privacy/). Exports that a project admin asks the service to package are readable on the server until their link expires.

### Exports

- **The service's export worker can see what it exports.** When a project uses the service's own export worker (the default), that worker decrypts the chosen data on the operator's machines to package it, so **the operator can see the exported data while it is packaged**. The admin is told so before every such export, and the project's audit log records it. A project that does not accept this registers an export worker its institution runs instead.
- **An export archive is unencrypted** on the server until its link expires (1 to 30 days, as the admin chose) or is revoked; the operator then deletes it and keeps no backup of it.
- **The admin who starts an export is responsible for the exported data**: that exporting it is allowed (by the ethics approval, the data processing agreement and the law), and for **whom they give the link** and, if they protect it, its code. Anyone holding the link can download the archive until it expires; treat it as you would the data. Revoke the link if it reaches someone it should not.
- Once downloaded, the exported data is outside the service: these terms and the service's deletion no longer reach it. [PLACEHOLDER, for legal review: the institution's obligations for exported data.]

## 5. Service level

- The service is provided **as is, on a best-effort basis, with no service level**: no guaranteed availability, performance or support response time.
- The operator runs it on redundant, secured infrastructure, announces maintenance in advance where possible, and tells users about known risks.
- **Quotas** (storage, members, processors) are set per project at approval. The operator may refuse uploads beyond them.
- Keep your own copy of anything you cannot afford to lose. The operator is not responsible for lost keys or lost data.

## 6. Acceptable use

You must not:

- upload data you have no right to process, or data the project was not approved for;
- try to identify the people the data is about;
- try to read data of projects you are not a member of, or to get around access controls, quotas or rate limits;
- disrupt the service, probe it for weaknesses outside the [security policy](/security/), or use it to store or distribute unrelated content or malware;
- share your account or your recovery code.

Report security problems as the [security policy](/security/) describes.

## 7. Suspension and ending a project

- The operator may suspend a project or an account that breaks these terms, puts the service or other users at risk, or is subject to a legal obligation, and tells its admins why unless the law forbids it. A suspended project keeps its data.
- A project ends when its agreed duration is over or its admins ask. Its admins are told beforehand, so that they can export what they need; the operator then deletes the project, which makes its data unreadable for good.
- You may stop using the service at any time. [PLACEHOLDER: how a user asks for their account to be closed.]

## 8. Liability

[PLACEHOLDER, for legal review: the limitation of the operator's liability allowed by the applicable law, given that the service is free of charge and best-effort.]

## 9. Changes to these terms

The operator may change these terms. It announces changes at least [PLACEHOLDER: notice period, for example 30 days] before they apply, by email to project admins and on this page, except for changes the law requires sooner. The date below shows the current version.

## 10. Governing law and courts

[PLACEHOLDER, for legal review: these terms are governed by Italian law, and the courts of Modena, Italy, have jurisdiction, without prejudice to the mandatory rights of consumers.]

## 11. Contact

- The operator: [PLACEHOLDER: contact email address].
- Security problems: the [security policy](/security/).
- Personal data: the [privacy notice](/privacy/).

*Version: draft, [PLACEHOLDER: date it takes effect].*
