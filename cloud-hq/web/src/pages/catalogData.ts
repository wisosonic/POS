import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';

// What the Catalog pages share: the shapes HQ answers with, and the lists (categories, brands, units, suppliers) read once and kept.

export type Product = {
  id: number;
  name: string;
  receiptName: string | null;
  receiptNameManual: boolean;
  barcode: string;
  costMinor: number;
  priceMinor: number;
  currency: 'USD' | 'LBP';
  categoryId: number | null;
  brandId: number | null;
  unitId: number | null;
  supplierId: number | null;
  stockAlert: number | null;
  expiryDate: string | null;
  imagePath: string | null;
  active: boolean;
  updatedAt: string;
};

export type ListKind = 'categories' | 'brands' | 'units' | 'suppliers';
export type ListRow = {
  id: number;
  name: string;
  fractional?: boolean;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
};

export const LIST_TITLES: Record<ListKind, { one: string; many: string }> = {
  categories: { one: 'category', many: 'Categories' },
  brands: { one: 'brand', many: 'Brands' },
  units: { one: 'unit', many: 'Units' },
  suppliers: { one: 'supplier', many: 'Suppliers' },
};

export const useList = (kind: ListKind) =>
  useQuery({ queryKey: ['catalog-list', kind], queryFn: () => get<{ data: ListRow[] }>(`/${kind}`).then((r) => r.data) });

/** All four lists at once, for the product forms and filters. */
export function useLists() {
  const categories = useList('categories');
  const brands = useList('brands');
  const units = useList('units');
  const suppliers = useList('suppliers');
  return {
    categories: categories.data ?? [],
    brands: brands.data ?? [],
    units: units.data ?? [],
    suppliers: suppliers.data ?? [],
    loading: categories.isLoading || brands.isLoading || units.isLoading || suppliers.isLoading,
  };
}

export type Lists = ReturnType<typeof useLists>;

/** The name of a row in a list, or a dash when the product has none. */
export const nameIn = (rows: ListRow[], id: number | null): string =>
  id === null ? '' : (rows.find((r) => r.id === id)?.name ?? `#${id}`);
