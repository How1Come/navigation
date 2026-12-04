"""Prepare an INITIAL_CATALOG secret from the legacy page or a browser export."""

import argparse
import json
from html.parser import HTMLParser
import os
from pathlib import Path
import subprocess
import sys


REVISION = "2e6a1a89e26852bff2efb17863ceb1fb4f02a55d"


class LegacyPage(HTMLParser):
    """Read the cards and category selector in the pinned page."""

    def __init__(self):
        super().__init__()
        self.sites = []
        self.categories = []
        self.site = None
        self.text_field = None
        self.in_categories = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = attrs.get("class", "").split()
        if tag == "select":
            self.in_categories = attrs.get("id") == "siteCategory"
        elif tag == "option" and self.in_categories:
            self.categories.append(attrs["value"])
        elif tag == "div" and "box" in classes:
            index = len(self.sites)
            self.site = {
                "id": f"default-{index}",
                "category": next((c for c in classes if c not in ("box", "warn")), "其他"),
                "isRestricted": "warn" in classes,
                "specialImageUrl": f"simages/s{index + 1}.jpg",
            }
            self.sites.append(self.site)
        elif self.site is not None:
            if tag == "a":
                self.site["url"] = attrs["href"]
            elif tag == "img":
                self.site["imageUrl"] = attrs["src"]
            elif tag in ("h2", "p"):
                self.text_field = "name" if tag == "h2" else "description"
                self.site[self.text_field] = ""

    def handle_data(self, data):
        if self.text_field is not None:
            self.site[self.text_field] += data

    def handle_endtag(self, tag):
        if tag in ("h2", "p"):
            self.text_field = None
        elif tag == "a":
            self.site = None
        elif tag == "select":
            self.in_categories = False


def historical_catalog():
    page = LegacyPage()
    result = subprocess.run(
        ["git", "show", f"{REVISION}:nav/index.html"],
        cwd=Path(__file__).resolve().parent,
        env={**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_ALLOW_PROTOCOL": ""},
        capture_output=True,
        check=True,
    )
    page.feed(result.stdout.decode("utf-8"))
    page.close()
    if len(page.sites) != 12 or not page.categories:
        raise ValueError("Unexpected historical page layout.")
    return {"sites": page.sites, "categories": page.categories}


def decode_list(value):
    if isinstance(value, str):
        value = json.loads(value)
    if not isinstance(value, list):
        raise ValueError("Expected a list.")
    return value


def catalog_seed(data):
    if isinstance(data, list):
        data = {"sites": data}
    if not isinstance(data, dict) or "sites" not in data:
        raise ValueError("Missing sites.")
    sites = decode_list(data["sites"])
    categories = decode_list(data["categories"]) if data.get("categories") is not None else []
    for category in categories:
        if not isinstance(category, str) or not category.strip():
            raise ValueError("Invalid legacy category.")
    categories = list(dict.fromkeys(categories))
    for site in sites:
        if not isinstance(site, dict) or not all(
            isinstance(site.get(key), str) and site[key].strip()
            for key in ("id", "url", "name", "category")
        ):
            raise ValueError("Incomplete legacy site.")
        if site["category"] not in categories:
            categories.append(site["category"])
    return {"sites": sites, "categories": categories}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--export", type=Path, help="Read a local legacy JSON export.")
    args = parser.parse_args()
    if sys.stdout.isatty():
        parser.exit(1, "Pipe the catalog into a secret or redirect it to a private file.\n")
    try:
        if args.export is None:
            data = historical_catalog()
        else:
            data = json.loads(args.export.read_text(encoding="utf-8-sig"))
        seed = catalog_seed(data)
        print(json.dumps(seed, ensure_ascii=False, separators=(",", ":"), allow_nan=False))
    except subprocess.CalledProcessError:
        parser.exit(1, "Could not read the legacy page from local Git history. Use --export with a private backup.\n")
    except (ValueError, KeyError, OSError):
        parser.exit(1, "Could not read a complete legacy catalog. Check the local source and its format.\n")


if __name__ == "__main__":
    main()
