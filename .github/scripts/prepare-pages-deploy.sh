#!/usr/bin/env bash
# HTR-BUG-0041 — Build _pages_deploy/ using STRICT ALLOWLIST ONLY.
#
# Never copies repository root by wildcard or blacklist. Only explicitly
# allowlisted public static artifacts enter _pages_deploy/, followed by
# an automated Deploy Security Gate (verify-pages-bundle.mjs) before
# Wrangler uploads to Cloudflare Pages (htrgrouptx / appliance-fixpro.com).
set -euo pipefail

ROOT="${1:-.}"
OUT="${2:-_pages_deploy}"
CF_MAX_MIB=25
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

rm -rf "$OUT"
mkdir -p "$OUT"

copy_required_file() {
  local rel="$1"
  if [ ! -f "$ROOT/$rel" ]; then
    echo "::error::Missing required public file: $rel"
    exit 1
  fi
  mkdir -p "$OUT/$(dirname "$rel")"
  cp -p "$ROOT/$rel" "$OUT/$rel"
}

copy_optional_file() {
  local rel="$1"
  if [ -f "$ROOT/$rel" ]; then
    mkdir -p "$OUT/$(dirname "$rel")"
    cp -p "$ROOT/$rel" "$OUT/$rel"
  fi
}

# 1. Exact required HTML entry shells & Cloudflare Pages / PWA / SEO files
REQUIRED_EXACT_FILES=(
  "index.html"
  "404.html"
  "gallery.html"
  "employee.html"
  "dispatcher.html"
  "blog.html"
  "payment-success.html"
  "spa-shell.html"
  "admin/index.html"
  "pay/index.html"
  "_headers"
  "_redirects"
  "sw.js"
  "robots.txt"
  "sitemap.xml"
  "manifest.json"
  "admin-manifest.json"
  "pay-manifest.json"
  "dispatcher-manifest.json"
  "assets/index-utf8-v4.js"
  "assets/admin-index-utf8-v4.js"
  "assets/index-_bdQPowM.css"
  "favicon.svg"
  "dispatcher-apple-touch-icon.png"
  "dispatcher-favicon-32.png"
  "dispatcher-icon-152.png"
  "dispatcher-icon-167.png"
  "dispatcher-icon-180.png"
  "dispatcher-icon-192.png"
  "dispatcher-icon-512.png"
  "brand-logos.png"
  "htr-logo-estimate.png"
  "htr-logo-invoice.png"
  "htr-logo-nobg.png"
  "htr-logo.jpg"
  "opengraph.jpg"
  "why-us-photo.png"
  "zelle-payment-qr.jpg"
)

for rel in "${REQUIRED_EXACT_FILES[@]}"; do
  copy_required_file "$rel"
done

# 2. Exact optional public web-hosting / PWA files (copied only if present)
OPTIONAL_EXACT_FILES=(
  "admin/dispatchers.html"
  "admin-pwa.html"
  "dispatcher-admin.html"
  "employee-manifest.json"
  "assets/header-mobile-fix.css"
  "icon-192.png"
  "icon-512.png"
  "admin-icon-192.png"
  "admin-icon-512.png"
  "apple-touch-icon.png"
  "htr-admin-icon.png"
  ".well-known/apple-developer-merchantid-domain-association"
)

for rel in "${OPTIONAL_EXACT_FILES[@]}"; do
  copy_optional_file "$rel"
done

# 3. Strictly extension-filtered public media & audio directories
#    (No dotfiles, no underscore scratch files, no source/config/map/js/css wildcards)
copy_filtered_media_dir() {
  local subdir="$1"
  local regex="$2"
  local maxdepth="$3"
  if [ ! -d "$ROOT/$subdir" ]; then
    return 0
  fi
  mkdir -p "$OUT/$subdir"
  while IFS= read -r -d '' file; do
    local rel="${file#"$ROOT/"}"
    if [[ "$rel" =~ $regex ]]; then
      mkdir -p "$OUT/$(dirname "$rel")"
      cp -p "$file" "$OUT/$rel"
    fi
  done < <(find "$ROOT/$subdir" -maxdepth "$maxdepth" -type f -print0)
}

copy_filtered_media_dir "assets" '^assets/[^._/][^/]*\.(png|jpg|jpeg|webp|svg|woff|woff2|ttf|ico|PNG|JPG|JPEG|WEBP|SVG|WOFF|WOFF2|TTF|ICO)$' 1
copy_filtered_media_dir "logos"  '^logos/[^._/][^/]*\.(png|jpg|jpeg|webp|svg|PNG|JPG|JPEG|WEBP|SVG)$' 1
copy_filtered_media_dir "certs"  '^certs/[^._/][^/]*\.(png|jpg|jpeg|webp|PNG|JPG|JPEG|WEBP)$' 1
copy_filtered_media_dir "sounds" '^sounds/([^._/][^/]*/)?[^._/][^/]*\.(wav|mp3|ogg|WAV|MP3|OGG)$' 2

# 4. Syntax check active JS bundles
node --check "$OUT/assets/index-utf8-v4.js"
node --check "$OUT/assets/admin-index-utf8-v4.js"

# 5. Enforce Cloudflare 25 MiB per-file limit
oversized="$(find "$OUT" -type f -size +${CF_MAX_MIB}M || true)"
if [ -n "$oversized" ]; then
  echo "::error::Deploy bundle contains file(s) over Cloudflare ${CF_MAX_MIB} MiB limit:"
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    bytes=$(stat -c%s "$f" 2>/dev/null || stat -f%z "$f")
    mib=$(awk "BEGIN {printf \"%.1f\", $bytes/1048576}")
    echo "  $f (${mib} MiB)"
  done <<< "$oversized"
  exit 1
fi

# 6. Guard: truncated vite CSS breaks admin layout (needs full Tailwind bundle).
if grep -rq 'index-BQDqdfFg.css' "$OUT" --include='*.html' 2>/dev/null; then
  echo "::error::HTML references index-BQDqdfFg.css (~22KB). Use index-_bdQPowM.css for admin/site styling."
  exit 1
fi

# 7. Site + pay must share the same index-utf8-v4.js cache version.
root_ver="$(grep -oE 'index-utf8-v4\.js\?v=[0-9]+' "$OUT/index.html" | head -1 | sed 's/.*=//')"
if [ -n "$root_ver" ]; then
  for html in "$OUT/index.html" "$OUT/pay/index.html"; do
    [ -f "$html" ] || continue
    if ! grep -q "index-utf8-v4.js?v=${root_ver}" "$html"; then
      echo "::error::${html} must reference index-utf8-v4.js?v=${root_ver} (same as index.html)."
      exit 1
    fi
  done
fi

# 8. Admin uses pinned versioned admin-index-utf8-v4.js?v=N
if ! grep -qE 'admin-index-utf8-v4\.js\?v=[0-9]+' "$OUT/admin/index.html"; then
  echo "::error::admin/index.html must reference admin-index-utf8-v4.js?v=N"
  exit 1
fi

# 9. Deploy Security Gate — strict allowlist + forbidden classes + secret literal scan
if [ ! -f "$SCRIPT_DIR/verify-pages-bundle.mjs" ]; then
  echo "::error::Missing Deploy Security Gate script: $SCRIPT_DIR/verify-pages-bundle.mjs"
  exit 1
fi
node "$SCRIPT_DIR/verify-pages-bundle.mjs" "$OUT"

echo "Pages deploy bundle OK ($(du -sh "$OUT" | cut -f1), max file < ${CF_MAX_MIB} MiB)"
