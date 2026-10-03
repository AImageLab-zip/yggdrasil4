/** Facts about this build, injected by `vite.config.ts` (`define`). */
export interface BuildInfo {
  version: string;
  /** The full commit hash of the source this build was made from, or "unknown". */
  commit: string;
  /** Public repository holding the source of this build (AGPL §13). */
  sourceUrl: string;
}

declare const __YGG_BUILD__: BuildInfo;

export const build: BuildInfo = __YGG_BUILD__;

/** The exact source of the running version, or the repository when the commit is unknown. */
export function sourceLink({ commit, sourceUrl }: BuildInfo): string {
  return /^[0-9a-f]{40}$/.test(commit) ? `${sourceUrl}/tree/${commit}` : sourceUrl;
}
