import { redirect } from "next/navigation";
import { getOptionalServerSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await getOptionalServerSession();

  if (!session.configured) {
    redirect("/login");
  }

  if (session.user) {
    redirect("/dashboard");
  }

  redirect("/login");
}
