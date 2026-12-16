import { createRequire } from "module";
import { Worker } from "worker_threads";
import { AppError, ValidationError } from "../../core/errors";

// قراءة ملف إكسل/CSV من التاجر بأمان (OPS-R-07). مكتبة xlsx فيها ثغرة معروفة (ملف مصنوع يغيّر
// Object.prototype للسيرفر كله) وبتوقف السيرفر ثواني مع الملفات الكبيرة. لحد ما المكتبة تتغير، القراءة
// بتحصل في Worker منفصل: ذاكرته ووقته محدودين، وأي تلوث بيموت معاه
export const SHEET_LIMITS = { maxFileBytes: 5 * 1024 * 1024, maxBase64: 7_000_000, maxRows: 20_000, timeoutMs: 15_000, memoryMb: 256, maxAtOnce: 2, maxWaiting: 10 };

export interface SheetData {
  rows: Record<string, unknown>[]; // أول صف = عناوين
  grid: unknown[][];
}

const WORKER_CODE = `
const { parentPort, workerData } = require("worker_threads");
const XLSX = require(workerData.xlsx);
const wb = XLSX.read(Buffer.from(workerData.bytes), { type: "buffer", sheetRows: workerData.sheetRows, cellFormula: false, cellHTML: false });
const sheet = wb.Sheets[wb.SheetNames[0]];
const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
parentPort.postMessage({ rows: XLSX.utils.sheet_to_json(sheet, { defval: "" }), grid });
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
      workerData: { xlsx: xlsxPath(), bytes: new Uint8Array(bytes), sheetRows: SHEET_LIMITS.maxRows + 2 },
      resourceLimits: { maxOldGenerationSizeMb: SHEET_LIMITS.memoryMb },
    });
    const timer = setTimeout(() => finish(() => reject(new Error("timeout"))), SHEET_LIMITS.timeoutMs);
    const finish = (done: () => void) => {
      clearTimeout(timer);
      void worker.terminate();
      done();
    };
    worker.once("message", (data: SheetData) => finish(() => resolve(data)));
    worker.once("error", (err) => finish(() => reject(err)));
    worker.once("exit", () => finish(() => reject(new Error("stopped"))));
  });
}

// null = الملف مش مقروء. الملف الكبير = رسالة واضحة
export async function readSheet(fileBase64: string): Promise<SheetData | null> {
  const bytes = Buffer.from(fileBase64, "base64");
  if (bytes.length > SHEET_LIMITS.maxFileBytes) throw new ValidationError("The file is too big — up to 5 MB.");
  if (bytes.length === 0) return null;
  const data = await slot(() => runWorker(bytes).catch(() => null));
  if (data && data.grid.length > SHEET_LIMITS.maxRows + 1) {
    throw new ValidationError(`The file has too many rows — up to ${SHEET_LIMITS.maxRows.toLocaleString("en-US")} at a time. Please split it into smaller files.`);
  }
  return data;
}
