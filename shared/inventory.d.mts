export type InventorySource = 'vmi' | 'shanghai';
export type InventoryItem = [string, number];
export type InventoryImport = { source: InventorySource; items: InventoryItem[]; incomplete: boolean };
export type InventoryRecord = Omit<InventoryImport, 'source'> & { importedAt: string; importedBy: string };
export type InventoryMeta = { importedAt: string; count: number; incomplete: boolean };
export type VmiStock = { quantity: number; importedAt: string };
export const inventoryLimit: number;
export const inventoryBodyLimit: number;
export const inventorySources: InventorySource[];
export function materialKey(value: unknown): string;
export function inventoryQuantity(value: unknown): number | null;
export function parseInventoryRows(rows: string[][], source: InventorySource): Omit<InventoryImport, 'source'>;
export function validateInventoryImport(body: unknown): InventoryImport | null;
export function inventoryMeta(record: InventoryRecord | null): InventoryMeta | null;
export function vmiStock(record: InventoryRecord | null, material: string): VmiStock | null;

export type ReplenishmentState = 'idle' | 'completed' | 'vmi' | 'shanghai' | 'shortage' | 'unknown';
export const replenishmentStates: Record<ReplenishmentState, { tone: 'blue' | 'white' | 'orange' | 'yellow' | 'red'; label: string }>;
export function replenishmentStock(vmi: InventoryRecord | null, shanghai: InventoryRecord | null):
  (item: { BI?: unknown; L?: unknown }) => 'unknown' | 'vmi' | 'shanghai' | 'shortage';
