import { z } from "zod";

const sidebarOrderedIdSchema = z.string().guid();

export const sidebarOrderPreferenceSchema = z.object({
  orderedIds: z.array(sidebarOrderedIdSchema),
  updatedAt: z.coerce.date().nullable(),
});

export const upsertSidebarOrderPreferenceSchema = z.object({
  orderedIds: z.array(sidebarOrderedIdSchema),
});

export type UpsertSidebarOrderPreference = z.infer<typeof upsertSidebarOrderPreferenceSchema>;

export const companySidebarPreferenceSchema = sidebarOrderPreferenceSchema;
export const upsertCompanySidebarPreferenceSchema = upsertSidebarOrderPreferenceSchema.strict();
export type UpsertCompanySidebarPreference = z.infer<typeof upsertCompanySidebarPreferenceSchema>;
