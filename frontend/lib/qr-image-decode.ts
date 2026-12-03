/* Reads a QR code out of an image the person picked or pasted, entirely in
 * the browser. The native BarcodeDetector is used where it exists (Chrome on
 * macOS, Android, ChromeOS); everywhere else jsQR is loaded on demand. */

type DetectedBarcode = { rawValue: string };
type BarcodeDetectorLike = { detect(source: ImageBitmap): Promise<DetectedBarcode[]> };
type BarcodeDetectorClass = new (options: { formats: string[] }) => BarcodeDetectorLike;

/** Phone screenshots are large; the QR stays readable well below this. */
const MAX_SIDE = 1600;

async function detectNative(bitmap: ImageBitmap): Promise<string | null> {
  const Detector = (globalThis as { BarcodeDetector?: BarcodeDetectorClass }).BarcodeDetector;
  if (!Detector) return null;
  try {
    const hits = await new Detector({ formats: ["qr_code"] }).detect(bitmap);
    return hits.find((hit) => hit.rawValue)?.rawValue ?? null;
  } catch {
    // Unsupported format list or platform: fall back to jsQR.
    return null;
  }
}

async function detectJsQr(bitmap: ImageBitmap): Promise<string | null> {
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  // Transparent PNGs decode as black on black without a white backdrop.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  const { default: jsQR } = await import("jsqr");
  return jsQR(data, width, height, { inversionAttempts: "attemptBoth" })?.data || null;
}

/** The text of the first QR code in the image, or null when none is found. */
export async function decodeQrImage(file: Blob): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  try {
    return (await detectNative(bitmap)) ?? (await detectJsQr(bitmap));
  } finally {
    bitmap.close();
  }
}
