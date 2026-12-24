export interface AvailabilityInfo {
  label: string;
  tone: 'ok' | 'warn' | 'bad';
  available: boolean;
}

/**
 * Formats item availability from backend stock fields.
 * - Sold out or availableQty <= 0 -> "Sold out" (bad / red)
 * - availableQty <= lowStockThreshold -> "Available - {qty}" (warn / amber)
 * - Otherwise -> "Available - {qty}" (ok / green)
 */
export function getAvailability(item: {
  available?: boolean;
  availableQty?: number | string | null;
  lowStockThreshold?: number | string | null;
}): AvailabilityInfo {
  const qty = Number(item.availableQty ?? 0);
  const threshold = Number(item.lowStockThreshold ?? 5);

  if (!item.available || qty <= 0) {
    return { label: 'Sold out', tone: 'bad', available: false };
  }

  return {
    label: `Available - ${qty}`,
    tone: qty <= threshold ? 'warn' : 'ok',
    available: true,
  };
}
