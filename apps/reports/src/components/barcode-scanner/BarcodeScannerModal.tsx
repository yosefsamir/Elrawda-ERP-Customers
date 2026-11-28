import { useEffect, useId, useRef, useState } from "react";
import { Camera, Flashlight, FlashlightOff, LoaderCircle, RefreshCw, ScanBarcode, X } from "lucide-react";
import { Html5Qrcode, Html5QrcodeSupportedFormats } from "html5-qrcode";
import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  GlobalHistogramBinarizer,
  HybridBinarizer,
  MultiFormatReader,
  RGBLuminanceSource,
} from "@zxing/library";
import { cleanScannedBarcode } from "../catalog-filter/model";
import "./barcode-scanner.css";

const SCANNER_BARCODE_FORMATS = [
  BarcodeFormat.CODE_128,
  BarcodeFormat.CODE_93,
  BarcodeFormat.CODE_39,
  BarcodeFormat.EAN_13,
  BarcodeFormat.EAN_8,
  BarcodeFormat.UPC_A,
  BarcodeFormat.UPC_E,
  BarcodeFormat.QR_CODE,
  BarcodeFormat.ITF,
];

function createZxBarcodeReader(): MultiFormatReader {
  const hints = new Map();
  hints.set(DecodeHintType.TRY_HARDER, true);
  hints.set(DecodeHintType.POSSIBLE_FORMATS, SCANNER_BARCODE_FORMATS);
  const reader = new MultiFormatReader();
  reader.setHints(hints);
  return reader;
}

function rgbaToLuminances(rgba: Uint8ClampedArray, len: number, enhanceContrast = false): Uint8ClampedArray {
  const lum = new Uint8ClampedArray(len);
  const hist = enhanceContrast ? new Uint32Array(256) : null;
  for (let i = 0; i < len; i++) {
    const p = i * 4;
    const y = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
    lum[i] = y;
    if (hist) hist[y]++;
  }
  if (!hist || len === 0) return lum;
  const clip = Math.max(1, Math.floor(len * 0.01));
  let acc = 0;
  let lo = 0;
  while (lo < 255 && acc + hist[lo] <= clip) acc += hist[lo++];
  acc = 0;
  let hi = 255;
  while (hi > lo && acc + hist[hi] <= clip) acc += hist[hi--];
  const span = hi - lo;
  if (span >= 16) {
    const scale = 255 / span;
    for (let i = 0; i < len; i++) {
      const v = (lum[i] - lo) * scale;
      lum[i] = v <= 0 ? 0 : v >= 255 ? 255 : v | 0;
    }
  }
  return lum;
}

function rotateLuminance90(src: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const dst = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    const rowOffset = y * w;
    const destCol = h - 1 - y;
    for (let x = 0; x < w; x++) {
      dst[x * h + destCol] = src[rowOffset + x];
    }
  }
  return dst;
}

function decodeLuminanceMatrix(
  reader: MultiFormatReader,
  luminances: Uint8ClampedArray,
  width: number,
  height: number,
): string | null {
  const source = new RGBLuminanceSource(luminances, width, height);
  for (const Binarizer of [HybridBinarizer, GlobalHistogramBinarizer]) {
    try {
      const res = reader.decode(new BinaryBitmap(new Binarizer(source)));
      if (res?.getText()) return res.getText();
    } catch {
      // Try next binarizer
    }
  }
  return null;
}

async function optimizeImageForUpload(file: File): Promise<File> {
  if (file.size <= 4 * 1024 * 1024 && ["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    return file;
  }
  return new Promise(resolve => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const maxDim = 2000;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(file);
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        blob => {
          if (!blob) {
            resolve(file);
            return;
          }
          const name = file.name.replace(/\.[^.]+$/, "") + ".jpg";
          resolve(new File([blob], name, { type: "image/jpeg" }));
        },
        "image/jpeg",
        0.88,
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
}

async function decodeBarcodeFromFile(file: File): Promise<string> {
  if (typeof (window as any).BarcodeDetector !== "undefined") {
    try {
      const detector = new (window as any).BarcodeDetector({
        formats: ["code_128", "code_39", "code_93", "ean_13", "ean_8", "upc_a", "upc_e", "qr_code", "itf"],
      });
      if (typeof createImageBitmap === "function") {
        const bitmap = await createImageBitmap(file);
        try {
          const detected = await detector.detect(bitmap);
          if (detected && detected.length > 0 && detected[0].rawValue) {
            return detected[0].rawValue;
          }
        } finally {
          bitmap.close();
        }
      }
    } catch {
      // Fall through to ZXing fallback
    }
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    const cleanup = () => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore
      }
    };

    img.onload = () => {
      try {
        const naturalW = img.naturalWidth || img.width;
        const naturalH = img.naturalHeight || img.height;
        if (!naturalW || !naturalH) {
          cleanup();
          return reject(new Error("IMAGE_DIMENSIONS_INVALID"));
        }

        const reader = createZxBarcodeReader();
        const tryDecodeCanvas = (cvs: HTMLCanvasElement): string | null => {
          try {
            const ctx = cvs.getContext("2d", { willReadFrequently: true });
            if (!ctx) return null;
            const { width, height } = cvs;
            const { data } = ctx.getImageData(0, 0, width, height);
            const lums = rgbaToLuminances(data, width * height, false);
            return decodeLuminanceMatrix(reader, lums, width, height);
          } catch {
            return null;
          }
        };

        const maxDim = 1400;
        let scaledW = naturalW;
        let scaledH = naturalH;
        if (scaledW > maxDim || scaledH > maxDim) {
          if (scaledW > scaledH) {
            scaledH = Math.round((scaledH * maxDim) / scaledW);
            scaledW = maxDim;
          } else {
            scaledW = Math.round((scaledW * maxDim) / scaledH);
            scaledH = maxDim;
          }
        }

        // Pass 1: 0°
        const c0 = document.createElement("canvas");
        c0.width = scaledW;
        c0.height = scaledH;
        const ctx0 = c0.getContext("2d");
        if (ctx0) {
          ctx0.imageSmoothingEnabled = true;
          ctx0.imageSmoothingQuality = "high";
          ctx0.drawImage(img, 0, 0, scaledW, scaledH);
          const res0 = tryDecodeCanvas(c0);
          if (res0) {
            cleanup();
            return resolve(res0);
          }
        }

        // Pass 2: 90°
        const c90 = document.createElement("canvas");
        c90.width = scaledH;
        c90.height = scaledW;
        const ctx90 = c90.getContext("2d");
        if (ctx90) {
          ctx90.imageSmoothingEnabled = true;
          ctx90.imageSmoothingQuality = "high";
          ctx90.translate(scaledH / 2, scaledW / 2);
          ctx90.rotate((90 * Math.PI) / 180);
          ctx90.drawImage(img, -scaledW / 2, -scaledH / 2, scaledW, scaledH);
          const res90 = tryDecodeCanvas(c90);
          if (res90) {
            cleanup();
            return resolve(res90);
          }
        }

        // Pass 3: 270°
        const c270 = document.createElement("canvas");
        c270.width = scaledH;
        c270.height = scaledW;
        const ctx270 = c270.getContext("2d");
        if (ctx270) {
          ctx270.imageSmoothingEnabled = true;
          ctx270.imageSmoothingQuality = "high";
          ctx270.translate(scaledH / 2, scaledW / 2);
          ctx270.rotate((270 * Math.PI) / 180);
          ctx270.drawImage(img, -scaledW / 2, -scaledH / 2, scaledW, scaledH);
          const res270 = tryDecodeCanvas(c270);
          if (res270) {
            cleanup();
            return resolve(res270);
          }
        }

        // Pass 4: High-resolution center crops
        const fileReader = createZxBarcodeReader();
        const tryRegion = (rx: number, ry: number, enhanceContrast: boolean): string | null => {
          const cropW = Math.max(1, Math.round(naturalW * rx));
          const cropH = Math.max(1, Math.round(naturalH * ry));
          const startX = Math.round((naturalW - cropW) / 2);
          const startY = Math.round((naturalH - cropH) / 2);
          const longest = Math.max(cropW, cropH);
          const scale = longest > 1400 ? 1400 / longest : longest < 750 ? Math.min(2, 960 / longest) : 1;
          const outW = Math.max(1, Math.round(cropW * scale));
          const outH = Math.max(1, Math.round(cropH * scale));

          const cCrop = document.createElement("canvas");
          cCrop.width = outW;
          cCrop.height = outH;
          const ctxCrop = cCrop.getContext("2d", { willReadFrequently: true });
          if (!ctxCrop) return null;
          ctxCrop.drawImage(img, startX, startY, cropW, cropH, 0, 0, outW, outH);

          if (!enhanceContrast) {
            const direct = tryDecodeCanvas(cCrop);
            if (direct) return direct;
          }

          const imgData = ctxCrop.getImageData(0, 0, outW, outH);
          const lums = rgbaToLuminances(imgData.data, outW * outH, enhanceContrast);
          const decoded = decodeLuminanceMatrix(fileReader, lums, outW, outH);
          if (decoded) return decoded;
          return decodeLuminanceMatrix(fileReader, rotateLuminance90(lums, outW, outH), outH, outW);
        };

        for (const [rx, ry, enhance] of [
          [0.7, 0.6, false],
          [0.5, 0.38, false],
          [0.5, 0.38, true],
          [0.7, 0.6, true],
        ] as const) {
          const hit = tryRegion(rx, ry, enhance);
          if (hit) {
            cleanup();
            return resolve(hit);
          }
        }

        cleanup();
        reject(new Error("NOT_FOUND"));
      } catch (err) {
        cleanup();
        reject(err);
      }
    };

    img.onerror = () => {
      cleanup();
      reject(new Error("IMAGE_LOAD_FAILED"));
    };

    img.src = url;
  });
}

function playBeep() {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.15);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.15);
    }
  } catch {
    // Ignore Web Audio errors
  }
  try {
    if (navigator.vibrate) navigator.vibrate(80);
  } catch {
    // Ignore vibration errors
  }
}

function isPointerOutsideDialog(e: React.PointerEvent<HTMLDialogElement>, dialog: HTMLDialogElement): boolean {
  const r = dialog.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

export type BarcodeScannerModalProps = {
  open: boolean;
  onClose: () => void;
  onDetected: (code: string) => void;
};

export function BarcodeScannerModal({ open, onClose, onDetected }: BarcodeScannerModalProps) {
  const titleId = useId();
  const scannerElementId = useId().replace(/[^A-Za-z0-9_-]/g, "") + "-scanner";

  const dialogRef = useRef<HTMLDialogElement>(null);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const hdSamplerRef = useRef<number | null>(null);
  const scannerRetryRef = useRef<(() => void) | null>(null);
  const pressedOutsideRef = useRef(false);
  const openRef = useRef(open);
  openRef.current = open;
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;

  const [torchActive, setTorchActive] = useState(false);
  const [hasTorch, setHasTorch] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [cameraErrorKind, setCameraErrorKind] = useState<"insecure" | "permission" | "other" | "">("");
  const [scanningFile, setScanningFile] = useState(false);
  const [scanModalError, setScanModalError] = useState("");
  const [capturedPreview, setCapturedPreview] = useState<string | null>(null);

  const clearHdSampler = () => {
    if (hdSamplerRef.current !== null) {
      window.clearInterval(hdSamplerRef.current);
      hdSamplerRef.current = null;
    }
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    return () => {
      if (capturedPreview) URL.revokeObjectURL(capturedPreview);
    };
  }, [capturedPreview]);

  const handleDecoded = (rawText: string) => {
    const clean = cleanScannedBarcode(rawText);
    if (!clean) return;
    playBeep();
    setCapturedPreview(null);
    setScanModalError("");
    onDetectedRef.current(clean);
  };

  const toggleTorch = async () => {
    try {
      if (!scannerRef.current) return;
      const next = !torchActive;
      await scannerRef.current.applyVideoConstraints({ advanced: [{ torch: next } as any] });
      setTorchActive(next);
    } catch {
      // Ignore torch errors on unsupported devices
    }
  };

  const handleScanFile = async (file: File) => {
    const previewUrl = URL.createObjectURL(file);
    setCapturedPreview(previewUrl);
    setScanningFile(true);
    setScanModalError("");

    try {
      const tryServer = async (): Promise<string | null> => {
        try {
          const opt = await optimizeImageForUpload(file);
          const form = new FormData();
          form.append("image", opt);
          const response = await fetch("/api/decode-barcode", {
            method: "POST",
            credentials: "same-origin",
            headers: { "X-Emoji-Request": "1" },
            body: form,
          });
          if (!response.ok) return null;
          const res = (await response.json()) as { code?: string };
          return res.code ? String(res.code) : null;
        } catch {
          return null;
        }
      };

      const tryClient = async (): Promise<string | null> => {
        try {
          return await decodeBarcodeFromFile(file);
        } catch {
          return null;
        }
      };

      const [serverCode, clientCode] = await Promise.all([tryServer(), tryClient()]);
      const code = serverCode || clientCode;

      if (code) {
        handleDecoded(code);
      } else {
        setScanModalError(
          "لم يتم التعرف على باركود واضح في الصورة؛ تأكد من وضوح الخطوط الرأسية للباركود وقرّب الكاميرا أكثر على التيكت.",
        );
      }
    } catch {
      setScanModalError(
        "لم يتم التعرف على باركود واضح في الصورة؛ تأكد من وضوح الخطوط الرأسية للباركود وقرّب الكاميرا أكثر على التيكت.",
      );
    } finally {
      setScanningFile(false);
    }
  };

  useEffect(() => {
    if (!open) {
      clearHdSampler();
      setTorchActive(false);
      setHasTorch(false);
      setCameraError("");
      setCameraErrorKind("");
      setScanModalError("");
      setCapturedPreview(null);
      return;
    }

    let active = true;
    let html5QrCode: Html5Qrcode | null = null;

    const startHdVideoSampler = (scanner: Html5Qrcode) => {
      clearHdSampler();
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      const reader = createZxBarcodeReader();
      let tick = 0;

      hdSamplerRef.current = window.setInterval(() => {
        if (!active || scannerRef.current !== scanner) {
          clearHdSampler();
          return;
        }
        const host = document.getElementById(scannerElementId);
        const video = host?.querySelector("video") as HTMLVideoElement | null;
        if (!video || video.readyState < 2 || video.videoWidth < 320 || video.videoHeight < 240) return;

        const vw = video.videoWidth;
        const vh = video.videoHeight;
        const cw = video.clientWidth || vw;
        const ch = video.clientHeight || vh;
        const coverScale = Math.max(cw / vw, ch / vh);
        const visW = Math.min(vw, Math.round(cw / coverScale));
        const visH = Math.min(vh, Math.round(ch / coverScale));
        const cropW = Math.max(240, Math.round(visW * 0.88));
        const cropH = Math.max(140, Math.round(visH * 0.6));
        const sx = Math.max(0, Math.floor((vw - cropW) / 2));
        const sy = Math.max(0, Math.floor((vh - cropH) / 2));

        const scale = Math.max(cropW, cropH) > 1280 ? 1280 / Math.max(cropW, cropH) : 1;
        const dw = Math.max(1, Math.round(cropW * scale));
        const dh = Math.max(1, Math.round(cropH * scale));
        if (canvas.width !== dw) canvas.width = dw;
        if (canvas.height !== dh) canvas.height = dh;

        ctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, dw, dh);
        const imgData = ctx.getImageData(0, 0, dw, dh);
        const currentTick = tick++;
        const lums = rgbaToLuminances(imgData.data, dw * dh, currentTick % 2 === 1);
        let decoded = decodeLuminanceMatrix(reader, lums, dw, dh);
        if (!decoded && currentTick % 3 === 2) {
          decoded = decodeLuminanceMatrix(reader, rotateLuminance90(lums, dw, dh), dh, dw);
        }
        if (decoded && active) {
          active = false;
          clearHdSampler();
          handleDecoded(decoded);
        }
      }, 420);
    };

    const startScanner = async () => {
      clearHdSampler();
      setCameraError("");
      setCameraErrorKind("");
      setScanModalError("");
      setHasTorch(false);
      setTorchActive(false);

      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        if (!active) return;
        const insecure = typeof window !== "undefined" && !window.isSecureContext;
        setCameraErrorKind(insecure ? "insecure" : "other");
        setCameraError(
          insecure
            ? "الكاميرا المباشرة تحتاج اتصال HTTPS آمن."
            : "المتصفح الحالي لا يدعم تشغيل الكاميرا المباشرة.",
        );
        return;
      }

      try {
        html5QrCode = new Html5Qrcode(scannerElementId, {
          formatsToSupport: [
            Html5QrcodeSupportedFormats.CODE_128,
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.EAN_8,
            Html5QrcodeSupportedFormats.CODE_39,
            Html5QrcodeSupportedFormats.CODE_93,
            Html5QrcodeSupportedFormats.UPC_A,
            Html5QrcodeSupportedFormats.UPC_E,
            Html5QrcodeSupportedFormats.QR_CODE,
            Html5QrcodeSupportedFormats.ITF,
          ],
          experimentalFeatures: { useBarCodeDetectorIfSupported: true },
          verbose: false,
        });
        scannerRef.current = html5QrCode;

        const hasNativeDetector = typeof window !== "undefined" && "BarcodeDetector" in window;
        const baseConfig = {
          fps: hasNativeDetector ? 15 : 8,
          disableFlip: true,
          qrbox: (w: number, h: number) => ({
            width: Math.max(200, Math.floor(w * 0.9)),
            height: Math.max(120, Math.floor(h * 0.56)),
          }),
        };

        const onDecoded = (decodedText: string) => {
          if (!active) return;
          active = false;
          clearHdSampler();
          handleDecoded(decodedText);
        };

        try {
          await html5QrCode.start(
            { facingMode: "environment" },
            {
              ...baseConfig,
              videoConstraints: {
                facingMode: { ideal: "environment" },
                width: { ideal: 1920 },
                height: { ideal: 1080 },
              },
            },
            onDecoded,
            () => {},
          );
        } catch (hdErr: any) {
          const hdMsg = String(hdErr?.name || hdErr?.message || hdErr || "");
          if (/NotAllowed|Permission/i.test(hdMsg)) throw hdErr;
          await html5QrCode.start({ facingMode: "environment" }, baseConfig, onDecoded, () => {});
        }

        if (!active) return;
        try {
          await html5QrCode.applyVideoConstraints({
            advanced: [{ focusMode: "continuous" } as any],
          });
        } catch {
          // Ignore focusMode errors on unsupported devices
        }

        try {
          const cap = html5QrCode.getRunningTrackCameraCapabilities();
          if (cap && cap.torchFeature && cap.torchFeature().isSupported()) {
            setHasTorch(true);
          }
        } catch {
          // Ignore torch capability query errors
        }

        startHdVideoSampler(html5QrCode);
      } catch (err: any) {
        if (!active) return;
        clearHdSampler();
        const rawMsg = String(err?.name || err?.message || err || "");
        const insecure = typeof window !== "undefined" && !window.isSecureContext;
        if (insecure) {
          setCameraErrorKind("insecure");
          setCameraError("الكاميرا المباشرة تحتاج اتصال HTTPS آمن.");
        } else if (/NotAllowed|Permission/i.test(rawMsg)) {
          setCameraErrorKind("permission");
          setCameraError("تم رفض إذن الكاميرا؛ اسمح للمتصفح بالكاميرا ثم أعد المحاولة.");
        } else {
          setCameraErrorKind("other");
          setCameraError(err?.message || "تعذر فتح الكاميرا المباشرة؛ يمكنك إعادة المحاولة أو تصوير الباركود.");
        }
      }
    };

    scannerRetryRef.current = () => {
      if (!active) return;
      void startScanner();
    };

    const t = window.setTimeout(() => {
      void startScanner();
    }, 80);

    return () => {
      active = false;
      window.clearTimeout(t);
      clearHdSampler();
      const activeScanner = scannerRef.current;
      scannerRef.current = null;
      if (activeScanner) {
        if (activeScanner.isScanning) {
          void activeScanner
            .stop()
            .then(() => activeScanner.clear())
            .catch(() => {});
        } else {
          try {
            activeScanner.clear();
          } catch {
            // Ignore cleanup errors
          }
        }
      }
    };
  }, [open, scannerElementId]);

  const supportsClosedBy = typeof HTMLDialogElement !== "undefined" && "closedBy" in HTMLDialogElement.prototype;

  return (
    <dialog
      ref={dialogRef}
      className="rf-scanner-dialog"
      aria-labelledby={titleId}
      {...({ closedby: "any" } as any)}
      onClose={() => {
        if (openRef.current) onClose();
      }}
      onPointerDown={e => {
        if (supportsClosedBy || !dialogRef.current) return;
        pressedOutsideRef.current = isPointerOutsideDialog(e, dialogRef.current);
      }}
      onPointerUp={e => {
        if (supportsClosedBy || !dialogRef.current) return;
        const shouldClose = pressedOutsideRef.current && isPointerOutsideDialog(e, dialogRef.current);
        pressedOutsideRef.current = false;
        if (shouldClose) onClose();
      }}
    >
      <div className="rf-scanner-body">
        <div className="rf-scanner-header">
          <div className="rf-scanner-title">
            <ScanBarcode size={22} aria-hidden="true" />
            <div>
              <h1 id={titleId}>قارئ باركود الأصناف</h1>
              <p>امسح باركود الصنف لعرض تقاريره في كل الفروع فوراً</p>
            </div>
          </div>
          <button
            type="button"
            className="rf-scanner-close"
            onClick={onClose}
            aria-label="إغلاق الماسح"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        {(!cameraError || capturedPreview) && (
          <div className="rf-scanner-box-wrapper">
            {capturedPreview ? (
              <div className="rf-scanner-captured-container">
                <img src={capturedPreview} alt="صورة الباركود" className="rf-scanner-captured-preview" />
                {scanningFile && (
                  <div className="rf-scanner-captured-loading">
                    <LoaderCircle className="rf-spin" size={32} aria-hidden="true" />
                    <span>جاري فحص الباركود وجلب تقارير الصنف…</span>
                  </div>
                )}
              </div>
            ) : (
              <>
                <div id={scannerElementId} className="rf-scanner-preview" />
                <div className="rf-scanner-target-reticle" aria-hidden="true">
                  <div className="rf-scanner-laser-line" />
                  <span className="rf-reticle-corner tr" />
                  <span className="rf-reticle-corner tl" />
                  <span className="rf-reticle-corner br" />
                  <span className="rf-reticle-corner bl" />
                </div>
              </>
            )}
          </div>
        )}

        {cameraError ? (
          <div className="rf-scanner-error-box">
            <h2>
              {cameraErrorKind === "insecure"
                ? "الكاميرا المباشرة تتطلب اتصال HTTPS آمن"
                : cameraErrorKind === "permission"
                  ? "إذن الكاميرا غير مفعّل"
                  : "تعذر تشغيل الكاميرا المباشرة"}
            </h2>
            <p>
              {cameraErrorKind === "insecure"
                ? "متصفحات الهواتف (iPhone وAndroid) تمنع البث المباشر عبر روابط الشبكة الداخلية (HTTP). استخدم «تصوير الباركود الآن» لالتقاط صورة واضحة بكاميرا الهاتف وقراءتها فوراً:"
                : cameraError}
            </p>
            <div className="rf-scanner-error-actions">
              {cameraErrorKind !== "insecure" && (
                <button type="button" className="rf-scanner-retry-btn" onClick={() => scannerRetryRef.current?.()}>
                  <RefreshCw size={16} aria-hidden="true" />
                  <span>إعادة محاولة الكاميرا</span>
                </button>
              )}
              <label className="rf-scanner-snap-btn">
                {scanningFile ? (
                  <LoaderCircle className="rf-spin" size={18} aria-hidden="true" />
                ) : (
                  <Camera size={18} aria-hidden="true" />
                )}
                <span>
                  {scanningFile
                    ? "جاري قراءة الباركود…"
                    : capturedPreview
                      ? "إعادة تصوير الباركود"
                      : "تصوير الباركود الآن"}
                </span>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  disabled={scanningFile}
                  onChange={e => {
                    const f = e.target.files?.[0];
                    if (f) void handleScanFile(f);
                    e.target.value = "";
                  }}
                />
              </label>
            </div>
            {cameraErrorKind === "insecure" && (
              <details className="rf-scanner-camera-hint">
                <summary>تشغيل الكاميرا المباشرة على iPhone أو Android</summary>
                <div className="rf-camera-hint-box">
                  <p>
                    <b>لأجهزة iPhone (Safari):</b> لا يدعم سفاري البث المباشر بدون <code>HTTPS</code>؛ زر{" "}
                    <b>«تصوير الباركود الآن»</b> أعلاه يفتح كاميرا الأيفون الأصلية بدقة عالية ويعمل فوراً، أو اطلب من
                    المسؤول تفعيل رابط <code>HTTPS</code>.
                  </p>
                  <p>
                    <b>لأجهزة Android (Google Chrome):</b> لتفعيل البث المباشر على الشبكة الداخلية:
                  </p>
                  <ol>
                    <li>
                      افتح تبويب جديد في Google Chrome واكتب: <code>chrome://flags</code>
                    </li>
                    <li>
                      ابحث عن: <code>unsafely-treat-insecure-origin-as-secure</code>
                    </li>
                    <li>
                      أضف الرابط:{" "}
                      <code>{typeof window !== "undefined" ? window.location.origin : "http://192.168.1.11:3212"}</code>{" "}
                      وفعّله <b>Enabled</b> ثم <b>Relaunch</b>.
                    </li>
                  </ol>
                </div>
              </details>
            )}
          </div>
        ) : (
          <div className="rf-scanner-actions-bar">
            {hasTorch && (
              <button
                type="button"
                className={`rf-scanner-action-btn ${torchActive ? "is-active" : ""}`}
                onClick={toggleTorch}
              >
                {torchActive ? <FlashlightOff size={18} aria-hidden="true" /> : <Flashlight size={18} aria-hidden="true" />}
                <span>{torchActive ? "إطفاء الكشاف" : "تشغيل الكشاف"}</span>
              </button>
            )}
            <label className="rf-scanner-action-btn is-file">
              <Camera size={18} aria-hidden="true" />
              <span>التقاط صورة للباركود</span>
              <input
                type="file"
                accept="image/*"
                capture="environment"
                disabled={scanningFile}
                onChange={e => {
                  const f = e.target.files?.[0];
                  if (f) void handleScanFile(f);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
        )}

        {scanModalError && (
          <div className="rf-scanner-inline-error" role="alert">
            <span>{scanModalError}</span>
          </div>
        )}
      </div>
    </dialog>
  );
}

export function BarcodeScannerFab({
  disabled = false,
  onClick,
}: {
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <div className="rf-fab-scan-wrap">
      <button
        type="button"
        className="rf-fab-scan-btn"
        disabled={disabled}
        onClick={onClick}
        title="مسح باركود الصنف بالكاميرا"
        aria-label="مسح باركود الصنف بالكاميرا"
      >
        <ScanBarcode size={22} strokeWidth={2.1} aria-hidden="true" />
        <span className="rf-fab-scan-badge" aria-hidden="true">
          <Camera size={10} strokeWidth={2.6} />
        </span>
      </button>
      <span className="rf-fab-scan-tooltip" aria-hidden="true">
        مسح باركود
      </span>
    </div>
  );
}
