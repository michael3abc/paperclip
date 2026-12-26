import { Router, type Request } from "express";
import { z } from "zod";
import { forbidden } from "../errors.js";
import { groupInput, postInput, type groupChatService } from "../services/group-chats.js";
import { assertBoard, assertCompanyAccess } from "./authz.js";

export function groupChatRoutes(service: ReturnType<typeof groupChatService>) {
  const router = Router();
  const path = "/companies/:companyId/chat-groups";
  function identity(req: Request) {
    assertBoard(req);
    const company = z.uuid().parse(req.params.companyId);
    assertCompanyAccess(req, company);
    if (!req.actor.userId || req.actor.type !== "board" || req.actor.source === "board_key") {
      throw forbidden("請使用個人登入工作階段。");
    }
    return [company, { ...req.actor, userId: req.actor.userId }] as const;
  }
  const id = (value: unknown) => z.uuid().parse(value);
  router.get(path, async (req, res) => { res.json(await service.list(...identity(req))); });
  router.post(path, async (req, res) => {
    res.status(201).json(await service.edit(...identity(req), groupInput.parse(req.body)));
  });
  router.patch(path + "/:group", async (req, res) => {
    res.json(await service.edit(...identity(req), groupInput.parse(req.body), id(req.params.group)));
  });
  const threads = path + "/:group/threads";
  router.get(threads, async (req, res) => {
    res.json(await service.read(...identity(req), id(req.params.group)));
  });
  router.get(threads + "/:topic", async (req, res) => {
    res.json(await service.read(...identity(req), id(req.params.group), id(req.params.topic)));
  });
  router.post([threads, threads + "/:topic"], async (req, res) => {
    res.status(201).json(await service.post(...identity(req), id(req.params.group),
      z.uuid().optional().parse(req.params.topic), postInput.parse(req.body)));
  });
  router.post(threads + "/:topic/stop/:message", async (req, res) => {
    res.json(await service.stop(...identity(req), id(req.params.group), id(req.params.topic), id(req.params.message)));
  });
  return router;
}
