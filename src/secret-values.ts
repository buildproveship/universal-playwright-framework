/** Ignore short fragments in free text. Structured sensitive fields are masked independently. */
export function orderedSecrets(
  values: readonly (string | undefined)[],
): string[] {
  return [
    ...new Set(
      values.filter((s): s is string => s !== undefined && s.length >= 6),
    ),
  ].sort((a, b) => b.length - a.length);
}
