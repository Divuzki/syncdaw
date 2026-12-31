const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Normalises a path inside a session's folder, or returns null when it isn't safe.
 * Paths must work on Windows, macOS and Linux, because the same project folder
 * is written to all three.
 */
export function cleanPath(input: string): string | null {
  const path = input.normalize("NFC").replaceAll("\\", "/");
  if (!path || path.length > 400 || path.startsWith("/") || /^[a-z]:/i.test(path)) return null;
  const parts = path.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === "..") return null;
    if (part.length > 200 || RESERVED.test(part)) return null;
    // eslint-disable-next-line no-control-regex
    if (/[<>:"|?*\u0000-\u001f\u007f]/.test(part) || /[. ]$/.test(part)) return null;
  }
  if (parts[0]!.toLowerCase() === ".syncdaw") return null;
  return parts.join("/");
}

/** Files that DAWs and operating systems create and nobody wants versioned. */
export function isIgnoredFile(path: string): boolean {
  return path.split("/").some(
    (p) =>
      p.startsWith(".") ||
      p.startsWith("~") ||
      /^(thumbs\.db|desktop\.ini|recover\.mmp)$/i.test(p) ||
      /\.(tmp|temp|part|crdownload|lock|reapeaks|asd)$/i.test(p),
  );
}
