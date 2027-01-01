function filename(path: string) {
  const name = path.split(/[\\/]/u).at(-1)?.toLowerCase();
  if (!name || name === "." || name === "..") throw new Error("Missing release filename");
  return name;
}
/** Only explicitly selected distribution files are public. Keep attestations in provider storage. */
export function selectReleaseFiles<T>(
  files: readonly {
    name: string;
    purpose: "distribution" | "evidence" | "notes";
    content: T;
  }[],
) {
  const downloads = new Map<string, T>();
  const evidence = new Map<string, T>();
  for (const file of files) {
    const name = filename(file.name);
    if (name === "changelog.md" || file.purpose === "notes") continue;
    if (name === "review.json" || name === "release-receipt.json" || file.purpose === "evidence") {
      evidence.set(file.name, file.content);
    } else if (file.purpose === "distribution") {
      downloads.set(file.name, file.content);
    }
  }
  return { downloads, evidence };
}
