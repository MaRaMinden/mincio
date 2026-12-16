// REL-1: maps a release tag to the Docker image tags it publishes.
//   node scripts/release-tags.ts v1.2.3   → prints "version=1.2.3" and "tags=..." for $GITHUB_OUTPUT
// v1.2.3 gives 1, 1.2, 1.2.3 and latest; a prerelease (v1.0.0-rc.1) gives only its own full version.
export function dockerTags(tag: string): { version: string; tags: string[] } {
  const match = /^v(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z][0-9A-Za-z.-]*)?$/.exec(tag);
  if (!match) throw new Error(`"${tag}" is not a version tag (expected vX.Y.Z or vX.Y.Z-suffix)`);
  const [, major, minor, patch, suffix] = match;
  const version = `${major}.${minor}.${patch}${suffix ?? ""}`;
  if (suffix) return { version, tags: [version] };
  return { version, tags: [major, `${major}.${minor}`, version, "latest"] };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  try {
    const { version, tags } = dockerTags(process.argv[2] ?? "");
    console.log(`version=${version}`);
    console.log(`tags<<EOF\n${tags.map((t) => `ghcr.io/maraminden/mincio:${t}`).join("\n")}\nEOF`);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
