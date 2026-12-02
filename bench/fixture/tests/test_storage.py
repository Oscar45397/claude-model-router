import unittest
from datetime import date

from shop.storage import parse_date


class ParseDateTest(unittest.TestCase):
    def test_padded(self):
        self.assertEqual(parse_date("2026-01-17"), date(2026, 1, 17))


if __name__ == "__main__":
    unittest.main()
