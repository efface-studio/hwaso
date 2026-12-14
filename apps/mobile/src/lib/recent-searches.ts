export const recentSearchKey = (id?: string) =>
  id ? 'hwaso.recentSearches.user.' + id : 'hwaso.recentSearches.guest';

export function parseSearches(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const items: unknown = JSON.parse(raw);
    if (!Array.isArray(items)) return [];
    return [...new Set(items.filter((v): v is string => typeof v === 'string' && !!v.trim()))].slice(0, 10);
  } catch {
    return [];
  }
}
