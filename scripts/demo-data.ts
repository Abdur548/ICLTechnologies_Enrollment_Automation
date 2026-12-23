import { DateTime } from "luxon";
import type { Db } from "@/db/client";
import { academies, students, users } from "@/db/schema";
import { todayIn } from "@/domain/people";
import type { Actor } from "@/domain/permissions";
import { createCourse } from "@/services/courses";
import { hashPassword } from "@/services/passwords";
import { addAssignment, addSessionSeries } from "@/services/schedule";

export const DEMO_PASSWORD = "pass123";
const TZ = "Asia/Karachi";

/**
 * The local demo: "ICL Demo Academy" (code demo) in Pakistan, with four accounts that sign in with
 * "pass123", their emails already confirmed, and an O Level Chemistry course taught by Hadi. Rows
 * are written directly, so no set-password or confirm-email messages are queued to the demo
 * addresses. Local and test databases only: pass123 is shorter than any password the app itself
 * accepts. Returns the owner, who can connect Safepay.
 */
export async function seedDemo(db: Db, now: Date = new Date()): Promise<Actor> {
  const today = DateTime.fromISO(todayIn(TZ, now), { zone: TZ });
  const day = (n: number) => today.plus({ days: n }).toISODate()!;
  const account = { passwordHash: await hashPassword(DEMO_PASSWORD), emailVerifiedAt: now, createdAt: now };

  const [academy] = await db
    .insert(academies)
    .values({ name: "ICL Demo Academy", slug: "demo", country: "PK", currency: "PKR", timeZone: TZ })
    .returning();
  await db.insert(users).values({ ...account, academyId: null, role: "admin", name: "Tabish", email: "tabish@gmail.com" });
  const [owner] = await db
    .insert(users)
    .values({ ...account, academyId: academy.id, role: "owner", name: "Nizami", email: "nizami@gmail.com" })
    .returning();
  const [hadi] = await db
    .insert(users)
    .values({ ...account, academyId: academy.id, role: "teacher", name: "Hadi", email: "hadi@gmail.com" })
    .returning();
  // 020 7946 0xxx is a London range set aside for fiction that the phone check accepts (07700 900xxx is refused).
  const [sma] = await db
    .insert(students)
    .values({ academyId: academy.id, name: "SMA", email: "sma@gmail.com", phone: "+442079460001", createdAt: now })
    .returning();
  await db.insert(users).values({ ...account, academyId: academy.id, role: "student", name: "SMA", email: "sma@gmail.com", studentId: sma.id });

  const asOwner: Actor = { userId: owner.id, role: "owner", academyId: academy.id, studentId: null };
  const { courseId } = await createCourse(db, asOwner, {
    name: "O Level Chemistry",
    priceMinor: 30_000_00, // Rs 30,000
    startDate: day(0),
    endDate: day(7 * 12),
    paymentPlan: { kind: "equal", count: 3 },
    teacherIds: [hadi.id],
  });
  await addSessionSeries(db, asOwner, courseId, {
    weekdays: [2, 4], // Tue, Thu
    localTime: "19:00",
    fromDate: day(0),
    toDate: day(7 * 8 - 1),
    durationMinutes: 60,
    joinUrl: "https://meet.google.com/demo-chem",
  });
  await addAssignment(db, asOwner, courseId, {
    title: "Mole concept worksheet",
    dueAt: today.plus({ days: 5 }).set({ hour: 17 }).toJSDate(),
  });
  return asOwner;
}
