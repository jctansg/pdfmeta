# PDF Metadata Inspector

A private, browser-based tool that inspects what's inside a PDF — document properties, XMP metadata, page geometry and file integrity — without ever uploading the file.

**Live:** https://jctansg.github.io/pdfmeta/

## Features
- View the document info dictionary and embedded XMP metadata packets
- Inspect page sizes, rotations, page count and PDF version
- Check PDF/A conformance declarations and file integrity
- Password-protected PDF support (prompts for the password in-app)
- Report tabs: Overview, Document info, XMP and Structure, plus search/filter
- Copy or export the full metadata report as JSON; copy raw XMP
- Dark/light theme, installable PWA with offline support

## Languages
English, 中文, हिन्दी, Español, Français, Bahasa Indonesia, Português, Русский, العربية, 日本語, 한국어, Tiếng Việt — pick a language in the topbar.

## How it works
- Runs entirely in the browser; no backend
- PDFs are parsed locally with PDF.js — files never leave your device
- No API keys or accounts needed; fully local tool (no BYOK)

## Run locally
Any static server from the repo root or this folder:
```bash
python3 -m http.server 8000
# → http://localhost:8000/pdfmeta/index.html
```

## Structure
```
pdfmeta/
├── index.html … vn.html   # one page per language
├── style.css              # all styles
├── app.js                 # application logic (ES module)
├── i18n.js                # dictionaries + t()/applyStaticI18n()
├── sw.js                  # service worker (PWA offline cache)
├── manifest.webmanifest   # PWA manifest
└── icon.svg / og-image.png
```

## License
MIT
