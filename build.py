#!/usr/bin/env python3
"""Wrap src/page.html (the claude.ai artifact page) into public/index.html for self-hosting."""
from pathlib import Path
root = Path(__file__).parent
page = (root / "src" / "page.html").read_text(encoding="utf-8")
page = page.replace(
    "Claude reviews aren't available in this view. Open the page on claude.ai while signed in.",
    "Weekly reviews are off on this server. Set a local model (LOCAL_LLM_URL) or ANTHROPIC_API_KEY on the container to turn them on.")
page = page.replace('"Couldn\'t get a review. Try again later."', '(e&&e.code==="upstream"&&e.message)||"Couldn\'t get a review. Try again later."')
page = page.replace(">Ask Claude for a weekly review<", ">Get a weekly review<")
page = page.replace("Sign in to claude.ai to sync your log.", "The server couldn't be reached, so nothing will sync.")
head = ('<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
        '<style>:root{color-scheme:light;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}'
        'body{margin:0;font:14px/1.5 system-ui,sans-serif}img{max-width:100%}[hidden]{display:none!important}'
        '.signout{display:block;margin:6px 0 0 auto;font:inherit;font-size:.8rem;font-weight:600;color:var(--accent,#1b4f8f);background:none;border:0;padding:4px 0;cursor:pointer}'
        '.signout:hover{text-decoration:underline}</style>'
        '<link rel="icon" type="image/png" href="/favicon.png"><link rel="apple-touch-icon" href="/icon.png">'
        '<link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="#1b4f8f">'
        '<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">'
        '<meta name="apple-mobile-web-app-title" content="MCAT Clock"><meta name="apple-mobile-web-app-status-bar-style" content="default">'
        '<script>if("serviceWorker" in navigator&&window.isSecureContext)addEventListener("load",()=>navigator.serviceWorker.register("/sw.js").catch(()=>{}))</script>'
        '<script src="/shim.js"></script></head><body>')
(root / "public" / "index.html").write_text(head + page + "</body></html>", encoding="utf-8")
print("built public/index.html")
