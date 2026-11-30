export interface PreprocessedImageResult {
  previewDataUrl: string;
  ocrBlob: Blob;
  base64Jpeg: string;
  width: number;
  height: number;
}

/**
 * Preprocesses a book photo for OCR:
 * - Honors EXIF orientation automatically
 * - Applies requested manual rotation (0 / 90 / 180 / 270 deg)
 * - Scales cleanly up to 2200px max dimension
 * - Produces a clean color preview + contrast-stretched grayscale PNG for Tesseract.js
 */
export async function preprocessBookImage(
  file: Blob,
  rotationDegrees: 0 | 90 | 180 | 270 = 0
): Promise<PreprocessedImageResult> {
  if (typeof document === "undefined" || typeof createImageBitmap === "undefined") {
    throw new Error("Image preprocessing requires a browser Canvas environment.");
  }

  const bitmap = await createImageBitmap(file, {
    imageOrientation: "from-image",
  });

  try {
    const srcW = bitmap.width;
    const srcH = bitmap.height;

    const maxTarget = 2200;
    const minTarget = 1100;
    const longest = Math.max(srcW, srcH);
    let scale = 1;
    if (longest > maxTarget) {
      scale = maxTarget / longest;
    } else if (longest < minTarget) {
      scale = Math.min(2, minTarget / Math.max(1, longest));
    }

    const scaledW = Math.max(1, Math.round(srcW * scale));
    const scaledH = Math.max(1, Math.round(srcH * scale));
    const rotated = rotationDegrees === 90 || rotationDegrees === 270;
    const outW = rotated ? scaledH : scaledW;
    const outH = rotated ? scaledW : scaledH;

    // 1. Render oriented + scaled color preview canvas
    const colorCanvas = document.createElement("canvas");
    colorCanvas.width = outW;
    colorCanvas.height = outH;
    const colorCtx = colorCanvas.getContext("2d");
    if (!colorCtx) throw new Error("Canvas 2D context unavailable.");

    colorCtx.save();
    colorCtx.translate(outW / 2, outH / 2);
    colorCtx.rotate((rotationDegrees * Math.PI) / 180);
    colorCtx.drawImage(bitmap, -scaledW / 2, -scaledH / 2, scaledW, scaledH);
    colorCtx.restore();

    const previewDataUrl = colorCanvas.toDataURL("image/jpeg", 0.84);
    const base64Jpeg = previewDataUrl.replace(/^data:image\/jpeg;base64,/, "");

    // 2. Build grayscale + contrast-enhanced OCR buffer
    const ocrCanvas = document.createElement("canvas");
    ocrCanvas.width = outW;
    ocrCanvas.height = outH;
    const ocrCtx = ocrCanvas.getContext("2d");
    if (!ocrCtx) throw new Error("Canvas 2D context unavailable.");

    ocrCtx.drawImage(colorCanvas, 0, 0);
    const imgData = ocrCtx.getImageData(0, 0, outW, outH);
    const pixels = imgData.data;

    let minLum = 255;
    let maxLum = 0;
    const lumArray = new Uint8ClampedArray(outW * outH);

    for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
      const lum = Math.round(0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]);
      lumArray[p] = lum;
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
    }

    const range = Math.max(20, maxLum - minLum);
    for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
      // Stretch contrast while avoiding harsh binarization that breaks thin serif book fonts
      const stretched = ((lumArray[p] - minLum) / range) * 255;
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
    };
  } finally {
    bitmap.close();
  }
}
