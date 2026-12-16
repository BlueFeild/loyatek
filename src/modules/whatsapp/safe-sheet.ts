import { createRequire } from "module";
import { Worker } from "worker_threads";
import { AppError, ValidationError } from "../../core/errors";

// قراءة ملف إكسل/CSV من التاجر بأمان (OPS-R-07). مكتبة xlsx فيها ثغرة معروفة (ملف مصنوع يغيّر
// Object.prototype للسيرفر كله) وبتوقف السيرفر ثواني مع الملفات الكبيرة. لحد ما المكتبة تتغير، القراءة
// بتحصل في Worker منفصل: ذاكرته ووقته محدودين، وأي تلوث بيموت معاه
export const SHEET_LIMITS = { maxFileBytes: 5 * 1024 * 1024, maxBase64: 7_000_000, maxUnzippedBytes: 60 * 1024 * 1024, maxRows: 20_000, timeoutMs: 15_000, memoryMb: 256, maxAtOnce: 2, maxWaiting: 10 };

const TOO_BIG = "The file is too big — up to 5 MB (60 MB once unpacked). Please split it into smaller files.";

export interface SheetData {
  rows: Record<string, unknown>[]; // أول صف = عناوين
  grid: unknown[][];
}

// xlsx = ملف zip. قبل ما المكتبة تلمس الملف: بنجمع الأحجام بعد الفك من الفهرس (والهيدر المحلي اللي المكتبة بتصدقه)،
// ولأن الفهرس ممكن يكدب بنفك كل جزء فعلًا بحد أقصى. memoryMb لوحده مابيكفيش: الـ Buffers بره الـ heap
const ZIP_CHECK = `
function zipProblem(b, max) {
  if (b.length < 4 || b.readUInt32LE(0) !== 0x04034b50) return null; // csv / xls
  const zlib = require("zlib");
  try {
    let end = b.length - 4;
    while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end--;
    if (end < 0) return "bad";
    const count = b.readUInt16LE(end + 10);
    let at = b.readUInt32LE(end + 16), declared = 0, left = max;
    const parts = [];
    for (let i = 0; i < count; i++) {
      if (b.readUInt32LE(at) !== 0x02014b50) return "bad";
      const local = b.readUInt32LE(at + 42);
      if (b.readUInt32LE(local) !== 0x04034b50) return "bad";
      const nameLen = b.readUInt16LE(local + 26);
      const name = b.toString("latin1", local + 30, local + 30 + nameLen).toLowerCase();
      if (name.endsWith(".iwa") || name.endsWith("index.zip")) return "bad"; // Apple Numbers
      const stored = b.readUInt32LE(local + 18);
      declared += Math.max(b.readUInt32LE(at + 24), b.readUInt32LE(local + 22), stored);
      if (declared > max) return "too_big";
      parts.push({ data: local + 30 + nameLen + b.readUInt16LE(local + 28), method: b.readUInt16LE(local + 8), stored });
      at += 46 + b.readUInt16LE(at + 28) + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
    }
    for (const p of parts) {
      left -= p.method === 8 ? zlib.inflateRawSync(b.subarray(p.data), { maxOutputLength: Math.max(1, left) }).length : p.stored;
      if (left < 0) return "too_big";
    }
    return null;
  } catch (err) {
    return err && err.code === "ERR_BUFFER_TOO_LARGE" ? "too_big" : "bad";
  }
}
`;

const WORKER_CODE = `
${ZIP_CHECK}
const { parentPort, workerData } = require("worker_threads");
const problem = zipProblem(Buffer.from(workerData.bytes.buffer), workerData.maxUnzipped);
if (problem) parentPort.postMessage({ problem });
else {
const XLSX = require(workerData.xlsx);
const wb = XLSX.read(Buffer.from(workerData.bytes), { type: "buffer", sheetRows: workerData.sheetRows, cellFormula: false, cellHTML: false });
const sheet = wb.Sheets[wb.SheetNames[0]];
const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
parentPort.postMessage({ rows: XLSX.utils.sheet_to_json(sheet, { defval: "" }), grid });
}
`;

const xlsxPath = () => createRequire(__filename).resolve("xlsx");

let active = 0;
const waiting: (() => void)[] = [];

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= SHEET_LIMITS.maxAtOnce) {
    if (waiting.length >= SHEET_LIMITS.maxWaiting) throw new AppError(429, "BUSY", "Too many files are being read right now — please try again in a minute.");
    await new Promise<void>((resolve) => waiting.push(resolve)); // اللي خلّص بيسلّم مكانه
  } else active++;
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

function runWorker(bytes: Buffer): Promise<SheetData> {
  return new Promise((resolve, reject) => {
    // env فاضية: الـ Worker مايشوفش متغيرات السيرفر السرية
    const worker = new Worker(WORKER_CODE, {
      eval: true,
      env: {},
      workerData: { xlsx: xlsxPath(), bytes: new Uint8Array(bytes), maxUnzipped: SHEET_LIMITS.maxUnzippedBytes, sheetRows: SHEET_LIMITS.maxRows + 2 },
      resourceLimits: { maxOldGenerationSizeMb: SHEET_LIMITS.memoryMb },
    });
    const timer = setTimeout(() => finish(() => reject(new Error("timeout"))), SHEET_LIMITS.timeoutMs);
    const finish = (done: () => void) => {
      clearTimeout(timer);
      void worker.terminate();
      done();
    };
    worker.once("message", (data: SheetData & { problem?: string }) =>
      finish(() => (data.problem === "too_big" ? reject(new ValidationError(TOO_BIG)) : data.problem ? reject(new Error(data.problem)) : resolve(data))));
    worker.once("error", (err) => finish(() => reject(err)));
    worker.once("exit", () => finish(() => reject(new Error("stopped"))));
  });
}

// null = الملف مش مقروء. الملف الكبير = رسالة واضحة
export async function readSheet(fileBase64: string): Promise<SheetData | null> {
  const bytes = Buffer.from(fileBase64, "base64");
  if (bytes.length > SHEET_LIMITS.maxFileBytes) throw new ValidationError(TOO_BIG);
  if (bytes.length === 0) return null;
  const data = await slot(() => runWorker(bytes).catch((err) => {
    if (err instanceof ValidationError) throw err;
    return null;
  }));
  if (data && data.grid.length > SHEET_LIMITS.maxRows + 1) {
    throw new ValidationError(`The file has too many rows — up to ${SHEET_LIMITS.maxRows.toLocaleString("en-US")} at a time. Please split it into smaller files.`);
  }
  return data;
}
