// Which warehouse the billing counter sells from. A branch can have several sellable warehouses, so the cashier must be able to pick one.

export const branchWarehouses = (warehouses, branchId) => warehouses.filter((w) => w.branchId === branchId);

/** The warehouse already chosen, when it belongs to this list; otherwise the first one. */
export const chooseWarehouse = (list, wanted) => (list.some((w) => w.id === wanted) ? wanted : list[0]?.id);

/** Moves the bill's lines to another warehouse. The line that takes reserved stock stays where the stock is held. */
export const moveLines = (lines, warehouseId, reservation = null) =>
  lines.map((l) => (reservation && l.skuId === reservation.skuId && l.warehouseId === reservation.warehouseId ? l : { ...l, warehouseId }));
