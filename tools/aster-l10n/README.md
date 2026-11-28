# Aster zh-CN translation overlay

Firefox's translations are maintained in the external
[firefox-l10n](https://github.com/mozilla-l10n/firefox-l10n) repository.
`./mach build installers-zh-CN` checks them out under
`~/.mozbuild/l10n-central`.

The new proxy UI strings added by Aster are not in firefox-l10n yet. This
directory carries their zh-CN translations. Apply them to the l10n checkout
before building the Chinese package:

```bash
./mach build installers-zh-CN   # first run: checks out firefox-l10n
python3 tools/aster-l10n/apply-zh-CN.py
./mach build installers-zh-CN
```

Use `--l10n-base` if the checkout is not at the default location.
