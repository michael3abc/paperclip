import { Router } from "express";
import type { Db } from "@paperclipai/db";
import { PROGRESS_DOCUMENT_KEY } from "@paperclipai/shared";
import { issueService } from "../services/issues.js";
import { documentService } from "../services/documents.js";
import { accessService } from "../services/access.js";
import { createIssueProgressService } from "../services/issue-progress.js";
import { notFound } from "../errors.js";
import { assertCompanyAccess, hasCompanyAccess } from "./authz.js";

export function issueProgressRoutes(db: Db) {
  const router = Router();
  const issues = issueService(db);
  const documents = documentService(db);
  const access = accessService(db);
  const progress = createIssueProgressService();
  router.get("/issues/:id/progress", async (req, res) => {
    const issue = await issues.getById(req.params.id as string);
    if (!issue || !hasCompanyAccess(req, issue.companyId)) throw notFound("Issue not found");
    assertCompanyAccess(req, issue.companyId);
    const decision = await access.decide({ actor: req.actor, action: "issue:read", resource: {
      type: "issue", companyId: issue.companyId, issueId: issue.id, projectId: issue.projectId,
      parentIssueId: issue.parentId, status: issue.status,
      assigneeAgentId: issue.assigneeAgentId, assigneeUserId: issue.assigneeUserId,
    } });
    if (!decision.allowed) throw notFound("Issue not found");
    const document = await documents.getIssueDocumentByKey(issue.id, PROGRESS_DOCUMENT_KEY);
    res.setHeader("Cache-Control", "no-store");
    res.json(await progress.inspect(issue, document));
  });
  return router;
}
