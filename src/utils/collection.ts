export function collectionRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected a collection item');
  }
  return value as Record<string, unknown>;
}

export function collectionText(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

export function collectionImage(value: unknown, source: URL) {
  const path = collectionText(value);
  if (!path) return undefined;
  const url = new URL(path, source);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Expected a public image URL');
  }
  return url.href;
}

/** Collections on days 23 and 24 display local media only, never external disk URLs. */
export function collectionLocalImage(value: unknown, source: URL) {
  const image = collectionImage(value, source);
  return image && new URL(image).origin === source.origin ? image : undefined;
}

/** Return a new permutation; do not mutate the source or reorder on a reactive render. */
export function shuffledCollection<Item>(items: readonly Item[], random = Math.random): Item[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

export function collectionLinks(value: unknown, source: URL): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(link => collectionImage(link, source)).filter((link): link is string => Boolean(link));
}
