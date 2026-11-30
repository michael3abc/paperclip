import { and, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import {
  companyUserSidebarPreferences,
  userSidebarPreferences,
} from "@paperclipai/db";
import type { CompanySidebarPreference, SidebarOrderPreference } from "@paperclipai/shared";

function normalizeOrderedIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    orderedIds.push(trimmed);
  }
  return orderedIds;
}

function toPreference(orderedIds: unknown, updatedAt: Date | null): SidebarOrderPreference {
  return {
    orderedIds: normalizeOrderedIds(orderedIds),
    updatedAt,
  };
}

function toCompanyPreference(
  row: { projectOrder: unknown; updatedAt: Date } | null | undefined,
): CompanySidebarPreference {
  return {
    orderedIds: normalizeOrderedIds(row?.projectOrder ?? []),
    updatedAt: row?.updatedAt ?? null,
  };
}

export interface CompanySidebarPreferencePatch {
  orderedIds?: string[];
}

export function sidebarPreferenceService(db: Db) {
  return {
    async getCompanyOrder(userId: string): Promise<SidebarOrderPreference> {
      const row = await db.query.userSidebarPreferences.findFirst({
        where: eq(userSidebarPreferences.userId, userId),
      });
      return toPreference(row?.companyOrder ?? [], row?.updatedAt ?? null);
    },

    async upsertCompanyOrder(userId: string, orderedIds: string[]): Promise<SidebarOrderPreference> {
      const now = new Date();
      const normalized = normalizeOrderedIds(orderedIds);
      const [row] = await db
        .insert(userSidebarPreferences)
        .values({
          userId,
          companyOrder: normalized,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [userSidebarPreferences.userId],
          set: {
            companyOrder: normalized,
            updatedAt: now,
          },
        })
        .returning();
      return toPreference(row?.companyOrder ?? normalized, row?.updatedAt ?? now);
    },

    async getProjectOrder(companyId: string, userId: string): Promise<CompanySidebarPreference> {
      const row = await db.query.companyUserSidebarPreferences.findFirst({
        columns: { projectOrder: true, updatedAt: true },
        where: and(
          eq(companyUserSidebarPreferences.companyId, companyId),
          eq(companyUserSidebarPreferences.userId, userId),
        ),
      });
      return toCompanyPreference(row);
    },

    async upsertCompanyPreference(
      companyId: string,
      userId: string,
      patch: CompanySidebarPreferencePatch,
    ): Promise<CompanySidebarPreference> {
      const now = new Date();
      const orderedIds = patch.orderedIds === undefined ? undefined : normalizeOrderedIds(patch.orderedIds);
      const [row] = await db
        .insert(companyUserSidebarPreferences)
        .values({
          companyId,
          userId,
          projectOrder: orderedIds ?? [],
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [companyUserSidebarPreferences.companyId, companyUserSidebarPreferences.userId],
          set: {
            ...(orderedIds === undefined ? {} : { projectOrder: orderedIds }),
            updatedAt: now,
          },
        })
        .returning({ projectOrder: companyUserSidebarPreferences.projectOrder, updatedAt: companyUserSidebarPreferences.updatedAt });
      return toCompanyPreference(
        row ?? {
          projectOrder: orderedIds ?? [],
          updatedAt: now,
        },
      );
    },
  };
}
