export type Role = "admin" | "owner" | "teacher" | "student";

export type Actor = {
  userId: string;
  role: Role;
  academyId: string | null;
  studentId: string | null;
};
