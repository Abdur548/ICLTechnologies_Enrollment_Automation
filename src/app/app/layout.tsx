import type { ReactNode } from "react";
import { StaffHeader } from "@/components/StaffHeader";
import { requireStaff } from "@/lib/staff";

export default async function StaffLayout({ children }: { children: ReactNode }) {
  const { actor, academy } = await requireStaff();
  return (
    <>
      <StaffHeader actor={actor} academyName={academy.name} />
      <main>{children}</main>
    </>
  );
}
