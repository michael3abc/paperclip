import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { badRequest } from "../errors.js";

const hostSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_.-]+$/).max(128),
  label: z.string().trim().min(1).max(200),
  sshAlias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/).max(128).optional(),
  companyIds: z.array(z.string()),
});
export type RegistryHost = Pick<z.infer<typeof hostSchema>, "id" | "label" | "sshAlias">;

/** Capability-neutral, company-scoped view of the operator's v1 hosts registry. */
export async function listCompanyHosts(companyId: string): Promise<RegistryHost[]> {
  const file = process.env.PAPERCLIP_CCPOCKET_HOSTS_FILE ?? path.join(homedir(), ".config/paperclip-ccpocket/hosts.json");
  let raw: unknown;
  try { raw = JSON.parse(await readFile(file, "utf8")); }
  catch { throw badRequest("Host registry is unavailable or invalid"); }
  const registry = z.object({ version: z.literal(1), hosts: z.array(z.unknown()) }).safeParse(raw);
  if (!registry.success) throw badRequest("Invalid host registry");
  const hosts: RegistryHost[] = [];
  const ids = new Set<string>();
  for (const entry of registry.data.hosts) {
    const scope = z.object({ companyIds: z.array(z.string()) }).safeParse(entry);
    if (!scope.success) throw badRequest("Invalid host registry scope");
    if (!scope.data.companyIds.includes(companyId)) continue;
    const parsed = hostSchema.safeParse(entry);
    if (!parsed.success || ids.has(parsed.data.id)) throw badRequest("Invalid host configuration");
    const { id, label, sshAlias } = parsed.data;
    ids.add(id);
    hosts.push({ id, label, ...(sshAlias ? { sshAlias } : {}) });
  }
  return hosts;
}
