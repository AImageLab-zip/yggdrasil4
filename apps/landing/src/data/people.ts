/**
 * Team, partners, sponsors and funders shown on the landing page (spec §16). Only confirmed
 * entries belong here: the "Funded by" block lists confirmed funders only, and an empty list hides
 * its block. Sponsor and funder logos appear on the landing page and in the README, never inside
 * the annotation workspace.
 */

export interface Person {
  name: string;
  role: string;
  /** A public profile, e.g. the person's GitHub page. */
  href?: string;
}

export interface Organisation {
  name: string;
  href: string;
  /** A logo under `public/logos/`, with the organisation's permission. */
  logo?: string;
}

export type SponsorTier = "Institution" | "Lab" | "Supporter";

/** The maintainers, as listed in GOVERNANCE.md. */
export const team: Person[] = [
  { name: "Lorenzo", role: "Lead developer", href: "https://github.com/lorenzobrg" },
  { name: "Omar Carpentiero", role: "Maintainer", href: "https://github.com/homarone00" },
];

export const lab: Organisation = {
  name: "AImageLab, University of Modena and Reggio Emilia",
  href: "https://aimagelab.unimore.it",
};

export const partners: Organisation[] = [];

export const sponsors: (Organisation & { tier: SponsorTier })[] = [];

/** Grants and other funding: confirmed funders only. */
export const funders: Organisation[] = [];

/** Donation channels (GitHub Sponsors, Open Collective) once they are open. */
export const donate: { label: string; href: string }[] = [];
