---
title: Privacy and security model
description: What Yggdrasil encrypts, who holds the keys, what the operator still sees, and the limits of the design.
---

**Your files are de-identified and encrypted in your browser. The server stores data it cannot read.** This page explains how, and where the promise ends.

:::caution[Pre-release]
An external review of the cryptography is a release gate. Until it has passed, use only public or synthetic data.
:::

## De-identification happens on your device

Before anything is uploaded, the browser removes identifying metadata from every file:

- **DICOM** follows the PS3.15 Annex E Basic Application Confidentiality Profile, plus the options the project chose (keep longitudinal dates with a shift, keep age and sex, clean descriptions). Private tags are removed. UIDs are replaced with values keyed by a project secret, so the same study uploaded twice maps to the same new UIDs.
- **NIfTI and NRRD** headers lose their free-text fields.
- **Photographs** lose EXIF, XMP, IPTC and GPS metadata.
- **File names** are replaced by random IDs.

The upload screen shows what was removed from each file before you confirm. Patients get pseudonym codes assigned by their site; the real identity, and the mapping from it to the pseudonym, never enter the platform.

**Pixels are your responsibility.** Text burned into images, faces in head scans and name tags in photographs are not removed automatically. The upload screen flags modalities and files known for burned-in text; the project admin decides what may be uploaded.

## Encryption and keys

- Each project has its own key. Its private half exists only on members' devices: it is wrapped to each member's public key and unwrapped in the browser.
- Each file and each annotation has its own key, derived from or sealed to the project key. Files are encrypted in 64 KiB chunks, so viewers download and decrypt only what they show.
- Your own keys are generated in your browser. The server keeps them only inside an encrypted bundle that your passkey, a trusted device or your 24-word recovery code opens.
- Signing in takes an email code; unlocking data takes a passkey, a trusted device or the recovery code. A stolen mailbox gives an attacker an empty account.
- In the browser, private keys live in one isolated worker, and decrypted data stays in memory: it is never written to disk caches or browser storage unencrypted.
- All primitives come from audited libraries (libsodium, WebCrypto, HPKE as in RFC 9180). The container format, YGG1, is [published with test vectors](/docs/specs/).

## Membership is signed

Project admins sign every change to a project's membership, keys, manifest and processors. Each browser verifies this signed log and pins the project's first admin on first contact, so the server cannot add a member, swap a key or change the manifest without the clients noticing. When a member's key changes, for example after they lost their devices, an admin compares a short safety code with them out of band before sharing the project key again.

## Processors get the least access that works

An external processor receives only the keys of its job's inputs, sealed to its own public key. A project admin can instead grant a processor the whole project key; every member then sees a badge saying so. Processor results arrive as proposals for people to review, unless a task is set to accept them.

## What the operator can see

The server needs some plaintext to route data, enforce permissions and report usage. It sees:

- accounts: email addresses, sign-in times and devices;
- projects: title, public summary, members and their roles, quotas, the manifest;
- data: how many patients, studies, series and files there are, their sizes, modality types, upload times and site;
- annotations: who annotated what and when, task progress and review status, but not the content.

Clinical values, pseudonyms, descriptions, images, annotation content and processor logs are encrypted.

## The honest limits

- **Visible metadata.** Sizes, counts, timing, modality types and task progress are visible to the operator, as listed above.
- **Site scoping** inside a project is enforced by the server only. Every member of a project holds its key.
- **Removed members** may keep keys or data they cached before removal. Removing a member rotates the project key for new data.
- **The server delivers the web app.** A malicious operator could ship altered JavaScript. Mitigations such as reproducible builds, signed releases and Subresource Integrity are planned; self-hosting removes the need to trust another operator.
- **First contact** with a member's key is trust on first use. Safety codes let people verify it out of band.
- **A trusted device** unlocks the keys for anyone who can use that browser profile. Locking only clears the keys from memory; remove the device, or never trust shared computers.
- **Lost keys mean lost data.** If every admin of a project loses access to their keys, nobody can recover the data, including the operator. Projects need at least two admins, and members should keep their recovery codes.

## Reporting a vulnerability

See the [security policy](/security/).
