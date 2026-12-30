export interface Warehouse {
  id: string;
  name: string;
  pincode: string | null;
}

export interface StockItem {
  skuId: string;
  sku: string;
  name: string;
  color: string | null;
  size: string | null;
  packSize: string | null;
  total: number;
  /** In the main warehouse. */
  main: number;
  /** In the others; a warehouse that is not here has none. */
  byWarehouse: Record<string, number>;
  lowStockAt: number | null;
  /** Also when there is nothing left. */
  low: boolean;
}

export interface StockList {
  /** Without the main one. */
  warehouses: Warehouse[];
  items: StockItem[];
}
