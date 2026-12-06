export type Role = "admin" | "owner" | "teacher" | "student";

export type Actor = {
  userId: string;
  role: Role;
  academyId: string | null;
  studentId: string | null;
};

export type Action =
  | "academy.manage"
  | "course.write"
  | "course.read"
  | "teacher.invite"
  | "lead.create"
  | "student.read"
  | "payments.view"
  | "payments.mark"
  | "student.pause"
  | "academy.settings";

export type PermissionContext = { academyId: string; courseTeacherIds?: string[] };

export function can(actor: Actor, action: Action, ctx: PermissionContext): boolean {
  if (actor.role === "admin") return true;
  if (actor.academyId === null || actor.academyId !== ctx.academyId) return false;
  switch (actor.role) {
    case "owner":
      return action !== "academy.manage";
    case "teacher": {
      if (action === "course.read" || action === "lead.create") return true;
      const teachesIt = ctx.courseTeacherIds?.includes(actor.userId) ?? false;
      return (action === "course.write" || action === "student.read") && teachesIt;
    }
    default:
      return false;
  }
}
