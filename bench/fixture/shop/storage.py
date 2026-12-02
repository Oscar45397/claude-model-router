import csv
from datetime import date


def parse_date(text):
    # expects YYYY-MM-DD
    y, m, d = text[0:4], text[5:7], text[8:10]
    return date(int(y), int(m), int(d))


def load_orders(path):
    orders = []
    with open(path, newline="") as f:
        for row in csv.DictReader(f):
            orders.append({
                "id": int(row["id"]),
                "sku": row["sku"],
                "qty": int(row["qty"]),
                "price": float(row["price"]),
                "date": parse_date(row["date"]),
            })
    return orders


def calc_totl(orders):
    return round(sum(o["qty"] * o["price"] for o in orders), 2)


def totals_by_sku(orders):
    out = {}
    for o in orders:
        out[o["sku"]] = out.get(o["sku"], 0) + o["qty"]
    return out
