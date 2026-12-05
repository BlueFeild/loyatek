// خدمة الويب اللي الآيفون بيكلمها (مواصفات Apple PassKit Web Service):
//   POST/DELETE /v1/devices/:device/registrations/:passType/:serial   (تسجيل/إلغاء تحديثات الكارت)
//   GET  /v1/devices/:device/registrations/:passType?passesUpdatedSince=   (إيه اللي اتغير)
//   GET  /v1/passes/:passType/:serial   (آخر نسخة من الكارت)
//   POST /v1/log
import { Router } from "express";
import type { AppleWalletService } from "./apple-wallet.service";
import { appleWallet } from "./apple-wallet.wiring";

const SAFE = /^[A-Za-z0-9._-]{1,200}$/;

export function createAppleWalletRouter(service: () => AppleWalletService = appleWallet) {
  const r = Router();

  r.param("device", (_req, res, next, v) => (SAFE.test(v) ? next() : res.status(400).end()));
  r.param("serial", (_req, res, next, v) => (SAFE.test(v) ? next() : res.status(400).end()));

  r.post("/v1/devices/:device/registrations/:passType/:serial", async (req, res) => {
    const status = await service().register(req.params.device, req.params.passType, req.params.serial, req.get("authorization"), req.body?.pushToken);
    res.status(status).end();
  });

  r.delete("/v1/devices/:device/registrations/:passType/:serial", async (req, res) => {
    res.status(await service().unregister(req.params.device, req.params.passType, req.params.serial, req.get("authorization"))).end();
  });

  r.get("/v1/devices/:device/registrations/:passType", async (req, res) => {
    const since = typeof req.query.passesUpdatedSince === "string" ? req.query.passesUpdatedSince : undefined;
    const out = await service().updatedSerials(req.params.device, req.params.passType, since);
    if (!out) return res.status(204).end();
    res.json(out);
  });

  r.get("/v1/passes/:passType/:serial", async (req, res) => {
    const out = await service().latestPass(req.params.passType, req.params.serial, req.get("authorization"), req.get("if-modified-since"));
    res.set("Cache-Control", "no-store");
    if ("lastModified" in out && out.lastModified) res.set("Last-Modified", out.lastModified.toUTCString());
    if (out.status !== 200 || !("file" in out) || !out.file) return res.status(out.status).end();
    res.type("application/vnd.apple.pkpass").send(out.file);
  });

  // الآيفون بيبعت أخطاءه هنا - بنسجلها (مختصرة) عشان نعرف لو في مشكلة
  r.post("/v1/log", (req, res) => {
    const logs = Array.isArray(req.body?.logs) ? req.body.logs.slice(0, 10) : [];
    for (const l of logs) console.warn("[apple-wallet] device log:", String(l).slice(0, 300));
    res.status(200).end();
  });

  return r;
}

export const appleWalletRouter = createAppleWalletRouter();
