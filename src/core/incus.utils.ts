export function scopeProject(path: string, project: string): string {
  const parsed = new URL(path, "https://incus.invalid");
  parsed.searchParams.set("project", project);
  return `${parsed.pathname}${parsed.search}`;
}
