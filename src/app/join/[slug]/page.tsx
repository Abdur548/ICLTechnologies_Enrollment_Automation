import Link from "next/link";
import { notFound } from "next/navigation";
import { signUpAction } from "@/app/login/actions";
import { getDb } from "@/db/client";
import { getAcademyBySlug } from "@/services/academies";
import { MIN_PASSWORD } from "@/services/passwords";
import { JoinForm } from "./JoinForm";

/** An academy's public sign-up page: the link the academy shares with new students. */
export default async function JoinPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const academy = await getAcademyBySlug(getDb(), slug);
  if (!academy?.active) notFound();
  return (
    <main className="narrow student">
      <section className="hero">
        <h1>Join {academy.name}</h1>
        <p>Create your account, then choose a course and enroll from your dashboard.</p>
      </section>
      <JoinForm action={signUpAction.bind(null, academy.slug)} minPassword={MIN_PASSWORD} />
      <p className="muted">
        Already have an account? <Link href="/login">Sign in</Link>
      </p>
    </main>
  );
}
