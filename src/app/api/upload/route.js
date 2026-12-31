import { NextResponse } from "next/server";
import { uploadImageBuffer, isCloudinaryConfigured } from "@/lib/cloudinary";
import { verifyAdminToken } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";

const ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
];
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB limit

// Allowed predefined folders for organization assets
const ALLOWED_FOLDERS = [
  "alokworld_members",
  "alokworld_hero",
  "alokworld_personalities",
  "alokworld_gallery",
  "alokworld_articles",
  "alokworld_seo",
  "alokworld_posters",
  "alokworld_banners",
  "alokworld_uploads",
];

/**
 * Inspect binary magic bytes to verify actual image format matches claimed MIME type.
 */
function detectImageMimeFromMagicBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "image/png";
  }

  // GIF: GIF87a or GIF89a
  const header6 = buffer.subarray(0, 6).toString("ascii");
  if (header6 === "GIF87a" || header6 === "GIF89a") {
    return "image/gif";
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }

  return null;
}

export async function POST(req) {
  try {
    const admin = await verifyAdminToken(req);
    if (!admin) {
      return NextResponse.json({ error: "अनधिकृत पहुंच (Unauthorized access)" }, { status: 401 });
    }

    if (!isCloudinaryConfigured()) {
      return NextResponse.json(
        { error: "सर्वर पर क्लाउडिनरी स्टोरेज कॉन्फ़िगर नहीं है (Cloudinary storage not configured)" },
        { status: 503 }
      );
    }

    const formData = await req.formData();
    const file = formData.get("file");
    const rawFolder = formData.get("folder");
    const requestedFolder = typeof rawFolder === "string" && rawFolder.trim() ? rawFolder.trim() : "alokworld_uploads";

    if (!ALLOWED_FOLDERS.includes(requestedFolder)) {
      return NextResponse.json(
        { error: "अमान्य अपलोड फ़ोल्डर (Invalid upload folder)" },
        { status: 400 }
      );
    }

    if (!file || typeof file.arrayBuffer !== "function") {
      return NextResponse.json({ error: "कोई छायाचित्र फ़ाइल प्राप्त नहीं हुई (No file provided)" }, { status: 400 });
    }

    // Server-side validation: MIME type
    if (!ALLOWED_MIME_TYPES.includes(file.type)) {
      return NextResponse.json(
        {
          error: `अमान्य फ़ाइल प्रकार (${file.type})। केवल JPEG, PNG, WebP, GIF छवियां समर्थित हैं।`,
        },
        { status: 400 }
      );
    }

    // Server-side validation: File size (max 10MB)
    if (file.size === 0 || file.size > MAX_FILE_SIZE) {
      return NextResponse.json(
        {
          error: `फ़ाइल का आकार अमान्य है या 10MB सीमा से अधिक है। कृपया मान्य छवि फ़ाइल चुनें।`,
        },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const detectedMime = detectImageMimeFromMagicBytes(buffer);
    if (!detectedMime || detectedMime !== file.type) {
      return NextResponse.json(
        { error: "फ़ाइल सामग्री मान्य JPEG, PNG, WebP या GIF छवि से मेल नहीं खाती।" },
        { status: 400 }
      );
    }

    const result = await uploadImageBuffer(buffer, requestedFolder);

    // Audit log without sensitive credentials
    await recordAudit({
      req,
      admin,
      action: "upload_media",
      targetEntity: "Media",
      targetId: result.public_id,
      details: {
        fileName: file.name,
        fileSize: file.size,
        mimeType: detectedMime,
        folder: requestedFolder,
        url: result.secure_url,
      },
    });

    return NextResponse.json({
      success: true,
      url: result.secure_url,
      publicId: result.public_id,
      width: result.width,
      height: result.height,
      format: result.format,
      size: file.size,
      type: detectedMime,
    });
  } catch (error) {
    console.error("API /api/upload error:", error.message);
    return NextResponse.json(
      { error: "छायाचित्र अपलोड करने में विफल। कृपया मान्य छवि प्रारूप का उपयोग करें।" },
      { status: 500 }
    );
  }
}
