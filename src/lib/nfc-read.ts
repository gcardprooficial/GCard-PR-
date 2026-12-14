import { ndefRecordText } from "@/lib/plate-code";

type NdefRecord = { recordType: string; data?: BufferSource };
type NdefReader = {
  scan: (options?: { signal?: AbortSignal }) => Promise<void>;
  addEventListener: (
    type: "reading" | "readingerror",
    cb: (ev: { message: { records: NdefRecord[] } }) => void,
  ) => void;
  removeEventListener: (
    type: "reading" | "readingerror",
    cb: (ev: { message: { records: NdefRecord[] } }) => void,
  ) => void;
};

export function nfcSupported(): boolean {
  return typeof window !== "undefined" && "NDEFReader" in window;
}

/** Lê a URL gravada na placa. Só existe no Chrome de Android. */
export async function readNfcTag(signal: AbortSignal): Promise<string> {
  const Ctor = (window as unknown as { NDEFReader?: new () => NdefReader }).NDEFReader;
  if (!Ctor) throw new Error("unsupported");
  const reader = new Ctor();
  await reader.scan({ signal });
  return await new Promise((resolve, reject) => {
    const onReading = (ev: { message: { records: NdefRecord[] } }) => {
      for (const record of ev.message.records) {
        const text = ndefRecordText(record.recordType, record.data);
        if (text) {
          cleanup();
          resolve(text);
          return;
        }
      }
    };
    const onError = () => {
      cleanup();
      reject(new Error("read"));
    };
    const onAbort = () => {
      cleanup();
      reject(new Error("aborted"));
    };
    function cleanup() {
      reader.removeEventListener("reading", onReading);
      reader.removeEventListener("readingerror", onError);
      signal.removeEventListener("abort", onAbort);
    }
    reader.addEventListener("reading", onReading);
    reader.addEventListener("readingerror", onError);
    signal.addEventListener("abort", onAbort);
  });
}
