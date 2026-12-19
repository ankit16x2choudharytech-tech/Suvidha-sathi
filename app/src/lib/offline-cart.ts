export type OfflineCartLine = { id: string; quantity: number };

export function serializeOfflineCart(lines: OfflineCartLine[]): string {
  return JSON.stringify({
    version: 1,
    items: lines.map(({ id, quantity }) => ({ id, quantity })),
  });
}

export function restoreOfflineCart<T extends { id: string }>(
  serialized: string | null,
  currentMenu: T[],
): Array<T & { quantity: number }> {
  if (!serialized) return [];
  try {
    const parsed = JSON.parse(serialized) as {
      version?: number;
      items?: Array<{ id?: string; quantity?: number }>;
    };
    if (parsed.version !== 1 || !Array.isArray(parsed.items)) return [];
    return parsed.items.flatMap((line) => {
      const item = currentMenu.find((candidate) => candidate.id === line.id);
      if (!item || !Number.isInteger(line.quantity) || Number(line.quantity) < 1 || Number(line.quantity) > 20) {
        return [];
      }
      return [{ ...item, quantity: Number(line.quantity) }];
    });
  } catch {
    return [];
  }
}
