# /// script
# dependencies = ["PyJWT==2.10.1", "requests==2.32.5", "Pillow>=11"]
# ///
"""Publish the localized ArchiveBox AMO listing and verify its shared previews."""

import argparse
import html
import io
import json
import os
import re
import time
import uuid
from pathlib import Path

import jwt
import requests
from PIL import Image

ADDON = "https://addons.mozilla.org/api/v5/addons/addon/archivebox@tjhorner.dev/"
DOCS = Path(__file__).resolve().parents[1] / "docs/firefox"


def amo(method, path="", **kwargs):
    now = int(time.time())
    token = jwt.encode(
        {"iss": os.environ["FIREFOX_JWT_ISSUER"], "jti": uuid.uuid4().hex, "iat": now, "exp": now + 60},
        os.environ["FIREFOX_JWT_SECRET"],
        algorithm="HS256",
    )
    response = requests.request(
        method, ADDON + path, headers={"Authorization": f"JWT {token}"}, timeout=45, **kwargs
    )
    if response.status_code == 400:
        raise ValueError(f"AMO rejected {method} {path}: {response.text[:500]}")
    response.raise_for_status()
    if response.content:
        return response.json()


def previews():
    return {item["id"]: item for item in amo("GET")["previews"]}


def matches(item, image):
    # AMO re-encodes PNGs, so compare decoded pixels instead of file hashes.
    if item["image_size"] != list(image.size):
        return False
    response = requests.get(item["image_url"], timeout=30)
    response.raise_for_status()
    remote = Image.open(io.BytesIO(response.content)).convert("RGB")
    return remote.size == image.size and remote.tobytes() == image.tobytes()


def update_listing(metadata, publish):
    fields = {key: {} for key in ("name", "summary", "description")}
    for locale, code in metadata["storeLocales"].items():
        copy = metadata["locales"][locale]
        for key in fields:
            fields[key][code] = copy[key]

    # AMO rejects ar in translated fields (olympia/core/languages.py,
    # PROD_LANGUAGES). Include Arabic in the default page served to those
    # browsers until Mozilla enables a separate Arabic storefront.
    fields["description"]["en-US"] += "\n\nالعربية\n\n" + fields["description"]["ar"]
    for translations in fields.values():
        del translations["ar"]

    # AMO renders Markdown and rewrites links. Compare the visible list
    # content, accounting for stripped emoji variation selectors.
    def visible(value):
        value = html.unescape(re.sub(r"<[^>]+>", "", value)).replace("\ufe0f", "")
        return "".join(line.removeprefix("- ").strip() for line in value.splitlines())

    def differences(addon):
        return [
            (key, code)
            for key, translations in fields.items()
            for code, value in translations.items()
            if visible((addon[key] or {}).get(code, "")) != visible(value)
        ]

    changed = differences(amo("GET"))
    if changed:
        print("Updating" if publish else "Would update", changed, flush=True)
        if not publish:
            return
        amo("PATCH", json=fields)
        remaining = differences(amo("GET"))
        if remaining:
            raise ValueError(f"AMO listing differs after update: {remaining}")
    print("Verified Firefox listing", list(fields["name"]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("gallery", type=Path)
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()
    metadata = json.loads((DOCS / "listing.json").read_text())
    listing = metadata["screenshots"]

    for row in listing:
        caption = row["caption"]
        caption["en-US"] += " / " + caption.pop("ar")

    def managed(caption, target):
        # Older previews have only the original three translations. Require
        # all three plus an exact match for every other existing translation.
        if not caption or not {"en-US", "es-ES", "zh-CN"} <= caption.keys():
            return False
        original = dict(target, **{"en-US": target["en-US"].split(" / ")[0]})
        return caption.items() <= original.items() or caption.items() <= target.items()

    if len(listing) != 5 or len({row["feature"] for row in listing}) != 5:
        raise ValueError("Expected five distinct Firefox screenshots")
    manifest = json.loads((args.gallery / "manifest.json").read_text())
    desktop = {
        image["file"]
        for screen in manifest["screenshots"]
        if screen["source"]
        for image in screen["images"]
        if image["name"] == "desktop"
    }
    for row in listing:
        name = row["feature"] + "-desktop.png"
        if name not in desktop:
            raise ValueError(f"Missing desktop capture: {name}")
        with Image.open(args.gallery / name) as png:
            png.verify()
    update_listing(metadata, args.publish)
    old = previews()
    # Avoid removing unrelated, manually added previews.
    remove = {
        key for key, row in old.items()
        if any(managed(row["caption"], target["caption"]) for target in listing)
    }
    desired = {}
    for position, row in enumerate(listing):
        file = args.gallery / (row["feature"] + "-desktop.png")
        image = Image.open(file).convert("RGB")
        match = next(
            (
                key
                for key in old
                if (old[key]["caption"] is None or managed(old[key]["caption"], row["caption"]))
                and old[key]["position"] == position
                and matches(old[key], image)
            ),
            None,
        )
        if match is not None:
            remove.discard(match)
            print("Reusing", file.name, match)
        elif args.publish:
            with file.open("rb") as png:
                match = amo(
                    "POST",
                    "previews/",
                    files={"image": (file.name, png, "image/png")},
                    data={"position": position},
                )["id"]
            print("Uploaded", file.name, match, flush=True)
        else:
            print("Would upload", file.name)
            continue
        desired[match] = (position, row["caption"], image)

    if not args.publish:
        print("Would replace", sorted(remove))
        return
    # Processing is asynchronous. Never delete a current screenshot until
    # the complete new set is available with the right captions and pixels.
    deadline = time.monotonic() + 90
    while True:
        current = previews()
        if all(
            key in current and current[key]["thumbnail_size"] and current[key]["image_size"] == list(image.size)
            for key, (_, _, image) in desired.items()
        ):
            break
        if time.monotonic() >= deadline:
            raise RuntimeError("AMO has not finished processing previews")
        time.sleep(3)
    for key, (position, caption, image) in desired.items():
        item = current[key]
        # AMO's asynchronous image processing can overwrite an early caption edit.
        if item["caption"] != caption:
            item = amo("PATCH", f"previews/{key}/", json={"caption": caption, "position": position})
        if item["caption"] != caption or item["position"] != position or not matches(item, image):
            raise ValueError(f"Preview {key} differs from the gallery or listing")
    current = previews()
    for key, (position, caption, _) in desired.items():
        if current[key]["caption"] != caption or current[key]["position"] != position:
            raise ValueError(f"AMO has not saved preview {key}")
    for key in remove:
        if old[key] != current.get(key):
            raise ValueError(f"Preview {key} changed during upload")
        amo("DELETE", f"previews/{key}/")
    if set(previews()) != (set(old) - remove) | set(desired):
        raise ValueError("Unexpected final AMO previews")
    print("Verified Firefox previews", list(desired))


if __name__ == "__main__":
    main()
