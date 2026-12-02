import sys

from shop.storage import calc_totl, load_orders, totals_by_sku

MESSAGES = {
    "empty": "No orders to recieve.",
    "done": "Report complete.",
}


def report(path="data/orders.csv"):
    orders = load_orders(path)
    if not orders:
        print(MESSAGES["empty"])
        return
    for sku, qty in sorted(totals_by_sku(orders).items()):
        print(f"{sku}: {qty}")
    print(f"Revenue: {calc_totl(orders)}")
    print(MESSAGES["done"])


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if argv[:1] == ["report"]:
        report()
    else:
        print("usage: python -m shop.cli report")


if __name__ == "__main__":
    main()
