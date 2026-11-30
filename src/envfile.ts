// Pure helper: set KEY=value lines in .env text without touching other lines.
export function setEnv(text: string, values: Record<string, string>): string {
  let out = text;
  for (const [k, v] of Object.entries(values)) {
    const re = new RegExp(`^${k}=.*$`, "m");
    out = re.test(out) ? out.replace(re, `${k}=${v}`) : out.replace(/\n?$/, `\n${k}=${v}\n`);
  }
  return out;
}
export function getEnv(text: string, key: string): string | undefined {
  const m = new RegExp(`^${key}=(.*)$`, "m").exec(text);
  const v = m?.[1]?.trim();
  return v ? v : undefined;
}
