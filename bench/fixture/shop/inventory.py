class OutOfStock(Exception):
    pass


class Inventory:
    def __init__(self):
        self.items = {}

    def add(self, sku, qty):
        if qty <= 0:
            raise ValueError("qty must be positive")
        self.items[sku] = self.items.get(sku, 0) + qty

    def remove(self, sku, qty):
        have = self.items.get(sku, 0)
        if qty > have:
            raise OutOfStock(sku)
        self.items[sku] = have - qty
        if self.items[sku] == 0:
            del self.items[sku]

    def count(self, sku):
        return self.items.get(sku, 0)

    def low_stock(self, threshold=5):
        return sorted(s for s, q in self.items.items() if q < threshold)
