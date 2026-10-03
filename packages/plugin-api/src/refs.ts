/** `ygg.volume@1` → `{ id: "ygg.volume", major: 1 }`; `undefined` for anything that is not a plugin ref. */
export function parsePluginRef(ref: string): { id: string; major: number } | undefined {
  const match = /^([a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+)@([1-9][0-9]{0,8})$/.exec(ref);
  return match?.[1] && match[2] ? { id: match[1], major: Number(match[2]) } : undefined;
}

/** The ref manifests use for a plugin: its ID and the major of its semantic version. */
export function pluginRef(plugin: { id: string; version: string }): string {
  const major = /^(0|[1-9][0-9]*)\./.exec(plugin.version)?.[1];
  if (major === undefined) throw new Error(`${plugin.id}: version ${plugin.version} is not semver`);
  return `${plugin.id}@${major}`;
}
