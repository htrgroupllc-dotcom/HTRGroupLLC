#!/usr/bin/env node
/**
 * HTR-BUG-0041 — Final Cloudflare Pages Deploy Security Gate (HTRGroupLLC).
 *
 * Parity mirror of HTRGroupLLC1/scripts/lib/cf-clean-bundle-guard.mjs
 * (`assertStrictApplianceProductionBundle`). Validates the FINAL upload
 * directory (`_pages_deploy`) immediately before `wrangler pages deploy`
 * and exits non-zero on ANY unknown file outside strict allowlist,
 * internal report, source/config/env file, or secret literal.
 */
import fs from "node:fs";
import path from "node:path";

const REQUIRED_CORE_PATHS = Object.freeze([
  "index.html",
  "404.html",
  "gallery.html",
  "employee.html",
  "dispatcher.html",
  "blog.html",
  "payment-success.html",
  "spa-shell.html",
  "admin/index.html",
  "pay/index.html",
  "_headers",
  "_redirects",
  "sw.js",
  "robots.txt",
  "sitemap.xml",
  "manifest.json",
  "admin-manifest.json",
  "pay-manifest.json",
  "dispatcher-manifest.json",
  "assets/index-utf8-v4.js",
  "assets/admin-index-utf8-v4.js",
  "assets/index-_bdQPowM.css",
  "favicon.svg",
  "dispatcher-apple-touch-icon.png",
  "dispatcher-favicon-32.png",
  "dispatcher-icon-152.png",
  "dispatcher-icon-167.png",
  "dispatcher-icon-180.png",
  "dispatcher-icon-192.png",
  "dispatcher-icon-512.png",
  "brand-logos.png",
  "htr-logo-estimate.png",
  "htr-logo-invoice.png",
  "htr-logo-nobg.png",
  "htr-logo.jpg",
  "opengraph.jpg",
  "why-us-photo.png",
  "zelle-payment-qr.jpg",
]);

const OPTIONAL_EXACT_PATHS = Object.freeze([
  "admin/dispatchers.html",
  "admin-pwa.html",
  "dispatcher-admin.html",
  "employee-manifest.json",
  "assets/header-mobile-fix.css",
  "icon-192.png",
  "icon-512.png",
  "admin-icon-192.png",
  "admin-icon-512.png",
  "apple-touch-icon.png",
  "htr-admin-icon.png",
  ".well-known/apple-developer-merchantid-domain-association",
]);

const EXACT_ALLOWLIST = new Set([...REQUIRED_CORE_PATHS, ...OPTIONAL_EXACT_PATHS]);

const MEDIA_ALLOWLIST_PATTERNS = Object.freeze([
  /^assets\/[^._/\\][^/\\]*\.(?:png|jpe?g|webp|svg|woff2?|ttf|ico)$/i,
  /^logos\/[^._/\\][^/\\]*\.(?:png|jpe?g|webp|svg)$/i,
  /^certs\/[^._/\\][^/\\]*\.(?:png|jpe?g|webp)$/i,
  /^sounds\/(?:[^._/\\][^/\\]*\/)?[^._/\\][^/\\]*\.(?:wav|mp3|ogg)$/i,
]);

const TEXT_SCAN_EXTS = new Set([".html", ".js", ".mjs", ".css", ".json", ".txt", ".xml", ".svg"]);

const SECRET_LITERAL_PATTERNS = [
  { name: "stripe_live_key", rx: /\b(?:sk_live_|rk_live_|whsec_)[A-Za-z0-9]{16,}/ },
  { name: "openai_api_key", rx: /\bsk-(?:proj-|live-)?[A-Za-z0-9_-]{24,}\b/ },
  { name: "twilio_account_sid_literal", rx: /['"]AC[0-9a-f]{32}['"]/i },
  { name: "aws_access_key", rx: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "github_pat", rx: /\b(?:ghp|gho|github_pat)_[A-Za-z0-9_]{20,}\b/ },
  { name: "private_key_pem", rx: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: "postgres_credentials_uri", rx: /postgres(?:ql)?:\/\/[^/\s"']+:[^@\s"']+@/i },
  {
    name: "env_secret_assignment",
    rx: /^\s*(?:CLOUDFLARE_API_TOKEN|SESSION_SECRET|ADMIN_PIN|DATABASE_URL|STRIPE_SECRET_KEY|TWILIO_AUTH_TOKEN|OPENAI_API_KEY)\s*=\s*\S+/m,
  },
];

function isAllowedPath(relPosix) {
  const raw = String(relPosix || "");
  if (raw.includes("\0")) return false;
  const norm = raw.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!norm) return false;
  const segments = norm.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return false;
  if (EXACT_ALLOWLIST.has(norm)) return true;
  return MEDIA_ALLOWLIST_PATTERNS.some((rx) => rx.test(norm));
}

export function verifyPagesBundleDir(outDir) {
  if (!outDir || !fs.existsSync(outDir)) {
    return { ok: false, fileCount: 0, violations: [`output directory missing: ${outDir}`] };
  }
  const violations = [];
  const files = [];

  const walk = (dir, prefix = "") => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isSymbolicLink()) {
        violations.push(`forbidden symlink: "${rel}"`);
        continue;
      }
      if (ent.isDirectory()) {
        if (ent.name.startsWith(".") && !(prefix === "" && ent.name === ".well-known")) {
          violations.push(`forbidden hidden directory: "${rel}/"`);
          continue;
        }
        walk(full, rel);
        continue;
      }
      files.push(rel);
      if (!isAllowedPath(rel)) {
        violations.push(`file outside strict Appliance public allowlist: "${rel}"`);
        continue;
      }
      const ext = path.extname(ent.name).toLowerCase();
      if (TEXT_SCAN_EXTS.has(ext)) {
        const stat = fs.statSync(full);
        if (stat.size <= 15 * 1024 * 1024) {
          const text = fs.readFileSync(full, "utf8");
          for (const pat of SECRET_LITERAL_PATTERNS) {
            if (pat.rx.test(text)) {
              violations.push(`potential secret literal (${pat.name}) in "${rel}"`);
            }
          }
        }
      }
    }
  };

  walk(outDir);

  const present = new Set(files);
  for (const reqPath of REQUIRED_CORE_PATHS) {
    if (!present.has(reqPath)) {
      violations.push(`missing required Appliance public asset: "${reqPath}"`);
    }
  }

  return { ok: violations.length === 0, fileCount: files.length, files: files.sort(), violations };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
if (isCli) {
  const target = process.argv[2] || "_pages_deploy";
  const res = verifyPagesBundleDir(target);
  if (!res.ok) {
    console.error(`::error::DEPLOY SECURITY GATE FAILED (${res.violations.length} violation(s)):`);
    for (const v of res.violations.slice(0, 25)) {
      console.error(`  - ${v}`);
    }
    if (res.violations.length > 25) {
      console.error(`  ... and ${res.violations.length - 25} more`);
    }
    process.exit(1);
  }
  console.log(`Deploy Security Gate PASS: ${res.fileCount} strictly allowlisted files, 0 violations`);
}
