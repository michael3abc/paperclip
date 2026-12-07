import { and, eq } from "drizzle-orm";
import { companyMemberships, instanceUserRoles, issues, type Db } from "@paperclipai/db";

export async function taskBrowserMember(db: Db, userId: string, companyId: string) {
  const [member] = await db.select({ id: companyMemberships.id }).from(companyMemberships).where(and(
    eq(companyMemberships.companyId, companyId), eq(companyMemberships.principalId, userId),
    eq(companyMemberships.principalType, "user"), eq(companyMemberships.status, "active")));
  return Boolean(member);
}
export async function taskBrowserIssue(db: Db, issueId: string) {
  const [issue] = await db.select({ id: issues.id, companyId: issues.companyId }).from(issues).where(eq(issues.id, issueId));
  return issue ?? null;
}
export async function taskBrowserAdmin(db: Db, userId: string) {
  const [admin] = await db.select({ id: instanceUserRoles.id }).from(instanceUserRoles)
    .where(and(eq(instanceUserRoles.userId, userId), eq(instanceUserRoles.role, "instance_admin")));
  return Boolean(admin);
}
