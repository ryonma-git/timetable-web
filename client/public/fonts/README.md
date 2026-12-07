# PDF export Japanese font

`NotoSansJP-Regular.ttf` is the full Japanese Noto Sans JP font at weight 400, with no character subsetting.
It is fetched from this app's own origin only when the user exports a PDF; it is not imported into the JavaScript bundle.

- Upstream: Google Fonts, `ofl/notosansjp`, commit `66a36c8c94b1a5d992ee4e7f392fccfe4945767c`
- Source: https://raw.githubusercontent.com/google/fonts/66a36c8c94b1a5d992ee4e7f392fccfe4945767c/ofl/notosansjp/NotoSansJP%5Bwght%5D.ttf
- Upstream license: https://raw.githubusercontent.com/google/fonts/66a36c8c94b1a5d992ee4e7f392fccfe4945767c/ofl/notosansjp/OFL.txt
- License: SIL Open Font License 1.1; unchanged copy in `NotoSansJP-OFL.txt`.
- Source SHA-256: `c2f3b4d463500a2ddcd3849cded1fceeb9fd6d1c32e6cbecd568453ba50fc68f`
- Output SHA-256: `3e473685cbde05075c2e4595b40784493adab2619f02ef9d13116205f5660244`
- Generated: 2026-10-28, fontTools 4.68.0; `instantiateVariableFont(font, {"wght": 400}, inplace=True)` then `font.save(...)`.
- Output: 5,766,844 bytes, 17,936 glyphs, 16,732 Unicode cmap entries. All source glyphs are retained; variable weight tables are resolved to 400 for jsPDF compatibility.
- The original font copyright/name records remain in the TTF. No personal/system fonts were copied.

The PDF writer validates each rendered character against the embedded font and jsPDF's BMP support. Unsupported characters produce an explicit error instead of silently disappearing; Excel remains available for those characters.
