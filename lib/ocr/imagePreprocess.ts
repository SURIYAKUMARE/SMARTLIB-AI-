export interface CropRegionPct {
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
}

export interface PreprocessedImageResult {
  previewDataUrl: string;
  ocrBlob: Blob;
  base64Jpeg: string;
  width: number;
  height: number;
  sharpnessScore: number;
  isBlurry: boolean;
  isLowResolution: boolean;
  qualityWarnings: string[];
  compressedBytes: number;
}

/**
 * Computes edge-gradient sharpness metric (mean squared local Laplacian magnitude)
 * directly from grayscale image pixels so blurry captures warn the user honestly.
 */
export function computeLaplacianSharpness(
  lumArray: Uint8ClampedArray,
  width: number,
  height: number
): number {
  if (width < 4 || height < 4) return 0;
  // Subsample stride so large images analyze in <5ms
  const stride = Math.max(1, Math.floor(Math.min(width, height) / 300));
  let sumSq = 0;
  let count = 0;

  for (let y = stride; y < height - stride; y += stride) {
    const rowOffset = y * width;
    for (let x = stride; x < width - stride; x += stride) {
      const center = lumArray[rowOffset + x];
      const lap =
        lumArray[(y - stride) * width + x] +
        lumArray[(y + stride) * width + x] +
        lumArray[rowOffset + (x - stride)] +
        lumArray[rowOffset + (x + stride)] -
        4 * center;
      sumSq += lap * lap;
      count++;
    }
  }

  return count > 0 ? Math.round((sumSq / count) * 10) / 10 : 0;
}

/**
 * Preprocesses a book photo for OCR & multimodal vision:
 * - Honors EXIF orientation automatically
 * - Applies requested crop region (%) and manual rotation (0 / 90 / 180 / 270 deg)
 * - Scales cleanly up to 2000px max dimension and compresses JPEG for fast upload
 * - Computes Laplacian sharpness blur score and resolution check
 * - Produces contrast-stretched grayscale PNG for Tesseract.js
 */
export async function preprocessBookImage(
  file: Blob,
  rotationDegrees: 0 | 90 | 180 | 270 = 0,
  crop?: CropRegionPct
): Promise<PreprocessedImageResult> {
  if (typeof document === "undefined" || typeof createImageBitmap === "undefined") {
    throw new Error("Image preprocessing requires a browser Canvas environment.");
  }

  const bitmap = await createImageBitmap(file, {
    imageOrientation: "from-image",
  });

  try {
    const fullW = bitmap.width;
    const fullH = bitmap.height;

    const c = crop ?? { xPct: 0, yPct: 0, wPct: 100, hPct: 100 };
    const sx = Math.max(0, Math.round((c.xPct / 100) * fullW));
    const sy = Math.max(0, Math.round((c.yPct / 100) * fullH));
    const sw = Math.max(16, Math.min(fullW - sx, Math.round((c.wPct / 100) * fullW)));
    const sh = Math.max(16, Math.min(fullH - sy, Math.round((c.hPct / 100) * fullH)));

    const maxTarget = 2000;
    const minTarget = 1100;
    const longest = Math.max(sw, sh);
    let scale = 1;
    if (longest > maxTarget) {
      scale = maxTarget / longest;
    } else if (longest < minTarget) {
      scale = Math.min(2, minTarget / Math.max(1, longest));
    }

    const scaledW = Math.max(1, Math.round(sw * scale));
    const scaledH = Math.max(1, Math.round(sh * scale));
    const rotated = rotationDegrees === 90 || rotationDegrees === 270;
    const outW = rotated ? scaledH : scaledW;
    const outH = rotated ? scaledW : scaledH;

    // 1. Render oriented + cropped + rotated + compressed color preview canvas
    const colorCanvas = document.createElement("canvas");
    colorCanvas.width = outW;
    colorCanvas.height = outH;
    const colorCtx = colorCanvas.getContext("2d");
    if (!colorCtx) throw new Error("Canvas 2D context unavailable.");

    colorCtx.save();
    colorCtx.translate(outW / 2, outH / 2);
    colorCtx.rotate((rotationDegrees * Math.PI) / 180);
    colorCtx.drawImage(bitmap, sx, sy, sw, sh, -scaledW / 2, -scaledH / 2, scaledW, scaledH);
    colorCtx.restore();

    const previewDataUrl = colorCanvas.toDataURL("image/jpeg", 0.8);
    const base64Jpeg = previewDataUrl.replace(/^data:image\/jpeg;base64,/, "");
    const compressedBytes = Math.round((base64Jpeg.length * 3) / 4);

    // 2. Build grayscale + measure sharpness + contrast-stretch for OCR
    const ocrCanvas = document.createElement("canvas");
    ocrCanvas.width = outW;
    ocrCanvas.height = outH;
    const ocrCtx = ocrCanvas.getContext("2d");
    if (!ocrCtx) throw new Error("Canvas 2D context unavailable.");

    ocrCtx.drawImage(colorCanvas, 0, 0);
    const imgData = ocrCtx.getImageData(0, 0, outW, outH);
    const pixels = imgData.data;

    // Compute 1st–99th percentile luminance bounds so cover glares or dark borders don't crush text contrast
    const hist = new Uint32Array(256);
    const lumArray = new Uint8ClampedArray(outW * outH);

    for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
      const lum = Math.round(0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]);
      lumArray[p] = lum;
      hist[lum]++;
    }

    const totalPx = outW * outH;
    const lowTarget = Math.floor(totalPx * 0.01);
    const highTarget = Math.floor(totalPx * 0.99);
    let cum = 0;
    let minLum = 0;
    let maxLum = 255;
    for (let v = 0; v < 256; v++) {
      cum += hist[v];
      if (cum >= lowTarget) {
        minLum = v;
        break;
      }
    }
    cum = 0;
    for (let v = 255; v >= 0; v--) {
      cum += hist[v];
      if (totalPx - cum <= highTarget) {
        maxLum = v;
        break;
      }
    }

    const sharpnessScore = computeLaplacianSharpness(lumArray, outW, outH);
    const isBlurry = sharpnessScore > 0 && sharpnessScore < 65;
    const isLowResolution = Math.max(sw, sh) < 600;

    const qualityWarnings: string[] = [];
    if (isBlurry) {
      qualityWarnings.push("Image appears blurry or out of focus; retaking closer may improve OCR.");
    }
    if (isLowResolution) {
      qualityWarnings.push(
        `Low resolution (${sw}×${sh}px). Capture closer to the text for sharper recognition.`
      );
    }

    const range = Math.max(24, maxLum - minLum);
    for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
      const stretched = Math.min(255, Math.max(0, ((lumArray[p] - minLum) / range) * 255));
      const contrasted = Math.min(255, Math.max(0, (stretched - 128) * 1.25 + 128));
      pixels[i] = contrasted;
      pixels[i + 1] = contrasted;
      pixels[i + 2] = contrasted;
    }

    ocrCtx.putImageData(imgData, 0, 0);

    const ocrBlob = await new Promise<Blob>((resolve, reject) => {
      ocrCanvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("Failed to encode preprocessed PNG."))),
        "image/png"
      );
    });

    return {
      previewDataUrl,
      ocrBlob,
      base64Jpeg,
      width: outW,
      height: outH,
      sharpnessScore,
      isBlurry,
      isLowResolution,
      qualityWarnings,
      compressedBytes,
    };
  } finally {
    bitmap.close();
  }
}
