import { useEffect, useRef, useState } from "react";
import { Flashlight, FlashlightOff, X } from "lucide-react";

/** Câmera traseira lendo o QR da placa. A biblioteca só entra na página quando a câmera abre. */
export function PlateCamera({
  onCode,
  onClose,
}: {
  onCode: (raw: string) => void;
  onClose: () => void;
}) {
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;
  const videoRef = useRef<HTMLVideoElement>(null);
  const scannerRef = useRef<{ toggleFlash: () => Promise<void> } | null>(null);
  const [torch, setTorch] = useState(false);
  const [canTorch, setCanTorch] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let scanner: {
      destroy: () => void;
      start: () => Promise<void>;
      hasFlash: () => Promise<boolean>;
      toggleFlash: () => Promise<void>;
    } | null = null;
    void (async () => {
      const video = videoRef.current;
      if (!video) return;
      try {
        const [{ default: QrScanner }, workerUrl] = await Promise.all([
          import("qr-scanner"),
          import("qr-scanner/qr-scanner-worker.min.js?url").then((m) => m.default),
        ]);
        if (stopped) return;
        QrScanner.WORKER_PATH = workerUrl;
        scanner = new QrScanner(video, (result) => onCodeRef.current(result.data), {
          preferredCamera: "environment",
          returnDetailedScanResult: true,
          maxScansPerSecond: 8,
          highlightScanRegion: true,
        });
        scannerRef.current = scanner;
        await scanner.start();
        if (stopped) {
          scanner.destroy();
          return;
        }
        setCanTorch(await scanner.hasFlash().catch(() => false));
      } catch {
        if (!stopped)
          setError(
            "Não consegui abrir a câmera. Permita o acesso nas configurações do navegador e tente de novo.",
          );
      }
    })();
    return () => {
      stopped = true;
      scanner?.destroy();
      scannerRef.current = null;
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white">
      <video
        ref={videoRef}
        className="min-h-0 flex-1 object-cover"
        muted
        playsInline
        aria-label="Câmera lendo o QR da placa"
      />
      <div className="flex flex-col gap-3 px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))]">
        <p className="text-center text-base font-semibold">
          {error ?? "Aponte para o QR da placa"}
        </p>
        <div className="flex gap-3">
          {canTorch ? (
            <button
              type="button"
              className="btn"
              style={{ flex: 1, minHeight: 56, fontSize: 16, background: "#fff", color: "#111" }}
              onClick={() => {
                void scannerRef.current
                  ?.toggleFlash()
                  .then(() => setTorch((v) => !v))
                  .catch(() => setError("Esse aparelho não deixou ligar a lanterna."));
              }}
            >
              {torch ? <FlashlightOff size={20} /> : <Flashlight size={20} />} Lanterna
            </button>
          ) : null}
          <button
            type="button"
            className="btn"
            style={{ flex: 1, minHeight: 56, fontSize: 16, background: "#fff", color: "#111" }}
            onClick={onClose}
          >
            <X size={20} /> Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
