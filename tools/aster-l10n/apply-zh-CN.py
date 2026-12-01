#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

"""Apply Aster's in-tree zh-CN translations to a firefox-l10n checkout.

Firefox's translations live outside this repository, in the firefox-l10n
repository that `mach build installers-zh-CN` checks out under
~/.mozbuild/l10n-central. This script adds the translations for the Aster
proxy UI to that checkout before building the zh-CN package.
"""

import argparse
import shutil
from pathlib import Path

OVERLAY_DIR = Path(__file__).resolve().parent / "zh-CN"
SETTINGS_MESSAGE_ID = "proxy-switcher-manage-settings-button"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--l10n-base",
        type=Path,
        default=Path.home() / ".mozbuild" / "l10n-central",
        help="Root of the firefox-l10n checkout (default: ~/.mozbuild/l10n-central)",
    )
    args = parser.parse_args()

    locale_root = args.l10n_base / "zh-CN" / "browser"
    locale_dir = locale_root / "browser"
    if not locale_dir.is_dir():
        raise SystemExit(
            f"zh-CN locale not found at {locale_dir}; "
            "run `./mach build installers-zh-CN` once to check it out."
        )

    for source in (OVERLAY_DIR / "browser").rglob("*.ftl"):
        if source.name == "preferences.proxy-switcher.ftl":
            continue
        relative = source.relative_to(OVERLAY_DIR)
        destination = locale_root / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, destination)
        print(f"copied {relative}")

    settings_source = (
        OVERLAY_DIR / "browser" / "preferences" / "preferences.proxy-switcher.ftl"
    )
    settings_target = locale_dir / "preferences" / "preferences.ftl"
    settings_text = settings_source.read_text(encoding="utf-8")
    target_text = settings_target.read_text(encoding="utf-8")
    if SETTINGS_MESSAGE_ID not in target_text:
        settings_target.write_text(
            target_text.rstrip() + "\n\n" + settings_text, encoding="utf-8"
        )
        print(f"appended {SETTINGS_MESSAGE_ID} to preferences.ftl")


if __name__ == "__main__":
    main()
