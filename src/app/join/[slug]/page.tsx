import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { Notice, type SearchParams } from "@/components/Notice";
import { getAcademyBySlug } from "@/services/academies";
import { joinAction } from "@/app/f/actions";

export default async function JoinPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: SearchParams }) {
  const { slug } = await params;
  const academy = await getAcademyBySlug(getDb(), slug);
  if (!academy || !academy.active) notFound();
  return (
    <main className="narrow">
      <h1>Join {academy.name}</h1>
      <Notice error={(await searchParams).error} />
      <form action={joinAction.bind(null, academy.slug)} className="stack card">
        <p>Tell us how to reach you. If you&apos;re signing up a child, enter your own details as their parent or guardian.</p>
        <label>Your name<input name="name" required /></label>
        <label>Email<input name="email" type="email" /></label>
        <label>Phone<input name="phone" type="tel" /></label>
        <button>Continue</button>
      </form>
    </main>
  );
}
