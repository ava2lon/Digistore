import { createHash, timingSafeEqual } from "node:crypto";
import { put } from "@vercel/blob";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 30;

const PRODUCT_ID = "n8n-starter-pack-v1";
const VERSION = "1";
const MAX_FILE_BYTES = 1_000_000;
const ASSETS: Record<string, { contentType: string; kind: "json" | "pdf" | "markdown" | "zip" }> = {
  "01-webhook-lead-intake.json": { contentType: "application/json", kind: "json" },
  "02-customer-support-triage.json": { contentType: "application/json", kind: "json" },
  "03-human-approval-request.json": { contentType: "application/json", kind: "json" },
  "04-daily-sales-summary.json": { contentType: "application/json", kind: "json" },
  "05-batch-contact-validator.json": { contentType: "application/json", kind: "json" },
  "starter-guide.pdf": { contentType: "application/pdf", kind: "pdf" },
  "README.md": { contentType: "text/markdown; charset=utf-8", kind: "markdown" },
  "ASSET-MANIFEST.json": { contentType: "application/json", kind: "json" },
  "starter-pack.zip": { contentType: "application/zip", kind: "zip" },
};

function authorized(request: NextRequest): boolean {
  const expected = process.env.DIGISTORE_ASSET_UPLOAD_TOKEN;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!expected || !supplied) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: NextRequest) {
  if (!authorized(request)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_FILE_BYTES + 64_000) {
    return NextResponse.json({ ok: false, error: "Request too large" }, { status: 413 });
  }

  try {
    const form = await request.formData();
    const file = form.get("file");
    const productId = String(form.get("product_id") ?? "");
    const version = String(form.get("version") ?? "");
    if (!(file instanceof File) || productId !== PRODUCT_ID || version !== VERSION) {
      return NextResponse.json({ ok: false, error: "Invalid product, version or file" }, { status: 400 });
    }

    const spec = ASSETS[file.name];
    if (!spec || file.size <= 0 || file.size > MAX_FILE_BYTES) {
      return NextResponse.json({ ok: false, error: "Unsupported filename or file size" }, { status: 400 });
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (spec.kind === "json") {
      let parsed: unknown;
      try { parsed = JSON.parse(bytes.toString("utf8")); }
      catch { return NextResponse.json({ ok: false, error: "Invalid JSON asset" }, { status: 422 }); }
      if (file.name.endsWith(".json") && file.name !== "ASSET-MANIFEST.json") {
        const obj = parsed as { nodes?: unknown; connections?: unknown };
        if (!Array.isArray(obj?.nodes) || !obj?.connections || typeof obj.connections !== "object") {
          return NextResponse.json({ ok: false, error: "Workflow JSON must contain nodes and connections" }, { status: 422 });
        }
      }
    } else if (spec.kind === "zip" && bytes.subarray(0, 4).toString("hex") !== "504b0304") {
      return NextResponse.json({ ok: false, error: "ZIP signature check failed" }, { status: 422 });
    } else if (spec.kind === "pdf" && bytes.subarray(0, 5).toString("ascii") !== "%PDF-") {
      return NextResponse.json({ ok: false, error: "PDF signature check failed" }, { status: 422 });
    } else if (spec.kind === "markdown" && bytes.toString("utf8").trim().length < 100) {
      return NextResponse.json({ ok: false, error: "README content is unexpectedly short" }, { status: 422 });
    }

    const pathname = `products/${PRODUCT_ID}/v${VERSION}/${file.name}`;
    const blob = await put(pathname, bytes, {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: spec.contentType,
    });

    return NextResponse.json({
      ok: true,
      product_id: PRODUCT_ID,
      version: Number(VERSION),
      file_name: file.name,
      pathname: blob.pathname,
      url: blob.url,
      content_type: spec.contentType,
      size_bytes: bytes.byteLength,
      checksum_sha256: digest,
    });
  } catch {
    return NextResponse.json({ ok: false, error: "Asset upload failed" }, { status: 500 });
  }
}
